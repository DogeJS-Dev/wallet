/**
 * UTXO set and balance.
 *
 * The endpoint's UTXO list is a claim. Each UTXO is checked against its previous transaction
 * (raw hex, whose double SHA-256 must equal the txid) with @dogejs/core's verifyUtxo: the value and
 * script must match exactly. UTXOs that fail are excluded and reported, never counted.
 *
 * Balance:
 * - confirmed: verified UTXOs in a block;
 * - unconfirmed: verified UTXOs still in the mempool (incoming or our own change);
 * - spendable: confirmed and not reserved by a transaction this wallet already signed and broadcast
 *   (see outbox.ts). Unconfirmed coins are not spent by this version.
 */

import type { Utxo as BackendUtxo } from '@dogejs/backends';
import { verifyUtxo } from '@dogejs/core';
import type { DerivedAddress } from './account.js';

export interface WalletUtxo {
  txid: string;
  vout: number;
  value: bigint;
  address: string;
  chain: 0 | 1;
  index: number;
  script: Uint8Array;
  confirmed: boolean;
  height?: number;
}

export const outpointKey = (txid: string, vout: number): string => `${txid.toLowerCase()}:${vout}`;

export interface UtxoCheck {
  good: WalletUtxo[];
  /** UTXOs that did not match their previous transaction (or whose transaction was unavailable). */
  bad: { txid: string; vout: number; reason: string }[];
}

/**
 * Turns per-address UTXO lists into verified wallet UTXOs. `rawTx(txid)` must return the raw hex
 * (already hash-checked by the backend; it is checked again here by verifyUtxo).
 */
export function verifyUtxos(perAddress: { address: DerivedAddress; utxos: BackendUtxo[] }[], rawTx: (txid: string) => string | undefined): UtxoCheck {
  const seen = new Set<string>();
  const good: WalletUtxo[] = [];
  const bad: UtxoCheck['bad'] = [];
  for (const { address, utxos } of perAddress) {
    for (const u of utxos) {
      const key = outpointKey(u.txid, u.vout);
      if (seen.has(key)) continue;
      seen.add(key);
      const prevTxHex = rawTx(u.txid);
      if (prevTxHex === undefined) {
        bad.push({ txid: u.txid, vout: u.vout, reason: 'its transaction could not be fetched' });
        continue;
      }
      try {
        verifyUtxo({ txid: u.txid, vout: u.vout, value: u.valueKoinu, script: address.script, prevTxHex });
      } catch {
        bad.push({ txid: u.txid, vout: u.vout, reason: 'the reported value or address does not match its transaction' });
        continue;
      }
      good.push({
        txid: u.txid.toLowerCase(),
        vout: u.vout,
        value: u.valueKoinu,
        address: address.address,
        chain: address.chain,
        index: address.index,
        script: address.script,
        confirmed: u.status.confirmed,
        ...(u.status.blockHeight !== undefined ? { height: u.status.blockHeight } : {}),
      });
    }
  }
  return { good, bad };
}

export interface Balance {
  confirmed: bigint;
  unconfirmed: bigint;
  /** Confirmed and not reserved by a pending outgoing transaction. */
  spendable: bigint;
  /** Confirmed value locked by pending outgoing transactions (not yet seen as spent by the endpoint). */
  reserved: bigint;
  total: bigint;
  /**
   * 0.3.0: confirmed value NOT counted because the transaction that created it failed verification
   * on this device. Present only when above zero. These coins are not spendable.
   */
  held?: bigint;
}

export function computeBalance(utxos: readonly WalletUtxo[], reserved: ReadonlySet<string> = new Set(), excludedTxids: ReadonlySet<string> = new Set()): Balance {
  let confirmed = 0n;
  let unconfirmed = 0n;
  let spendable = 0n;
  let res = 0n;
  let held = 0n;
  for (const u of utxos) {
    if (excludedTxids.has(u.txid.toLowerCase())) {
      held += u.value;
      continue;
    }
    if (u.confirmed) {
      confirmed += u.value;
      if (reserved.has(outpointKey(u.txid, u.vout))) res += u.value;
      else spendable += u.value;
    } else {
      unconfirmed += u.value;
    }
  }
  return { confirmed, unconfirmed, spendable, reserved: res, total: confirmed + unconfirmed, ...(held > 0n ? { held } : {}) };
}

/** UTXOs a new transaction may spend: confirmed, not reserved. Sorted for determinism. */
export function spendableUtxos(utxos: readonly WalletUtxo[], reserved: ReadonlySet<string> = new Set(), excludedTxids: ReadonlySet<string> = new Set()): WalletUtxo[] {
  return utxos
    .filter((u) => u.confirmed && !reserved.has(outpointKey(u.txid, u.vout)) && !excludedTxids.has(u.txid.toLowerCase()))
    .sort((a, b) => (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : a.vout - b.vout));
}
