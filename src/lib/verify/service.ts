/**
 * VerificationService: checks, on this device, the confirmations the server reports.
 *
 * For each confirmed transaction (newest first, coins you hold first):
 * 1. merkle proof: GET /tx/:txid/merkleblock-proof (or /merkle-proof plus the block header). The
 *    worker checks the transaction is in the block's merkle tree. The block must be the one the
 *    server named in your history (same hash).
 * 2. later headers: for min(confirmations, 6) blocks (extended to reach a checkpoint up to 12 blocks
 *    later), GET /block-height/<top> then each header by hash, walking down by previous-block hash
 *    to the transaction's block. Every header must hash to the hash it was asked for.
 * 3. the worker runs verifyHeaderChain: linkage, proof of work of every header against its own
 *    nBits (scrypt; AuxPoW in full where the data is there), nBits within the network limit, the
 *    mainnet difficulty floor, checkpoints and the difficulty rule inside the window.
 *
 * Results: "verified" (N blocks), "unverified" (could not check: the reason says why; nothing is
 * concluded, the coins count as in 0.2.0), or "failed" (the server sent data that contradicts
 * itself or lacks the work it claims: treated as an attack or a broken server).
 *
 * Caps: see policy.ts. Cache: downloaded headers and verified proof-of-work hashes, in memory for
 * the unlocked session; stop() (on lock) forgets everything.
 */

import { getChainParams, lastCheckpoint, parseHeaderLoose, targetOf, type VerifyHeaderChainResult } from '@dogejs/node/verify';
import type { HistoryEntry } from '../history.js';
import type { InclusionResult } from './engine.js';
import {
  FLOOR_DIVISOR,
  MAX_HEADER_DOWNLOADS_PER_SESSION,
  MAX_HEADERS_PER_CHECK,
  MAX_PROOF_DOWNLOADS_PER_SESSION,
  VERIFY_DEPTH,
  type Rules,
} from './policy.js';
import type { Verifier } from './protocol.js';
import { SourceError, type ProofSource } from './source.js';

/** Why a check could not be completed (nothing concluded). */
export type UnverifiedCode = 'withheld' | 'network' | 'malformed' | 'oversized' | 'auxpow-missing' | 'old-block' | 'session-limit' | 'worker';
/** Why a check failed (the server's data is contradictory or lacks the claimed work). */
export type FailedCode = 'merkle' | 'header-hash' | 'linkage' | 'pow' | 'bad-target' | 'below-floor' | 'checkpoint' | 'difficulty-rule' | 'height';

export interface VerifyDetails {
  rules: Rules;
  height: number;
  blockHash?: string;
  claimedConfirmations: number;
  proofFormat?: 'merkleblock' | 'electrum';
  merkle: 'ok' | 'failed' | 'not-checked';
  /** The proof's block header hashes to the block the server listed. */
  headerHash: 'ok' | 'failed' | 'not-checked';
  /** Headers in this check (the transaction's block and the ones after it). */
  window: number;
  /** Headers proven to link by hash (the transaction's block counts as 1). */
  linked: number;
  pow: { verified: number; unchecked: number };
  /** Headers in the window that are merged-mined (AuxPoW flag). */
  auxpowBlocks: number;
  /** Headers whose nBits matched Core's difficulty rule computed from the headers before them. */
  difficultyRule: number;
  /** Checkpoints inside the window that matched. */
  checkpoints: { height: number; hash: string }[];
  /** Mainnet difficulty floor reference, when used. */
  floor?: { height: number; hash: string; divisor: number };
  /** Requests made for this check. */
  requests: number;
}

export type VerifyState =
  | { state: 'reported' }
  | { state: 'checking' }
  | { state: 'verified'; depth: number; details: VerifyDetails }
  | { state: 'unverified'; code: UnverifiedCode; reason: string; details?: VerifyDetails }
  | { state: 'failed'; code: FailedCode; reason: string; details?: VerifyDetails };

export interface ServiceLimits {
  depth: number;
  headersPerCheck: number;
  headerDownloads: number;
  proofDownloads: number;
}

export const DEFAULT_LIMITS: ServiceLimits = {
  depth: VERIFY_DEPTH,
  headersPerCheck: MAX_HEADERS_PER_CHECK,
  headerDownloads: MAX_HEADER_DOWNLOADS_PER_SESSION,
  proofDownloads: MAX_PROOF_DOWNLOADS_PER_SESSION,
};

export interface ServiceOptions {
  rules: Rules;
  verifier: Verifier;
  source: ProofSource;
  limits?: Partial<ServiceLimits>;
  onChange?: () => void;
  /**
   * Tests only: the block used as the mainnet difficulty-floor reference instead of the newest
   * hardcoded checkpoint (its header must still hash to this hash). Never set by the app.
   */
  floorReference?: { height: number; hash: string };
}

class Outcome extends Error {
  readonly result: VerifyState;
  constructor(result: VerifyState) {
    super('outcome');
    this.result = result;
  }
}

class Stopped extends Error {}

const HEX64 = /^[0-9a-f]{64}$/;

export class VerificationService {
  readonly rules: Rules;
  readonly limits: ServiceLimits;
  readonly #verifier: Verifier;
  readonly #source: ProofSource;
  readonly #onChange: (() => void) | undefined;
  readonly #floorRef: { height: number; hash: string } | undefined;
  readonly #states = new Map<string, { key: string; state: VerifyState }>();
  readonly #entries = new Map<string, HistoryEntry>();
  readonly #headers = new Map<string, string>();
  readonly #pow = new Set<string>();
  readonly #checkpointBits = new Map<number, number>();
  #queue: string[] = [];
  #running: Promise<void> | undefined;
  #abort = new AbortController();
  #stopped = false;
  /** Downloads this session. */
  readonly counts = { proofs: 0, headers: 0, hashes: 0 };

  constructor(o: ServiceOptions) {
    this.rules = o.rules;
    this.limits = { ...DEFAULT_LIMITS, ...o.limits };
    this.#verifier = o.verifier;
    this.#source = o.source;
    this.#onChange = o.onChange;
    this.#floorRef = o.floorReference;
  }

  /** Current state of a transaction (reported by server until a check ran). */
  stateOf(txid: string): VerifyState {
    return this.#states.get(txid)?.state ?? { state: 'reported' };
  }

  /** Every state, by txid. */
  states(): Record<string, VerifyState> {
    return Object.fromEntries([...this.#states].map(([k, v]) => [k, v.state]));
  }

  /** Transactions whose verification FAILED: their coins must not be counted or spent. */
  failedTxids(): Set<string> {
    return new Set([...this.#states].filter(([, v]) => v.state.state === 'failed').map(([k]) => k));
  }

  /** Cached headers and verified proof-of-work hashes (for tests and the detail view). */
  cacheSize(): { headers: number; pow: number } {
    return { headers: this.#headers.size, pow: this.#pow.size };
  }

  #key(e: HistoryEntry): string {
    return `${e.blockHash ?? ''}:${e.height}:${Math.min(e.confirmations, this.limits.depth)}`;
  }

  /**
   * Called after every refresh with the new history. Queues the transactions whose block or
   * verifiable depth changed. `priority` (txids of coins you hold) are checked first.
   */
  update(history: readonly HistoryEntry[], priority: ReadonlySet<string> = new Set()): void {
    if (this.#stopped) return;
    const seen = new Set<string>();
    const todo: HistoryEntry[] = [];
    for (const e of history) {
      seen.add(e.txid);
      if (!e.confirmed || e.height === undefined || e.confirmations < 1 || e.flag === 'dropped') {
        if (this.#states.delete(e.txid)) this.#changed();
        this.#entries.delete(e.txid);
        continue;
      }
      this.#entries.set(e.txid, e);
      const key = this.#key(e);
      const cur = this.#states.get(e.txid);
      if (cur && cur.key === key) continue;
      // A failure stays for the session for the same block: no retry storms against a lying server.
      if (cur && cur.state.state === 'failed' && cur.key.split(':').slice(0, 2).join(':') === key.split(':').slice(0, 2).join(':')) continue;
      todo.push(e);
    }
    for (const id of [...this.#states.keys()]) {
      if (!seen.has(id)) {
        this.#states.delete(id);
        this.#entries.delete(id);
        this.#changed();
      }
    }
    todo.sort((a, b) => Number(priority.has(b.txid)) - Number(priority.has(a.txid)));
    for (const e of todo) if (!this.#queue.includes(e.txid)) this.#queue.push(e.txid);
    this.#pump();
  }

  /** Resolves when the queue is empty (tests). */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  /** Stops everything and forgets every cached header and result (on lock). */
  stop(): void {
    this.#stopped = true;
    this.#abort.abort();
    this.#queue = [];
    this.#states.clear();
    this.#entries.clear();
    this.#headers.clear();
    this.#pow.clear();
    this.#checkpointBits.clear();
    this.#verifier.reset();
  }

  #changed(): void {
    this.#onChange?.();
  }

  #set(txid: string, key: string, state: VerifyState): void {
    this.#states.set(txid, { key, state });
    this.#changed();
  }

  #pump(): void {
    if (this.#running || this.#stopped) return;
    this.#running = (async () => {
      while (this.#queue.length > 0 && !this.#stopped) {
        const txid = this.#queue.shift()!;
        const e = this.#entries.get(txid);
        if (!e) continue;
        const key = this.#key(e);
        this.#set(txid, key, { state: 'checking' });
        let result: VerifyState;
        try {
          result = await this.check(e);
        } catch (err) {
          if (err instanceof Stopped || this.#stopped) return;
          result = { state: 'unverified', code: 'worker', reason: 'The check stopped unexpectedly.' };
        }
        if (this.#stopped) return;
        // The entry may have changed while this ran; keep the result only if it still applies.
        const now = this.#entries.get(txid);
        if (now && this.#key(now) === key) this.#set(txid, key, result);
        else if (now) this.#queue.push(txid);
      }
    })().finally(() => {
      this.#running = undefined;
    });
  }

  /* ---------------------------------------------------------------- one check */

  /** Runs one full check for a confirmed history entry. Never throws for bad server data. */
  async check(e: HistoryEntry): Promise<VerifyState> {
    const H = e.height;
    if (!e.confirmed || H === undefined || e.confirmations < 1) return { state: 'reported' };
    const claimed = e.confirmations;
    const details: VerifyDetails = {
      rules: this.rules,
      height: H,
      ...(e.blockHash ? { blockHash: e.blockHash } : {}),
      claimedConfirmations: claimed,
      merkle: 'not-checked',
      headerHash: 'not-checked',
      window: 0,
      linked: 0,
      pow: { verified: 0, unchecked: 0 },
      auxpowBlocks: 0,
      difficultyRule: 0,
      checkpoints: [],
      requests: 0,
    };
    const unverified = (code: UnverifiedCode, reason: string): never => {
      throw new Outcome({ state: 'unverified', code, reason, details: { ...details } });
    };
    const failed = (code: FailedCode, reason: string): never => {
      throw new Outcome({ state: 'failed', code, reason, details: { ...details } });
    };
    try {
      return await this.#check(e, H, claimed, details, unverified, failed);
    } catch (err) {
      if (err instanceof Outcome) return err.result;
      if (err instanceof Stopped) throw err;
      if (err instanceof SourceError) {
        if (this.#abort.signal.aborted) throw new Stopped();
        if (err.kind === 'oversized') return { state: 'unverified', code: 'oversized', reason: `${err.message} The wallet never downloads more than its limits.`, details };
        if (err.kind === 'malformed') return { state: 'unverified', code: 'malformed', reason: err.message, details };
        return { state: 'unverified', code: 'network', reason: err.message, details };
      }
      if (this.#abort.signal.aborted) throw new Stopped();
      const msg = err instanceof Error ? err.message : 'failed';
      return { state: 'unverified', code: 'worker', reason: `The check could not run on this device (${msg}).`, details };
    }
  }

  async #check(
    e: HistoryEntry,
    H: number,
    claimed: number,
    details: VerifyDetails,
    unverified: (code: UnverifiedCode, reason: string) => never,
    failed: (code: FailedCode, reason: string) => never,
  ): Promise<VerifyState> {
    const signal = this.#abort.signal;
    const params = getChainParams(this.rules);
    const depth = Math.min(claimed, this.limits.depth);
    // A checkpoint at or after the block, within reach and within the claimed depth: include it.
    const cpAfter = params.checkpoints.find((c) => c.height >= H && c.height - H + 1 <= Math.min(claimed, this.limits.headersPerCheck));
    const window = Math.min(this.limits.headersPerCheck, Math.max(depth, cpAfter ? cpAfter.height - H + 1 : 0));
    details.window = window;

    // Difficulty floor (mainnet, blocks after the newest checkpoint).
    let maxTarget: bigint | undefined;
    let oldBlock = false;
    if (this.rules === 'mainnet') {
      const last = this.#floorRef ?? lastCheckpoint(params);
      if (H > last.height) {
        const bits = await this.#checkpointBitsFor(last.height, last.hash, details, unverified, failed);
        const t = targetOf(bits);
        if (t === undefined) return failed('checkpoint', 'The checkpoint header the server sent has an invalid target.');
        maxTarget = t * FLOOR_DIVISOR;
        if (maxTarget > params.powLimit) maxTarget = params.powLimit;
        details.floor = { height: last.height, hash: last.hash, divisor: Number(FLOOR_DIVISOR) };
      } else if (!cpAfter) {
        oldBlock = true;
      }
    }

    // 1. merkle proof
    const inc = await this.#inclusion(e, H, details, unverified, failed);
    details.merkle = 'ok';
    if (e.blockHash && inc.blockHash !== e.blockHash.toLowerCase()) {
      details.headerHash = 'failed';
      return failed('header-hash', `The proof's block header hashes to ${inc.blockHash}, but the server listed this transaction in block ${e.blockHash}.`);
    }
    details.headerHash = 'ok';
    details.blockHash = inc.blockHash;
    this.#headers.set(inc.blockHash, inc.headerHex);

    // 2. later headers, walking down from the top of the window by previous-block hash
    const list: string[] = new Array(window);
    list[0] = inc.headerHex;
    if (window > 1) {
      const topHeight = H + window - 1;
      if (this.counts.hashes >= this.limits.headerDownloads) return unverified('session-limit', 'This session has reached its download limit for checks. Lock and unlock to check more.');
      this.counts.hashes++;
      details.requests++;
      const top = await this.#source.blockHashAt(topHeight, signal);
      if (top === null) return unverified('withheld', `The server did not give the block at height ${topHeight}, so the confirmations after this block could not be checked.`);
      let want = top;
      for (let k = window - 1; k >= 1; k--) {
        const hex = await this.#header(want, details, unverified);
        let lh;
        try {
          lh = parseHeaderLoose(hex);
        } catch {
          return unverified('malformed', `The server sent a block header that cannot be read (block ${want}).`);
        }
        if (lh.hash !== want) {
          this.#headers.delete(want);
          return failed('header-hash', `The server sent a header for block ${want} that hashes to ${lh.hash}.`);
        }
        list[k] = hex;
        want = hashHex(lh.header.prevHash);
      }
      if (want !== inc.blockHash) {
        return failed('linkage', `The block after this transaction's block does not point back to it (it points to ${want}).`);
      }
    }
    details.linked = window;

    // 3. proof of work, targets, floor, checkpoints and the difficulty rule, in the worker
    const res: VerifyHeaderChainResult = await this.#verifier.chain({ rules: this.rules, headers: list, firstHeight: H, ...(maxTarget !== undefined ? { maxTarget } : {}), knownValid: [...this.#pow] });
    if (!res.ok) {
      details.pow.verified = res.headers.filter((h) => h.pow !== 'unchecked').length;
      switch (res.code) {
        case 'linkage':
          return failed('linkage', res.reason);
        case 'bad-target':
          return failed('bad-target', `${res.reason} A real block cannot have that.`);
        case 'pow':
          return failed('pow', `${res.reason} The block does not carry the work it claims.`);
        case 'below-floor':
          return failed('below-floor', `${res.reason} Real mainnet blocks need far more work.`);
        case 'checkpoint':
          return failed('checkpoint', res.reason);
        case 'difficulty-rule':
          return failed('difficulty-rule', res.reason);
        case 'malformed':
          return unverified('malformed', res.reason);
        default:
          return unverified('malformed', res.reason);
      }
    }
    for (const h of res.headers) if (h.pow !== 'unchecked') this.#pow.add(h.hash);
    details.pow = { verified: res.powVerified, unchecked: res.powUnchecked };
    details.auxpowBlocks = res.headers.filter((h) => h.auxpow !== 'absent').length;
    details.difficultyRule = res.headers.filter((h) => h.difficultyRule === 'ok').length;
    details.checkpoints = res.checkpoints.map((c) => ({ height: c.height, hash: c.hash }));
    if (res.powUnchecked > 0) {
      return unverified(
        'auxpow-missing',
        `Proof of work could not be checked for ${res.powUnchecked} of ${window} block${window === 1 ? '' : 's'}: ${res.powUnchecked === 1 ? 'it is' : 'they are'} merged-mined and the server sent the headers without their AuxPoW data. The merkle proof and the links between blocks did check out.`,
      );
    }
    if (oldBlock) {
      return unverified('old-block', 'This block is older than the newest checkpoint, and no checkpoint is close enough after it to anchor the check. The proof of work checked out, but its difficulty could not be bounded.');
    }
    return { state: 'verified', depth: window, details: { ...details } };
  }

  async #inclusion(
    e: HistoryEntry,
    H: number,
    details: VerifyDetails,
    unverified: (code: UnverifiedCode, reason: string) => never,
    failed: (code: FailedCode, reason: string) => never,
  ): Promise<InclusionResult & { ok: true }> {
    const signal = this.#abort.signal;
    if (this.counts.proofs >= this.limits.proofDownloads) return unverified('session-limit', 'This session has reached its download limit for checks. Lock and unlock to check more.');
    this.counts.proofs++;
    details.requests++;
    const hex = await this.#source.merkleBlockProof(e.txid, signal);
    let inc: InclusionResult;
    if (hex !== null) {
      details.proofFormat = 'merkleblock';
      inc = await this.#verifier.inclusion({ rules: this.rules, txid: e.txid, format: 'merkleblock', proofHex: hex });
    } else {
      details.requests++;
      const ep = await this.#source.merkleProof(e.txid, signal);
      if (ep === null) return unverified('withheld', 'The server did not send a merkle proof for this transaction.');
      details.proofFormat = 'electrum';
      if (ep.blockHeight !== H) {
        details.merkle = 'failed';
        return failed('height', `The server's proof puts this transaction at height ${ep.blockHeight}, but its history says ${H}.`);
      }
      let hash = e.blockHash?.toLowerCase();
      if (!hash || !HEX64.test(hash)) {
        details.requests++;
        const h = await this.#source.blockHashAt(H, signal);
        if (h === null) return unverified('withheld', `The server did not give the block at height ${H}.`);
        hash = h;
      }
      const headerHex = await this.#header(hash, details, unverified);
      inc = await this.#verifier.inclusion({ rules: this.rules, txid: e.txid, format: 'electrum', merkle: ep.merkle, pos: ep.pos, headerHex });
      if (inc.ok && inc.blockHash !== hash) {
        this.#headers.delete(hash);
        details.headerHash = 'failed';
        return failed('header-hash', `The server sent a header for block ${hash} that hashes to ${inc.blockHash}.`);
      }
    }
    if (!inc.ok) {
      if (inc.code === 'mismatch') {
        details.merkle = 'failed';
        return failed('merkle', `The merkle proof does not tie this transaction to the block: ${inc.reason}`);
      }
      return unverified('malformed', `The merkle proof could not be read: ${inc.reason}`);
    }
    return inc;
  }

  async #header(hash: string, details: VerifyDetails, unverified: (code: UnverifiedCode, reason: string) => never): Promise<string> {
    const hit = this.#headers.get(hash);
    if (hit) return hit;
    if (this.counts.headers >= this.limits.headerDownloads) return unverified('session-limit', 'This session has reached its download limit for checks. Lock and unlock to check more.');
    this.counts.headers++;
    details.requests++;
    const hex = await this.#source.blockHeader(hash, this.#abort.signal);
    if (hex === null) return unverified('withheld', `The server did not send the header of block ${hash}.`);
    this.#headers.set(hash, hex);
    return hex;
  }

  async #checkpointBitsFor(
    height: number,
    hash: string,
    details: VerifyDetails,
    unverified: (code: UnverifiedCode, reason: string) => never,
    failed: (code: FailedCode, reason: string) => never,
  ): Promise<number> {
    const cached = this.#checkpointBits.get(height);
    if (cached !== undefined) return cached;
    const hex = await this.#header(hash, details, unverified);
    let lh;
    try {
      lh = parseHeaderLoose(hex);
    } catch {
      this.#headers.delete(hash);
      return unverified('malformed', 'The server sent a checkpoint header that cannot be read.');
    }
    if (lh.hash !== hash) {
      this.#headers.delete(hash);
      return failed('checkpoint', `The server sent a header for checkpoint ${height} that hashes to ${lh.hash} instead of ${hash}.`);
    }
    this.#checkpointBits.set(height, lh.header.bits >>> 0);
    return lh.header.bits >>> 0;
  }
}

function hashHex(internal: Uint8Array): string {
  let s = '';
  for (let i = internal.length - 1; i >= 0; i--) s += (internal[i] as number).toString(16).padStart(2, '0');
  return s;
}
