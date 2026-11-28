/**
 * FAKE chain for tests: an in-memory ChainBackend that behaves like an honest Esplora indexer
 * (unless told to lie or fail). Not a Dogecoin node: it checks signatures with @dogejs/core and that
 * inputs exist and are unspent, nothing else.
 */

import { BackendError, type BackendCapabilities, type ChainBackend, type DogeNetwork, type Transaction as BTx, type TxStatus, type Utxo as BUtxo } from '@dogejs/backends';
import {
  addressToScript,
  decodeTransaction,
  encodeTransactionHex,
  getTxid,
  scriptToAddress,
  verifyTransaction,
  type Network,
  type Transaction as CoreTx,
} from '@dogejs/core';
import { toHex } from '../src/lib/bytes.js';

interface Entry {
  hex: string;
  tx: CoreTx;
  status: TxStatus;
  seq: number;
}

let counter = 1;
function fakeTxid(): string {
  const n = (counter++).toString(16).padStart(8, '0');
  return n.repeat(8);
}

export type Method = keyof BackendCapabilities;

export class FakeChain implements ChainBackend {
  readonly name: string;
  readonly capabilities: BackendCapabilities = {
    getTipHeight: true,
    getAddressUtxos: true,
    getAddressTransactions: true,
    getTransaction: true,
    getRawTransaction: true,
    broadcastTransaction: true,
    getFeeEstimates: true,
    getNetwork: true,
  };
  tip = 1000;
  readonly txs: Map<string, Entry>;
  readonly broadcasts: string[] = [];
  readonly calls: Record<string, number> = {};
  #seq = 0;
  /** Errors to throw, per method, consumed in order. */
  readonly failures: Partial<Record<Method, Error[]>> = {};
  /** Lie about UTXO values: outpoint "txid:vout" -> value reported. */
  readonly utxoLies = new Map<string, bigint>();
  /** Hide transactions from address histories. */
  readonly hidden = new Set<string>();
  /** If set, broadcasts are rejected with this reason. */
  rejectReason: string | undefined;
  /** If true, the next broadcast is accepted but the response is lost (NETWORK error). */
  loseNextBroadcastResponse = false;
  /** Network this fake reports from its "genesis hash" (default: the network it serves). */
  reportNetwork: DogeNetwork | undefined;
  /** Leave inputs out of transaction listings (like a 0.1-era server). */
  omitInputs = false;

  /** `share`: another FakeChain whose transactions (and tip) this one serves too: an honest mirror. */
  constructor(readonly network: Network, name = 'fake', share?: FakeChain) {
    this.name = name;
    this.txs = share ? share.txs : new Map();
    if (share) this.#mirror = share;
  }

  #mirror: FakeChain | undefined;

  get currentTip(): number {
    return this.#mirror ? this.#mirror.tip : this.tip;
  }

  #count(m: string): void {
    this.calls[m] = (this.calls[m] ?? 0) + 1;
  }

  #maybeFail(m: Method): void {
    const list = this.failures[m];
    if (list && list.length > 0) throw list.shift()!;
  }

  /** Adds a transaction paying `value` to `address` from a fake outside input. */
  fund(address: string, value: bigint, opts: { confirmed?: boolean; height?: number } = {}): string {
    const tx: CoreTx = {
      version: 1,
      inputs: [{ txid: fakeTxid(), vout: 0, scriptSig: Uint8Array.of(0x51), sequence: 0xffffffff }],
      outputs: [{ value, script: addressToScript(address, this.network) }],
      locktime: 0,
    };
    return this.addTx(encodeTransactionHex(tx), opts.confirmed === false ? { confirmed: false } : { confirmed: true, blockHeight: opts.height ?? this.tip, blockHash: 'ab'.repeat(32) });
  }

  addTx(hex: string, status: TxStatus): string {
    const tx = decodeTransaction(hex);
    const txid = getTxid(tx);
    this.txs.set(txid, { hex, tx, status, seq: this.#seq++ });
    return txid;
  }

  mine(): void {
    this.tip++;
    for (const e of this.txs.values()) if (!e.status.confirmed) e.status = { confirmed: true, blockHeight: this.tip, blockHash: this.tip.toString(16).padStart(64, '0') };
  }

  #spentBy(txid: string, vout: number): string | undefined {
    for (const [id, e] of this.txs) if (e.tx.inputs.some((i) => i.txid === txid && i.vout === vout)) return id;
    return undefined;
  }

  #toBtx(txid: string, e: Entry): BTx {
    return {
      txid,
      outputs: e.tx.outputs.map((o, index) => {
        let address: string | undefined;
        try {
          address = scriptToAddress(o.script, this.network);
        } catch {
          address = undefined;
        }
        return { index, valueKoinu: o.value, ...(address ? { address } : {}), scriptPubKeyHex: toHex(o.script) };
      }),
      ...(this.omitInputs ? {} : { inputs: e.tx.inputs.map((i) => ({ txid: i.txid, vout: i.vout, coinbase: false, sequence: i.sequence })) }),
      status: { ...e.status },
    };
  }

  async getNetwork(): Promise<DogeNetwork> {
    this.#count('getNetwork');
    this.#maybeFail('getNetwork');
    return this.reportNetwork ?? (this.network.name as DogeNetwork);
  }

  async getTipHeight(): Promise<number> {
    this.#count('getTipHeight');
    this.#maybeFail('getTipHeight');
    return this.currentTip;
  }

  async getAddressTransactions(address: string): Promise<BTx[]> {
    this.#count('getAddressTransactions');
    this.#maybeFail('getAddressTransactions');
    const script = toHex(addressToScript(address, this.network));
    const hits: [string, Entry][] = [];
    for (const [id, e] of this.txs) {
      if (this.hidden.has(id)) continue;
      const pays = e.tx.outputs.some((o) => toHex(o.script) === script);
      const spends = e.tx.inputs.some((i) => {
        const prev = this.txs.get(i.txid);
        return prev ? toHex(prev.tx.outputs[i.vout]?.script ?? new Uint8Array()) === script : false;
      });
      if (pays || spends) hits.push([id, e]);
    }
    hits.sort(([, a], [, b]) => {
      const ha = a.status.confirmed ? a.status.blockHeight! : Infinity;
      const hb = b.status.confirmed ? b.status.blockHeight! : Infinity;
      return ha !== hb ? hb - ha : b.seq - a.seq;
    });
    return hits.map(([id, e]) => this.#toBtx(id, e));
  }

  async getAddressUtxos(address: string): Promise<BUtxo[]> {
    this.#count('getAddressUtxos');
    this.#maybeFail('getAddressUtxos');
    const script = toHex(addressToScript(address, this.network));
    const out: BUtxo[] = [];
    for (const [id, e] of this.txs) {
      if (this.hidden.has(id)) continue;
      e.tx.outputs.forEach((o, vout) => {
        if (toHex(o.script) !== script || this.#spentBy(id, vout)) return;
        const lie = this.utxoLies.get(`${id}:${vout}`);
        out.push({ txid: id, vout, valueKoinu: lie ?? o.value, status: { ...e.status } });
      });
    }
    return out;
  }

  async getTransaction(txid: string): Promise<BTx | null> {
    this.#count('getTransaction');
    this.#maybeFail('getTransaction');
    const e = this.txs.get(txid);
    return e ? this.#toBtx(txid, e) : null;
  }

  async getRawTransaction(txid: string): Promise<string | null> {
    this.#count('getRawTransaction');
    this.#maybeFail('getRawTransaction');
    return this.txs.get(txid)?.hex ?? null;
  }

  async broadcastTransaction(hex: string): Promise<string> {
    this.#count('broadcastTransaction');
    this.#maybeFail('broadcastTransaction');
    this.broadcasts.push(hex);
    if (this.rejectReason) throw new BackendError('REJECTED', `Broadcast rejected: ${this.rejectReason}`, { status: 400 });
    const tx = decodeTransaction(hex);
    const txid = getTxid(tx);
    if (this.txs.has(txid)) throw new BackendError('REJECTED', 'Broadcast rejected: txn-already-in-mempool', { status: 400 });
    const prevouts = tx.inputs.map((i) => {
      const prev = this.txs.get(i.txid);
      const out = prev?.tx.outputs[i.vout];
      if (!out) throw new BackendError('REJECTED', 'Broadcast rejected: bad-txns-inputs-missingorspent', { status: 400 });
      if (this.#spentBy(i.txid, i.vout)) throw new BackendError('REJECTED', 'Broadcast rejected: txn-mempool-conflict', { status: 400 });
      return { script: out.script, value: out.value };
    });
    if (!verifyTransaction(tx, prevouts).valid) throw new BackendError('REJECTED', 'Broadcast rejected: mandatory-script-verify-flag-failed', { status: 400 });
    const inSum = prevouts.reduce((s, p) => s + p.value, 0n);
    const outSum = tx.outputs.reduce((s, o) => s + o.value, 0n);
    if (outSum > inSum) throw new BackendError('REJECTED', 'Broadcast rejected: bad-txns-in-belowout', { status: 400 });
    this.addTx(hex, { confirmed: false });
    if (this.loseNextBroadcastResponse) {
      this.loseNextBroadcastResponse = false;
      throw new BackendError('NETWORK', 'fake: connection reset');
    }
    return txid;
  }

  async getFeeEstimates() {
    return { koinuPerKb: { 1: 1_000_000n } };
  }
}
