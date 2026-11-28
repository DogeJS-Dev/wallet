/**
 * 0.6.0: the wallet end of the sign-in request (docs/SIGNIN-REQUEST.md). Runs only when the app
 * was opened as a popup by another page (window.opener is set). It:
 *   - says "ready" to the opener (the only thing it ever says unasked; it reveals nothing but
 *     that the wallet page loaded),
 *   - accepts messages only from window.opener, and takes the requesting origin from the browser
 *     (MessageEvent.origin), never from the message,
 *   - accepts ONE request per page load and answers later ones with "busy",
 *   - answers only to that window and that origin (postMessage target origin), exactly once.
 */

import {
  checkSigninRequest,
  MSG_READY,
  MSG_REQUEST,
  MSG_RESULT,
  PROTOCOL_VERSION,
  refusalText,
  type RefusalCode,
  type RequestCheck,
  type SigninAnswer,
  type SigninNetwork,
  type SigninRequest,
} from '../lib/signin-request.js';
import { checkPayRequest, MSG_PAY_REQUEST, MSG_PAY_RESULT, payRefusalText, type PayAnswer, type PayCheck, type PayError, type PayNetwork, type PayRefusalCode, type PayRequest } from '../lib/pay-request.js';

interface Target {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** The parts of `window` the bridge uses (a fake in tests). */
export interface BridgeWindow {
  readonly opener: Target | null;
  addEventListener(type: 'message' | 'pagehide', fn: (e: MessageEvent) => void): void;
  removeEventListener(type: 'message' | 'pagehide', fn: (e: MessageEvent) => void): void;
}

export interface SigninSession {
  /** The validated request, or undefined when it was refused. */
  readonly request: SigninRequest | undefined;
  /** Set when the request was refused: what to tell the person. */
  readonly refusal: { code: RefusalCode; text: string; host?: string; origin: string } | undefined;
  /** Whether an answer has been sent. */
  readonly answered: boolean;
  /** How it ended, once answered. */
  readonly outcome: 'signed' | 'rejected' | 'refused' | undefined;
  approve(address: string, signature: string): void;
  reject(): void;
  /** A refusal found later (for example the request expired while the sheet was open). */
  refuse(code: RefusalCode): void;
}

/** 0.7.0: a payment request (docs/PAY-REQUEST.md). */
export interface PaySession {
  readonly kind: 'pay';
  /** The validated request, or undefined when it was refused. */
  readonly request: PayRequest | undefined;
  readonly refusal: { code: PayRefusalCode; text: string; host?: string; origin: string } | undefined;
  /** Another payment request is open in another wallet window (the cross-window lock was taken). */
  readonly busyElsewhere: boolean;
  readonly answered: boolean;
  readonly outcome: 'paid' | 'rejected' | 'refused' | 'failed' | 'unclear' | 'busy' | undefined;
  paid(txid: string): void;
  reject(): void;
  /** The network refused the transaction (nothing moved), or it is not clear whether it went out. */
  fail(kind: 'failed' | 'unclear'): void;
}

export interface BridgeOptions {
  network: () => SigninNetwork;
  now?: () => number;
  onSession: (s: SigninSession) => void;
  /** 0.7.0: payment requests. Without it they are ignored like any unknown message. */
  onPaySession?: (s: PaySession) => void;
  /**
   * 0.7.0: takes the cross-window "payment request open" lock (Web Locks in the app). Resolves to a
   * release function, or undefined when another wallet window holds it. Default: always granted.
   */
  acquirePayLock?: () => Promise<(() => void) | undefined>;
}

/** Starts listening. Returns undefined (and does nothing) when the page has no opener. */
export function startSigninBridge(win: BridgeWindow, opts: BridgeOptions): { stop(): void } | undefined {
  const opener = win.opener;
  if (!opener || (opener as unknown) === win) return undefined;
  const now = opts.now ?? (() => Date.now());
  let session: { request?: { id: string } | undefined; answered: boolean; reject(): void } | undefined;

  const onMessage = (ev: MessageEvent): void => {
    if (ev.source !== (opener as unknown)) return;
    const d = ev.data as { type?: unknown; id?: unknown } | null;
    if (!d || typeof d !== 'object') return;
    const isPay = d.type === MSG_PAY_REQUEST && opts.onPaySession !== undefined;
    if (d.type !== MSG_REQUEST && !isPay) return;
    const reply = (answer: SigninAnswer | PayAnswer): void => {
      try {
        (ev.source as unknown as Target).postMessage(answer, ev.origin);
      } catch {
        /* the opener went away or navigated: nothing to do */
      }
    };
    if (session) {
      // One request per window (sign-in or payment). A repeat of the same request (the site resends
      // after the wallet page reloads) is ignored; anything else is told the wallet is busy.
      if (session.request && d.id === session.request.id) return;
      if (typeof d.id === 'string' && d.id.length <= 64) reply({ type: isPay ? MSG_PAY_RESULT : MSG_RESULT, v: PROTOCOL_VERSION, id: d.id, ok: false, error: 'busy' } as SigninAnswer | PayAnswer);
      return;
    }
    if (isPay) {
      const check = checkPayRequest(ev.data, ev.origin, opts.network() as PayNetwork);
      const ps = makePaySession(check, reply);
      session = ps;
      if (!check.ok) return opts.onPaySession!(ps.session);
      // Payment requests also refuse while another wallet window has one open.
      const acquire = opts.acquirePayLock ?? (async () => () => undefined);
      void acquire().then(
        (release) => {
          if (release) ps.hold(release);
          else ps.busy();
          opts.onPaySession!(ps.session);
        },
        () => {
          ps.busy();
          opts.onPaySession!(ps.session);
        },
      );
      return;
    }
    const check: RequestCheck = checkSigninRequest(ev.data, ev.origin, opts.network(), now());
    const s = makeSession(check, reply);
    session = s;
    opts.onSession(s);
  };

  const onHide = (): void => {
    if (session && !session.answered) session.reject();
  };

  win.addEventListener('message', onMessage);
  win.addEventListener('pagehide', onHide);
  try {
    opener.postMessage({ type: MSG_READY, v: PROTOCOL_VERSION }, '*');
  } catch {
    /* opener closed */
  }
  return {
    stop: () => {
      win.removeEventListener('message', onMessage);
      win.removeEventListener('pagehide', onHide);
    },
  };
}

function makePaySession(check: PayCheck, reply: (a: PayAnswer) => void): { session: PaySession; request: { id: string } | undefined; readonly answered: boolean; reject(): void; hold(release: () => void): void; busy(): void } {
  let answered = false;
  let outcome: PaySession['outcome'];
  let release: (() => void) | undefined;
  let busyElsewhere = false;
  const refusal: PaySession['refusal'] = check.ok ? undefined : { code: check.code, text: check.text, origin: check.origin, ...(check.host ? { host: check.host } : {}) };
  const id = check.ok ? check.request.id : check.id;
  const send = (body: { ok: true; txid: string } | { ok: false; error: PayError; reason?: PayRefusalCode }): void => {
    if (answered) return;
    answered = true;
    release?.();
    release = undefined;
    if (id !== undefined) reply({ type: MSG_PAY_RESULT, v: PROTOCOL_VERSION, id, ...body } as PayAnswer);
  };
  if (!check.ok && check.tellSite) {
    outcome = 'refused';
    send({ ok: false, error: 'refused', reason: check.code });
  }
  const session: PaySession = {
    kind: 'pay',
    get request() {
      return check.ok && !busyElsewhere ? check.request : undefined;
    },
    get refusal() {
      return refusal;
    },
    get busyElsewhere() {
      return busyElsewhere;
    },
    get answered() {
      return answered;
    },
    get outcome() {
      return outcome;
    },
    paid(txid) {
      if (answered || !check.ok || busyElsewhere || !/^[0-9a-f]{64}$/.test(txid)) return;
      outcome = 'paid';
      send({ ok: true, txid });
    },
    reject() {
      if (answered) return;
      outcome = 'rejected';
      send({ ok: false, error: 'rejected' });
    },
    fail(kind) {
      if (answered || !check.ok) return;
      outcome = kind;
      send({ ok: false, error: kind });
    },
  };
  return {
    session,
    request: check.ok ? { id: check.request.id } : undefined,
    get answered() {
      return answered;
    },
    reject: () => session.reject(),
    hold(r) {
      if (answered) r();
      else release = r;
    },
    busy() {
      busyElsewhere = true;
      outcome = 'busy';
      send({ ok: false, error: 'busy' });
    },
  };
}

/** 0.7.0: the bridge handles sign-in and payment requests; this is the same function under a neutral name. */
export { startSigninBridge as startRequestBridge };
export { payRefusalText };

function makeSession(check: RequestCheck, reply: (a: SigninAnswer) => void): SigninSession {
  let answered = false;
  let outcome: SigninSession['outcome'];
  let refusal: SigninSession['refusal'] = check.ok ? undefined : { code: check.code, text: check.text, origin: check.origin, ...(check.host ? { host: check.host } : {}) };
  const id = check.ok ? check.request.id : check.id;
  type Body = { ok: true; address: string; signature: string } | { ok: false; error: 'rejected' | 'refused' | 'busy'; reason?: RefusalCode };
  const send = (a: Body): void => {
    if (answered) return;
    answered = true;
    if (id !== undefined) reply({ type: MSG_RESULT, v: PROTOCOL_VERSION, id, ...a } as SigninAnswer);
  };
  // A refusal the site could work out itself is sent at once; one that would reveal something
  // about the wallet (its network) is sent as a plain "rejected" when the person closes it.
  if (!check.ok && check.tellSite) {
    outcome = 'refused';
    send({ ok: false, error: 'refused', reason: check.code });
  }
  return {
    get request() {
      return check.ok ? check.request : undefined;
    },
    get refusal() {
      return refusal;
    },
    get answered() {
      return answered;
    },
    get outcome() {
      return outcome;
    },
    approve(address, signature) {
      if (answered || !check.ok || refusal) return;
      outcome = 'signed';
      send({ ok: true, address, signature });
    },
    reject() {
      if (answered) return;
      outcome = 'rejected';
      send({ ok: false, error: 'rejected' });
    },
    refuse(code) {
      if (answered) return;
      refusal = check.ok ? { code, text: refusalText(code), origin: check.request.origin, host: check.request.host } : { code, text: refusalText(code), origin: check.origin };
      outcome = 'refused';
      send({ ok: false, error: 'refused', reason: code });
    },
  };
}
