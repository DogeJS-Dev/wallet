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

export type BadgeKind = 'ok' | 'wait' | 'bad' | 'info';

/** Short badge text (rows) and the full phrase (detail screen, accessible names). */
export function verifyBadge(st: VerifyState | undefined, network: WalletNetwork, active: boolean): { short: string; long: string; kind: BadgeKind; cls: string } {
  const level = assurance(rulesFor(network));
  const weak = level !== 'standard';
  if (!active || !st || st.state === 'reported') return { short: 'Reported', long: 'Reported by your server (not checked on this device)', kind: 'info', cls: 'reported' };
  switch (st.state) {
    case 'checking':
      return { short: 'Checking', long: 'Checking on this device...', kind: 'info', cls: 'checking' };
    case 'verified': {
      const n = `${st.depth} block${st.depth === 1 ? '' : 's'}`;
      return weak
        ? { short: 'Verified (weak)', long: `Verified by this device (${n}), ${level === 'test' ? 'with test-build rules' : 'with weak testnet assurance'}`, kind: 'ok', cls: 'verified weak' }
        : { short: 'Verified', long: `Verified by this device (${n})`, kind: 'ok', cls: 'verified' };
    }
    case 'unverified':
      return { short: 'Not verified', long: `Could not verify (${shortReason(st.code)})`, kind: 'wait', cls: 'unverified' };
    case 'failed':
      return { short: 'Check failed', long: 'Check failed: the proof from your server does not hold up', kind: 'bad', cls: 'failed' };
  }
}

function shortReason(code: string): string {
  return (
    {
      withheld: 'the server did not send the data',
      network: 'the server could not be reached',
      malformed: 'the server sent unreadable data',
      oversized: 'the server sent too much data',
      'auxpow-missing': 'proof of work of merged-mined blocks not available from this server',
      'old-block': 'block older than the newest checkpoint',
      'session-limit': 'download limit for this session reached',
      worker: 'the check could not run on this device',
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
  return h('button', { type: 'button', class: 'linkish small verify-help', onclick: () => ctx.go('verify', from) }, 'What does this mean?');
}

const yes = (t: string) => h('span', { class: 'vok' }, icon('check'), ` ${t}`);
const no = (t: string) => h('span', { class: 'vbad' }, icon('warn'), ` ${t}`);
const not = (t: string) => h('span', { class: 'vnot' }, t);

/** The detail-screen section: a one-line summary first, then exactly what was checked and what was not (collapsible). */
export function verifySection(ctx: ViewCtx, e: HistoryEntry, st: VerifyState | undefined): HTMLElement {
  const w = ctx.wallet;
  const network = w.settings.network;
  const active = w.snapshot.verifyActive;
  const b = verifyBadge(st, network, active);
  const sec = h('section', { class: `card verify-card ${b.cls}`, 'aria-labelledby': 'vh' });
  const head = h('div', { class: 'verify-head' }, h('h2', { id: 'vh' }, 'Confirmation check'), h('p', { class: 'verify-result' }, chip(b.long, b.kind)));
  append(sec, head);
  if (!e.confirmed) {
    append(sec, h('p', { class: 'small muted' }, 'Not confirmed yet, so there is nothing to check. Once your server reports it in a block, this device checks the proof.'), explainLink(ctx, { txid: e.txid }));
    return sec;
  }
  if (!active || !st || st.state === 'reported') {
    append(
      sec,
      h('p', { class: 'small muted' }, w.freeService ? 'The free public service sends no block headers, so this device cannot check the confirmations above. They are as the service reports them.' : w.verificationAvailable ? (w.settings.verifyConfirmations ? 'The check runs after the next refresh.' : 'Checks are turned off in Settings. The confirmations above are as your server reports them.') : 'This browser cannot run the check. The confirmations above are as your server reports them.'),
      explainLink(ctx, { txid: e.txid }),
    );
    return sec;
  }
  if (st.state === 'checking') {
    append(sec, h('p', { class: 'small muted' }, 'This device is fetching the proof and block headers from your server and checking them.'), explainLink(ctx, { txid: e.txid }));
    return sec;
  }
  if (st.state === 'verified') {
    append(sec, h('p', { class: 'small muted' }, `This device checked the merkle proof and ${st.depth} block header${st.depth === 1 ? '' : 's'} with their proof of work.`));
  } else if (st.state === 'failed') {
    append(
      sec,
      h('p', { class: 'verify-summary' }, h('strong', {}, 'Your server sent proof that does not hold up. '), st.reason),
      h('p', { class: 'small muted' }, 'The coins from this transaction are not counted in your balance and cannot be spent. Check the payment with another server or a block explorer you trust.'),
    );
  } else if (st.state === 'unverified') {
    append(sec, h('p', { class: 'verify-summary' }, st.reason), h('p', { class: 'small muted' }, 'Nothing is concluded either way. The coins count as your server reports them.'));
  }
  const d: VerifyDetails | undefined = st.state === 'verified' ? st.details : st.details;
  append(
    sec,
    h('details', { class: 'mini verify-details' }, h('summary', {}, 'What was checked'), d ? checkedList(d, st) : null, h('h3', {}, 'Not checked'), notCheckedList(d?.rules ?? rulesFor(network))),
    explainLink(ctx, { txid: e.txid }),
  );
  return sec;
}

function checkedList(d: VerifyDetails, st: VerifyState): HTMLElement {
  const merkle = d.merkle === 'ok' ? yes(`ok (${d.proofFormat === 'electrum' ? 'merkle branch' : 'merkle block proof'})`) : d.merkle === 'failed' ? no('does not match') : not('not checked');
  const hdr = d.headerHash === 'ok' ? yes('the block your server listed') : d.headerHash === 'failed' ? no('a different block') : not('not checked');
  const linked = d.linked > 0 ? yes(`${d.linked} of ${d.window} linked by hash`) : st.state === 'failed' && (st as { code: string }).code === 'linkage' ? no('broken') : not(d.window > 0 ? `0 of ${d.window}` : 'not checked');
  const powTotal = d.pow.verified + d.pow.unchecked;
  const pow =
    d.pow.verified > 0 && d.pow.unchecked === 0 && st.state === 'verified'
      ? yes(`${d.pow.verified} header${d.pow.verified === 1 ? '' : 's'}${d.auxpowBlocks ? `, ${d.auxpowBlocks} merged-mined (AuxPoW checked)` : ''}`)
      : st.state === 'failed' && ['pow', 'bad-target', 'below-floor'].includes((st as { code: string }).code)
        ? no('failed')
        : d.pow.unchecked > 0
          ? no(`${d.pow.verified} checked, ${d.pow.unchecked} could not be checked (no AuxPoW data)`)
          : not(powTotal ? `${d.pow.verified}` : 'not checked');
  const cps = d.checkpoints.length ? yes(d.checkpoints.map((c) => `height ${c.height.toLocaleString('en-US')}`).join(', ')) : not('none in range');
  const floor = d.floor ? yes(`at least 1/${d.floor.divisor} of checkpoint ${d.floor.height.toLocaleString('en-US')}'s difficulty`) : not(d.rules === 'mainnet' ? 'not used' : 'none on this network');
  return h(
    'div',
    {},
    h('h3', {}, 'Checked on this device'),
    rows([
      ['Rules', RULES_LABEL[d.rules], 'wide'],
      ['Merkle proof', merkle],
      ['Block header', hdr],
      ['Blocks', linked],
      ['Proof of work', pow, 'wide'],
      ['Difficulty rule', d.difficultyRule ? yes(`${d.difficultyRule} header${d.difficultyRule === 1 ? '' : 's'}`) : not('not checkable in this window')],
      ['Checkpoint in range', cps],
      ['Difficulty floor', floor, 'wide'],
      ['Your server claims', `${d.claimedConfirmations} confirmation${d.claimedConfirmations === 1 ? '' : 's'}`],
      ['Requests', String(d.requests)],
    ]),
  );
}

function notCheckedList(rules: Rules): HTMLElement {
  const items = [
    'That this block is on the chain with the most work. That needs every header, not a few.',
    'That the difficulty a header states is the real network difficulty.',
    'That the transaction is valid (scripts, double spends). Miners and full nodes check that.',
    'That your server shows you all your transactions. It can still hide some.',
    'Confirmations beyond the ones checked here.',
  ];
  if (rules === 'testnet') items.unshift('Testnet allows minimum-difficulty blocks, so anyone can make headers that pass with a normal computer in minutes. A testnet check proves very little.');
  if (rules === 'regtest') items.unshift('TEST BUILD: headers are checked against regtest rules, which need almost no work.');
  return h('ul', { class: 'plain small not-checked' }, ...items.map((t) => h('li', {}, t)));
}

/** The explainer screen. */
export function verifyView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const network = w.settings.network;
  const rules = rulesFor(network);
  const back = typeof ctx.params.txid === 'string' ? { label: 'Transaction', onClick: () => ctx.go('tx', { txid: ctx.params.txid }) } : { label: w.unlocked ? 'Home' : 'Back', onClick: () => ctx.go(w.unlocked ? 'home' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome') };
  const sec = (title: string, ...items: (string | HTMLElement)[]) => h('section', { class: 'card' }, h('h2', {}, title), ...items.map((t) => (typeof t === 'string' ? h('p', {}, t) : t)));
  const badge = (st: VerifyState, label: string) => h('li', {}, verifyChip(st, network, true), ` ${label}`);
  const fake = (): VerifyDetails => ({ rules, height: 0, claimedConfirmations: 6, merkle: 'ok', headerHash: 'ok', window: 6, linked: 6, pow: { verified: 6, unchecked: 0 }, auxpowBlocks: 0, difficultyRule: 0, checkpoints: [], requests: 0 });
  append(
    ctx.main,
    screenHeader('Verified confirmations', undefined, back),
    TEST_RULES ? h('p', { class: 'test-build' }, 'TEST BUILD: this copy checks testnet headers against regtest rules, for automated tests.') : null,
    sec(
      'What the badge means',
      'Your server tells the wallet when a payment is confirmed. With this check on, your device asks the server for proof and checks the proof itself.',
      h(
        'ul',
        { class: 'plain badge-legend' },
        badge({ state: 'reported' }, 'The server says so. Not checked (the check is off, or has not run yet).'),
        badge({ state: 'checking' }, 'Your device is checking right now.'),
        badge({ state: 'verified', depth: VERIFY_DEPTH, details: fake() }, 'Your device checked the proof for that many blocks.'),
        badge({ state: 'unverified', code: 'withheld', reason: '' }, 'The check could not finish. The reason is on the transaction screen. Nothing is concluded.'),
        badge({ state: 'failed', code: 'pow', reason: '' }, 'The proof does not hold up. Those coins are not counted and cannot be spent.'),
      ),
    ),
    sec(
      'What your device checks',
      h(
        'ol',
        { class: 'small' },
        h('li', {}, 'The transaction is inside the block: its merkle proof leads to the block header.'),
        h('li', {}, 'The block is the one your server named: the header hashes to that block id.'),
        h('li', {}, `The next blocks build on it: up to ${VERIFY_DEPTH} headers in a row, each pointing to the one before by hash.`),
        h('li', {}, 'Each header carries real mining work (scrypt proof of work) for the difficulty it states. For merged-mined blocks, the merged-mining (AuxPoW) proof is checked in full.'),
        h('li', {}, 'Hardcoded checkpoints from Dogecoin Core match, when one is in range. On mainnet, each header must also state at least 1/' + String(FLOOR_DIVISOR) + ' of the difficulty of the newest checkpoint block.'),
      ),
      'So a server can still hide data from you, but it can no longer invent a confirmation without doing real mining work.',
    ),
    sec(
      'What it does not prove',
      notCheckedList(rules),
      'A full node checks all of this. This wallet checks a few headers, so it is a strong spot check, not a full node.',
    ),
    rules === 'testnet'
      ? sec('On testnet the check is weak', 'Testnet rules allow minimum-difficulty blocks whenever a block is late. Anyone can make such headers on a normal computer in minutes. A "Verified (weak)" badge on testnet proves very little. It is there so you can see how the check works.')
      : null,
    sec(
      'Merged-mined blocks and your server',
      'Most Dogecoin blocks are merged-mined with Litecoin. Their proof of work sits in an extra part of the header (AuxPoW). If your server sends headers without that part, the wallet cannot check their work and shows "Not verified".',
    ),
    sec(
      'Limits',
      `Per transaction: at most ${MAX_HEADERS_PER_CHECK} headers. Per unlocked session: at most ${MAX_PROOF_DOWNLOADS_PER_SESSION} proofs and ${MAX_HEADER_DOWNLOADS_PER_SESSION} headers. Large answers are cut off, never downloaded in full. The scrypt work runs in a background worker so the app stays responsive. Results are kept in memory until you lock.`,
    ),
    sec('Turn it off', 'More, then "Confirmation checks". With it off, confirmations are as your server reports them.'),
  );
}
