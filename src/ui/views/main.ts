/** Unlock, home (balance, actions, recent activity) and the transaction detail view. */

import { formatDoge } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import type { HistoryEntry } from '../../lib/history.js';
import type { OutboxEntry } from '../../lib/outbox.js';
import { TRACK_CONFIRMATIONS, type Snapshot, type TrackState } from '../../lib/wallet.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, note, rows, saveFile, stateBox, stateCard, toast, usernameField } from '../dom.js';
import { activityCsv, activityFileName, filterActivity, groupByDay, type ActivityFilter } from '../../lib/activity.js';
import { fiatText } from '../../lib/display.js';
import { PUBLIC_SERVICE_URL } from '../../lib/public-service.js';
import { LockedOutError } from '../../lib/wallet.js';
import { VaultError } from '../../lib/vault.js';
import { waitAfter, waitText, type LimiterStatus } from '../../lib/limiter.js';
import { pinPad } from '../keypad.js';
import { requestBanner } from './signin.js';
import { communityCard, noPublicServiceLine, publicServiceCard, connectServers } from './onboarding.js';
import { publicServiceFor } from '../../lib/public-service.js';
import { communityServers } from '../../lib/community.js';
import { backupUrgent } from '../../lib/durability.js';
import { paymentTimeline, receiptText, type TimelineStep } from '../../lib/receipt.js';
import { groupAddress } from '../../lib/pay-request.js';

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
  // 0.12.0: the count is shown from the first miss, so a wait never comes as a surprise.
  if (st.freeLeft > 3) return `Wrong PIN. ${st.freeLeft} tries left.`;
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

function activityItem(ctx: ViewCtx, e: HistoryEntry, t: TrackState | undefined, grouped = false): HTMLElement {
  const st = txState(e, t);
  const s = ctx.wallet.snapshot;
  const net = ctx.wallet.settings.network;
  const vst = s.verification[e.txid];
  const vb = e.confirmed ? verifyBadge(vst, net, s.verifyActive) : undefined;
  // 0.11.0: under a day heading the row shows the time of day; elsewhere the date.
  const when = e.time ? (grouped ? timeText(e.time * 1000) : new Date(e.time * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })) : grouped ? 'Not in a block yet' : 'Today';
  const statusBad = st.kind === 'bad';
  return h(
    'li',
    {},
    h(
      'button',
      { type: 'button', class: `tx-row ${e.kind}${vb?.kind === 'bad' ? ' vfailed' : ''}`, onclick: () => ctx.go('tx', { txid: e.txid }), 'aria-label': `${txLabel(e)} ${ctx.app.hideBalance ? 'amount hidden' : txAmount(e)}, ${st.text}${vb ? `, ${vb.long}` : ''}. Details.` },
      h('span', { class: `tx-ic ${e.kind}` }, icon(e.kind === 'receive' ? 'in' : e.kind === 'send' ? 'out' : 'self')),
      h('span', { class: 'tx-mid' }, h('span', { class: 'tx-kind' }, txLabel(e)), h('span', { class: 'tx-sub' }, e.time || !grouped ? `${when} · ${rowState(e, st)}` : rowState(e, st))),
      h('span', { class: 'tx-end' }, h('span', { class: `tx-amt ${e.kind}` }, ctx.app.hideBalance ? '••• DOGE' : txAmount(e)), vb && !statusBad ? verifyChip(vst, net, s.verifyActive) : chip(st.kind === 'ok' ? 'Confirmed' : statusBad ? 'Check' : 'Pending', st.kind)),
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
  // 0.12.0: on mainnet, while the browser has not promised to keep this data (or in an iPhone/iPad
  // browser tab), the card cannot be missed: this device holds the only copy.
  const urgent = backupUrgent(ctx.app.device(), { mainnet: main, backupPending: true });
  return h(
    'section',
    { class: `card backup-card${urgent ? ' urgent' : ''}`, 'aria-labelledby': 'bk-h', ...(urgent ? { role: 'alert' } : {}) },
    h('span', { class: 'bk-ic', 'aria-hidden': 'true' }, icon(urgent ? 'warn' : 'shield')),
    h(
      'div',
      { class: 'bk-main' },
      h('h2', { id: 'bk-h' }, urgent ? 'Back up now: this device has the only copy' : 'Back up your wallet'),
      h('p', { class: 'small' }, urgent
        ? 'This browser may clear its data, and then the wallet is gone. Write down your recovery phrase before you receive DOGE. It takes about 3 minutes.'
        : main ? 'Write down your recovery phrase before you receive DOGE. Your address appears once the backup is done.' : 'Write down your recovery phrase. Without it, a lost or reset device means lost coins.'),
      h('div', { class: 'actions' }, button('Back up now', () => ctx.go('backup'), urgent ? 'btn small primary' : 'btn small'), urgent ? h('button', { type: 'button', class: 'linkish small', onclick: () => ctx.go('storage') }, 'Why?') : null),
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
  // 0.12.0: while the urgent backup card shows, it is the one main action (Send is not yellow).
  const bkUrgent = w.canSign && w.backupPending && backupUrgent(ctx.app.device(), { mainnet: w.settings.network === 'mainnet', backupPending: true });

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
    const hidden = ctx.app.hideBalance;
    const quote = ctx.app.fiatQuote();
    // 0.12.0: right after an unlock, the last balance this page saw (memory only), marked "as of".
    const cached = !loaded && s.asOf !== undefined;
    const shown = loaded || cached;
    const fiat = shown && !hidden ? fiatText(s.balance.confirmed, quote) : undefined;
    append(
      balanceBox,
      h('div', { class: 'bal-head' }, h('h2', { id: 'bal-h', class: 'label' }, watchOnly ? 'Balance (watch-only)' : w.hardware ? 'Balance (Ledger)' : 'Balance'), hideToggle()),
      shown ? (hidden ? h('p', { class: 'big hidden-amt', 'aria-label': 'Balance hidden' }, h('span', { class: 'num' }, '••••••'), h('span', { class: 'unit' }, ' DOGE')) : bigAmount(s.balance.confirmed, cached ? 'as-of' : '')) : h('p', { class: 'big unknown' }, s.status === 'loading' ? 'Loading…' : '—'),
      cached ? h('p', { class: 'sub as-of-line', id: 'bal-asof' }, s.status === 'loading' ? `As of ${timeText(s.asOf!)} · updating…` : `As of ${timeText(s.asOf!)}`) : null,
      fiat ? h('p', { class: 'sub fiat', id: 'bal-fiat', title: `Rate from ${quote!.source}, ${timeText(quote!.fetchedAt)}` }, `about ${fiat}`) : null,
      s.balance.unconfirmed > 0n && !hidden && shown ? h('p', { class: 'sub' }, `${doge(s.balance.unconfirmed, true)} pending`) : null,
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
          ? s.problem ? 'Sending is blocked: see above.' : ctx.app.doc.defaultView?.navigator.onLine === false ? (s.updatedAt ?? s.asOf ? `Offline. Balance from ${timeText((s.updatedAt ?? s.asOf)!)}.` : 'Offline.') : `${s.error ?? 'Could not refresh.'}`
          : s.updatedAt
            ? `Updated ${timeText(s.updatedAt)} · block ${s.tip}${s.error ? `. ${s.error}` : ''}`
            : 'Not loaded yet.';
    // 0.11.0: the free service's pause is a calm state, not an error: nothing is wrong with the wallet.
    const paused = s.status === 'error' && !s.problem && /^Paused/.test(s.error ?? '');
    if (paused) statusLine.textContent = `${s.error} Your coins are safe and receiving still works.`;
    statusLine.className = `refresh-status ${paused ? 'paused' : s.status}`;
    (refreshBtn as HTMLButtonElement).disabled = s.status === 'loading';
    clear(pendingBox);
    // A sent payment the server already lists appears in the activity list; show the rest here.
    const pending = s.outbox.filter((e) => !(e.state === 'sent' && s.history.some((x) => x.txid === e.txid)));
    if (pending.length) append(pendingBox, h('h2', { class: 'sec-t' }, 'In progress'), h('ul', { class: 'pending-list' }, ...pending.map((e) => outboxItem(ctx, e))));
    const hadFocus = tools.contains(ctx.app.doc.activeElement);
    clear(activityBox);
    append(activityBox, h('div', { class: 'act-head' }, h('h2', { id: 'act-h', class: 'sec-t' }, 'Activity'), s.history.some((x) => x.confirmed) ? explainLink(ctx) : null));
    // 0.11.0: "Reported" explained once, in one line, where it appears (free service: no block headers).
    if (w.freeService && s.history.some((x) => x.confirmed)) append(activityBox, h('p', { class: 'help-line act-note' }, '"Reported" means the free service says so. This device cannot check it with that service.'));
    if (s.history.length >= 4) {
      activityBox.append(tools);
      if (hadFocus) search.focus();
    }
    if (s.history.length === 0) {
      if (!shown && s.status === 'loading') append(activityBox, stateBox('loading', 'Loading your activity...'));
      else if (!shown && s.status === 'error') append(activityBox, stateBox('offline', 'Activity appears once your server answers.', h('p', { class: 'small' }, 'You can still receive: your address works offline.')));
      else if (!shown) append(activityBox, stateBox('empty', 'Activity appears after the first refresh.'));
      else append(activityBox, stateBox('empty', 'No activity yet.', h('p', { class: 'small' }, 'Tap Receive to get your address and a QR code.')));
    } else {
      activityBox.append(listBox);
      drawList(s);
    }
  };

  // 0.11.0: activity grouped by day, with search, filters and a CSV download. The search field lives
  // outside the redraw so typing is never interrupted by a refresh.
  let filter: ActivityFilter = 'all';
  const listBox = h('div', { class: 'act-list' });
  const search = h('input', { type: 'search', class: 'act-search', placeholder: 'Search amount, address or id', 'aria-label': 'Search activity', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLInputElement;
  const filterBtns = (['all', 'in', 'out'] as const).map((f) =>
    h('button', { type: 'button', class: 'seg', 'data-filter': f, 'aria-pressed': String(f === filter), onclick: () => {
      filter = f;
      for (const b of filterBtns) b.setAttribute('aria-pressed', String(b.dataset.filter === f));
      drawList(w.snapshot);
    } }, f === 'all' ? 'All' : f === 'in' ? 'Received' : 'Sent'),
  );
  const tools = h('div', { class: 'act-tools' }, h('label', { class: 'search-wrap' }, icon('search'), search), h('div', { class: 'segs', role: 'group', 'aria-label': 'Show' }, ...filterBtns));
  search.addEventListener('input', () => drawList(w.snapshot));
  const drawList = (s: Snapshot) => {
    clear(listBox);
    const all = filterActivity(s.history, filter, search.value);
    const searching = filter !== 'all' || search.value.trim() !== '';
    if (all.length === 0) {
      append(listBox, stateBox('empty', 'Nothing matches.', h('p', { class: 'small' }, 'Try another amount, address or filter.')));
      return;
    }
    const list = showAll || searching ? all : all.slice(0, 8);
    for (const g of groupByDay(list)) {
      append(listBox, h('h3', { class: 'day-t' }, g.label), h('ul', { class: 'tx-list' }, ...g.entries.map((e) => activityItem(ctx, e, s.tracking[e.txid], true))));
    }
    if (!searching && all.length > 8) {
      append(listBox, button(showAll ? 'Show fewer' : `Show all ${all.length}`, () => {
        showAll = !showAll;
        drawList(w.snapshot);
      }, 'btn small ghost wide'));
    }
    append(
      listBox,
      h('p', { class: 'center act-export' }, h('button', { type: 'button', class: 'linkish small', id: 'act-csv', onclick: () => {
        const name = activityFileName(w.settings.network);
        toast(saveFile(name, activityCsv(w.snapshot.history, w.settings.network), 'text/csv') ? `Saved ${name}.` : 'The file could not be saved.');
      } }, icon('download'), ' Download activity (CSV)')),
    );
  };

  // 0.11.0: "Hide balance" (for using the wallet in public), remembered on this device.
  function hideToggle(): HTMLElement {
    const on = ctx.app.hideBalance;
    return h('button', { type: 'button', class: 'icon-btn ghost hide-bal', id: 'hide-balance', 'aria-pressed': String(on), 'aria-label': on ? 'Show balance' : 'Hide balance', title: on ? 'Show balance' : 'Hide balance', onclick: async () => {
      await ctx.app.setHideBalance(!ctx.app.hideBalance);
      render(w.snapshot);
      (ctx.main.querySelector('#hide-balance') as HTMLElement | null)?.focus();
    } }, icon(on ? 'eyeoff' : 'eye'));
  }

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
        h('button', { type: 'button', class: `tile send${noServer || bkUrgent ? '' : ' primary'}`, onclick: () => ctx.go('send') }, icon('out'), h('span', {}, watchOnly ? 'Prepare payment' : 'Send')),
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
  // 0.11.0: after "Real Dogecoin" on the first-run question, the free public service is connected once,
  // by the same path as its "Use this" button (network check, then latest block, then saved).
  if (noServer && ctx.app.autoFree && publicServiceFor(w.settings.network)) {
    ctx.app.autoFree = false;
    const line = h('p', { class: 'auto-free', role: 'status' }, 'Connecting to the free public service...');
    problemBox.prepend(line);
    void connectServers(ctx, [PUBLIC_SERVICE_URL], 1, (m, bad) => {
      line.textContent = bad ? `The free public service did not connect: ${m} Tap "Use this" to try again, or choose another server.` : m;
    });
  }
  if (noServer) return;
  if (ctx.app.fiat) {
    void ctx.app.refreshRate().then((ok) => {
      if (ok && ctx.main.dataset.screen === 'home') render(w.snapshot);
    });
  }
  if (snap0.status !== 'loading' && (!snap0.updatedAt || Date.now() - snap0.updatedAt > 5_000)) void w.refresh();
  // 0.12.0: automatic refresh every minute while visible; after failures it waits longer (2, 4, 8, at
  // most 15 minutes) so a flaky connection or a busy service is not hammered. Coming back online or
  // to the app refreshes at once (if the last refresh is older than 30 s). One timer, cleared on leave.
  const view = ctx.app.doc.defaultView;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (ctx.app.doc.visibilityState === 'visible' && w.unlocked && w.snapshot.status !== 'loading') void w.refresh().catch(() => undefined);
      schedule();
    }, autoRefreshDelay(w.snapshot, failures, w.publicBudget()?.nextAt));
  };
  let failures = 0;
  let last = w.snapshot.status;
  const unsubTimer = w.subscribe((s) => {
    if (s.status === last) return;
    last = s.status;
    if (s.status === 'ready') failures = 0;
    else if (s.status === 'error') failures++;
    if (s.status === 'ready' || s.status === 'error') schedule();
  });
  const soon = () => {
    const s = w.snapshot;
    if (ctx.app.doc.visibilityState !== 'visible' || !w.unlocked || s.status === 'loading') return;
    if (!s.updatedAt || Date.now() - s.updatedAt > 30_000) void w.refresh().catch(() => undefined);
  };
  view?.addEventListener('online', soon);
  ctx.app.doc.addEventListener('visibilitychange', soon);
  schedule();
  const stopPull = pullToRefresh(ctx, () => {
    if (w.snapshot.status !== 'loading') void w.refresh().catch(() => undefined);
  });
  ctx.onLeave(() => {
    if (timer) clearTimeout(timer);
    unsubTimer();
    stopPull();
    view?.removeEventListener('online', soon);
    ctx.app.doc.removeEventListener('visibilitychange', soon);
  });
}

/**
 * 0.12.0: how long Home waits before its next automatic refresh: 1 minute normally; after failures
 * 2, 4, 8 and at most 15 minutes; while the free service is paused, until it resumes (at least 1 minute).
 */
export function autoRefreshDelay(_s: Pick<Snapshot, 'status' | 'error'>, failures: number, retryAt?: number, now = Date.now()): number {
  if (retryAt && retryAt > now) return Math.max(60_000, retryAt - now + 1_000);
  if (failures <= 0) return 60_000;
  return Math.min(15 * 60_000, 60_000 * 2 ** Math.min(failures, 4));
}

/**
 * 0.12.0: pull down at the top of Home to refresh (touch only). A small "Release to refresh" pill
 * follows the finger; it never moves the page itself, so scrolling stays native. Returns a stop function.
 */
export function pullToRefresh(ctx: ViewCtx, onPull: () => void): () => void {
  const doc = ctx.app.doc;
  const win = doc.defaultView;
  if (!win) return () => undefined;
  const pill = h('div', { class: 'ptr', 'aria-hidden': 'true' }, icon('refresh'), h('span', {}));
  const label = pill.querySelector('span') as HTMLElement;
  ctx.main.prepend(pill);
  let startY: number | undefined;
  let dist = 0;
  const THRESHOLD = 70;
  const onStart = (e: TouchEvent) => {
    startY = win.scrollY <= 0 && e.touches.length === 1 && !doc.body.classList.contains('qr-open') ? e.touches[0]!.clientY : undefined;
    dist = 0;
  };
  const onMove = (e: TouchEvent) => {
    if (startY === undefined) return;
    dist = e.touches[0]!.clientY - startY;
    if (dist <= 0 || win.scrollY > 0) {
      pill.classList.remove('show', 'ready');
      return;
    }
    pill.classList.add('show');
    pill.style.transform = `translate(-50%, ${Math.min(dist, 110) * 0.5}px)`;
    pill.classList.toggle('ready', dist >= THRESHOLD);
    label.textContent = dist >= THRESHOLD ? 'Release to refresh' : 'Pull to refresh';
  };
  const onEnd = () => {
    if (startY !== undefined && dist >= THRESHOLD) {
      onPull();
      ctx.announce('Refreshing.');
    }
    startY = undefined;
    dist = 0;
    pill.classList.remove('show', 'ready');
    pill.style.transform = '';
    label.textContent = '';
  };
  doc.addEventListener('touchstart', onStart, { passive: true });
  doc.addEventListener('touchmove', onMove, { passive: true });
  doc.addEventListener('touchend', onEnd, { passive: true });
  doc.addEventListener('touchcancel', onEnd, { passive: true });
  return () => {
    doc.removeEventListener('touchstart', onStart);
    doc.removeEventListener('touchmove', onMove);
    doc.removeEventListener('touchend', onEnd);
    doc.removeEventListener('touchcancel', onEnd);
  };
}

/** 0.12.0: the steps of a sent payment, as a short vertical list (words and a mark, never colour alone). */
export function timelineEl(stepsIn: readonly TimelineStep[]): HTMLElement {
  return h(
    'ol',
    { class: 'timeline', 'aria-label': 'Payment progress' },
    ...stepsIn.map((st) =>
      h('li', { class: `tl-${st.state}`, 'data-step': st.id, ...(st.state === 'now' ? { 'aria-current': 'step' } : {}) },
        h('span', { class: 'tl-mark', 'aria-hidden': 'true' }, st.state === 'done' ? icon('check') : st.state === 'bad' ? icon('warn') : null),
        h('span', { class: 'tl-t' }, h('span', {}, st.label), st.detail ? h('span', { class: 'small muted' }, ` · ${st.detail}`) : null, h('span', { class: 'sr-only' }, st.state === 'done' ? ' (done)' : st.state === 'now' ? ' (now)' : st.state === 'bad' ? ' (problem)' : ' (next)')),
      ),
    ),
  );
}

/** 0.12.0: the timeline of a payment this wallet sent, from what the wallet knows right now. */
export function sentTimeline(s: Snapshot, txid: string): HTMLElement {
  const e = s.history.find((x) => x.txid === txid);
  const o = s.outbox.find((x) => x.txid === txid);
  const t = s.tracking[txid];
  // Two sources: the txid tracker and the last refresh's history. Whichever checked last wins, so a
  // reorganization shows as soon as either notices it, and a stale one never hides it.
  const histNewer = e !== undefined && s.updatedAt !== undefined && (!t?.lastChecked || s.updatedAt >= t.lastChecked);
  const conf = histNewer ? (e!.confirmed ? e!.confirmations : 0) : t?.phase === 'confirmed' ? t.confirmations : t ? 0 : e?.confirmed ? e.confirmations : 0;
  const reorged = histNewer ? e!.flag === 'reorged' && !e!.confirmed : t?.phase === 'reorged' || (t?.phase === 'pending' && e?.confirmed === true);
  const trouble = e?.flag === 'dropped' ? 'dropped' : reorged ? 'reorged' : undefined;
  const el = timelineEl(paymentTimeline({
    accepted: !!e || o?.state === 'sent' || (t !== undefined && t.phase !== 'waiting'),
    confirmations: conf,
    settleAt: TRACK_CONFIRMATIONS,
    ...(trouble ? { trouble } : {}),
    ...(o && o.state !== 'sent' ? { outbox: o.state } : {}),
  }));
  el.dataset.phase = `${t?.phase ?? 'none'}/${e?.flag ?? ''}/${e?.confirmed ? e.confirmations : 0}`;
  return el;
}

/**
 * 0.12.0: share or print a receipt of one transaction (public chain data only, lib/receipt.ts). The
 * share sheet where the browser has one, else copy; Print shows a print-only receipt.
 */
function receiptActions(ctx: ViewCtx, e: HistoryEntry): HTMLElement {
  const text = () => {
    const q = ctx.app.fiatQuote();
    const amt = e.kind === 'receive' ? e.received : e.toOthers;
    const f = q && amt > 0n ? fiatText(amt, q) : undefined;
    return receiptText(e, ctx.wallet.settings.network, f ? { extra: `Value then: about ${f}` } : {});
  };
  const sheet = h('section', { class: 'print-receipt', 'aria-hidden': 'true' });
  const share = ctx.env.share;
  return h(
    'div',
    { class: 'actions receipt-actions' },
    h('button', { type: 'button', class: 'btn small', id: 'receipt-share', onclick: async () => {
      const t = text();
      if (share) {
        try {
          await share({ title: 'Payment receipt', text: t });
          return;
        } catch {
          /* closed, or not allowed: fall back to copying */
        }
      }
      toast((await copyText(t)) ? 'Receipt copied.' : 'Copy failed.', 'ok');
    } }, icon('share'), share ? ' Share receipt' : ' Copy receipt'),
    h('button', { type: 'button', class: 'btn small', id: 'receipt-print', onclick: () => {
      sheet.replaceChildren(h('pre', {}, text()));
      ctx.app.doc.defaultView?.print();
    } }, icon('print'), ' Print'),
    sheet,
  );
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
            e.kind === 'send' && e.paid && e.paid.length > 1 ? ['Paid', h('div', {}, `${e.paid.length} people in one transaction`, paidList(e.paid)), 'wide'] : e.kind === 'send' && e.counterparties.length ? ['To', h('span', { class: 'mono to-addr' }, ...e.counterparties.map((a) => h('span', { class: 'addr-groups', 'aria-label': a }, ...groupAddress(a).map((g) => h('span', { class: 'g' }, g))))), 'wide'] : null,
            e.kind !== 'receive' && e.fee !== undefined ? ['Network fee', doge(e.fee)] : null,
            e.kind === 'receive' ? ['Received', doge(e.received)] : null,
            ['Confirmations', e.confirmed ? `${Math.max(e.confirmations, t?.confirmations ?? 0)}` : '0 (in the mempool)'],
            e.height !== undefined ? ['Block', String(e.height)] : null,
            e.time ? ['Time', new Date(e.time * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })] : null,
            t?.lastChecked ? ['Last checked', `${timeText(t.lastChecked)}`] : null,
            t?.reorgReason ? ['Reorganization', t.reorgReason === 'unconfirmed' ? 'It left its block and is pending again.' : t.reorgReason === 'block-changed' ? 'It moved to a different block.' : 'Your server stopped listing it.', 'wide'] : null,
          ]),
        ),
      );
      // 0.12.0: a payment this wallet sent shows where it is, step by step, until it is settled.
      if (e.kind !== 'receive') box.insertBefore(h('div', { class: 'card tl-card' }, h('p', { class: 'label' }, 'Progress'), sentTimeline(s, txid)), box.children[1] ?? null);
      append(box, receiptActions(ctx, e));
      if (e.flag === 'dropped') append(box, note('warn', 'Your server no longer lists this transaction. It may have been replaced, expired from the mempool, or removed by a reorganization. If you sent it, check the payment before trying again.'));
    } else if (o) {
      append(box, h('div', { class: 'card tl-card' }, h('p', { class: 'label' }, 'Progress'), sentTimeline(s, txid)));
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
