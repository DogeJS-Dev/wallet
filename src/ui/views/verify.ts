/**
 * Verified confirmations in the UI (0.3.0): the small badge on history rows and the transaction
 * screen, the "what was checked" list, and the plain-language explainer screen.
 */

import type { HistoryEntry } from '../../lib/history.js';
import { assurance, FLOOR_DIVISOR, MAX_HEADER_DOWNLOADS_PER_SESSION, MAX_HEADERS_PER_CHECK, MAX_PROOF_DOWNLOADS_PER_SESSION, RULES_LABEL, TEST_RULES, VERIFY_DEPTH, rulesFor, type Rules } from '../../lib/verify/policy.js';
import type { VerifyDetails, VerifyState } from '../../lib/verify/service.js';
import type { WalletNetwork } from '../../lib/settings.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, chip, h, icon, rows } from '../dom.js';
import { fmtNum, t } from '../../lib/i18n.js';

export type BadgeKind = 'ok' | 'wait' | 'bad' | 'info';

/** Short badge text (rows) and the full phrase (detail screen, accessible names). */
export function verifyBadge(st: VerifyState | undefined, network: WalletNetwork, active: boolean): { short: string; long: string; kind: BadgeKind; cls: string } {
  const level = assurance(rulesFor(network));
  const weak = level !== 'standard';
  if (!active || !st || st.state === 'reported') return { short: t('verify.reported'), long: t('verify.reportedByYourServer'), kind: 'info', cls: 'reported' };
  switch (st.state) {
    case 'checking':
      return { short: t('app.checking'), long: t('verify.checkingOnThisDevice'), kind: 'info', cls: 'checking' };
    case 'verified': {
      const n = t('verify.blocks2', { n: st.depth });
      return weak
        ? { short: t('verify.verifiedWeak2'), long: t('verify.verifiedByThisDevice2', { num: n, v: level === 'test' ? 'with test-build rules' /* TEST builds only */ : t('verify.withWeakTestnetAssurance') }), kind: 'ok', cls: t('verify.verifiedWeak') }
        : { short: t('verify.verified'), long: t('verify.verifiedByThisDevice', { num: n }), kind: 'ok', cls: 'verified' };
    }
    case 'unverified':
      return { short: t('verify.notVerified'), long: t('verify.couldNotVerify', { address: shortReason(st.code) }), kind: 'wait', cls: 'unverified' };
    case 'failed':
      return { short: t('verify.checkFailed'), long: t('verify.checkFailedTheProof'), kind: 'bad', cls: 'failed' };
  }
}

function shortReason(code: string): string {
  return (
    {
      withheld: t('verify.theServerDidNot'),
      network: t('verify.theServerCouldNot'),
      malformed: t('verify.theServerSentUnreadable'),
      oversized: t('verify.theServerSentToo'),
      'auxpow-missing': 'proof of work of merged-mined blocks not available from this server',
      'old-block': t('verify.blockOlderThanThe'),
      'session-limit': t('verify.downloadLimitForThis'),
      worker: t('verify.theCheckCouldNot2'),
    } as Record<string, string>
  )[code] ?? code;
}

/** The badge element for a history row. */
export function verifyChip(st: VerifyState | undefined, network: WalletNetwork, active: boolean): HTMLElement {
  const b = verifyBadge(st, network, active);
  const el = chip(b.short, b.kind);
  el.classList.add('vchip', ...b.cls.split(' '));
  el.setAttribute('title', b.long);
  return el;
}

/** "What does this mean?" link to the explainer. */
export function explainLink(ctx: ViewCtx, from: Record<string, unknown> = {}): HTMLElement {
  return h('button', { type: 'button', class: 'linkish small verify-help', onclick: () => ctx.go('verify', from) }, t('verify.whatDoesThisMean'));
}

const yes = (tq: string) => h('span', { class: 'vok' }, icon('check'), ` ${tq}`);
const no = (tq: string) => h('span', { class: 'vbad' }, icon('warn'), ` ${tq}`);
const not = (tq: string) => h('span', { class: 'vnot' }, tq);

/** The detail-screen section: a one-line summary first, then exactly what was checked and what was not (collapsible). */
export function verifySection(ctx: ViewCtx, e: HistoryEntry, st: VerifyState | undefined): HTMLElement {
  const w = ctx.wallet;
  const network = w.settings.network;
  const active = w.snapshot.verifyActive;
  const b = verifyBadge(st, network, active);
  const sec = h('section', { class: `card verify-card ${b.cls}`, 'aria-labelledby': 'vh' });
  const head = h('div', { class: 'verify-head' }, h('h2', { id: 'vh' }, t('verify.confirmationCheck')), h('p', { class: 'verify-result' }, chip(b.long, b.kind)));
  append(sec, head);
  if (!e.confirmed) {
    append(sec, h('p', { class: 'small muted' }, t('verify.notConfirmedYetSo')), explainLink(ctx, { txid: e.txid }));
    return sec;
  }
  if (!active || !st || st.state === 'reported') {
    append(
      sec,
      h('p', { class: 'small muted' }, w.freeService ? t('verify.theFreePublicService') : w.verificationAvailable ? (w.settings.verifyConfirmations ? t('verify.theCheckRunsAfter') : t('verify.checksAreTurnedOff')) : t('verify.thisBrowserCannotRun')),
      explainLink(ctx, { txid: e.txid }),
    );
    return sec;
  }
  if (st.state === 'checking') {
    append(sec, h('p', { class: 'small muted' }, t('verify.thisDeviceIsFetching')), explainLink(ctx, { txid: e.txid }));
    return sec;
  }
  if (st.state === 'verified') {
    append(sec, h('p', { class: 'small muted' }, t('verify.thisDeviceCheckedThe', { n: st.depth })));
  } else if (st.state === 'failed') {
    append(
      sec,
      h('p', { class: 'verify-summary' }, h('strong', {}, t('verify.yourServerSentProof')), st.reason),
      h('p', { class: 'small muted' }, t('verify.theCoinsFromThis')),
    );
  } else if (st.state === 'unverified') {
    append(sec, h('p', { class: 'verify-summary' }, st.reason), h('p', { class: 'small muted' }, t('verify.nothingIsConcludedEither')));
  }
  const d: VerifyDetails | undefined = st.state === 'verified' ? st.details : st.details;
  append(
    sec,
    h('details', { class: 'mini verify-details' }, h('summary', {}, t('verify.whatWasChecked')), d ? checkedList(d, st) : null, h('h3', {}, t('start.notChecked')), notCheckedList(d?.rules ?? rulesFor(network))),
    explainLink(ctx, { txid: e.txid }),
  );
  return sec;
}

function checkedList(d: VerifyDetails, st: VerifyState): HTMLElement {
  const merkle = d.merkle === 'ok' ? yes(t('verify.ok', { v: d.proofFormat === 'electrum' ? t('verify.merkleBranch') : t('verify.merkleBlockProof') })) : d.merkle === 'failed' ? no(t('verify.doesNotMatch')) : not(t('verify.notChecked'));
  const hdr = d.headerHash === 'ok' ? yes(t('verify.theBlockYourServer')) : d.headerHash === 'failed' ? no(t('verify.aDifferentBlock')) : not(t('verify.notChecked'));
  const linked = d.linked > 0 ? yes(t('verify.ofLinkedByHash', { linked: d.linked, window: d.window })) : st.state === 'failed' && (st as { code: string }).code === 'linkage' ? no('broken') : not(d.window > 0 ? t('verify.0Of', { window: d.window }) : t('verify.notChecked'));
  const powTotal = d.pow.verified + d.pow.unchecked;
  const pow =
    d.pow.verified > 0 && d.pow.unchecked === 0 && st.state === 'verified'
      ? yes(t('verify.headers2', { n: d.pow.verified, v: d.auxpowBlocks ? t('verify.mergedMinedAuxpowChecked', { auxpowBlocks: d.auxpowBlocks }) : '' }))
      : st.state === 'failed' && ['pow', 'bad-target', 'below-floor'].includes((st as { code: string }).code)
        ? no('failed')
        : d.pow.unchecked > 0
          ? no(t('verify.checkedCouldNotBe', { verified: d.pow.verified, unchecked: d.pow.unchecked }))
          : not(powTotal ? `${d.pow.verified}` : t('verify.notChecked'));
  const cps = d.checkpoints.length ? yes(d.checkpoints.map((c) => t('verify.height', { height: fmtNum(c.height) })).join(', ')) : not(t('verify.noneInRange'));
  const floor = d.floor ? yes(t('verify.atLeast1Of', { divisor: d.floor.divisor, height: fmtNum(d.floor.height) })) : not(d.rules === 'mainnet' ? t('verify.notUsed') : t('verify.noneOnThisNetwork'));
  return h(
    'div',
    {},
    h('h3', {}, t('start.checkedOnThisDevice')),
    rows([
      [t('verify.rules'), RULES_LABEL[d.rules], 'wide'],
      [t('verify.merkleProof'), merkle],
      [t('verify.blockHeader'), hdr],
      [t('verify.blocks'), linked],
      [t('verify.proofOfWork'), pow, 'wide'],
      [t('verify.difficultyRule'), d.difficultyRule ? yes(t('verify.headers', { n: d.difficultyRule })) : not(t('verify.notCheckableInThis'))],
      [t('verify.checkpointInRange'), cps],
      [t('verify.difficultyFloor'), floor, 'wide'],
      [t('verify.yourServerClaims'), t('receipt.confirmations', { n: d.claimedConfirmations })],
      [t('verify.requests'), String(d.requests)],
    ]),
  );
}

function notCheckedList(rules: Rules): HTMLElement {
  const items = [
    t('verify.thatThisBlockIs'),
    t('verify.thatTheDifficultyA'),
    t('verify.thatTheTransactionIs'),
    t('verify.thatYourServerShows'),
    t('verify.confirmationsBeyondTheOnes'),
  ];
  if (rules === 'testnet') items.unshift(t('verify.testnetAllowsMinimumDifficulty'));
  if (rules === 'regtest') items.unshift(t('verify.testBuildHeadersAre'));
  return h('ul', { class: 'plain small not-checked' }, ...items.map((tq) => h('li', {}, tq)));
}

/** The explainer screen. */
export function verifyView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const network = w.settings.network;
  const rules = rulesFor(network);
  const back = typeof ctx.params.txid === 'string' ? { label: t('home.transaction'), onClick: () => ctx.go('tx', { txid: ctx.params.txid }) } : { label: w.unlocked ? t('home.home') : t('ledger.back'), onClick: () => ctx.go(w.unlocked ? 'home' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome') };
  const sec = (title: string, ...items: (string | HTMLElement)[]) => h('section', { class: 'card' }, h('h2', {}, title), ...items.map((tq) => (typeof tq === 'string' ? h('p', {}, tq) : tq)));
  const badge = (st: VerifyState, label: string) => h('li', {}, verifyChip(st, network, true), ` ${label}`);
  const fake = (): VerifyDetails => ({ rules, height: 0, claimedConfirmations: 6, merkle: 'ok', headerHash: 'ok', window: 6, linked: 6, pow: { verified: 6, unchecked: 0 }, auxpowBlocks: 0, difficultyRule: 0, checkpoints: [], requests: 0 });
  append(
    ctx.main,
    screenHeader(t('verify.verifiedConfirmations'), undefined, back),
    TEST_RULES ? h('p', { class: 'test-build' }, t('verify.testBuildThisCopy')) : null,
    sec(
      t('verify.whatTheBadgeMeans'),
      t('verify.yourServerTellsThe'),
      h(
        'ul',
        { class: 'plain badge-legend' },
        badge({ state: 'reported' }, t('verify.theServerSaysSo')),
        badge({ state: 'checking' }, t('verify.yourDeviceIsChecking')),
        badge({ state: 'verified', depth: VERIFY_DEPTH, details: fake() }, t('verify.yourDeviceCheckedThe')),
        badge({ state: 'unverified', code: 'withheld', reason: '' }, t('verify.theCheckCouldNot')),
        badge({ state: 'failed', code: 'pow', reason: '' }, t('verify.theProofDoesNot')),
      ),
    ),
    sec(
      t('verify.whatYourDeviceChecks'),
      h(
        'ol',
        { class: 'small' },
        h('li', {}, t('verify.theTransactionIsInside')),
        h('li', {}, t('verify.theBlockIsThe')),
        h('li', {}, t('verify.theNextBlocksBuild', { VERIFY_DEPTH })),
        h('li', {}, t('verify.eachHeaderCarriesReal')),
        h('li', {}, t('verify.hardcodedCheckpointsFromDogecoin') + String(FLOOR_DIVISOR) + t('verify.ofTheDifficultyOf')),
      ),
      t('verify.soAServerCan'),
    ),
    sec(
      t('verify.whatItDoesNot'),
      notCheckedList(rules),
      t('verify.aFullNodeChecks'),
    ),
    rules === 'testnet'
      ? sec(t('verify.onTestnetTheCheck'), t('verify.testnetRulesAllowMinimum'))
      : null,
    sec(
      t('verify.mergedMinedBlocksAnd'),
      t('verify.mostDogecoinBlocksAre'),
    ),
    sec(
      t('verify.limits'),
      t('verify.perTransactionAtMost', { MAX_HEADERS_PER_CHECK, MAX_PROOF_DOWNLOADS_PER_SESSION, MAX_HEADER_DOWNLOADS_PER_SESSION }),
    ),
    sec(t('verify.turnItOff'), t('verify.moreThenConfirmationChecks')),
  );
}
