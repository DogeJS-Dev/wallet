/**
 * 0.6.0: the sign-in request screen (docs/SIGNIN-REQUEST.md). Shown when another site opened the
 * wallet with a sign-in request. The person sees the requesting site (from the browser, never from
 * the message), the address that will be shared, the statement and the full text, then chooses
 * "Sign in" or "Cancel". Signing works offline: no server is needed.
 */

import { challengeText, timeCheck, refusalText } from '../../lib/signin-request.js';
import type { ViewCtx } from '../app.js';
import { append, button, h, icon } from '../dom.js';
import { t } from '../../lib/i18n.js';

/** Buttons wait this long after the sheet appears, so a click meant for the site cannot land on "Sign in". */
export const APPROVE_DELAY_MS = 700;
const CLOSE_AFTER_MS = 1400;

const shortAddr = (a: string): string => (a.length > 20 ? `${a.slice(0, 10)}…${a.slice(-8)}` : a);

/** Small banner for the welcome and unlock screens while a request waits. */
export function signinBanner(ctx: ViewCtx, text: string): HTMLElement | null {
  const s = ctx.app.signin;
  if (!s || !s.request || s.answered || s.refusal) return null;
  return h('div', { class: 'signin-banner', role: 'note' }, icon('globe'), h('p', {}, h('strong', {}, s.request.host), ` ${text}`));
}

/** 0.7.0: the banner for whichever request waits (sign-in or payment), on the welcome or unlock screen. */
export function requestBanner(ctx: ViewCtx, where: 'create' | 'unlock'): HTMLElement | null {
  const p = ctx.app.pay;
  if (p?.request && !p.answered) {
    return h('div', { class: 'signin-banner', role: 'note' }, icon('globe'), h('p', {}, h('strong', {}, p.request.host), where === 'unlock' ? t('signin.requestsAPaymentUnlock') : t('signin.requestsAPayment')));
  }
  return signinBanner(ctx, where === 'unlock' ? t('signin.wantsYouToSign3') : t('signin.wantsYouToSign2'));
}

export function signinView(ctx: ViewCtx): void {
  const s = ctx.app.signin;
  const w = ctx.wallet;
  if (!s) return ctx.go(w.unlocked ? 'home' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome');
  // 0.12.0: back to the site: bring its window forward, then close this one.
  const close = (): void => {
    ctx.env.focusOpener?.();
    ctx.env.closeWindow?.();
  };
  const host = s.request?.host ?? s.refusal?.host ?? s.refusal?.origin ?? 'A site';

  const head = (eyebrow: string, title: string, sub?: string): HTMLElement =>
    h('div', { class: 'signin-head' }, h('p', { class: 'eyebrow' }, eyebrow), h('h1', { class: 'signin-site' }, title), sub ? h('p', { class: 'signin-wants' }, sub) : null);

  const final = (kind: 'ok' | 'cancel', title: string, text: string): void => {
    ctx.main.replaceChildren();
    append(
      ctx.main,
      h(
        'div',
        { class: 'card done-card signin-done' },
        h('div', { class: kind === 'ok' ? 'done-mark' : 'done-mark muted-mark', 'aria-hidden': 'true' }, icon(kind === 'ok' ? 'check' : 'back', 'ic big')),
        h('h1', { tabindex: '-1' }, title),
        h('p', { class: 'muted' }, text),
        h('div', { class: 'actions stack' }, button(t('payreq.closeWindow'), close, 'btn')),
      ),
    );
    (ctx.main.querySelector('h1') as HTMLElement).focus();
    ctx.announce(`${title}. ${text}`);
    const tq = setTimeout(close, CLOSE_AFTER_MS);
    ctx.onLeave(() => clearTimeout(tq));
  };

  // Refused: say why, in plain words. Nothing was signed.
  if (s.refusal) {
    append(
      ctx.main,
      head(t('signin.signInRequest'), host, t('signin.askedToSignIn')),
      h(
        'div',
        { class: 'card signin-refused' },
        h('p', { class: 'check-result bad' }, icon('warn'), h('span', {}, h('strong', {}, t('payreq.refused')), s.refusal.text)),
        h('p', { class: 'muted small' }, t('signin.nothingWasSignedAnd')),
      ),
      h('div', { class: 'actions stack' }, button(t('payreq.close'), () => {
        s.reject();
        close();
      }, 'btn primary big')),
    );
    return;
  }
  const req = s.request;
  if (!req) return ctx.go('welcome');
  if (s.answered) {
    if (s.outcome === 'signed') return final('ok', t('signin.signedIn'), t('signin.youSignedInTo', { host: req.host }));
    return final('cancel', t('payreq.cancelled'), t('signin.nothingWasSigned'));
  }

  const cancelBtn = (label = t('start.cancel'), cls = 'btn ghost big'): HTMLButtonElement =>
    button(label, () => {
      s.reject();
      final('cancel', t('payreq.cancelled'), t('signin.nothingWasSignedYou'));
    }, cls);

  // No wallet on this device yet: create (or restore) one, then come back here.
  if (!w.hasVault && !w.hasWatchOnly) {
    append(
      ctx.main,
      head(t('signin.signInRequest'), req.host, t('signin.wantsYouToSign')),
      h('div', { class: 'card' }, h('p', {}, t('signin.youNeedADogejs'))),
      h('div', { class: 'actions stack' }, button(t('payreq.createAWallet'), () => ctx.go('welcome'), 'btn primary big'), cancelBtn()),
    );
    return;
  }
  if (!w.unlocked) return ctx.go('unlock');
  if (!w.canSign) {
    append(
      ctx.main,
      head(t('signin.signInRequest'), req.host, t('signin.wantsYouToSign')),
      h('div', { class: 'card' }, h('p', {}, w.hardware ? t('signin.thisWalletSignsWith') : t('signin.thisIsAWatch'))),
      h('div', { class: 'actions stack' }, cancelBtn(t('payreq.close'), 'btn primary big')),
    );
    return;
  }

  // 0.7.0: on mainnet a wallet that is not backed up shares no address (coins could be sent to it).
  if (w.receiveBlocked) {
    append(
      ctx.main,
      head(t('signin.signInRequest'), req.host, t('signin.wantsYouToSign')),
      h('div', { class: 'card' }, h('p', {}, h('strong', {}, t('signin.backUpYourWallet')), t('signin.onMainnetThisWallet'))),
      h('div', { class: 'actions stack' }, cancelBtn(t('payreq.close'), 'btn primary big')),
    );
    return;
  }

  // The approval sheet.
  const addrs = w.receiveList();
  let index = 0;
  const addressOf = (i: number): string => w.account.derive(0, i).address;
  const pre = h('pre', { class: 'message-preview signin-text', 'aria-label': t('signin.fullMessage') });
  const addrOut = h('span', { class: 'mono' });
  const paint = (): void => {
    const a = addressOf(index);
    addrOut.textContent = shortAddr(a);
    addrOut.title = a;
    pre.textContent = challengeText(req.fields, a);
  };
  let addrControl: HTMLElement = addrOut;
  if (addrs.length > 1) {
    const sel = h('select', { id: 'signin-addr', 'aria-label': t('signin.addressToShare') }) as HTMLSelectElement;
    for (const r of addrs) sel.append(h('option', { value: String(r.address.index) }, shortAddr(r.address.address)));
    sel.addEventListener('change', () => {
      index = Number(sel.value);
      paint();
    });
    addrControl = sel;
  }
  paint();
  const status = h('p', { class: 'form-status', role: 'status' });
  const signBtn = button(t('signin.signIn'), () => {
    const late = timeCheck(req.fields, Date.now());
    if (late) {
      s.refuse(late);
      status.textContent = refusalText(late);
      signBtn.disabled = true;
      return;
    }
    signBtn.disabled = true;
    try {
      const address = addressOf(index);
      const text = challengeText(req.fields, address);
      const r = w.signMessage(text, index);
      if (r.address !== address) throw new Error('address changed');
      s.approve(r.address, r.signature);
      final('ok', t('signin.signedIn'), t('signin.youSignedInTo', { host: req.host }));
    } catch {
      signBtn.disabled = false;
      status.textContent = t('signin.signingFailedTryAgain');
    }
  }, 'btn primary big');
  const cancel = cancelBtn();
  signBtn.disabled = true;
  cancel.disabled = true;
  const arm = setTimeout(() => {
    signBtn.disabled = false;
    cancel.disabled = false;
  }, APPROVE_DELAY_MS);
  ctx.onLeave(() => clearTimeout(arm));

  append(
    ctx.main,
    head(t('signin.signInRequest'), req.host, t('signin.wantsYouToSign')),
    h('p', { class: 'signin-origin mono small muted' }, req.origin),
    h(
      'div',
      { class: 'card signin-sheet' },
      h(
        'dl',
        { class: 'rows' },
        h('div', { class: addrs.length > 1 ? 'row wide' : 'row' }, h('dt', {}, t('signin.addressShared')), h('dd', {}, addrControl)),
        h('div', { class: 'row' }, h('dt', {}, t('ledger.network2')), h('dd', {}, req.fields.network === 'mainnet' ? t('app.mainnet') : t('app.testnet'))),
      ),
      req.fields.statement ? h('blockquote', { class: 'signin-statement' }, req.fields.statement) : null,
      h('details', { class: 'help signin-full' }, h('summary', {}, t('signin.showTheFullMessage')), pre),
    ),
    h('p', { class: 'help-line center' }, t('signin.signingProvesYouOwn')),
    status,
    h('div', { class: 'actions stack' }, signBtn, cancel),
  );
}
