/**
 * The compute side of "verified confirmations": pure functions over data the page already
 * downloaded, using @dogejs/node/verify. They run in the Web Worker (src/worker/verify-worker.ts) so
 * the scrypt work never blocks the page. No network, no DOM, no storage.
 */

import {
  electrumMerkleRoot,
  getChainParams,
  parseHeaderLoose,
  verifyHeaderChain,
  verifyMerkleBlockProof,
  type AuxPowAvailability,
  type ChainParams,
  type VerifyHeaderChainResult,
} from '@dogejs/node/verify';
import type { Rules } from './policy.js';

export function paramsFor(rules: Rules): ChainParams {
  if (rules !== 'mainnet' && rules !== 'testnet' && rules !== 'regtest') throw new Error('unknown rules');
  return getChainParams(rules);
}

export type InclusionRequest =
  | { kind: 'inclusion'; rules: Rules; txid: string; format: 'merkleblock'; proofHex: string }
  | { kind: 'inclusion'; rules: Rules; txid: string; format: 'electrum'; merkle: string[]; pos: number; headerHex: string };

export type InclusionResult =
  | { ok: true; blockHash: string; prevHash: string; merkleRoot: string; bits: number; time: number; auxpow: AuxPowAvailability; index: number; headerHex: string }
  | { ok: false; code: 'malformed' | 'mismatch'; reason: string };

/** Is `txid` committed to by the header that comes with (or next to) the proof? */
export function checkInclusion(req: InclusionRequest): InclusionResult {
  if (req.format === 'merkleblock') {
    let r;
    try {
      r = verifyMerkleBlockProof(req.proofHex, req.txid);
    } catch (e) {
      // `mismatch`: the proof parsed and proves something else (a lie). Otherwise it is unreadable.
      const reason = (e as { reason?: unknown }).reason;
      return { ok: false, code: reason === 'mismatch' ? 'mismatch' : 'malformed', reason: (e as Error).message };
    }
    const h = r.header;
    const headerHex = bytesHex(r.headerBytes);
    return {
      ok: true,
      blockHash: h.hash,
      prevHash: hex32(h.header.prevHash),
      merkleRoot: hex32(h.header.merkleRoot),
      bits: h.header.bits >>> 0,
      time: h.header.time,
      auxpow: h.auxpow,
      index: r.index,
      headerHex,
    };
  }
  let lh;
  try {
    lh = parseHeaderLoose(req.headerHex);
  } catch (e) {
    return { ok: false, code: 'malformed', reason: `The block header does not parse: ${(e as Error).message}` };
  }
  let root: string;
  try {
    root = electrumMerkleRoot(req.txid, req.merkle, req.pos);
  } catch (e) {
    return { ok: false, code: 'malformed', reason: (e as Error).message };
  }
  if (root !== hex32(lh.header.merkleRoot)) return { ok: false, code: 'mismatch', reason: 'The merkle branch does not lead to the block header\'s merkle root.' };
  return {
    ok: true,
    blockHash: lh.hash,
    prevHash: hex32(lh.header.prevHash),
    merkleRoot: root,
    bits: lh.header.bits >>> 0,
    time: lh.header.time,
    auxpow: lh.auxpow,
    index: req.pos,
    headerHex: req.headerHex.toLowerCase(),
  };
}

function bytesHex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += (b[i] as number).toString(16).padStart(2, '0');
  return s;
}

function hex32(b: Uint8Array): string {
  let s = '';
  for (let i = b.length - 1; i >= 0; i--) s += (b[i] as number).toString(16).padStart(2, '0');
  return s;
}

export interface ChainRequest {
  kind: 'chain';
  rules: Rules;
  /** Hex headers, lowest first. */
  headers: string[];
  firstHeight: number;
  /** Difficulty floor (largest allowed target), mainnet only. */
  maxTarget?: bigint;
  /** Hashes whose proof of work this session already verified. */
  knownValid: string[];
}

export function checkChain(req: ChainRequest): VerifyHeaderChainResult {
  const known = new Set(req.knownValid);
  return verifyHeaderChain(req.headers, {
    network: paramsFor(req.rules),
    firstHeight: req.firstHeight,
    ...(req.maxTarget !== undefined ? { maxTarget: req.maxTarget } : {}),
    allowMissingAuxPow: true,
    knownValid: (h) => known.has(h),
    maxHeaders: 64,
  });
}

export type WorkerRequest = InclusionRequest | ChainRequest;
export type WorkerResult = InclusionResult | VerifyHeaderChainResult;

/** Dispatch used by the worker (and by the in-page verifier in tests). */
export function runJob(req: WorkerRequest): WorkerResult {
  if (req && req.kind === 'inclusion') return checkInclusion(req);
  if (req && req.kind === 'chain') return checkChain(req);
  throw new Error('unknown job');
}
