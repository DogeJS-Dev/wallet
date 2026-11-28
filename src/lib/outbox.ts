/**
 * Outbox: every transaction this wallet signs is written here BEFORE it is broadcast.
 *
 * Why: a broadcast can fail in a way that leaves us not knowing whether the network got it (timeout,
 * dropped connection). Retrying must send the SAME signed bytes, never a newly built transaction:
 * the same bytes have the same txid and can only be accepted once, so a retry can never pay twice.
 * While an entry is pending, the coins it spends are reserved and new transactions will not use them.
 *
 * States:
 * - "signed": stored, broadcast not yet attempted (or the app closed mid-way);
 * - "unknown": a broadcast attempt failed without a clear answer; retry re-sends the same bytes;
 * - "sent": an endpoint accepted it (or said it already knows it);
 * - "rejected": the node refused it with a reason; its coins are released.
 * Entries are removed once the endpoint shows the transaction confirmed, or when the user forgets a
 * rejected / stuck one.
 */

import type { KeyValueStore } from './storage.js';
import { STORE_KEYS } from './storage.js';

export type OutboxState = 'signed' | 'unknown' | 'sent' | 'rejected';

export interface OutboxEntry {
  txid: string;
  hex: string;
  /** Outpoints spent, "txid:vout". */
  inputs: string[];
  recipient: string;
  amount: string; // koinu, decimal string (JSON has no bigint)
  fee: string;
  /** 0.9.0: a "Pay many" batch paying this many people (`recipient` is then the first, `amount` the sum). */
  payees?: number;
  createdAt: number;
  state: OutboxState;
  attempts: number;
  lastError?: string;
}

export class Outbox {
  #entries: OutboxEntry[] = [];
  readonly #store: KeyValueStore;
  readonly #key: string;

  private constructor(store: KeyValueStore, network: string) {
    this.#store = store;
    this.#key = STORE_KEYS.outbox(network);
  }

  static async open(store: KeyValueStore, network: string): Promise<Outbox> {
    const o = new Outbox(store, network);
    const raw = await store.get(o.#key);
    if (raw) {
      try {
        const list = JSON.parse(raw) as OutboxEntry[];
        if (Array.isArray(list)) o.#entries = list.filter((e) => e && typeof e.txid === 'string' && typeof e.hex === 'string' && Array.isArray(e.inputs));
      } catch {
        o.#entries = [];
      }
    }
    return o;
  }

  list(): readonly OutboxEntry[] {
    return this.#entries.map((e) => ({ ...e }));
  }

  get(txid: string): OutboxEntry | undefined {
    const e = this.#entries.find((x) => x.txid === txid);
    return e ? { ...e } : undefined;
  }

  /** Outpoints locked by entries that are not rejected. */
  reserved(): Set<string> {
    const s = new Set<string>();
    for (const e of this.#entries) if (e.state !== 'rejected') for (const i of e.inputs) s.add(i);
    return s;
  }

  async add(entry: Omit<OutboxEntry, 'state' | 'attempts' | 'createdAt'> & { createdAt?: number }): Promise<OutboxEntry> {
    const existing = this.#entries.find((e) => e.txid === entry.txid);
    if (existing) return { ...existing };
    const full: OutboxEntry = { ...entry, createdAt: entry.createdAt ?? Date.now(), state: 'signed', attempts: 0 };
    this.#entries.push(full);
    await this.#save();
    return { ...full };
  }

  async update(txid: string, patch: Partial<Pick<OutboxEntry, 'state' | 'attempts' | 'lastError'>>): Promise<void> {
    const e = this.#entries.find((x) => x.txid === txid);
    if (!e) return;
    Object.assign(e, patch);
    if (patch.state === 'sent' || patch.state === 'signed') delete e.lastError;
    await this.#save();
  }

  async remove(txid: string): Promise<void> {
    this.#entries = this.#entries.filter((e) => e.txid !== txid);
    await this.#save();
  }

  /** Drops entries the endpoint now shows as confirmed. */
  async settle(confirmedTxids: ReadonlySet<string>): Promise<void> {
    const before = this.#entries.length;
    this.#entries = this.#entries.filter((e) => !confirmedTxids.has(e.txid));
    if (this.#entries.length !== before) await this.#save();
  }

  async #save(): Promise<void> {
    await this.#store.set(this.#key, JSON.stringify(this.#entries));
  }
}
