/**
 * Storage interface. The wallet logic only ever talks to a KeyValueStore; the browser adapters
 * (IndexedDB, with a localStorage fallback) live in storage-browser.ts and are exercised in a real
 * browser. Tests use MemoryStore.
 *
 * What is stored, by key:
 * - "vault": the encrypted seed envelope (see vault.ts). The only secret, and it is encrypted.
 * - "settings": network, endpoints, quorum, auto-lock (no secrets).
 * - "meta:<network>": next unused receive/change indexes, so the right receive address can be shown
 *   offline (reveals how many addresses were used, nothing else).
 * - "watch": a watch-only account's public file (xpub and address counters), if set up that way.
 * - "ledger" (0.8.0): a Ledger account's public record (account xpub read from the device, path,
 *   app version, address counters). No secret: the keys stay on the Ledger.
 * - "ui:*": small UI choices (for example that the install hint was dismissed).
 * - "outbox:<network>": signed transactions that were (or are being) broadcast, so a retry re-sends the
 *   same bytes and never pays twice. Signed transactions are public once broadcast.
 */
export interface KeyValueStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export const STORE_KEYS = {
  vault: 'vault',
  settings: 'settings',
  /** Watch-only account (public data only): the watch-only file text. */
  watch: 'watch',
  /** 0.8.0: Ledger account (public data only). */
  ledger: 'ledger',
  meta: (network: string) => `meta:${network}`,
  outbox: (network: string) => `outbox:${network}`,
  /** 0.10.0: when the full address scan was done with the free public service (public data only). */
  freeScan: (network: string) => `freescan:${network}`,
} as const;

/** In-memory store for tests and for running without persistent storage. */
export class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  async get(key: string): Promise<string | undefined> {
    return this.data.get(key);
  }
  async set(key: string, value: string): Promise<void> {
    if (typeof value !== 'string') throw new TypeError('MemoryStore stores strings only');
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
  async keys(): Promise<string[]> {
    return [...this.data.keys()];
  }
}

/** Removes every key the wallet wrote. */
export async function wipeStore(store: KeyValueStore): Promise<void> {
  for (const k of await store.keys()) await store.delete(k);
}
