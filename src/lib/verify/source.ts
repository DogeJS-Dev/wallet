/**
 * Where proofs and headers come from: a tiny Esplora/electrs-doge client for the four routes the
 * check needs. @dogejs/backends 0.2.0 has no client method for them, so this wrapper lives in the
 * wallet behind the ProofSource interface (reported as a gap; it should move to backends).
 *
 * Routes (electrs-doge, src/rest.rs; read from the source, never observed against a live server):
 *   GET /tx/:txid/merkleblock-proof  text: hex CMerkleBlock = block header (as electrs serializes it)
 *                                    + partial merkle tree (rest.rs:930-945, schema.rs:926-937)
 *   GET /tx/:txid/merkle-proof       JSON {block_height, merkle: [hex], pos} (rest.rs:915-928,
 *                                    util/electrum_merkle.rs:6-22, 86-105)
 *   GET /block-height/:height        text: block hash (rest.rs:623-631)
 *   GET /block/:hash/header          text: hex header (rest.rs:655-664, serialize_hex of the header)
 * All four answer 404 when the server does not have the data.
 *
 * Everything here is UNTRUSTED input. Responses are size-capped while they are read (a body larger
 * than the cap is cancelled, never fully downloaded), must have the exact expected form, and the
 * caller verifies their content cryptographically anyway.
 */

import { MAX_HASH_CHARS, MAX_HEADER_CHARS, MAX_JSON_CHARS, MAX_PROOF_CHARS, REQUEST_TIMEOUT_MS } from './policy.js';
import { t } from '../i18n.js';

export type SourceErrorKind = 'network' | 'http' | 'oversized' | 'malformed';

export class SourceError extends Error {
  readonly kind: SourceErrorKind;
  readonly server: string;
  constructor(kind: SourceErrorKind, server: string, message: string) {
    super(message);
    this.name = 'SourceError';
    this.kind = kind;
    this.server = server;
  }
}

export interface ElectrumProof {
  blockHeight: number;
  merkle: string[];
  pos: number;
}

/**
 * The data the check needs. Each method returns null when the server says it does not have it
 * (HTTP 404), and throws SourceError for anything else that is not a valid answer.
 */
export interface ProofSource {
  readonly label: string;
  merkleBlockProof(txid: string, signal?: AbortSignal): Promise<string | null>;
  merkleProof(txid: string, signal?: AbortSignal): Promise<ElectrumProof | null>;
  blockHashAt(height: number, signal?: AbortSignal): Promise<string | null>;
  blockHeader(hash: string, signal?: AbortSignal): Promise<string | null>;
}

const HEX64 = /^[0-9a-f]{64}$/;
const HEX = /^(?:[0-9a-f]{2})+$/;

export type FetchLike = (url: string, init: { signal?: AbortSignal; method?: string; headers?: Record<string, string>; credentials?: 'omit'; cache?: 'no-store'; redirect?: 'error' }) => Promise<Response>;

export interface EsploraProofSourceOptions {
  baseUrl: string;
  label?: string;
  fetch?: FetchLike;
  timeoutMs?: number;
}

/** Reads at most `max` characters of a response body; cancels the download beyond that. */
export async function readCapped(res: Response, max: number, server: string): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new SourceError('oversized', server, t('checksrc.sentAResponseLarger3', { server, max }));
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const tq = await res.text();
    if (tq.length > max) throw new SourceError('oversized', server, t('checksrc.sentAResponseLarger', { server, max }));
    return tq;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder('utf-8', { fatal: false });
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
    if (out.length > max) {
      await reader.cancel().catch(() => undefined);
      throw new SourceError('oversized', server, t('checksrc.sentAResponseLarger2', { server, max }));
    }
  }
  out += dec.decode();
  if (out.length > max) throw new SourceError('oversized', server, t('checksrc.sentAResponseLarger', { server, max }));
  return out;
}

export class EsploraProofSource implements ProofSource {
  readonly label: string;
  readonly #base: string;
  readonly #fetch: FetchLike;
  readonly #timeout: number;

  constructor(o: EsploraProofSourceOptions) {
    this.#base = o.baseUrl.replace(/\/+$/, '');
    this.label = o.label ?? 'server';
    this.#fetch = o.fetch ?? ((u, i) => fetch(u, i));
    this.#timeout = o.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async #get(path: string, max: number, signal?: AbortSignal): Promise<string | null> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.#timeout);
    const onAbort = () => ctl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let res: Response;
      try {
        res = await this.#fetch(this.#base + path, { signal: ctl.signal, method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', headers: { accept: 'text/plain, application/json' } });
      } catch {
        if (signal?.aborted) throw new SourceError('network', this.label, t('checksrc.stopped'));
        throw new SourceError('network', this.label, t('checksrc.couldNotReach', { label: this.label }));
      }
      if (res.status === 404) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      if (res.status !== 200) {
        await res.body?.cancel().catch(() => undefined);
        throw new SourceError('http', this.label, t('checksrc.answeredHttp', { label: this.label, status: res.status }));
      }
      try {
        return await readCapped(res, max, this.label);
      } catch (e) {
        if (e instanceof SourceError) throw e;
        throw new SourceError('network', this.label, t('checksrc.theAnswerFromWas', { label: this.label }));
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async merkleBlockProof(txid: string, signal?: AbortSignal): Promise<string | null> {
    checkHash(txid);
    const tq = await this.#get(`/tx/${txid}/merkleblock-proof`, MAX_PROOF_CHARS, signal);
    if (tq === null) return null;
    const hex = tq.trim().toLowerCase();
    if (!HEX.test(hex) || hex.length < 160) throw new SourceError('malformed', this.label, t('checksrc.sentAMerkleProof3', { label: this.label }));
    return hex;
  }

  async merkleProof(txid: string, signal?: AbortSignal): Promise<ElectrumProof | null> {
    checkHash(txid);
    const tq = await this.#get(`/tx/${txid}/merkle-proof`, MAX_JSON_CHARS, signal);
    if (tq === null) return null;
    let j: unknown;
    try {
      j = JSON.parse(tq);
    } catch {
      throw new SourceError('malformed', this.label, t('checksrc.sentAMerkleProof2', { label: this.label }));
    }
    return parseElectrumProof(j, this.label);
  }

  async blockHashAt(height: number, signal?: AbortSignal): Promise<string | null> {
    if (!Number.isSafeInteger(height) || height < 0) throw new RangeError('bad height');
    const tq = await this.#get(`/block-height/${height}`, MAX_HASH_CHARS, signal);
    if (tq === null) return null;
    const h = tq.trim().toLowerCase();
    if (!HEX64.test(h)) throw new SourceError('malformed', this.label, t('checksrc.sentABlockHash', { label: this.label }));
    return h;
  }

  async blockHeader(hash: string, signal?: AbortSignal): Promise<string | null> {
    checkHash(hash);
    const tq = await this.#get(`/block/${hash}/header`, MAX_HEADER_CHARS, signal);
    if (tq === null) return null;
    const hex = tq.trim().toLowerCase();
    if (!HEX.test(hex) || hex.length < 160) throw new SourceError('malformed', this.label, t('checksrc.sentABlockHeader', { label: this.label }));
    return hex;
  }
}

function checkHash(h: string): void {
  if (typeof h !== 'string' || !HEX64.test(h)) throw new RangeError('bad hash');
}

/** Strict reader of `{ block_height, merkle, pos }`: exactly these keys, sane ranges. */
export function parseElectrumProof(j: unknown, server = 'server'): ElectrumProof {
  const bad = (): never => {
    throw new SourceError('malformed', server, t('checksrc.sentAMerkleProof', { server }));
  };
  if (!j || typeof j !== 'object' || Array.isArray(j)) return bad();
  const o = j as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(',');
  if (keys !== 'block_height,merkle,pos') return bad();
  const { block_height: h, merkle, pos } = o;
  if (!Number.isSafeInteger(h) || (h as number) < 0) return bad();
  if (!Number.isSafeInteger(pos) || (pos as number) < 0) return bad();
  if (!Array.isArray(merkle) || merkle.length > 32 || !merkle.every((m) => typeof m === 'string' && HEX64.test(m))) return bad();
  return { blockHeight: h as number, merkle: [...(merkle as string[])], pos: pos as number };
}

/**
 * Several servers: each request goes to the first server that answers. A 404 or a failure moves
 * on to the next one; null only when every server said "not found". Mixing servers is safe because
 * every piece is verified and the pieces must link up by hash.
 */
export class MultiProofSource implements ProofSource {
  readonly label: string;
  readonly #list: readonly ProofSource[];
  constructor(list: readonly ProofSource[]) {
    if (list.length === 0) throw new RangeError('no servers');
    this.#list = list;
    this.label = list.length === 1 ? list[0]!.label : t('checksrc.yourServers');
  }
  async #first<T>(fn: (s: ProofSource) => Promise<T | null>): Promise<T | null> {
    let err: unknown;
    for (const s of this.#list) {
      try {
        const v = await fn(s);
        if (v !== null) return v;
      } catch (e) {
        err ??= e;
      }
    }
    if (err !== undefined) throw err;
    return null;
  }
  merkleBlockProof(txid: string, signal?: AbortSignal) {
    return this.#first((s) => s.merkleBlockProof(txid, signal));
  }
  merkleProof(txid: string, signal?: AbortSignal) {
    return this.#first((s) => s.merkleProof(txid, signal));
  }
  blockHashAt(height: number, signal?: AbortSignal) {
    return this.#first((s) => s.blockHashAt(height, signal));
  }
  blockHeader(hash: string, signal?: AbortSignal) {
    return this.#first((s) => s.blockHeader(hash, signal));
  }
}
