/**
 * Transaction history reduction.
 *
 * Since @dogejs/backends 0.2.0 a listed transaction carries its inputs (outpoints), so history is
 * built from the endpoint's listing directly and the wallet no longer downloads the raw hex of every
 * history transaction. A record can still be built from a decoded raw transaction (`tx`) when the
 * endpoint leaves inputs or output scripts out. History is display only: what the wallet SPENDS is
 * always checked against full previous transactions (utxos.ts, send.ts). From the records it works
 * out:
 * - received: outputs paying one of our scripts;
 * - spent: inputs that spend an output paying one of our scripts (found in our own history);
 * - kind: "receive" (nothing of ours spent), "self" (ours spent, every output ours), or "send";
 * - fee: inputs minus outputs, only when every input is ours (otherwise unknown);
 * - flags across refreshes: "reorged" (was confirmed, now unconfirmed or in another block) and
 *   "dropped" (was listed before, now missing: replaced, expired from the mempool, or reorged out).
 */

import type { Transaction as BackendTx, TxStatus } from '@dogejs/backends';
import { scriptToAddress, type Network, type Transaction as CoreTx } from '@dogejs/core';
import { fromHex, toHex } from './bytes.js';
import { outpointKey } from './utxos.js';
import { t } from './i18n.js';

/** Inputs (outpoints) and outputs (value, script hex) of one transaction. */
export interface TxShape {
  inputs: { txid: string; vout: number }[];
  outputs: { value: bigint; scriptHex: string }[];
}

export type TxRecord = { txid: string; status: TxStatus } & ({ tx: CoreTx } | TxShape);

/** Shape of a decoded raw transaction. */
export function shapeFromCoreTx(tx: CoreTx): TxShape {
  return { inputs: tx.inputs.map((i) => ({ txid: i.txid.toLowerCase(), vout: i.vout })), outputs: tx.outputs.map((o) => ({ value: o.value, scriptHex: toHex(o.script) })) };
}

/**
 * Shape of a transaction as the endpoint listed it, or undefined when the listing lacks inputs or an
 * output script (then the raw transaction is needed). Coinbase inputs spend nothing of ours.
 */
export function shapeFromBackendTx(tx: BackendTx): TxShape | undefined {
  if (!tx.inputs || tx.inputs.length === 0) return undefined;
  if (tx.outputs.some((o) => typeof o.scriptPubKeyHex !== 'string')) return undefined;
  return {
    inputs: tx.inputs.filter((i) => !i.coinbase).map((i) => ({ txid: i.txid.toLowerCase(), vout: i.vout })),
    outputs: [...tx.outputs].sort((a, b) => a.index - b.index).map((o) => ({ value: o.valueKoinu, scriptHex: o.scriptPubKeyHex!.toLowerCase() })),
  };
}

function shapeOf(r: TxRecord): TxShape {
  return 'tx' in r ? shapeFromCoreTx(r.tx) : r;
}

function addressOf(scriptHex: string, network: Network): string {
  try {
    return scriptToAddress(fromHex(scriptHex), network);
  } catch {
    return t('history.nonStandardOutput');
  }
}

export type HistoryKind = 'receive' | 'send' | 'self';
export type HistoryFlag = 'reorged' | 'dropped';

export interface HistoryEntry {
  txid: string;
  kind: HistoryKind;
  /** received - spent (negative for a send). */
  net: bigint;
  received: bigint;
  spent: bigint;
  /** Value of outputs to addresses that are not ours. */
  toOthers: bigint;
  /** Fee if every input is ours, else undefined. */
  fee?: bigint;
  /** Addresses of outputs that are not ours (for sends). */
  counterparties: string[];
  /** 0.9.0: a send paying two or more outputs that are not ours ("Paid 12 people"): each, in output order. */
  paid?: { address: string; value: bigint }[];
  confirmed: boolean;
  height?: number;
  blockHash?: string;
  time?: number;
  confirmations: number;
  flag?: HistoryFlag;
}

export interface ReduceInput {
  records: readonly TxRecord[];
  /** scriptPubKey hex of every address of ours that was scanned. */
  ourScripts: ReadonlySet<string>;
  tip: number;
  network: Network;
  /** Result of the previous refresh, to detect reorgs and dropped transactions. */
  previous?: readonly HistoryEntry[];
}

export function confirmationsOf(status: TxStatus, tip: number): number {
  if (!status.confirmed || status.blockHeight === undefined) return 0;
  return Math.max(0, tip - status.blockHeight + 1);
}

export function reduceHistory(input: ReduceInput): HistoryEntry[] {
  const byTxid = new Map<string, { status: TxStatus; shape: TxShape }>();
  for (const r of input.records) byTxid.set(r.txid.toLowerCase(), { status: r.status, shape: shapeOf(r) });
  // Every output that pays us, from any transaction we know.
  const ours = new Map<string, bigint>();
  for (const [txid, r] of byTxid) {
    r.shape.outputs.forEach((o, i) => {
      if (input.ourScripts.has(o.scriptHex)) ours.set(outpointKey(txid, i), o.value);
    });
  }
  const entries: HistoryEntry[] = [];
  for (const [txid, r] of byTxid) {
    let received = 0n;
    let toOthers = 0n;
    let outTotal = 0n;
    const counterparties: string[] = [];
    const paid: { address: string; value: bigint }[] = [];
    for (const o of r.shape.outputs) {
      outTotal += o.value;
      if (input.ourScripts.has(o.scriptHex)) received += o.value;
      else {
        toOthers += o.value;
        const address = addressOf(o.scriptHex, input.network);
        counterparties.push(address);
        paid.push({ address, value: o.value });
      }
    }
    let spent = 0n;
    let allInputsOurs = r.shape.inputs.length > 0;
    for (const inp of r.shape.inputs) {
      const v = ours.get(outpointKey(inp.txid, inp.vout));
      if (v === undefined) allInputsOurs = false;
      else spent += v;
    }
    const kind: HistoryKind = spent === 0n ? 'receive' : toOthers === 0n ? 'self' : 'send';
    const entry: HistoryEntry = {
      txid,
      kind,
      net: received - spent,
      received,
      spent,
      toOthers,
      counterparties: kind === 'send' ? counterparties : [],
      ...(kind === 'send' && paid.length > 1 ? { paid } : {}),
      confirmed: r.status.confirmed,
      confirmations: confirmationsOf(r.status, input.tip),
      ...(allInputsOurs ? { fee: spent - outTotal } : {}),
      ...(r.status.blockHeight !== undefined ? { height: r.status.blockHeight } : {}),
      ...(r.status.blockHash !== undefined ? { blockHash: r.status.blockHash } : {}),
      ...(r.status.blockTime !== undefined ? { time: r.status.blockTime } : {}),
    };
    const prev = input.previous?.find((p) => p.txid === txid);
    if (prev && prev.confirmed && prev.flag !== 'dropped') {
      const moved = !entry.confirmed || (prev.blockHash && entry.blockHash ? prev.blockHash !== entry.blockHash : prev.height !== entry.height);
      if (moved) entry.flag = 'reorged';
    } else if (prev?.flag === 'reorged' && !entry.confirmed) {
      entry.flag = 'reorged';
    }
    entries.push(entry);
  }
  for (const p of input.previous ?? []) {
    if (!byTxid.has(p.txid)) entries.push({ ...p, confirmed: false, confirmations: 0, flag: 'dropped' });
  }
  return sortHistory(entries);
}

/** Unconfirmed first, then newest block first; ties by txid for a stable order. */
export function sortHistory(entries: HistoryEntry[]): HistoryEntry[] {
  return entries.sort((a, b) => {
    const ha = a.confirmed ? (a.height ?? 0) : Number.MAX_SAFE_INTEGER;
    const hb = b.confirmed ? (b.height ?? 0) : Number.MAX_SAFE_INTEGER;
    if (ha !== hb) return hb - ha;
    return a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0;
  });
}
