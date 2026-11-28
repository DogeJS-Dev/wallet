/**
 * 0.3.0 verified confirmations: the verification service against real mainnet headers (node
 * package test data) and a self-mined regtest-style chain, a lying server in every way, caps,
 * caching, worker messaging with a fake worker, and the strict fetch wrapper.
 */
import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes, parseBlockHeader, serializePureHeader } from '@dogejs/node/verify';
import type { HistoryEntry } from '../src/lib/history.js';
import { handleWorkerMessage, InlineVerifier, VerifierError, WorkerVerifier, type WorkerLike } from '../src/lib/verify/protocol.js';
import { VerificationService, type VerifyState } from '../src/lib/verify/service.js';
import { EsploraProofSource, MultiProofSource, parseElectrumProof, SourceError, type FetchLike, type ProofSource } from '../src/lib/verify/source.js';
import { rulesFor, TEST_RULES, VERIFY_DEPTH } from '../src/lib/verify/policy.js';
import { FakeProofServer, mine, realBlocks, realChain, SyntheticChain, txidN, type Block } from './fake-proofs.js';

function entry(txid: string, b: { height: number; hash: string }, confirmations: number, over: Partial<HistoryEntry> = {}): HistoryEntry {
  return { txid, kind: 'receive', net: 1n, received: 1n, spent: 0n, toOthers: 0n, counterparties: [], confirmed: true, height: b.height, blockHash: b.hash, confirmations, ...over };
}

function service(source: ProofSource, rules: 'mainnet' | 'testnet' | 'regtest' = 'regtest', extra: Partial<ConstructorParameters<typeof VerificationService>[0]> = {}) {
  const verifier = new InlineVerifier();
  const svc = new VerificationService({ rules, verifier, source, ...extra });
  return { svc, verifier };
}

const st = (s: VerifyState) => (s.state === 'verified' ? `verified:${s.depth}` : s.state === 'failed' || s.state === 'unverified' ? `${s.state}:${s.code}` : s.state);

describe('policy', () => {
  it('production rules follow the wallet network; no test rules in unit tests', () => {
    expect(TEST_RULES).toBe('');
    expect(rulesFor('mainnet')).toBe('mainnet');
    expect(rulesFor('testnet')).toBe('testnet');
  });
});

describe('real mainnet headers (node package test data)', () => {
  const real = realBlocks();
  const at = (h: number) => real.find((b) => b.height === h)!;

  it('a tx in block 371,335 with 3 confirmations: verified, anchored to checkpoint 371,337 (an AuxPoW block, checked in full)', async () => {
    const { blocks } = realChain([371335, 371336, 371337]);
    const server = new FakeProofServer(() => blocks);
    const { svc } = service(server, 'mainnet');
    const txid = at(371335).txids[2]!;
    const r = await svc.check(entry(txid, blocks[0]!, 3));
    expect(st(r)).toBe('verified:3');
    if (r.state !== 'verified') return;
    expect(r.details.checkpoints).toEqual([{ height: 371337, hash: at(371337).hash }]);
    expect(r.details.auxpowBlocks).toBe(1);
    expect(r.details.pow).toEqual({ verified: 3, unchecked: 0 });
    expect(r.details.difficultyRule).toBe(1); // 371337 from 371335 + 371336 (DigiShield)
    expect(r.details.merkle).toBe('ok');
    expect(r.details.headerHash).toBe('ok');
    expect(r.details.requests).toBe(4); // proof, hash at 371337, two headers
  });

  it('a tx in the merged-mined checkpoint block 371,337 itself: verified (1 block), AuxPoW present and checked', async () => {
    const { blocks } = realChain([371337]);
    const { svc } = service(new FakeProofServer(() => blocks), 'mainnet');
    const r = await svc.check(entry(at(371337).txids[0]!, blocks[0]!, 1));
    expect(st(r)).toBe('verified:1');
    if (r.state === 'verified') expect(r.details.auxpowBlocks).toBe(1);
  });

  it('a tx in 144,998 anchored to checkpoint 145,000 (first DigiShield block): verified 3, difficulty rule checked', async () => {
    const { blocks } = realChain([144998, 144999, 145000]);
    const { svc } = service(new FakeProofServer(() => blocks), 'mainnet');
    const r = await svc.check(entry(at(144998).txids[5]!, blocks[0]!, 3));
    expect(st(r)).toBe('verified:3');
    if (r.state === 'verified') expect(r.details.checkpoints.map((c) => c.height)).toEqual([145000]);
  });

  it('an old block with no checkpoint in reach: proof of work checks out, but "could not verify (old block)"', async () => {
    const { blocks } = realChain([200000]);
    const { svc } = service(new FakeProofServer(() => blocks), 'mainnet');
    const r = await svc.check(entry(at(200000).txids[0]!, blocks[0]!, 1));
    expect(st(r)).toBe('unverified:old-block');
    if (r.state === 'unverified') expect(r.details?.pow.verified).toBe(1);
  });

  it('a merged-mined block whose AuxPoW the server strips: merkle ok, proof of work NOT claimed ("auxpow-missing")', async () => {
    const { blocks } = realChain([371337]);
    const server = new FakeProofServer(() => blocks);
    server.lie = 'strip-auxpow';
    const { svc } = service(server, 'mainnet');
    const r = await svc.check(entry(at(371337).txids[1]!, blocks[0]!, 1));
    expect(st(r)).toBe('unverified:auxpow-missing');
    if (r.state === 'unverified') {
      expect(r.details?.merkle).toBe('ok');
      expect(r.details?.pow).toEqual({ verified: 0, unchecked: 1 });
      expect(r.reason).toMatch(/could not be checked/);
    }
  });

  it('a tampered real header (nonce changed) served for the next block: FAILED (header does not hash to the block named)', async () => {
    const { blocks } = realChain([371335, 371336, 371337]);
    const server = new FakeProofServer(() => blocks);
    const raw = hexToBytes(at(371336).rawHeader);
    raw[79] = (raw[79] as number) ^ 1;
    server.overrides.set(at(371336).hash, bytesToHex(raw));
    const { svc } = service(server, 'mainnet');
    expect(st(await svc.check(entry(at(371335).txids[0]!, blocks[0]!, 3)))).toBe('failed:header-hash');
  });

  it('mainnet difficulty floor (reference: real block 5,000,000): a real recent header passes, a real 2015 header presented as recent FAILS', async () => {
    const ref = { height: 5_000_000, hash: at(5000000).hash };
    const { blocks } = realChain([5000000, 5322720, 1000000]);
    const server = new FakeProofServer(() => blocks);
    const { svc } = service(server, 'mainnet', { floorReference: ref });
    const ok = await svc.check(entry(at(5322720).txids[0]!, blocks[1]!, 1));
    expect(st(ok)).toBe('verified:1');
    if (ok.state === 'verified') expect(ok.details.floor).toEqual({ height: 5_000_000, hash: ref.hash, divisor: 16 });
    // Block 1,000,000 has real proof of work, but ~700x less than 5,000,000: claimed at a recent height it fails.
    const lie = { height: 5_100_000, hash: at(1000000).hash };
    const bad = await svc.check(entry(at(1000000).txids[3]!, lie, 1));
    expect(st(bad)).toBe('failed:below-floor');
  });

  it('the floor reference must hash to the checkpoint: a server that sends another header for it FAILS; withholding it is "could not verify"', async () => {
    const { blocks } = realChain([5000000, 5322720]);
    const server = new FakeProofServer(() => blocks);
    server.overrides.set(at(5000000).hash, at(5322720).rawHeader);
    const { svc } = service(server, 'mainnet', { floorReference: { height: 5_000_000, hash: at(5000000).hash } });
    expect(st(await svc.check(entry(at(5322720).txids[0]!, blocks[1]!, 1)))).toBe('failed:checkpoint');
    // The newest real checkpoint (5,050,000) is not in the test data: the server cannot provide it.
    const { svc: svc2 } = service(new FakeProofServer(() => blocks), 'mainnet');
    expect(st(await svc2.check(entry(at(5322720).txids[0]!, blocks[1]!, 1)))).toBe('unverified:withheld');
  });
});

describe('synthetic regtest chain (self-mined, real scrypt at the regtest target)', () => {
  function setup(n = 10) {
    const chain = new SyntheticChain(1000);
    const ours = [txidN(), txidN(), txidN()];
    chain.add([txidN(), ours[0]!, txidN()]);
    chain.add([ours[1]!, ours[2]!]);
    for (let i = 2; i < n; i++) chain.add();
    const server = new FakeProofServer(() => chain.blocks);
    return { chain, ours, server };
  }

  it('honest server: verified for min(confirmations, 6) blocks; requests = proof + hash + headers', async () => {
    const { chain, ours, server } = setup();
    const { svc } = service(server);
    const e = entry(ours[0]!, chain.find(ours[0]!)!, chain.confirmations(ours[0]!));
    expect(e.confirmations).toBe(10);
    const r = await svc.check(e);
    expect(st(r)).toBe(`verified:${VERIFY_DEPTH}`);
    if (r.state === 'verified') {
      expect(r.details.requests).toBe(1 + 1 + 5);
      expect(r.details.linked).toBe(6);
      expect(r.details.difficultyRule).toBe(4);
      expect(r.details.claimedConfirmations).toBe(10);
    }
    expect(st(await service(server).svc.check({ ...e, confirmations: 2 }))).toBe('verified:2');
    expect(st(await service(server).svc.check({ ...e, confirmations: 1 }))).toBe('verified:1');
  });

  it('caching: a second tx in a nearby block reuses headers and skips scrypt for headers already verified', async () => {
    const { chain, ours, server } = setup();
    const { svc } = service(server);
    await svc.check(entry(ours[0]!, chain.find(ours[0]!)!, 6));
    const before = server.calls.header ?? 0;
    const r = await svc.check(entry(ours[1]!, chain.find(ours[1]!)!, 6));
    expect(st(r)).toBe('verified:6');
    expect((server.calls.header ?? 0) - before).toBe(1); // only the one new block at the top
    expect(svc.cacheSize().pow).toBe(7);
  });

  it('confirmations growing 3 -> 6 re-check through update(): only the new headers are downloaded', async () => {
    const { chain, ours, server } = setup();
    const { svc } = service(server);
    const b = chain.find(ours[0]!)!;
    svc.update([entry(ours[0]!, b, 3)]);
    await svc.idle();
    expect(st(svc.stateOf(ours[0]!))).toBe('verified:3');
    const h0 = server.calls.header ?? 0;
    svc.update([entry(ours[0]!, b, 3)]); // same key: nothing to do
    await svc.idle();
    expect(server.calls.header ?? 0).toBe(h0);
    svc.update([entry(ours[0]!, b, 9)]);
    await svc.idle();
    expect(st(svc.stateOf(ours[0]!))).toBe('verified:6');
    expect((server.calls.header ?? 0) - h0).toBe(3);
  });

  it('lies, each caught: wrong merkle root, proof for another tx, header swap, wrong listed block, broken linkage', async () => {
    const { chain, ours } = setup();
    const b = chain.find(ours[0]!)!;
    const e = entry(ours[0]!, b, 4);
    for (const [lie, want] of [
      ['wrong-root', 'failed:merkle'],
      ['other-tx', 'failed:merkle'],
      ['header-swap', 'failed:header-hash'],
    ] as const) {
      const s = new FakeProofServer(() => chain.blocks);
      s.lie = lie;
      expect(`${lie} -> ${st(await service(s).svc.check(e))}`).toBe(`${lie} -> ${want}`);
    }
    // The proof's block is not the block the server's history named.
    const s1 = new FakeProofServer(() => chain.blocks);
    expect(st(await service(s1).svc.check({ ...e, blockHash: chain.blocks[5]!.hash }))).toBe('failed:header-hash');
    // Broken linkage: the server's "next blocks" are a different chain that does not point back.
    const other = new SyntheticChain(1001, new Uint8Array(32).fill(5));
    for (let i = 0; i < 5; i++) other.add();
    const s2 = new FakeProofServer(() => [chain.blocks[0]!, ...other.blocks]);
    expect(st(await service(s2).svc.check(e))).toBe('failed:linkage');
  });

  it('insufficient work: a header whose scrypt hash misses its target FAILS; so does a target easier than the rules allow', async () => {
    const chain = new SyntheticChain(500);
    const t = txidN();
    chain.add([t]);
    chain.add([], { badPow: true });
    const r = await service(new FakeProofServer(() => chain.blocks)).svc.check(entry(t, chain.blocks[0]!, 2));
    expect(st(r)).toBe('failed:pow');
    if (r.state === 'failed') expect(r.reason).toMatch(/does not carry the work/);
    // The same honest regtest chain checked with TESTNET rules: the target is above testnet's limit.
    const c2 = new SyntheticChain(500);
    const t2 = txidN();
    c2.add([t2]);
    expect(st(await service(new FakeProofServer(() => c2.blocks), 'testnet').svc.check(entry(t2, c2.blocks[0]!, 1)))).toBe('failed:bad-target');
  });

  it('difficulty rule: a later header mined at another (valid) target FAILS', async () => {
    const chain = new SyntheticChain(500);
    const t = txidN();
    chain.add([t]);
    chain.add();
    chain.add([], { bits: 0x207ffff0 });
    expect(st(await service(new FakeProofServer(() => chain.blocks)).svc.check(entry(t, chain.blocks[0]!, 3)))).toBe('failed:difficulty-rule');
  });

  it('withholding and broken data are "could not verify", never "failed": no proof, no headers, no hash, truncated proof, garbage header', async () => {
    const { chain, ours } = setup();
    const e = entry(ours[0]!, chain.find(ours[0]!)!, 4);
    for (const [lie, want] of [
      ['withhold-proof', 'unverified:withheld'],
      ['withhold-headers', 'unverified:withheld'],
      ['withhold-height', 'unverified:withheld'],
      ['truncate-proof', 'unverified:malformed'],
      ['garbage-header', 'unverified:malformed'],
    ] as const) {
      const s = new FakeProofServer(() => chain.blocks);
      s.lie = lie;
      expect(`${lie} -> ${st(await service(s).svc.check(e))}`).toBe(`${lie} -> ${want}`);
    }
  });

  it('electrum-style /merkle-proof when /merkleblock-proof is missing: verified; a height that contradicts the history FAILS', async () => {
    const { chain, ours } = setup();
    const s = new FakeProofServer(() => chain.blocks);
    s.electrumOnly = true;
    const e = entry(ours[2]!, chain.find(ours[2]!)!, 3);
    const r = await service(s).svc.check(e);
    expect(st(r)).toBe('verified:3');
    if (r.state === 'verified') expect(r.details.proofFormat).toBe('electrum');
    s.electrumHeight = e.height! + 1;
    expect(st(await service(s).svc.check(e))).toBe('failed:height');
  });

  it('caps: proofs and headers per session; per-check window never exceeds the limit', async () => {
    const { chain, ours, server } = setup(30);
    const { svc } = service(server, 'regtest', { limits: { proofDownloads: 2 } });
    for (const t of ours.slice(0, 2)) expect(st(await svc.check(entry(t, chain.find(t)!, 3)))).toBe('verified:3');
    expect(st(await svc.check(entry(ours[2]!, chain.find(ours[2]!)!, 3)))).toBe('unverified:session-limit');
    const s2 = new FakeProofServer(() => chain.blocks);
    const { svc: v2 } = service(s2, 'regtest', { limits: { headerDownloads: 2 } });
    expect(st(await v2.check(entry(ours[0]!, chain.find(ours[0]!)!, 6)))).toBe('unverified:session-limit');
    const s3 = new FakeProofServer(() => chain.blocks);
    const { svc: v3 } = service(s3, 'regtest', { limits: { depth: 50, headersPerCheck: 12 } });
    const r = await v3.check(entry(ours[0]!, chain.find(ours[0]!)!, 30));
    expect(st(r)).toBe('verified:12');
    expect(s3.calls.header).toBe(11);
  });

  it('update(): coins you hold first, failures are sticky for the same block, dropped/unconfirmed entries are cleared, stop() forgets everything', async () => {
    const { chain, ours } = setup();
    const s = new FakeProofServer(() => chain.blocks);
    const order: string[] = [];
    const orig = s.merkleBlockProof.bind(s);
    s.merkleBlockProof = async (t) => {
      order.push(t);
      return orig(t);
    };
    const changes: number[] = [];
    const verifier = new InlineVerifier();
    const svc = new VerificationService({ rules: 'regtest', verifier, source: s, onChange: () => changes.push(1) });
    const es = ours.map((t) => entry(t, chain.find(t)!, 2));
    svc.update(es, new Set([ours[2]!]));
    await svc.idle();
    expect(order[0]).toBe(ours[2]);
    expect(Object.values(svc.states()).map(st)).toEqual(['verified:2', 'verified:2', 'verified:2']);
    expect(changes.length).toBeGreaterThanOrEqual(6); // checking + result for each
    // A failure is sticky: no retry against the same block.
    s.lie = 'wrong-root';
    svc.update([{ ...es[0]!, confirmations: 3 }]);
    await svc.idle();
    expect(st(svc.stateOf(ours[0]!))).toBe('failed:merkle');
    expect(svc.failedTxids()).toEqual(new Set([ours[0]]));
    const n = order.length;
    s.lie = 'none';
    svc.update([{ ...es[0]!, confirmations: 4 }]);
    await svc.idle();
    expect(order.length).toBe(n);
    // ...but a reorg to another block is checked again.
    svc.update([{ ...es[0]!, blockHash: chain.blocks[1]!.hash, height: chain.blocks[1]!.height }]);
    await svc.idle();
    expect(st(svc.stateOf(ours[0]!))).toBe('failed:header-hash'); // its proof is for another block
    svc.update([{ ...es[1]!, confirmed: false, confirmations: 0 }]);
    expect(svc.stateOf(ours[1]!).state).toBe('reported');
    svc.stop();
    expect(svc.states()).toEqual({});
    expect(svc.cacheSize()).toEqual({ headers: 0, pow: 0 });
  });
});

describe('worker messaging (fake worker running the real worker handler)', () => {
  class FakeWorker implements WorkerLike {
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onerror: ((ev: unknown) => void) | null = null;
    posted: unknown[] = [];
    terminated = false;
    silent = false;
    postMessage(m: unknown): void {
      this.posted.push(m);
      if (this.silent) return;
      // Structured clone like a real worker boundary.
      const data = structuredClone(m);
      setTimeout(() => handleWorkerMessage(data, (r) => this.onmessage?.({ data: structuredClone(r) })), 0);
    }
    terminate(): void {
      this.terminated = true;
    }
  }

  it('runs inclusion and chain jobs and returns the same results as in-page', async () => {
    const real = realBlocks();
    const b = real.find((x) => x.height === 371337)!;
    const { blocks } = realChain([371337]);
    const server = new FakeProofServer(() => blocks);
    const w = new FakeWorker();
    const verifier = new WorkerVerifier(() => w);
    const svc = new VerificationService({ rules: 'mainnet', verifier, source: server });
    const r = await svc.check(entry(b.txids[0]!, blocks[0]!, 1));
    expect(st(r)).toBe('verified:1');
    expect(w.posted.length).toBe(2);
    const inline = await new VerificationService({ rules: 'mainnet', verifier: new InlineVerifier(), source: new FakeProofServer(() => blocks) }).check(entry(b.txids[0]!, blocks[0]!, 1));
    expect(JSON.stringify(r, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).toBe(JSON.stringify(inline, (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
  });

  it('bad jobs answer with an error; ids that do not match are ignored', async () => {
    const out: unknown[] = [];
    handleWorkerMessage({ id: 5, job: { kind: 'nope' } }, (m) => out.push(m));
    handleWorkerMessage({ id: 'x', job: {} }, (m) => out.push(m));
    handleWorkerMessage(null, (m) => out.push(m));
    handleWorkerMessage({ id: 6, job: { kind: 'reset' } }, (m) => out.push(m));
    expect(out).toEqual([{ id: 5, ok: false, error: 'unknown job' }]);
  });

  it('a worker that never answers times out, is terminated and replaced; reset rejects pending jobs; onerror rejects all', async () => {
    const made: FakeWorker[] = [];
    const v = new WorkerVerifier(() => {
      const w = new FakeWorker();
      w.silent = made.length === 0;
      made.push(w);
      return w;
    }, 50);
    const job = { rules: 'regtest' as const, headers: [bytesToHex(serializePureHeader(mine(parseBlockHeader(hexToBytes(new SyntheticChain(1).add().hex)))))], firstHeight: 1, knownValid: [] };
    await expect(v.chain(job)).rejects.toMatchObject({ kind: 'timeout' });
    expect(made[0]!.terminated).toBe(true);
    const ok = await v.chain(job);
    expect(ok.ok).toBe(true);
    expect(made.length).toBe(2);
    made[1]!.silent = true;
    const p = v.chain(job);
    await new Promise((r) => setTimeout(r, 5));
    v.reset();
    await expect(p).rejects.toBeInstanceOf(VerifierError);
    const p2 = v.chain(job);
    await new Promise((r) => setTimeout(r, 5));
    made[1]!.onerror?.({});
    await expect(p2).rejects.toMatchObject({ kind: 'worker' });
    v.dispose();
  });

  it('a worker that cannot start gives "could not verify (worker)", not a failure', async () => {
    const chain = new SyntheticChain(10);
    const t = txidN();
    chain.add([t]);
    const v = new WorkerVerifier(() => {
      throw new Error('blocked by policy');
    });
    const r = await new VerificationService({ rules: 'regtest', verifier: v, source: new FakeProofServer(() => chain.blocks) }).check(entry(t, chain.blocks[0]!, 1));
    expect(st(r)).toBe('unverified:worker');
  });
});

describe('EsploraProofSource: strict, size-capped reads', () => {
  const H = 'ab'.repeat(32);
  function fake(routes: Record<string, () => Response>): { fetch: FetchLike; urls: string[] } {
    const urls: string[] = [];
    return {
      urls,
      fetch: async (url) => {
        urls.push(url);
        const path = new URL(url).pathname;
        const r = routes[path];
        if (!r) return new Response('not found', { status: 404 });
        return r();
      },
    };
  }

  it('reads the four routes, 404 means null, everything else must be well formed', async () => {
    const f = fake({
      [`/api/tx/${H}/merkleblock-proof`]: () => new Response('00'.repeat(100) + '\n'),
      [`/api/tx/${H}/merkle-proof`]: () => new Response(JSON.stringify({ block_height: 7, merkle: [H], pos: 1 })),
      '/api/block-height/7': () => new Response(H),
      [`/api/block/${H}/header`]: () => new Response('11'.repeat(80)),
    });
    const s = new EsploraProofSource({ baseUrl: 'https://x.example/api/', fetch: f.fetch });
    expect(await s.merkleBlockProof(H)).toBe('00'.repeat(100));
    expect(await s.merkleProof(H)).toEqual({ blockHeight: 7, merkle: [H], pos: 1 });
    expect(await s.blockHashAt(7)).toBe(H);
    expect(await s.blockHeader(H)).toBe('11'.repeat(80));
    expect(await s.blockHashAt(8)).toBeNull();
    expect(f.urls[0]).toBe(`https://x.example/api/tx/${H}/merkleblock-proof`);
  });

  it('refuses non-hex, short, wrong-shape JSON, extra keys, HTTP errors, and bad arguments', async () => {
    const mk = (body: string, status = 200) => new EsploraProofSource({ baseUrl: 'https://x.example', fetch: async () => new Response(body, { status }) });
    await expect(mk('zz').merkleBlockProof(H)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('00'.repeat(10)).blockHeader(H)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('abc').blockHashAt(1)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('{"block_height":1,"merkle":[],"pos":0,"x":1}').merkleProof(H)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('{"block_height":-1,"merkle":[],"pos":0}').merkleProof(H)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('not json').merkleProof(H)).rejects.toMatchObject({ kind: 'malformed' });
    await expect(mk('oops', 500).blockHeader(H)).rejects.toMatchObject({ kind: 'http' });
    await expect(mk('').blockHeader('nothex')).rejects.toThrow(RangeError);
    expect(() => parseElectrumProof({ block_height: 1, merkle: Array(33).fill(H), pos: 0 })).toThrow(SourceError);
    const down = new EsploraProofSource({ baseUrl: 'https://x.example', fetch: async () => Promise.reject(new TypeError('Failed to fetch')) });
    await expect(down.blockHeader(H)).rejects.toMatchObject({ kind: 'network' });
  });

  it('an oversized answer is refused by Content-Length without reading, or cancelled while streaming', async () => {
    let pulled = 0;
    const big = () =>
      new ReadableStream<Uint8Array>({
        pull(c) {
          pulled++;
          c.enqueue(new TextEncoder().encode('00'.repeat(8192)));
          if (pulled > 1000) c.close();
        },
      });
    const s = new EsploraProofSource({ baseUrl: 'https://x.example', fetch: async () => new Response(big()) });
    await expect(s.blockHeader(H)).rejects.toMatchObject({ kind: 'oversized' });
    expect(pulled).toBeLessThan(10); // stopped after ~64 KiB, not 16 MB
    let reads = 0;
    const declared = new EsploraProofSource({
      baseUrl: 'https://x.example',
      fetch: async () => {
        const body = new ReadableStream<Uint8Array>({
          pull(c) {
            reads++;
            c.enqueue(new Uint8Array(1024));
          },
        });
        return new Response(body, { headers: { 'content-length': '999999999' } });
      },
    });
    await expect(declared.merkleBlockProof(H)).rejects.toThrow(/was not downloaded/);
    expect(reads).toBeLessThanOrEqual(1); // at most the stream's own first pull, never read by the wallet
    // Through the service: "could not verify (oversized)".
    const chain = new SyntheticChain(10);
    const t = txidN();
    chain.add([t]);
    const r = await service(s).svc.check(entry(t, chain.blocks[0]!, 1));
    expect(st(r)).toBe('unverified:oversized');
  });

  it('times out a server that never answers', async () => {
    const s = new EsploraProofSource({ baseUrl: 'https://x.example', timeoutMs: 30, fetch: (_u, init) => new Promise((_r, rej) => init.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))) });
    await expect(s.blockHeader(H)).rejects.toMatchObject({ kind: 'network' });
  });

  it('MultiProofSource: falls through 404s and failures to the next server; null only when all say not found', async () => {
    const a: ProofSource = { label: 'a', merkleBlockProof: async () => null, merkleProof: async () => null, blockHashAt: async () => { throw new SourceError('network', 'a', 'down'); }, blockHeader: async () => null };
    const b: ProofSource = { label: 'b', merkleBlockProof: async () => 'cd'.repeat(80), merkleProof: async () => null, blockHashAt: async () => H, blockHeader: async () => null };
    const m = new MultiProofSource([a, b]);
    expect(await m.merkleBlockProof(H)).toBe('cd'.repeat(80));
    expect(await m.blockHashAt(1)).toBe(H);
    expect(await m.blockHeader(H)).toBeNull();
    const m2 = new MultiProofSource([a]);
    await expect(m2.blockHashAt(1)).rejects.toMatchObject({ kind: 'network' });
  });
});

export type { Block };
