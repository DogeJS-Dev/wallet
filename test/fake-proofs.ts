/**
 * FAKE proof server for tests: a ProofSource over (a) a small self-mined regtest-style chain whose
 * headers genuinely satisfy proof of work at the regtest target, or (b) real mainnet headers from
 * the node package's test data. It can lie in every way the verification must catch.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildPartialMerkleTree,
  bytesToHex,
  compactToTarget,
  hashToHex,
  headerHash,
  hexToBytes,
  hexToHash,
  makeVersion,
  merkleBranch,
  merkleRoot,
  parseBlockHeader,
  powHash,
  regtestParams,
  serializeBlockHeader,
  serializeMerkleBlock,
  serializePureHeader,
  type BlockHeader,
  type PureHeader,
} from '@dogejs/node/verify';
import type { ElectrumProof, ProofSource } from '../src/lib/verify/source.js';

const here = dirname(fileURLToPath(import.meta.url));

export interface FixtureBlock {
  height: number;
  hash: string;
  rawHeader: string;
  bits: string;
  merkleroot: string;
  txids: string[];
}

/** The 20 real mainnet blocks of light-node/test/fixtures/mainnet-blocks.json (QEDProtocol/doge-test-data). */
export function realBlocks(): FixtureBlock[] {
  return (JSON.parse(readFileSync(join(here, 'vendor/mainnet-blocks.json'), 'utf8')) as { blocks: FixtureBlock[] }).blocks;
}

export interface Block {
  height: number;
  header: BlockHeader;
  /** Header hex as served (with AuxPoW when present). */
  hex: string;
  hash: string;
  txids: string[];
}

const toBig = (b: Uint8Array): bigint => {
  let n = 0n;
  for (let i = b.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(b[i] as number);
  return n;
};

/** Mines (ok) or anti-mines (!ok: hash ABOVE the target) a header at its own bits. */
export function mine(h: PureHeader, ok = true): PureHeader {
  const t = compactToTarget(h.bits).target;
  for (let nonce = 0; ; nonce++) {
    const c = { ...h, nonce };
    if ((toBig(powHash(serializePureHeader(c))) <= t) === ok) return c;
  }
}

let fakeId = 1;
/** A random-looking but deterministic txid. */
export const txidN = (): string => (fakeId++).toString(16).padStart(8, '0').repeat(8);

export class SyntheticChain {
  readonly blocks: Block[] = [];
  readonly start: number;
  constructor(start = 1000, prev = hexToHash(regtestParams.genesis.hash)) {
    this.start = start;
    this.#prev = prev;
  }
  #prev: Uint8Array;
  #time = 1_700_000_000;

  /** Adds a mined block holding these txids (a filler txid is added when empty). */
  add(txids: string[] = [], opts: { bits?: number; badPow?: boolean } = {}): Block {
    const ids = txids.length ? txids : [txidN()];
    const root = merkleRoot(ids.map((t) => hexToHash(t))).root;
    const base: PureHeader = { version: makeVersion(4, 0x62), prevHash: this.#prev, merkleRoot: root, time: this.#time++, bits: opts.bits ?? 0x207fffff, nonce: 0 };
    const header = mine(base, !opts.badPow);
    const b: Block = { height: this.start + this.blocks.length, header, hex: bytesToHex(serializePureHeader(header)), hash: hashToHex(headerHash(header)), txids: ids };
    this.blocks.push(b);
    this.#prev = headerHash(header);
    return b;
  }

  get tip(): number {
    return this.start + this.blocks.length - 1;
  }

  find(txid: string): Block | undefined {
    return this.blocks.find((b) => b.txids.includes(txid));
  }

  /** Confirmations of a txid with the chain tip as the server's tip. */
  confirmations(txid: string): number {
    const b = this.find(txid);
    return b ? this.tip - b.height + 1 : 0;
  }
}

/** A chain made of real mainnet headers placed at their real heights (gaps allowed). */
export function realChain(heights: number[]): { blocks: Block[]; byHeight: Map<number, Block> } {
  const all = realBlocks();
  const blocks = heights.map((h) => {
    const f = all.find((b) => b.height === h);
    if (!f) throw new Error(`no fixture ${h}`);
    return { height: h, header: parseBlockHeader(hexToBytes(f.rawHeader)), hex: f.rawHeader, hash: f.hash, txids: f.txids };
  });
  return { blocks, byHeight: new Map(blocks.map((b) => [b.height, b])) };
}

export type Lie =
  | 'none'
  | 'withhold-proof'
  | 'withhold-headers'
  | 'withhold-height'
  | 'wrong-root'
  | 'other-tx'
  | 'truncate-proof'
  | 'header-swap'
  | 'strip-auxpow'
  | 'garbage-header';

export class FakeProofServer implements ProofSource {
  readonly label = 'fake server';
  readonly calls: Record<string, number> = {};
  lie: Lie = 'none';
  /** Serve electrum-style proofs only (merkleblock route 404). */
  electrumOnly = false;
  /** Height reported by the electrum route (a lie when different from the block's). */
  electrumHeight: number | undefined;
  /** Headers served for a hash instead of the real one. */
  readonly overrides = new Map<string, string>();
  /** Hash served for a height instead of the real one. */
  readonly heightOverrides = new Map<number, string>();
  readonly #blocks: () => Block[];

  constructor(blocks: () => Block[]) {
    this.#blocks = blocks;
  }

  #count(k: string): void {
    this.calls[k] = (this.calls[k] ?? 0) + 1;
  }

  #proof(b: Block, txid: string): string {
    const leaves = b.txids.map((t) => hexToHash(t));
    let match = b.txids.map((t) => t === txid);
    if (this.lie === 'other-tx') match = b.txids.map((t) => t !== txid);
    let hex = bytesToHex(serializeMerkleBlock({ header: b.header, tree: buildPartialMerkleTree(leaves, match) }));
    if (this.lie === 'wrong-root') {
      // Keep the real header (so its hash and PoW are right) but put a tree with a different root under it.
      const fake = leaves.map((l, i) => (i === 0 ? new Uint8Array(32).fill(3) : l));
      const tree = buildPartialMerkleTree(fake, b.txids.map((t) => t === txid));
      hex = bytesToHex(serializeMerkleBlock({ header: b.header, tree }));
    }
    if (this.lie === 'strip-auxpow' && b.header.auxpow) {
      const full = serializeBlockHeader(b.header).length * 2;
      hex = hex.slice(0, 160) + hex.slice(full);
    }
    if (this.lie === 'truncate-proof') hex = hex.slice(0, hex.length - 10);
    return hex;
  }

  async merkleBlockProof(txid: string): Promise<string | null> {
    this.#count('merkleblock-proof');
    if (this.lie === 'withhold-proof' || this.electrumOnly) return null;
    const b = this.#blocks().find((x) => x.txids.includes(txid));
    return b ? this.#proof(b, txid) : null;
  }

  async merkleProof(txid: string): Promise<ElectrumProof | null> {
    this.#count('merkle-proof');
    if (this.lie === 'withhold-proof') return null;
    const b = this.#blocks().find((x) => x.txids.includes(txid));
    if (!b) return null;
    const pos = b.txids.indexOf(txid);
    return { blockHeight: this.electrumHeight ?? b.height, merkle: merkleBranch(b.txids.map((t) => hexToHash(t)), pos).map(hashToHex), pos };
  }

  async blockHashAt(height: number): Promise<string | null> {
    this.#count('block-height');
    if (this.lie === 'withhold-height') return null;
    const o = this.heightOverrides.get(height);
    if (o) return o;
    return this.#blocks().find((b) => b.height === height)?.hash ?? null;
  }

  async blockHeader(hash: string): Promise<string | null> {
    this.#count('header');
    if (this.lie === 'withhold-headers') return null;
    const o = this.overrides.get(hash);
    if (o) return o;
    const b = this.#blocks().find((x) => x.hash === hash);
    if (!b) return null;
    if (this.lie === 'garbage-header') return b.hex.slice(0, 100);
    if (this.lie === 'strip-auxpow') return b.hex.slice(0, 160);
    if (this.lie === 'header-swap') {
      const other = this.#blocks().find((x) => x.hash !== hash);
      return other ? other.hex : b.hex;
    }
    return b.hex;
  }

  total(): number {
    return Object.values(this.calls).reduce((a, b) => a + b, 0);
  }
}
