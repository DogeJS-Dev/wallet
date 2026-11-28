/** Unlock, home (balance, actions, recent activity) and the transaction detail view. */

import { formatDoge } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import type { HistoryEntry } from '../../lib/history.js';
import type { OutboxEntry } from '../../lib/outbox.js';
import { TRACK_CONFIRMATIONS, type Snapshot, type TrackState } from '../../lib/wallet.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, note, rows, stateBox, stateCard, toast, usernameField } from '../dom.js';
import { LockedOutError } from '../../lib/wallet.js';
import { VaultError } from '../../lib/vault.js';
import { waitAfter, waitText, type LimiterStatus } from '../../lib/limiter.js';
import { pinPad } from '../keypad.js';
import { requestBanner } from './signin.js';
import { communityCard, noPublicServiceLine, publicServiceCard, connectServers } from './onboarding.js';
import { publicServiceFor } from '../../lib/public-service.js';
import { communityServers } from '../../lib/community.js';

/** The coin mark on the welcome and unlock screens. */
export const heroMark = (): HTMLElement => h('div', { class: 'hero-mark', 'aria-hidden': 'true' }, h('img', { class: 'mark big', src: 'icons/coin-128.png', alt: '', width: 64, height: 64 }));

/** "1 minute", "5 minutes", "30 minutes", "2 hours". */
export const waitName = (ms: number): string => (ms >= 3_600_000 ? `${ms / 3_600_000} hour${ms === 3_600_000 ? '' : 's'}` : `${ms / 60_000} minute${ms === 60_000 ? '' : 's'}`);

/**
 * The one wording for a wrong PIN, after the attempt limiter counted it (unlock, backup, payments,
 * changing the PIN): "Wrong PIN", near the limit how many tries are left before which wait, or the
 * wait itself.
 */
export function wrongPinText(st: LimiterStatus): string {
  if (st.waitMs > 0) return `Too many wrong PINs. Try again in ${waitText(st.waitMs)}.`;
  if (st.freeLeft > 3) return 'Wrong PIN';
  return `Wrong PIN. ${st.freeLeft} ${st.freeLeft === 1 ? 'try' : 'tries'} left before a ${waitName(waitAfter(st.failures + st.freeLeft))} wait.`;
}
import { explainLink, verifyBadge, verifyChip, verifySection } from './verify.js';

export const doge = (k: bigint, sign = false): string => `${sign && k > 0n ? '+' : ''}${groupThousands(formatDoge(k, { minDecimals: 2 }))} DOGE`;
/** A large amount: the number, then a smaller unit. textContent reads "12.50 DOGE". */
export const bigDoge = (k: bigint): HTMLElement[] => [h('span', { class: 'num' }, groupThousands(formatDoge(k, { minDecimals: 2 }))), h('span', { class: 'unit' }, ' DOGE')];
/**
 * A large amount in a <p class="big">, one size step smaller for long numbers so the unit stays on
 * the same line on a 360 px phone ("14,015.42212 DOGE").
 */
export const bigAmount = (k: bigint, extra = ''): HTMLElement => {
  const n = groupThousands(formatDoge(k, { minDecimals: 2 })).length;
  return h('p', { class: `big${extra ? ` ${extra}` : ''}${n > 12 ? ' longer' : n > 9 ? ' long' : ''}` }, ...bigDoge(k));
};
/** "1589.5" -> "1,589.5" (display only). */
export const groupThousands = (t: string): string => t.replace(/^(-?)(\d+)/, (_m, sign: string, whole: string) => sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
export const timeText = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Plain-language state of a history entry, using the txid tracker when there is one. */
export function txState(e: HistoryEntry, t?: TrackState): { text: string; kind: 'ok' | 'wait' | 'bad' } {
  if (e.flag === 'dropped') return { text: 'Dropped: your server no longer has it', kind: 'bad' };
  const reorged = e.flag === 'reorged' || t?.phase === 'reorged';
  const conf = Math.max(e.confirmations, t?.confirmations ?? 0);
  const confirmed = e.confirmed || (t?.phase === 'confirmed' && conf > 0);
  if (reorged && !confirmed) return { text: 'Reorganized: pending again', kind: 'bad' };
  if (reorged) return { text: `Reorganized: now ${conf} confirmation${conf === 1 ? '' : 's'}`, kind: 'wait' };
  if (!confirmed) return { text: 'Pending', kind: 'wait' };
  if (conf >= TRACK_CONFIRMATIONS) return { text: 'Confirmed', kind: 'ok' };
  return { text: `${conf} of ${TRACK_CONFIRMATIONS} confirmations`, kind: 'ok' };
}

/** The short state shown under a history row's title. */
function rowState(e: HistoryEntry, st: { text: string; kind: string }): string {
  if (st.kind === 'bad') return st.text.split(':')[0]!;
  const m = /^(\d+) of (\d+) confirmations$/.exec(st.text);
  return m ? `${m[1]} of ${m[2]}` : e.confirmed && st.text.startsWith('Reorganized') ? 'Reorganized' : st.text;
}

export function txLabel(e: HistoryEntry): string {
  // 0.9.0: a payout ("Pay many") is one entry.
  if (e.kind === 'send' && e.paid && e.paid.length > 1) return `Paid ${e.paid.length} people`;
  return e.kind === 'receive' ? 'Received' : e.kind === 'send' ? 'Sent' : 'Moved to yourself';
}

/** 0.9.0: the payments of a payout, address and amount, in output order (from the chain; notes are not kept). */
function paidList(paid: readonly { address: string; value: bigint }[]): HTMLElement {
  return h('ol', { class: 'paid-list' }, ...paid.map((p) => h('li', {}, h('span', { class: 'mono small' }, p.address), h('span', { class: 'paid-amt' }, doge(p.value)))));
}

export function txAmount(e: HistoryEntry): string {
  return e.kind === 'send' ? doge(-e.toOthers) : e.kind === 'receive' ? doge(e.received, true) : doge(e.net);
}

export function unlockView(ctx: ViewCtx): void {
  const reason = ctx.app.lastLockReason;
  ctx.app.lastLockReason = undefined;
  if (!ctx.wallet.hasVault && ctx.wallet.hasWatchOnly) {
    // Watch-only (and 0.8.0, a Ledger account): nothing secret to unlock.
    const ledger = ctx.wallet.hasLedger;
    append(
      ctx.main,
      h('div', { class: 'center-block' },
        heroMark(),
        screenHeader(ledger ? 'Ledger account' : 'Watch-only wallet'),
        reason ? h('p', { class: 'muted' }, reason) : null,
        h('p', { class: 'muted' }, ledger ? 'This device holds the public part of a Ledger account. Payments are signed on the Ledger.' : 'This device holds the public part of an account. It shows balances and addresses and prepares unsigned payments.'),
      ),
      h('div', { class: 'actions stack' }, button('Open', async () => {
        try {
          await ctx.wallet.openWatchOnly();
          ctx.app.unlocked();
        } catch (e) {
          toast(userMessage(e), 'warn');
        }
      }, 'btn primary big')),
      h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('wipe') }, ledger ? 'Remove the Ledger account from this device' : 'Remove the watch-only wallet from this device')),
    );
    return;
  }
  if (ctx.wallet.lockMethod === 'pin') return pinUnlockView(ctx, reason);
  const banner = requestBanner(ctx, 'unlock');
  if (banner) ctx.main.append(banner);
  const pass = field('Password', h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement);
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, 'Unlock');
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (!pass.control.value) {
          status.textContent = 'Enter your password.';
          return;
        }
        submit.disabled = true;
        status.textContent = 'Unlocking...';
        try {
          await ctx.wallet.unlock(pass.control.value);
        } catch (err) {
          pass.control.value = '';
          submit.disabled = false;
          status.textContent = userMessage(err);
          pass.control.focus();
          return;
        }
        pass.control.value = '';
        ctx.app.unlocked();
      },
    },
    usernameField(),
    pass.wrap,
    status,
    h('div', { class: 'actions stack' }, submit),
  );
  ctx.onLeave(() => (pass.control.value = ''));
  append(
    ctx.main,
    h('div', { class: 'center-block' },
      heroMark(),
      screenHeader('Unlock your wallet'),
      h('p', { class: 'muted' }, reason ?? 'Enter your password.'),
    ),
    form,
    h(
      'details',
      { class: 'help' },
      h('summary', {}, 'Forgot your password?'),
      h('p', {}, 'The password cannot be reset. Remove the wallet from this device and restore it with your recovery phrase.'),
      button('Remove and restore', () => ctx.go('wipe'), 'btn small'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, 'About this wallet')),
  );
  pass.control.focus();
}

/**
 * 0.5.0: unlock a PIN vault on the keypad. Submits on the sixth digit; shake and "Wrong PIN" on a
 * miss, a green check on success. The stored attempt limiter (lib/limiter.ts) sets the waits after
 * 5 wrong PINs; the countdown survives a reload because the wait is read from storage.
 */
function pinUnlockView(ctx: ViewCtx, reason: string | undefined): void {
  const w = ctx.wallet;
  const banner = requestBanner(ctx, 'unlock');
  if (banner) ctx.main.append(banner);
  let timer: ReturnType<typeof setInterval> | undefined;
  let alive = true;
  const stopTimer = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  const showWait = (waitMs: number) => {
    const until = Date.now() + waitMs;
    const tick = () => {
      const left = until - Date.now();
      if (left <= 0) {
        stopTimer();
        pad.enable();
        pad.reset();
        pad.say('You can try again now.');
        return;
      }
      pad.disable(`Too many wrong PINs. Try again in ${waitText(left)}.`);
    };
    stopTimer();
    tick();
    timer = setInterval(tick, 1000);
  };
  const afterMiss = async () => {
    const st = await w.unlockLimit();
    if (!alive) return;
    if (st.waitMs > 0) {
      pad.fail('Wrong PIN');
      showWait(st.waitMs);
      return;
    }
    pad.enable();
    pad.fail(wrongPinText(st));
  };
  const pad = pinPad({
    label: 'PIN keypad',
    onComplete: async (pin) => {
      pad.disable('Checking...');
      try {
        await w.unlock(pin);
      } catch (err) {
        if (!alive) return;
        if (err instanceof LockedOutError) {
          pad.reset();
          showWait(err.waitMs);
          return;
        }
        if (err instanceof VaultError && err.code === 'UNLOCK_FAILED') return void afterMiss();
        pad.enable();
        pad.reset();
        pad.say(userMessage(err), 'bad');
        return;
      }
      pad.ok();
      ctx.announce('PIN correct. Opening the wallet.');
      setTimeout(() => {
        if (alive) ctx.app.unlocked();
      }, 350);
    },
  });
  ctx.onLeave(() => {
    alive = false;
    stopTimer();
    pad.destroy();
  });
  append(
    ctx.main,
    h('div', { class: 'center-block' }, heroMark(), screenHeader('Unlock your wallet'), h('p', { class: 'muted' }, reason ?? 'Enter your PIN.')),
    h('div', { class: 'card pin-card' }, pad.el),
    h(
      'details',
      { class: 'help' },
      h('summary', {}, 'Forgot your PIN?'),
      h('p', {}, 'The PIN cannot be reset. Remove the wallet from this device and restore it with your recovery phrase.'),
      button('Remove and restore', () => ctx.go('wipe'), 'btn small'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, 'About this wallet')),
  );
  void w.unlockLimit().then((st) => {
    if (alive && st.waitMs > 0) showWait(st.waitMs);
  });
}

function activityItem(ctx: ViewCtx, e: HistoryEntry, t: TrackState | undefined): HTMLElement {
  const st = txState(e, t);
  const s = ctx.wallet.snapshot;
  const net = ctx.wallet.settings.network;
  const vst = s.verification[e.txid];
  const vb = e.confirmed ? verifyBadge(vst, net, s.verifyActive) : undefined;
  const when = e.time ? new Date(e.time * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'Today';
  const statusBad = st.kind === 'bad';
  return h(
    'li',
    {},
    h(
      'button',
      { type: 'button', class: `tx-row ${e.kind}${vb?.kind === 'bad' ? ' vfailed' : ''}`, onclick: () => ctx.go('tx', { txid: e.txid }), 'aria-label': `${txLabel(e)} ${txAmount(e)}, ${st.text}${vb ? `, ${vb.long}` : ''}. Details.` },
      h('span', { class: `tx-ic ${e.kind}` }, icon(e.kind === 'receive' ? 'in' : e.kind === 'send' ? 'out' : 'self')),
      h('span', { class: 'tx-mid' }, h('span', { class: 'tx-kind' }, txLabel(e)), h('span', { class: 'tx-sub' }, `${when} · ${rowState(e, st)}`)),
      h('span', { class: 'tx-end' }, h('span', { class: `tx-amt ${e.kind}` }, txAmount(e)), vb && !statusBad ? verifyChip(vst, net, s.verifyActive) : chip(st.kind === 'ok' ? 'Confirmed' : statusBad ? 'Check' : 'Pending', st.kind)),
    ),
    e.kind === 'send' && e.paid && e.paid.length > 1 ? h('details', { class: 'tx-paid' }, h('summary', {}, `Show the ${e.paid.length} payments`), paidList(e.paid)) : null,
  );
}

/** Plain words for a payment in progress (outbox state). */
const OUTBOX_STATE: Record<OutboxEntry['state'], string> = { signed: 'Signed, not sent yet', unknown: 'Not sure it reached the network', sent: 'Sent, waiting for your server to list it', rejected: 'Refused by the network' };

function outboxItem(ctx: ViewCtx, e: OutboxEntry): HTMLElement {
  const state = OUTBOX_STATE[e.state];
  return h(
    'li',
    { class: `pending-item ${e.state}` },
    h('div', { class: 'pending-top' }, h('span', { class: 'tx-kind' }, state), h('span', { class: 'tx-amt send' }, doge(-BigInt(e.amount)))),
    e.payees ? h('p', { class: 'small muted' }, `Pay many: ${e.payees} people`) : h('p', { class: 'mono small muted' }, `To ${e.recipient}`),
    e.lastError ? h('p', { class: 'small' }, e.lastError) : null,
    h(
      'div',
      { class: 'actions' },
      e.state === 'unknown' || e.state === 'signed' ? button('Try again (same transaction)', () => ctx.go('send', { resume: e.txid }), 'btn small') : null,
      e.state === 'rejected' || e.state === 'unknown'
        ? button('Forget it', async () => {
            await ctx.wallet.forgetOutbox(e.txid);
            toast('Removed from the pending list.');
          }, 'btn small ghost')
        : null,
    ),
  );
}

function problemCard(ctx: ViewCtx, s: Snapshot): HTMLElement | null {
  if (!s.problem) return null;
  if (s.problem.kind === 'disagree') {
    const card = stateCard(
      'bad',
      'Your servers disagree',
      h(
        'div',
        {},
        h('p', {}, 'Sending is blocked until they agree again. Receiving still works.'),
        h(
          'details',
          { class: 'mini' },
          h('summary', {}, 'Details'),
          h('p', { class: 'small' }, s.problem.message),
          s.problem.groups.length ? h('ul', { class: 'plain small' }, ...s.problem.groups.map((g) => h('li', {}, h('strong', {}, `${g.backends.join(', ')}: `), g.summary))) : null,
        ),
      ),
      button('Check again', () => void ctx.wallet.refresh(), 'btn small'),
      button('Servers', () => ctx.go('settings', { section: 'servers' }), 'btn small ghost'),
    );
    card.classList.add('problem');
    return card;
  }
  const card = stateCard('bad', 'A server is on the wrong network', h('p', {}, `${s.problem.message} Nothing from it is used, and sending is blocked until it is changed.`), button('Change servers', () => ctx.go('endpoint'), 'btn small'));
  card.classList.add('problem');
  return card;
}

/**
 * 0.7.0: "Back up your wallet", at the top of Home until the backup check has passed. It opens the
 * backup screen, which asks for the PIN or password before the phrase is shown.
 */
export function backupCard(ctx: ViewCtx): HTMLElement | null {
  const w = ctx.wallet;
  if (!w.canSign || !w.backupPending) return null;
  const main = w.settings.network === 'mainnet';
  return h(
    'section',
    { class: 'card backup-card', 'aria-labelledby': 'bk-h' },
    h('span', { class: 'bk-ic', 'aria-hidden': 'true' }, icon('shield')),
    h(
      'div',
      { class: 'bk-main' },
      h('h2', { id: 'bk-h' }, 'Back up your wallet'),
      h('p', { class: 'small' }, main ? 'Write down your recovery phrase before you receive DOGE. Your address appears once the backup is done.' : 'Write down your recovery phrase. Without it, a lost or reset device means lost coins.'),
      h('div', { class: 'actions' }, button('Back up now', () => ctx.go('backup'), 'btn small')),
    ),
  );
}

export function homeView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const watchOnly = w.watchOnly;
  // 0.5.0: "Set up later" leaves the wallet without a server. Receiving works (addresses are made
  // here); the balance waits for a server. No refresh is attempted, so there is no error state.
  const noServer = w.settings.endpoints[w.settings.network].length === 0;
  const balanceBox = h('div', { class: 'balance-in' });
  const problemBox = h('div', {});
  const pendingBox = h('section', { class: 'pending-box' });
  const activityBox = h('section', { class: 'activity', 'aria-labelledby': 'act-h' });
  const statusLine = h('p', { class: 'refresh-status' });
  const refreshBtn = h('button', { type: 'button', class: 'btn small ghost refresh', onclick: () => void w.refresh() }, icon('refresh'), h('span', {}, 'Refresh'));
  let showAll = false;
  let serverCard: HTMLElement | undefined;

  const render = (s: Snapshot) => {
    clear(balanceBox);
    const loaded = s.updatedAt !== undefined;
    const failedN = Object.values(s.verification).filter((v) => v.state === 'failed').length;
    if (noServer) {
      append(
        balanceBox,
        h('h2', { id: 'bal-h', class: 'label' }, watchOnly ? 'Balance (watch-only)' : w.hardware ? 'Balance (Ledger)' : 'Balance'),
        h('p', { class: 'big unknown' }, '—'),
      );
      // 0.7.0: the server step of the first run lives here now. The community-server card (the
      // same probe and "Use this server" as on "Connect your server") with "Use your own server".
      if (!serverCard) {
        const servers = communityServers(w.settings.network, ctx.env.communityServers);
        const own = h('p', { class: 'cs-own' }, h('button', { type: 'button', class: 'linkish', id: 'own-server', onclick: () => ctx.go('endpoint', { from: 'home' }) }, 'Use your own server'));
        const lead = h('p', { class: 'small muted' }, 'Connect a server to see your balance and send. You can already receive: your address is made on this device.');
        const use = async (url: string, report: (m: string) => void) => {
          await connectServers(ctx, [url], 1, (m) => report(m));
        };
        // 0.10.0: on mainnet the free public service comes first (its "Use this" is the main action).
        serverCard = publicServiceFor(w.settings.network)
          ? h('div', { class: 'free-first' }, publicServiceCard(ctx, use, true, lead), servers.length ? communityCard(ctx, servers, use) : null, own)
          : servers.length
            ? communityCard(ctx, servers, use, 'Connect a server', lead, noPublicServiceLine(), own)
            : h('div', {}, stateCard('info', 'Connect a server to see your balance', 'No server is connected yet. You can already receive: your address is made on this device.', button('Connect a server', () => ctx.go('endpoint', { from: 'home' }), 'btn small primary')), noPublicServiceLine());
        serverCard.classList.add('no-server');
      }
      clear(problemBox);
      problemBox.append(serverCard);
      statusLine.textContent = '';
      clear(pendingBox);
      // The server card above says what is missing; no second empty box.
      clear(activityBox);
      return;
    }
    append(
      balanceBox,
      h('h2', { id: 'bal-h', class: 'label' }, watchOnly ? 'Balance (watch-only)' : w.hardware ? 'Balance (Ledger)' : 'Balance'),
      loaded ? bigAmount(s.balance.confirmed) : h('p', { class: 'big unknown' }, s.status === 'loading' ? 'Loading…' : '—'),
      s.balance.unconfirmed > 0n ? h('p', { class: 'sub' }, `${doge(s.balance.unconfirmed, true)} pending`) : null,
      s.balance.reserved > 0n ? h('p', { class: 'sub' }, `${doge(s.balance.reserved)} reserved for a payment in progress`) : null,
      s.balance.held && s.balance.held > 0n ? h('p', { class: 'sub held' }, `${doge(s.balance.held)} not counted: failed confirmation check${failedN > 1 ? 's' : ''}, cannot be spent`) : null,
    );
    clear(problemBox);
    const pc = problemCard(ctx, s);
    if (pc) problemBox.append(pc);
    const failedIds = Object.entries(s.verification).filter(([, v]) => v.state === 'failed').map(([k]) => k);
    if (failedIds.length) {
      const card = stateCard(
        'bad',
        `${failedIds.length} payment${failedIds.length === 1 ? '' : 's'} failed the confirmation check`,
        'The proof your server sent does not hold up, so these coins are left out of your balance.',
        button(failedIds.length === 1 ? 'Show payment' : 'Show first payment', () => ctx.go('tx', { txid: failedIds[0]! }), 'btn small'),
      );
      card.classList.add('verify-failed');
      problemBox.append(card);
    }
    statusLine.textContent =
      s.status === 'loading'
        ? 'Checking with your server...'
        : s.status === 'error'
          ? s.problem ? 'Sending is blocked: see above.' : ctx.app.doc.defaultView?.navigator.onLine === false ? (s.updatedAt ? `Offline. Balance from ${timeText(s.updatedAt)}.` : 'Offline.') : `${s.error ?? 'Could not refresh.'}`
          : s.updatedAt
            ? `Updated ${timeText(s.updatedAt)} · block ${s.tip}${s.error ? `. ${s.error}` : ''}`
            : 'Not loaded yet.';
    statusLine.className = `refresh-status ${s.status}`;
    (refreshBtn as HTMLButtonElement).disabled = s.status === 'loading';
    clear(pendingBox);
    // A sent payment the server already lists appears in the activity list; show the rest here.
    const pending = s.outbox.filter((e) => !(e.state === 'sent' && s.history.some((x) => x.txid === e.txid)));
    if (pending.length) append(pendingBox, h('h2', { class: 'sec-t' }, 'In progress'), h('ul', { class: 'pending-list' }, ...pending.map((e) => outboxItem(ctx, e))));
    clear(activityBox);
    append(activityBox, h('div', { class: 'act-head' }, h('h2', { id: 'act-h', class: 'sec-t' }, 'Activity'), s.history.some((x) => x.confirmed) ? explainLink(ctx) : null));
    if (s.history.length === 0) {
      if (!loaded && s.status === 'loading') append(activityBox, stateBox('loading', 'Loading your activity...'));
      else if (!loaded && s.status === 'error') append(activityBox, stateBox('offline', 'Activity appears once your server answers.', h('p', { class: 'small' }, 'You can still receive: your address works offline.')));
      else if (!loaded) append(activityBox, stateBox('empty', 'Activity appears after the first refresh.'));
      else append(activityBox, stateBox('empty', 'No activity yet.', h('p', { class: 'small' }, 'Tap Receive to get your address and a QR code.')));
    } else {
      const list = showAll ? s.history : s.history.slice(0, 8);
      append(activityBox, h('ul', { class: 'tx-list' }, ...list.map((e) => activityItem(ctx, e, s.tracking[e.txid]))));
      if (s.history.length > 8) {
        append(activityBox, button(showAll ? 'Show fewer' : `Show all ${s.history.length}`, () => {
          showAll = !showAll;
          render(w.snapshot);
        }, 'btn small ghost wide'));
      }
    }
  };

  append(
    ctx.main,
    h('h1', { class: 'sr-only' }, watchOnly ? 'Watch-only wallet' : w.hardware ? 'Your Ledger account' : 'Your wallet'),
    backupCard(ctx),
    h(
      'section',
      { class: 'balance card', 'aria-labelledby': 'bal-h' },
      balanceBox,
      h(
        'nav',
        { class: 'big-actions', 'aria-label': 'Main actions' },
        h('button', { type: 'button', class: 'tile receive', onclick: () => ctx.go('receive') }, icon('in'), h('span', {}, 'Receive')),
        // One primary action: Send (yellow); Receive is the secondary tile. Without a server, neither is primary.
        h('button', { type: 'button', class: `tile send${noServer ? '' : ' primary'}`, onclick: () => ctx.go('send') }, icon('out'), h('span', {}, watchOnly ? 'Prepare payment' : 'Send')),
      ),
    ),
    watchOnly ? h('p', { class: 'help-line' }, 'This device has no keys. It shows your balance and prepares unsigned payment files.') : null,
    w.hardware ? h('p', { class: 'help-line' }, 'The keys of this account are on your Ledger. Payments are signed there.') : null,
    problemBox,
    noServer ? null : h('div', { class: 'refresh-row' }, statusLine, refreshBtn),
    pendingBox,
    activityBox,
    h('div', { id: 'install-slot' }),
  );
  render(w.snapshot);
  let lastStatus = w.snapshot.status;
  const unsub = w.subscribe((s) => {
    render(s);
    if (s.status !== lastStatus && (s.status === 'ready' || s.status === 'error')) {
      ctx.announce(s.status === 'ready' ? `Balance updated: ${doge(s.balance.confirmed)}.` : s.problem?.kind === 'disagree' ? 'Your servers disagree. Sending is blocked.' : `Refresh failed. ${s.error ?? ''}`);
    }
    lastStatus = s.status;
  });
  ctx.onLeave(unsub);
  const snap0 = w.snapshot;
  if (noServer) return;
  if (snap0.status !== 'loading' && (!snap0.updatedAt || Date.now() - snap0.updatedAt > 5_000)) void w.refresh();
  const timer = setInterval(() => {
    if (ctx.app.doc.visibilityState === 'visible' && w.unlocked) void w.refresh();
  }, 60_000);
  ctx.onLeave(() => clearInterval(timer));
}

export function txView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const txid = typeof ctx.params.txid === 'string' ? ctx.params.txid : '';
  const box = h('div', {});
  const back = { label: 'Home', onClick: () => ctx.go('home') };
  const render = (s: Snapshot) => {
    clear(box);
    const e = s.history.find((x) => x.txid === txid);
    const o = s.outbox.find((x) => x.txid === txid);
    const t = s.tracking[txid];
    if (!e && !o) {
      append(box, stateBox(s.status === 'loading' ? 'loading' : 'empty', s.status === 'loading' ? 'Loading...' : 'This transaction is not in your history yet.', h('p', { class: 'mono small' }, txid)));
      return;
    }
    const copyBtn = h('button', { type: 'button', class: 'btn small', onclick: async () => toast((await copyText(txid)) ? 'Transaction id copied.' : 'Copy failed: select it and copy.', 'ok') }, icon('copy'), ' Copy id');
    if (e) {
      const st = txState(e, t);
      append(
        box,
        h(
          'div',
          { class: 'card tx-hero' },
          h('span', { class: `tx-ic ${e.kind} big` }, icon(e.kind === 'receive' ? 'in' : e.kind === 'send' ? 'out' : 'self')),
          h('p', { class: 'hero-label' }, txLabel(e)),
          h('p', { class: `big ${e.kind}` }, txAmount(e)),
          h('p', { class: 'hero-chips' }, chip(st.text, st.kind), e.confirmed ? verifyChip(s.verification[txid], w.settings.network, s.verifyActive) : null),
        ),
        h(
          'div',
          { class: 'card flush' },
          rows([
            ['Status', st.text],
            e.kind === 'send' && e.paid && e.paid.length > 1 ? ['Paid', h('div', {}, `${e.paid.length} people in one transaction`, paidList(e.paid)), 'wide'] : e.kind === 'send' && e.counterparties.length ? ['To', h('span', { class: 'mono' }, e.counterparties.join(', ')), 'wide'] : null,
            e.kind !== 'receive' && e.fee !== undefined ? ['Network fee', doge(e.fee)] : null,
            e.kind === 'receive' ? ['Received', doge(e.received)] : null,
            ['Confirmations', e.confirmed ? `${Math.max(e.confirmations, t?.confirmations ?? 0)}` : '0 (in the mempool)'],
            e.height !== undefined ? ['Block', String(e.height)] : null,
            e.time ? ['Time', new Date(e.time * 1000).toLocaleString()] : null,
            t?.lastChecked ? ['Last checked', `${timeText(t.lastChecked)}`] : null,
            t?.reorgReason ? ['Reorganization', t.reorgReason === 'unconfirmed' ? 'It left its block and is pending again.' : t.reorgReason === 'block-changed' ? 'It moved to a different block.' : 'Your server stopped listing it.', 'wide'] : null,
          ]),
        ),
      );
      if (e.flag === 'dropped') append(box, note('warn', 'Your server no longer lists this transaction. It may have been replaced, expired from the mempool, or removed by a reorganization. If you sent it, check the payment before trying again.'));
    } else if (o) {
      append(box, h('div', { class: 'card flush' }, rows([['Status', OUTBOX_STATE[o.state]], o.payees ? ['Paid', `${o.payees} people (Pay many)`] : ['To', h('span', { class: 'mono' }, o.recipient), 'wide'], ['Amount', doge(BigInt(o.amount))], ['Network fee', doge(BigInt(o.fee))]])));
    }
    append(box, h('div', { class: 'card' }, h('p', { class: 'label' }, 'Transaction id'), h('p', { class: 'mono txid' }, txid), h('div', { class: 'actions' }, copyBtn)));
    if (e) append(box, verifySection(ctx, e, s.verification[txid]));
    else append(box, h('p', { class: 'help-line' }, 'Status comes from your server until the payment is confirmed and checked on this device.'));
  };
  append(ctx.main, screenHeader('Transaction', undefined, back), box);
  render(w.snapshot);
  ctx.onLeave(w.subscribe(render));
}
