/** Unlock, home (balance, actions, recent activity) and the transaction detail view. */

import { formatDoge } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import type { HistoryEntry } from '../../lib/history.js';
import type { OutboxEntry } from '../../lib/outbox.js';
import { TRACK_CONFIRMATIONS, type Snapshot, type TrackState } from '../../lib/wallet.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, note, rows, saveFile, stateBox, stateCard, svg, toast, usernameField } from '../dom.js';
import { activityCsv, activityFileName, filterActivity, groupByDay, type ActivityFilter } from '../../lib/activity.js';
import { fiatText } from '../../lib/display.js';
import { LockedOutError } from '../../lib/wallet.js';
import { VaultError } from '../../lib/vault.js';
import { waitAfter, waitText, type LimiterStatus } from '../../lib/limiter.js';
import { pinPad } from '../keypad.js';
import { requestBanner } from './signin.js';
import { communityCard, noPublicServiceLine, practiceServerCard, publicServiceCard, connectServers } from './onboarding.js';
import { practiceFreeFor, publicServiceFor } from '../../lib/public-service.js';
import { communityServers } from '../../lib/community.js';
import { backupUrgent } from '../../lib/durability.js';
import { paymentTimeline, receiptText, type TimelineStep } from '../../lib/receipt.js';
import { groupAddress } from '../../lib/pay-request.js';

/** The app icon on the welcome and unlock screens (0.15.0: the orange Doge app icon, was the coin mark). */
export const heroMark = (): HTMLElement => h('div', { class: 'hero-mark', 'aria-hidden': 'true' }, h('img', { class: 'app-icon big', src: 'icons/icon-192.png', alt: '', width: 72, height: 72 }));

/** 0.15.0: the friendly picture of an empty state (the app icon's Doge, no new asset). */
export const emptyArt = (): HTMLElement => h('span', { class: 'empty-art', 'aria-hidden': 'true' }, h('img', { src: 'icons/icon-192.png', alt: '', width: 72, height: 72, loading: 'lazy' }));

/** 0.15.0: grey placeholder rows while the activity loads (the words stay for screen readers). */
export function skeletonRows(label: string, n = 3): HTMLElement {
  return h(
    'div',
    { class: 'skel-list', role: 'status' },
    h('span', { class: 'sr-only' }, label),
    ...Array.from({ length: n }, () => h('div', { class: 'skel-row', 'aria-hidden': 'true' }, h('span', { class: 'skel skel-ic' }), h('span', { class: 'skel-mid' }, h('span', { class: 'skel skel-a' }), h('span', { class: 'skel skel-b' })), h('span', { class: 'skel skel-amt' }))),
  );
}

/** 0.15.0: whether the person asked for less motion (false where the browser cannot say, e.g. in tests). */
export const reducedMotion = (win: Window | null | undefined): boolean => win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false;

/**
 * 0.15.0: the big number moves smoothly from the old balance to the new one (about half a second), with the
 * same number of decimals all the way so it does not jitter. Display only: the text ends exactly on the new
 * amount; screen readers get the announcement as before. Off under reduced motion and where there is no
 * animation frame (tests).
 */
export function rollAmount(num: HTMLElement, from: bigint, to: bigint, win: Window | null | undefined, ms = 520): void {
  if (from === to || !win?.requestAnimationFrame || reducedMotion(win)) return;
  const final = groupThousands(formatDoge(to, { minDecimals: 2 }));
  const decimals = (final.split('.')[1] ?? '').length;
  const step = 10n ** BigInt(Math.max(0, 8 - decimals));
  const fmt = (k: bigint) => {
    const r = (k / step) * step;
    const txt = groupThousands(formatDoge(r, { minDecimals: 2 }));
    const [w, f = ''] = txt.split('.');
    return decimals ? `${w}.${f.padEnd(decimals, '0').slice(0, decimals)}` : w!;
  };
  const t0 = win.performance?.now?.() ?? Date.now();
  num.textContent = fmt(from);
  const tick = (now: number) => {
    if (!num.isConnected) return;
    const p = Math.min(1, (now - t0) / ms);
    if (p >= 1) {
      num.textContent = final;
      return;
    }
    const e = 1 - (1 - p) ** 3;
    num.textContent = fmt(from + ((to - from) * BigInt(Math.round(e * 1000))) / 1000n);
    win.requestAnimationFrame(tick);
  };
  win.requestAnimationFrame(tick);
}

/** "1 minute", "5 minutes", "30 minutes", "2 hours". */
export const waitName = (ms: number): string => (ms >= 3_600_000 ? t('home.hour', { n: ms / 3_600_000 }) : t('home.minute', { n: ms / 60_000 }));

/**
 * The one wording for a wrong PIN, after the attempt limiter counted it (unlock, backup, payments,
 * changing the PIN): "Wrong PIN", near the limit how many tries are left before which wait, or the
 * wait itself.
 */
export function wrongPinText(st: LimiterStatus): string {
  if (st.waitMs > 0) return t('limiter.tooManyWrongPins', { waitText: waitText(st.waitMs) });
  // 0.12.0: the count is shown from the first miss, so a wait never comes as a surprise.
  if (st.freeLeft > 3) return t('home.wrongPinTriesLeft2', { freeLeft: st.freeLeft });
  return t('home.wrongPinTriesLeft', { n: st.freeLeft, waitName: waitName(waitAfter(st.failures + st.freeLeft)) });
}
import { explainLink, verifyBadge, verifyChip, verifySection } from './verify.js';
import { fmtDate, fmtDateTime, fmtTime, lazy, t } from '../../lib/i18n.js';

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
export const groupThousands = (tq: string): string => tq.replace(/^(-?)(\d+)/, (_m, sign: string, whole: string) => sign + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
export const timeText = (ms: number): string => fmtTime(ms);

/** Plain-language state of a history entry, using the txid tracker when there is one. */
export function txState(e: HistoryEntry, tq?: TrackState): { text: string; kind: 'ok' | 'wait' | 'bad'; short?: string } {
  if (e.flag === 'dropped') return { text: t('home.droppedYourServerNo'), kind: 'bad', short: t('home.dropped') };
  const reorged = e.flag === 'reorged' || tq?.phase === 'reorged';
  const conf = Math.max(e.confirmations, tq?.confirmations ?? 0);
  const confirmed = e.confirmed || (tq?.phase === 'confirmed' && conf > 0);
  if (reorged && !confirmed) return { text: t('home.reorganizedPendingAgain'), kind: 'bad', short: t('home.reorganized') };
  if (reorged) return { text: t('home.reorganizedNowConfirmations', { n: conf }), kind: 'wait', short: t('home.reorganized') };
  if (!confirmed) return { text: t('home.pending2'), kind: 'wait' };
  if (conf >= TRACK_CONFIRMATIONS) return { text: t('home.confirmed'), kind: 'ok' };
  return { text: t('home.ofConfirmations', { conf, total: TRACK_CONFIRMATIONS }), kind: 'ok', short: t('home.of', { conf, total: TRACK_CONFIRMATIONS }) };
}

/** The short state shown under a history row's title. */
function rowState(e: HistoryEntry, st: { text: string; kind: string; short?: string }): string {
  if (st.kind === 'bad') return st.short ?? st.text;
  return st.short !== undefined && (e.confirmed || st.kind === 'ok') ? st.short : st.text;
}

export function txLabel(e: HistoryEntry): string {
  // 0.9.0: a payout ("Pay many") is one entry.
  if (e.kind === 'send' && e.paid && e.paid.length > 1) return t('home.paidPeople', { count: e.paid.length });
  return e.kind === 'receive' ? t('home.received') : e.kind === 'send' ? t('home.sent') : t('home.movedToYourself');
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
        screenHeader(ledger ? t('ledger.ledgerAccount') : t('home.watchOnlyWallet')),
        reason ? h('p', { class: 'muted' }, reason) : null,
        h('p', { class: 'muted' }, ledger ? t('home.thisDeviceHoldsThe2') : t('home.thisDeviceHoldsThe')),
      ),
      h('div', { class: 'actions stack' }, button(t('home.open'), async () => {
        try {
          await ctx.wallet.openWatchOnly();
          ctx.app.unlocked();
        } catch (e) {
          toast(userMessage(e), 'warn');
        }
      }, 'btn primary big')),
      h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('wipe') }, ledger ? t('home.removeTheLedgerAccount') : t('home.removeTheWatchOnly'))),
    );
    return;
  }
  if (ctx.wallet.lockMethod === 'pin') return pinUnlockView(ctx, reason);
  const banner = requestBanner(ctx, 'unlock');
  if (banner) ctx.main.append(banner);
  const pass = field(t('home.password'), h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement);
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, t('home.unlock'));
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (!pass.control.value) {
          status.textContent = t('home.enterYourPassword');
          return;
        }
        submit.disabled = true;
        status.textContent = t('home.unlocking');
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
      screenHeader(t('home.unlockYourWallet')),
      h('p', { class: 'muted' }, reason ?? t('home.enterYourPassword')),
    ),
    form,
    h(
      'details',
      { class: 'help' },
      h('summary', {}, t('home.forgotYourPassword')),
      h('p', {}, t('home.thePasswordCannotBe')),
      button(t('home.removeAndRestore'), () => ctx.go('wipe'), 'btn small'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, t('home.aboutThisWallet'))),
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
        pad.say(t('home.youCanTryAgain'));
        return;
      }
      pad.disable(t('limiter.tooManyWrongPins', { waitText: waitText(left) }));
    };
    stopTimer();
    tick();
    timer = setInterval(tick, 1000);
  };
  const afterMiss = async () => {
    const st = await w.unlockLimit();
    if (!alive) return;
    if (st.waitMs > 0) {
      pad.fail(t('home.wrongPin'));
      showWait(st.waitMs);
      return;
    }
    pad.enable();
    pad.fail(wrongPinText(st));
  };
  const pad = pinPad({
    label: t('home.pinKeypad'),
    onComplete: async (pin) => {
      pad.disable(t('lock.checking'));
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
      ctx.app.haptic('ok');
      ctx.announce(t('home.pinCorrectOpeningThe'));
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
    h('div', { class: 'center-block' }, heroMark(), screenHeader(t('home.unlockYourWallet')), h('p', { class: 'muted' }, reason ?? t('home.enterYourPin'))),
    h('div', { class: 'card pin-card' }, pad.el),
    h(
      'details',
      { class: 'help' },
      h('summary', {}, t('home.forgotYourPin')),
      h('p', {}, t('home.thePinCannotBe')),
      button(t('home.removeAndRestore'), () => ctx.go('wipe'), 'btn small'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, t('home.aboutThisWallet'))),
  );
  void w.unlockLimit().then((st) => {
    if (alive && st.waitMs > 0) showWait(st.waitMs);
  });
}

function activityItem(ctx: ViewCtx, e: HistoryEntry, tq: TrackState | undefined, grouped = false): HTMLElement {
  const st = txState(e, tq);
  const s = ctx.wallet.snapshot;
  const net = ctx.wallet.settings.network;
  const vst = s.verification[e.txid];
  const vb = e.confirmed ? verifyBadge(vst, net, s.verifyActive) : undefined;
  // 0.11.0: under a day heading the row shows the time of day; elsewhere the date.
  const when = e.time ? (grouped ? timeText(e.time * 1000) : fmtDate(e.time * 1000)) : grouped ? t('home.notInABlock') : t('activity.today');
  const statusBad = st.kind === 'bad';
  // 0.15.0: the chip on the right already says "Pending"; the line under the title says something else then
  // (when, or "Not in a block yet") instead of the same word twice.
  const chipText = vb && !statusBad ? undefined : st.kind === 'ok' ? t('home.confirmed') : statusBad ? t('home.check') : t('home.pending2');
  const state = rowState(e, st);
  const sub = state === chipText ? (e.time || !grouped ? when : t('home.notInABlock')) : e.time || !grouped ? `${when} · ${state}` : state;
  return h(
    'li',
    {},
    h(
      'button',
      { type: 'button', class: `tx-row ${e.kind}${vb?.kind === 'bad' ? ' vfailed' : ''}`, onclick: () => ctx.go('tx', { txid: e.txid }), 'aria-label': t('home.details2', { txLabel: txLabel(e), v: ctx.app.hideBalance ? t('home.amountHidden') : txAmount(e), text: st.text, v2: vb ? `, ${vb.long}` : '' }) },
      h('span', { class: `tx-ic ${e.kind}` }, icon(e.kind === 'receive' ? 'in' : e.kind === 'send' ? 'out' : 'self')),
      h('span', { class: 'tx-mid' }, h('span', { class: 'tx-kind' }, txLabel(e)), h('span', { class: 'tx-sub' }, sub)),
      h('span', { class: 'tx-end' }, h('span', { class: `tx-amt ${e.kind}${st.kind === 'wait' && !e.confirmed ? ' unconf' : ''}` }, ctx.app.hideBalance ? '••• DOGE' : txAmount(e)), vb && !statusBad ? verifyChip(vst, net, s.verifyActive) : chip(st.kind === 'ok' ? t('home.confirmed') : statusBad ? t('home.check') : t('home.pending2'), st.kind)),
    ),
    e.kind === 'send' && e.paid && e.paid.length > 1 ? h('details', { class: 'tx-paid' }, h('summary', {}, t('home.showThePayments', { count: e.paid.length })), paidList(e.paid)) : null,
  );
}

/** Plain words for a payment in progress (outbox state). */
const OUTBOX_STATE: Record<OutboxEntry['state'], string> = lazy(() => ({ signed: t('home.signedNotSentYet'), unknown: t('receipt.notSureItReached'), sent: t('home.sentWaitingForYour'), rejected: t('receipt.refusedByTheNetwork') }));

function outboxItem(ctx: ViewCtx, e: OutboxEntry): HTMLElement {
  const state = OUTBOX_STATE[e.state];
  return h(
    'li',
    { class: `pending-item ${e.state}` },
    h('div', { class: 'pending-top' }, h('span', { class: 'tx-kind' }, state), h('span', { class: 'tx-amt send' }, doge(-BigInt(e.amount)))),
    e.payees ? h('p', { class: 'small muted' }, t('home.payManyPeople', { payees: e.payees })) : h('p', { class: 'mono small muted' }, t('home.to2', { recipient: e.recipient })),
    e.lastError ? h('p', { class: 'small' }, e.lastError) : null,
    h(
      'div',
      { class: 'actions' },
      e.state === 'unknown' || e.state === 'signed' ? button(t('home.tryAgainSameTransaction'), () => ctx.go('send', { resume: e.txid }), 'btn small') : null,
      e.state === 'rejected' || e.state === 'unknown'
        ? button(t('home.forgetIt'), async () => {
            await ctx.wallet.forgetOutbox(e.txid);
            toast(t('home.removedFromThePending'));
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
      t('home.yourServersDisagree'),
      h(
        'div',
        {},
        h('p', {}, t('home.sendingIsBlockedUntil')),
        h(
          'details',
          { class: 'mini' },
          h('summary', {}, t('home.details')),
          h('p', { class: 'small' }, s.problem.message),
          s.problem.groups.length ? h('ul', { class: 'plain small' }, ...s.problem.groups.map((g) => h('li', {}, h('strong', {}, `${g.backends.join(', ')}: `), g.summary))) : null,
        ),
      ),
      button(t('home.checkAgain'), () => void ctx.wallet.refresh(), 'btn small'),
      button(t('home.servers'), () => ctx.go('settings', { section: 'servers' }), 'btn small ghost'),
    );
    card.classList.add('problem');
    return card;
  }
  const card = stateCard('bad', t('app.aServerIsOn'), h('p', {}, t('home.nothingFromItIs', { message: s.problem.message })), button(t('home.changeServers'), () => ctx.go('endpoint'), 'btn small'));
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
      h('h2', { id: 'bk-h' }, urgent ? t('home.backUpNowThis') : t('home.backUpYourWallet')),
      h('p', { class: 'small' }, urgent
        ? t('home.thisBrowserMayClear')
        : main ? t('home.writeDownYourRecovery2') : t('home.writeDownYourRecovery')),
      h('div', { class: 'actions' }, button(t('home.backUpNow'), () => ctx.go('backup'), urgent ? 'btn small primary' : 'btn small'), urgent ? h('button', { type: 'button', class: 'linkish small', onclick: () => ctx.go('storage') }, t('home.why')) : null),
    ),
  );
}

/**
 * 0.16.0: a wallet left on the practice network by the old default (0.11-0.15 started there or asked first):
 * testnet, mainnet not enabled, a wallet with keys, and no server, no server answering, or nothing ever
 * received. Not when practice was chosen on purpose in 0.16+ or the card was dismissed. Never on mainnet.
 */
export function practiceStranded(ctx: ViewCtx, s: Snapshot): boolean {
  const w = ctx.wallet;
  const set = w.settings;
  if (set.network !== 'testnet' || set.mainnetEnabled || !w.hasVault || !w.canSign || ctx.app.practiceCardOff) return false;
  if (set.endpoints.testnet.length === 0) return true;
  if (s.status === 'error') return true;
  return s.updatedAt !== undefined && s.history.length === 0 && s.outbox.length === 0;
}

/** 0.16.0: "This wallet is on the practice network." with "Switch to mainnet" (typed MAINNET, then the backup). */
function practiceCard(ctx: ViewCtx, gone: () => void): HTMLElement {
  return h(
    'section',
    { class: 'card practice-card', id: 'practice-card', 'aria-labelledby': 'pr-h' },
    h('span', { class: 'bk-ic', 'aria-hidden': 'true' }, icon('flask')),
    h(
      'div',
      { class: 'bk-main' },
      h('h2', { id: 'pr-h' }, t('home.thisWalletIsOnPractice')),
      h('p', { class: 'small' }, t('start.freeTestCoinsWith')),
      h(
        'div',
        { class: 'actions' },
        h('button', { type: 'button', class: 'btn small primary', id: 'practice-switch', onclick: () => ctx.go('mainnet', { from: 'home' }) }, t('start.switchToMainnet')),
        h('button', { type: 'button', class: 'linkish small', id: 'practice-dismiss', onclick: async () => {
          await ctx.app.practiceCardDone();
          gone();
        } }, t('app.notNow')),
      ),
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
  const practiceBox = h('div', { class: 'practice-slot' });
  const problemBox = h('div', {});
  const pendingBox = h('section', { class: 'pending-box' });
  const activityBox = h('section', { class: 'activity', 'aria-labelledby': 'act-h' });
  const statusLine = h('p', { class: 'refresh-status' });
  const refreshBtn = h('button', { type: 'button', class: 'btn small ghost refresh', onclick: () => void w.refresh() }, icon('refresh'), h('span', {}, t('home.refresh')));
  let showAll = false;
  let lastShown: bigint | undefined;
  let serverCard: HTMLElement | undefined;
  // 0.12.0: while the urgent backup card shows, it is the one main action (Send is not yellow).
  const bkUrgent = w.canSign && w.backupPending && backupUrgent(ctx.app.device(), { mainnet: w.settings.network === 'mainnet', backupPending: true });

  const drawPractice = (s: Snapshot) => {
    const want = practiceStranded(ctx, s);
    const has = practiceBox.firstChild !== null;
    if (want && !has) practiceBox.append(practiceCard(ctx, () => clear(practiceBox)));
    else if (!want && has) clear(practiceBox);
  };
  const render = (s: Snapshot) => {
    drawPractice(s);
    clear(balanceBox);
    const loaded = s.updatedAt !== undefined;
    const failedN = Object.values(s.verification).filter((v) => v.state === 'failed').length;
    if (noServer) {
      append(
        balanceBox,
        h('h2', { id: 'bal-h', class: 'label' }, watchOnly ? t('home.balanceWatchOnly') : w.hardware ? t('home.balanceLedger') : t('home.balance')),
        h('p', { class: 'big unknown' }, '—'),
      );
      // 0.7.0: the server step of the first run lives here now. The community-server card (the
      // same probe and "Use this server" as on "Connect your server") with "Use your own server".
      if (!serverCard) {
        const servers = communityServers(w.settings.network, ctx.env.communityServers);
        const own = h('p', { class: 'cs-own' }, h('button', { type: 'button', class: 'linkish', id: 'own-server', onclick: () => ctx.go('endpoint', { from: 'home' }) }, t('home.useYourOwnServer')));
        const lead = h('p', { class: 'small muted' }, t('home.connectAServerTo2'));
        const use = async (url: string, report: (m: string) => void) => {
          await connectServers(ctx, [url], 1, (m) => report(m));
        };
        // 0.17.0: on the practice network, when no community server answers, SoChain's test network is used for
        // the balance and history (sending still needs a community server).
        const practiceFallback = () => {
          if (!ctx.app.autoFree || !practiceFreeFor(w.settings.network) || !w.freeServicesAvailable) return;
          void ctx.app.connectFreeServices().then((ok) => {
            if (ok && ctx.main.dataset.screen === 'home') ctx.go('home');
          });
        };
        // 0.10.0: on mainnet the free public service comes first (its "Use this" is the main action).
        serverCard = publicServiceFor(w.settings.network)
          ? h('div', { class: 'free-first' }, publicServiceCard(ctx, use, true, lead), servers.length ? communityCard(ctx, servers, use) : null, own)
          : servers.length
            ? practiceServerCard(ctx, servers, use, lead, own, !practiceStranded(ctx, w.snapshot), practiceFallback)
            : h('div', {}, stateCard('info', t('home.connectAServerTo'), t('home.noServerIsConnected'), button(t('home.connectAServer'), () => ctx.go('endpoint', { from: 'home' }), 'btn small primary')), noPublicServiceLine());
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
      h('div', { class: 'bal-head' }, h('h2', { id: 'bal-h', class: 'label' }, watchOnly ? t('home.balanceWatchOnly') : w.hardware ? t('home.balanceLedger') : t('home.balance')), hideToggle()),
      shown ? (hidden ? h('p', { class: 'big hidden-amt', 'aria-label': t('home.balanceHidden') }, h('span', { class: 'num' }, '••••••'), h('span', { class: 'unit' }, ' DOGE')) : bigAmount(s.balance.confirmed, cached ? 'as-of' : ''))
        // 0.15.0: a placeholder the size of the number while it loads, so nothing jumps when it arrives.
        : s.status === 'loading' ? h('p', { class: 'big unknown skel-big' }, h('span', { class: 'sr-only' }, t('home.loading2')), h('span', { class: 'skel', 'aria-hidden': 'true' })) : h('p', { class: 'big unknown' }, '—'),
      cached ? h('p', { class: 'sub as-of-line', id: 'bal-asof' }, s.status === 'loading' ? t('home.asOfUpdating', { time: timeText(s.asOf!) }) : t('home.asOf', { time: timeText(s.asOf!) })) : null,
      fiat ? h('p', { class: 'sub fiat', id: 'bal-fiat', title: t('home.rateFrom', { source: quote!.source, time: timeText(quote!.fetchedAt) }) }, t('home.about', { fiat })) : null,
      s.balance.unconfirmed > 0n && !hidden && shown ? h('p', { class: 'sub' }, t('home.pending', { amount: doge(s.balance.unconfirmed, true) })) : null,
      s.balance.reserved > 0n ? h('p', { class: 'sub' }, t('home.reservedForAPayment', { amount: doge(s.balance.reserved) })) : null,
      s.balance.held && s.balance.held > 0n ? h('p', { class: 'sub held' }, t('home.notCountedFailedConfirmation', { amount: doge(s.balance.held), v: failedN > 1 ? 's' : '' })) : null,
    );
    // 0.15.0: a new balance rolls from the one shown before (only between two loaded, visible amounts).
    const nowShown = loaded && !hidden ? s.balance.confirmed : undefined;
    if (nowShown !== undefined && lastShown !== undefined && nowShown !== lastShown) {
      const num = balanceBox.querySelector<HTMLElement>('.big .num');
      if (num) rollAmount(num, lastShown, nowShown, ctx.app.doc.defaultView);
    }
    lastShown = nowShown ?? (hidden ? undefined : lastShown);
    clear(problemBox);
    const pc = problemCard(ctx, s);
    if (pc) problemBox.append(pc);
    const failedIds = Object.entries(s.verification).filter(([, v]) => v.state === 'failed').map(([k]) => k);
    if (failedIds.length) {
      const card = stateCard(
        'bad',
        t('home.paymentsFailedTheConfirmation', { n: failedIds.length }),
        t('home.theProofYourServer'),
        button(failedIds.length === 1 ? t('home.showPayment') : t('home.showFirstPayment'), () => ctx.go('tx', { txid: failedIds[0]! }), 'btn small'),
      );
      card.classList.add('verify-failed');
      problemBox.append(card);
    }
    statusLine.textContent =
      s.status === 'loading'
        ? t('home.checkingWithYourServer')
        : s.status === 'error'
          ? s.problem ? t('home.sendingIsBlockedSee') : ctx.app.doc.defaultView?.navigator.onLine === false ? (s.updatedAt ?? s.asOf ? t('home.offlineBalanceFrom', { time: timeText((s.updatedAt ?? s.asOf)!) }) : t('home.offline')) : `${s.error ?? t('home.couldNotRefresh')}`
          : s.updatedAt
            ? t('home.updatedBlock', { time: timeText(s.updatedAt), tip: s.tip, v: s.error ? `. ${s.error}` : '' })
            : t('home.notLoadedYet');
    // 0.11.0: the free service's pause is a calm state, not an error: nothing is wrong with the wallet.
    const paused = s.status === 'error' && !s.problem && /^Paused/.test(s.error ?? '');
    if (paused) statusLine.textContent = t('home.yourCoinsAreSafe', { error: s.error });
    statusLine.className = `refresh-status ${paused ? 'paused' : s.status}`;
    (refreshBtn as HTMLButtonElement).disabled = s.status === 'loading';
    clear(pendingBox);
    // A sent payment the server already lists appears in the activity list; show the rest here.
    const pending = s.outbox.filter((e) => !(e.state === 'sent' && s.history.some((x) => x.txid === e.txid)));
    if (pending.length) append(pendingBox, h('h2', { class: 'sec-t' }, t('home.inProgress')), h('ul', { class: 'pending-list' }, ...pending.map((e) => outboxItem(ctx, e))));
    const hadFocus = tools.contains(ctx.app.doc.activeElement);
    clear(activityBox);
    append(activityBox, h('div', { class: 'act-head' }, h('h2', { id: 'act-h', class: 'sec-t' }, t('home.activity')), s.history.some((x) => x.confirmed) ? explainLink(ctx) : null));
    // 0.11.0: "Reported" explained once, in one line, where it appears (free service: no block headers).
    if (w.freeService && s.history.some((x) => x.confirmed)) append(activityBox, h('p', { class: 'help-line act-note' }, t('home.reportedMeansTheFree')));
    // 0.17.0: the free services connect by themselves now, so the one-line disclosure lives here (and on the server screen).
    if (w.freeService) append(activityBox, h('p', { class: 'help-line act-note free-note' }, w.settings.network === 'testnet' ? t('free.practiceSendingNeedsA') : t('free.disclosure')));
    if (s.history.length >= 4) {
      activityBox.append(tools);
      if (hadFocus) search.focus();
    }
    if (s.history.length === 0) {
      if (!shown && s.status === 'loading') append(activityBox, skeletonRows(t('home.loadingYourActivity')));
      else if (!shown && s.status === 'error') append(activityBox, stateBox('offline', t('home.activityAppearsOnceYour'), h('p', { class: 'small' }, t('home.youCanStillReceive'))));
      else if (!shown) append(activityBox, stateBox('empty', t('home.activityAppearsAfterThe')));
      else {
        // 0.15.0: a friendly first screen: the Doge, one line, and the one thing to do (Receive).
        const box = stateBox('empty', t('home.noActivityYet'), h('p', { class: 'small' }, t('home.tapReceiveToGet')), h('p', { class: 'empty-act' }, button(t('home.receive'), () => ctx.go('receive'), 'btn small')));
        box.prepend(emptyArt());
        box.classList.add('friendly');
        append(activityBox, box);
      }
    } else {
      activityBox.append(listBox);
      drawList(s);
    }
  };

  // 0.11.0: activity grouped by day, with search, filters and a CSV download. The search field lives
  // outside the redraw so typing is never interrupted by a refresh.
  let filter: ActivityFilter = 'all';
  const listBox = h('div', { class: 'act-list' });
  const search = h('input', { type: 'search', class: 'act-search', placeholder: t('home.searchAmountAddressOr'), 'aria-label': t('home.searchActivity'), autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' }) as HTMLInputElement;
  const filterBtns = (['all', 'in', 'out'] as const).map((f) =>
    h('button', { type: 'button', class: 'seg', 'data-filter': f, 'aria-pressed': String(f === filter), onclick: () => {
      filter = f;
      for (const b of filterBtns) b.setAttribute('aria-pressed', String(b.dataset.filter === f));
      drawList(w.snapshot);
    } }, f === 'all' ? t('home.all') : f === 'in' ? t('home.received') : t('home.sent')),
  );
  const tools = h('div', { class: 'act-tools' }, h('label', { class: 'search-wrap' }, icon('search'), search), h('div', { class: 'segs', role: 'group', 'aria-label': t('home.show') }, ...filterBtns));
  search.addEventListener('input', () => drawList(w.snapshot));
  const drawList = (s: Snapshot) => {
    clear(listBox);
    const all = filterActivity(s.history, filter, search.value);
    const searching = filter !== 'all' || search.value.trim() !== '';
    if (all.length === 0) {
      append(listBox, stateBox('empty', t('home.nothingMatches'), h('p', { class: 'small' }, t('home.tryAnotherAmountAddress'))));
      return;
    }
    const list = showAll || searching ? all : all.slice(0, 8);
    // 0.15.0: one card for the whole list, the days as small headings inside it (was one card per day).
    const card = h('div', { class: 'act-card' });
    for (const g of groupByDay(list)) {
      append(card, h('h3', { class: 'day-t' }, g.label), h('ul', { class: 'tx-list' }, ...g.entries.map((e) => activityItem(ctx, e, s.tracking[e.txid], true))));
    }
    listBox.append(card);
    if (!searching && all.length > 8) {
      append(listBox, button(showAll ? t('home.showFewer') : t('home.showAll', { count: all.length }), () => {
        showAll = !showAll;
        drawList(w.snapshot);
      }, 'btn small ghost wide'));
    }
    append(
      listBox,
      h('p', { class: 'center act-export' }, h('button', { type: 'button', class: 'linkish small', id: 'act-csv', onclick: () => {
        const name = activityFileName(w.settings.network);
        toast(saveFile(name, activityCsv(w.snapshot.history, w.settings.network), 'text/csv') ? t('home.saved', { name }) : t('home.theFileCouldNot'));
      } }, icon('download'), t('home.downloadActivityCsv'))),
    );
  };

  // 0.11.0: "Hide balance" (for using the wallet in public), remembered on this device.
  function hideToggle(): HTMLElement {
    const on = ctx.app.hideBalance;
    return h('button', { type: 'button', class: 'icon-btn ghost hide-bal', id: 'hide-balance', 'aria-pressed': String(on), 'aria-label': on ? t('home.showBalance') : t('home.hideBalance'), title: on ? t('home.showBalance') : t('home.hideBalance'), onclick: async () => {
      await ctx.app.setHideBalance(!ctx.app.hideBalance);
      render(w.snapshot);
      (ctx.main.querySelector('#hide-balance') as HTMLElement | null)?.focus();
    } }, icon(on ? 'eyeoff' : 'eye'));
  }

  append(
    ctx.main,
    h('h1', { class: 'sr-only' }, watchOnly ? t('home.watchOnlyWallet') : w.hardware ? t('home.yourLedgerAccount') : t('home.yourWallet')),
    practiceBox,
    backupCard(ctx),
    h(
      'section',
      { class: 'balance card', 'aria-labelledby': 'bal-h' },
      balanceBox,
      h(
        'nav',
        { class: 'big-actions', 'aria-label': t('home.mainActions') },
        h('button', { type: 'button', class: 'tile receive', onclick: () => ctx.go('receive') }, icon('in'), h('span', {}, t('home.receive'))),
        // One primary action: Send (yellow); Receive is the secondary tile. Without a server, neither is primary.
        h('button', { type: 'button', class: `tile send${noServer || bkUrgent ? '' : ' primary'}`, onclick: () => ctx.go('send') }, icon('out'), h('span', {}, watchOnly ? t('home.preparePayment') : t('home.send'))),
      ),
    ),
    watchOnly ? h('p', { class: 'help-line' }, t('home.thisDeviceHasNo')) : null,
    w.hardware ? h('p', { class: 'help-line' }, t('home.theKeysOfThis')) : null,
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
      ctx.announce(s.status === 'ready' ? t('home.balanceUpdated', { amount: doge(s.balance.confirmed) }) : s.problem?.kind === 'disagree' ? t('home.yourServersDisagreeSending') : t('home.refreshFailed', { v: s.error ?? '' }));
    }
    lastStatus = s.status;
  });
  ctx.onLeave(unsub);
  const snap0 = w.snapshot;
  // 0.17.0: with no server, the free public services connect by themselves (mainnet; no "Use this" press),
  // unless "Use your own server only" was chosen. Saved like a server; the refresh then checks the network.
  if (noServer && publicServiceFor(w.settings.network) && ctx.app.autoFree && w.freeServicesAvailable) {
    const line = h('p', { class: 'auto-free', role: 'status' }, t('home.connectingToTheFree'));
    problemBox.prepend(line);
    void ctx.app.connectFreeServices().then((ok) => {
      if (ok && ctx.main.dataset.screen === 'home') ctx.go('home');
      else line.remove();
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
    }, autoRefreshDelay(w.snapshot, failures, w.freeNextAt()));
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
  const stopPull = pullToRefresh(ctx, pullRefresh(ctx));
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

/** 0.15.0: what a pull-to-refresh reports when its refresh is over. */
export interface PullResult {
  ok: boolean;
  text: string;
}

/** Shown text without a closing full stop ("Refreshing." is a sentence elsewhere). */
const noStop = (s: string): string => s.replace(/[.\u3002\u0964\u06d4]+$/u, '');

/**
 * 0.12.0: pull down at the top of a screen to refresh (touch only). 0.15.0: the screen follows the finger down
 * (with resistance) and a round indicator comes out from under the top bar; its ring fills until "Release to
 * refresh", then it spins while refreshing (the screen waits a little lower) and shows a tick or a warning with
 * one short line before everything goes back up.
 * Only a pull that starts with the page scrolled to the very top, with one finger, and mostly downwards counts
 * (a sideways swipe or a pinch is left alone); scrolling itself stays native (passive listeners), and the
 * browser's own pull-to-refresh (which would reload, and so lock, the wallet) and the bounce are turned off
 * for the page by CSS (overscroll-behavior). Under reduced motion it does not spin or slide back; it still
 * shows each state. Returns a stop function.
 */
export function pullToRefresh(ctx: ViewCtx, onPull: () => Promise<PullResult>): () => void {
  const doc = ctx.app.doc;
  const win = doc.defaultView;
  if (!win) return () => undefined;
  const ring = svg('svg', { viewBox: '0 0 36 36', class: 'ptr-ring', 'aria-hidden': 'true' }, svg('circle', { cx: 18, cy: 18, r: 15, pathLength: 100, class: 'ptr-track' }), svg('circle', { cx: 18, cy: 18, r: 15, pathLength: 100, class: 'ptr-fill' }));
  const ic = h('span', { class: 'ptr-ic' }, icon('refresh'));
  const label = h('span', { class: 'ptr-t' });
  const pill = h('div', { class: 'ptr', 'aria-hidden': 'true' }, h('span', { class: 'ptr-puck' }, ring, ic), label);
  const fill = ring.querySelector('.ptr-fill') as SVGElement;
  // In <body>, not in the screen: the screen itself moves down during a pull.
  doc.body.append(pill);
  const main = ctx.main;
  const THRESHOLD = 72; // finger travel (px) that arms the refresh
  const REST = 56; // how far down the screen waits while refreshing (px)
  let startX = 0;
  let startY: number | undefined;
  let dist = 0;
  let decided = false;
  let armed = false;
  let busy = false;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  const offset = (d: number) => Math.round(Math.min(d, THRESHOLD) * 0.75 + Math.max(0, d - THRESHOLD) * 0.2); // resistance
  const place = (y: number, follow: boolean) => {
    const yy = Math.min(y, 110);
    pill.style.transform = `translate(-50%, ${yy - 50}px)`; // i18n-ignore (a CSS value, not text)
    main.classList.toggle('ptr-follow', follow);
    main.classList.toggle('ptr-hold', !follow && yy > 0);
    main.style.transform = yy > 0 ? `translateY(${yy}px)` : ''; // i18n-ignore (a CSS value, not text)
  };
  const setIcon = (name: string) => {
    ic.replaceChildren(icon(name));
  };
  const reset = () => {
    pill.className = 'ptr';
    pill.style.transform = '';
    main.style.transform = '';
    main.classList.remove('ptr-follow', 'ptr-hold');
    fill.style.strokeDashoffset = '';
    ic.style.transform = '';
    label.textContent = '';
    setIcon('refresh');
  };
  const blocked = () => doc.body.classList.contains('qr-open') || doc.body.classList.contains('scanning') || doc.body.classList.contains('typing');
  const onStart = (e: TouchEvent) => {
    startY = undefined;
    if (busy || e.touches.length !== 1 || win.scrollY > 0 || blocked()) return;
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
      reset();
    }
    startX = e.touches[0]!.clientX;
    startY = e.touches[0]!.clientY;
    dist = 0;
    decided = false;
    armed = false;
  };
  const onMove = (e: TouchEvent) => {
    if (startY === undefined) return;
    const dx = e.touches[0]!.clientX - startX;
    dist = e.touches[0]!.clientY - startY;
    if (e.touches.length !== 1 || win.scrollY > 0) return cancel();
    if (!decided) {
      if (Math.abs(dx) < 8 && Math.abs(dist) < 8) return;
      decided = true;
      // Sideways or upwards: not a pull (a swipe on the filters, an ordinary scroll).
      if (dist <= 0 || Math.abs(dx) > Math.abs(dist)) return cancel();
    }
    if (dist <= 0) {
      pill.className = 'ptr';
      place(0, true);
      armed = false;
      return;
    }
    const p = Math.min(1, dist / THRESHOLD);
    const ready = p >= 1;
    pill.className = `ptr show pulling${ready ? ' ready' : ''}`;
    place(offset(dist), true);
    fill.style.strokeDashoffset = String(100 - p * 100);
    ic.style.transform = `rotate(${Math.round(p * 270)}deg)`; // i18n-ignore (a CSS value, not text)
    label.textContent = ready ? t('home.releaseToRefresh') : t('home.pullToRefresh');
    if (ready && !armed) ctx.app.haptic('tick');
    armed = ready;
  };
  const cancel = () => {
    startY = undefined;
    armed = false;
    if (!busy) reset();
  };
  const onEnd = () => {
    if (startY === undefined) return;
    startY = undefined;
    if (!armed) return reset();
    armed = false;
    busy = true;
    pill.className = 'ptr show busy';
    place(REST, false);
    fill.style.strokeDashoffset = '70';
    ic.style.transform = '';
    label.textContent = noStop(t('home.refreshing'));
    ctx.announce(t('home.refreshing'));
    const finish = (r: PullResult) => {
      busy = false;
      if (!pill.isConnected) return;
      pill.className = `ptr show ${r.ok ? 'ok' : 'bad'}`;
      fill.style.strokeDashoffset = '0';
      setIcon(r.ok ? 'check' : 'warn');
      label.textContent = r.text;
      if (r.ok) ctx.app.haptic('ok');
      hideTimer = setTimeout(() => {
        hideTimer = undefined;
        pill.classList.add('leaving');
        main.style.transform = '';
        hideTimer = setTimeout(() => {
          hideTimer = undefined;
          reset();
        }, 260);
      }, r.ok ? 900 : 2200);
    };
    onPull().then(finish, () => finish({ ok: false, text: t('home.couldNotRefresh') }));
  };
  doc.addEventListener('touchstart', onStart, { passive: true });
  doc.addEventListener('touchmove', onMove, { passive: true });
  doc.addEventListener('touchend', onEnd, { passive: true });
  doc.addEventListener('touchcancel', cancel, { passive: true });
  return () => {
    if (hideTimer) clearTimeout(hideTimer);
    busy = false;
    reset();
    pill.remove();
    doc.removeEventListener('touchstart', onStart);
    doc.removeEventListener('touchmove', onMove);
    doc.removeEventListener('touchend', onEnd);
    doc.removeEventListener('touchcancel', cancel);
  };
}

/** 0.15.0: the refresh a pull starts, and the short line it ends with ("Updated 10:42 · block …" or why not). */
export function pullRefresh(ctx: ViewCtx): () => Promise<PullResult> {
  const w = ctx.wallet;
  return async () => {
    try {
      const s = await w.refresh();
      if (s.status === 'ready' && s.updatedAt) return { ok: true, text: t('home.updatedBlock', { time: timeText(s.updatedAt), tip: s.tip, v: '' }) };
      return { ok: false, text: t('home.couldNotRefresh') };
    } catch {
      return { ok: false, text: t('home.couldNotRefresh') };
    }
  };
}

/** 0.12.0: the steps of a sent payment, as a short vertical list (words and a mark, never colour alone). */
export function timelineEl(stepsIn: readonly TimelineStep[]): HTMLElement {
  return h(
    'ol',
    { class: 'timeline', 'aria-label': t('home.paymentProgress') },
    ...stepsIn.map((st) =>
      h('li', { class: `tl-${st.state}`, 'data-step': st.id, ...(st.state === 'now' ? { 'aria-current': 'step' } : {}) },
        h('span', { class: 'tl-mark', 'aria-hidden': 'true' }, st.state === 'done' ? icon('check') : st.state === 'bad' ? icon('warn') : null),
        h('span', { class: 'tl-t' }, h('span', {}, st.label), st.detail ? h('span', { class: 'small muted' }, ` · ${st.detail}`) : null, h('span', { class: 'sr-only' }, st.state === 'done' ? t('home.done') : st.state === 'now' ? t('home.now') : st.state === 'bad' ? t('home.problem') : t('home.next'))),
      ),
    ),
  );
}

/** 0.12.0: the timeline of a payment this wallet sent, from what the wallet knows right now. */
export function sentTimeline(s: Snapshot, txid: string): HTMLElement {
  const e = s.history.find((x) => x.txid === txid);
  const o = s.outbox.find((x) => x.txid === txid);
  const tq = s.tracking[txid];
  // Two sources: the txid tracker and the last refresh's history. Whichever checked last wins, so a
  // reorganization shows as soon as either notices it, and a stale one never hides it.
  const histNewer = e !== undefined && s.updatedAt !== undefined && (!tq?.lastChecked || s.updatedAt >= tq.lastChecked);
  const conf = histNewer ? (e!.confirmed ? e!.confirmations : 0) : tq?.phase === 'confirmed' ? tq.confirmations : tq ? 0 : e?.confirmed ? e.confirmations : 0;
  const reorged = histNewer ? e!.flag === 'reorged' && !e!.confirmed : tq?.phase === 'reorged' || (tq?.phase === 'pending' && e?.confirmed === true);
  const trouble = e?.flag === 'dropped' ? 'dropped' : reorged ? 'reorged' : undefined;
  const el = timelineEl(paymentTimeline({
    accepted: !!e || o?.state === 'sent' || (tq !== undefined && tq.phase !== 'waiting'),
    confirmations: conf,
    settleAt: TRACK_CONFIRMATIONS,
    ...(trouble ? { trouble } : {}),
    ...(o && o.state !== 'sent' ? { outbox: o.state } : {}),
  }));
  el.dataset.phase = `${tq?.phase ?? 'none'}/${e?.flag ?? ''}/${e?.confirmed ? e.confirmations : 0}`;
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
    return receiptText(e, ctx.wallet.settings.network, f ? { extra: t('home.valueThenAbout', { f }) } : {});
  };
  const sheet = h('section', { class: 'print-receipt', 'aria-hidden': 'true' });
  const share = ctx.env.share;
  return h(
    'div',
    { class: 'actions receipt-actions' },
    h('button', { type: 'button', class: 'btn small', id: 'receipt-share', onclick: async () => {
      const tq = text();
      if (share) {
        try {
          await share({ title: t('home.paymentReceipt'), text: tq });
          return;
        } catch {
          /* closed, or not allowed: fall back to copying */
        }
      }
      toast((await copyText(tq)) ? t('home.receiptCopied') : t('home.copyFailed'), 'ok');
    } }, icon('share'), share ? t('home.shareReceipt') : t('home.copyReceipt')),
    h('button', { type: 'button', class: 'btn small', id: 'receipt-print', onclick: () => {
      sheet.replaceChildren(h('pre', {}, text()));
      ctx.app.doc.defaultView?.print();
    } }, icon('print'), t('home.print')),
    sheet,
  );
}

export function txView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const txid = typeof ctx.params.txid === 'string' ? ctx.params.txid : '';
  const box = h('div', {});
  const back = { label: t('home.home'), onClick: () => ctx.go('home') };
  const render = (s: Snapshot) => {
    clear(box);
    const e = s.history.find((x) => x.txid === txid);
    const o = s.outbox.find((x) => x.txid === txid);
    const tq = s.tracking[txid];
    if (!e && !o) {
      append(box, stateBox(s.status === 'loading' ? 'loading' : 'empty', s.status === 'loading' ? t('home.loading') : t('home.thisTransactionIsNot'), h('p', { class: 'mono small' }, txid)));
      return;
    }
    const copyBtn = h('button', { type: 'button', class: 'btn small', onclick: async () => toast((await copyText(txid)) ? t('home.transactionIdCopied') : t('home.copyFailedSelectIt'), 'ok') }, icon('copy'), t('home.copyId'));
    if (e) {
      const st = txState(e, tq);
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
            [t('home.status'), st.text],
            e.kind === 'send' && e.paid && e.paid.length > 1 ? [t('home.paid'), h('div', {}, t('home.peopleInOneTransaction', { count: e.paid.length }), paidList(e.paid)), 'wide'] : e.kind === 'send' && e.counterparties.length ? [t('home.to'), h('span', { class: 'mono to-addr' }, ...e.counterparties.map((a) => h('span', { class: 'addr-groups', 'aria-label': a }, ...groupAddress(a).map((g) => h('span', { class: 'g' }, g))))), 'wide'] : null,
            e.kind !== 'receive' && e.fee !== undefined ? [t('home.networkFee'), doge(e.fee)] : null,
            e.kind === 'receive' ? [t('home.received'), doge(e.received)] : null,
            [t('home.confirmations'), e.confirmed ? `${Math.max(e.confirmations, tq?.confirmations ?? 0)}` : t('home.0InTheMempool')],
            e.height !== undefined ? [t('home.block'), String(e.height)] : null,
            e.time ? [t('home.time'), fmtDateTime(e.time * 1000)] : null,
            tq?.lastChecked ? [t('home.lastChecked'), `${timeText(tq.lastChecked)}`] : null,
            tq?.reorgReason ? [t('home.reorganization'), tq.reorgReason === 'unconfirmed' ? t('home.itLeftItsBlock') : tq.reorgReason === 'block-changed' ? t('home.itMovedToA') : t('home.yourServerStoppedListing'), 'wide'] : null,
          ]),
        ),
      );
      // 0.12.0: a payment this wallet sent shows where it is, step by step, until it is settled.
      if (e.kind !== 'receive') box.insertBefore(h('div', { class: 'card tl-card' }, h('p', { class: 'label' }, t('home.progress')), sentTimeline(s, txid)), box.children[1] ?? null);
      append(box, receiptActions(ctx, e));
      if (e.flag === 'dropped') append(box, note('warn', t('home.yourServerNoLonger')));
    } else if (o) {
      append(box, h('div', { class: 'card tl-card' }, h('p', { class: 'label' }, t('home.progress')), sentTimeline(s, txid)));
      append(box, h('div', { class: 'card flush' }, rows([[t('home.status'), OUTBOX_STATE[o.state]], o.payees ? [t('home.paid'), t('home.peoplePayMany', { payees: o.payees })] : [t('home.to'), h('span', { class: 'mono' }, o.recipient), 'wide'], [t('home.amount'), doge(BigInt(o.amount))], [t('home.networkFee'), doge(BigInt(o.fee))]])));
    }
    append(box, h('div', { class: 'card' }, h('p', { class: 'label' }, t('home.transactionId')), h('p', { class: 'mono txid' }, txid), h('div', { class: 'actions' }, copyBtn)));
    if (e) append(box, verifySection(ctx, e, s.verification[txid]));
    else append(box, h('p', { class: 'help-line' }, t('home.statusComesFromYour')));
  };
  append(ctx.main, screenHeader(t('home.transaction'), undefined, back), box);
  render(w.snapshot);
  ctx.onLeave(w.subscribe(render));
  // 0.15.0: pull down here too to ask again (the wallet refreshes; the state and confirmations follow).
  if (w.settings.endpoints[w.settings.network].length > 0) ctx.onLeave(pullToRefresh(ctx, pullRefresh(ctx)));
}
