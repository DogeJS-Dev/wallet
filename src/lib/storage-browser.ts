/**
 * Browser adapters for KeyValueStore: IndexedDB (preferred), localStorage (fallback when IndexedDB
 * is unavailable, for example in some private-browsing modes). Exercised in headless Chrome by the
 * end-to-end test; unit tests use MemoryStore.
 *
 * Browsers may evict site data under storage pressure unless persistent storage is granted. The
 * app asks for it (navigator.storage.persist) and says so in Settings. Your written recovery phrase
 * is the only real backup.
 */

import type { KeyValueStore } from './storage.js';

const DB_NAME = 'dogejs-wallet';
const STORE = 'kv';

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

export class IndexedDbStore implements KeyValueStore {
  readonly #db: IDBDatabase;
  private constructor(db: IDBDatabase) {
    this.#db = db;
  }

  static open(idb: IDBFactory = indexedDB): Promise<IndexedDbStore> {
    return new Promise((resolve, reject) => {
      const r = idb.open(DB_NAME, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
      };
      r.onsuccess = () => resolve(new IndexedDbStore(r.result));
      r.onerror = () => reject(r.error ?? new Error('IndexedDB open failed'));
      r.onblocked = () => reject(new Error('IndexedDB open blocked'));
    });
  }

  #tx(mode: IDBTransactionMode): IDBObjectStore {
    return this.#db.transaction(STORE, mode).objectStore(STORE);
  }

  async get(key: string): Promise<string | undefined> {
    const v = await req(this.#tx('readonly').get(key));
    return typeof v === 'string' ? v : undefined;
  }

  async set(key: string, value: string): Promise<void> {
    const tq = this.#db.transaction(STORE, 'readwrite');
    tq.objectStore(STORE).put(value, key);
    await new Promise<void>((resolve, reject) => {
      tq.oncomplete = () => resolve();
      tq.onerror = () => reject(tq.error ?? new Error('IndexedDB write failed'));
      tq.onabort = () => reject(tq.error ?? new Error('IndexedDB write aborted'));
    });
  }

  async delete(key: string): Promise<void> {
    const tq = this.#db.transaction(STORE, 'readwrite');
    tq.objectStore(STORE).delete(key);
    await new Promise<void>((resolve, reject) => {
      tq.oncomplete = () => resolve();
      tq.onerror = () => reject(tq.error ?? new Error('IndexedDB delete failed'));
    });
  }

  async keys(): Promise<string[]> {
    const k = await req(this.#tx('readonly').getAllKeys());
    return k.filter((x): x is string => typeof x === 'string');
  }
}

export class LocalStorageStore implements KeyValueStore {
  readonly #ls: Storage;
  readonly #prefix: string;
  constructor(ls: Storage = localStorage, prefix = 'dogejs-wallet:') {
    this.#ls = ls;
    this.#prefix = prefix;
  }
  async get(key: string): Promise<string | undefined> {
    return this.#ls.getItem(this.#prefix + key) ?? undefined;
  }
  async set(key: string, value: string): Promise<void> {
    this.#ls.setItem(this.#prefix + key, value);
  }
  async delete(key: string): Promise<void> {
    this.#ls.removeItem(this.#prefix + key);
  }
  async keys(): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < this.#ls.length; i++) {
      const k = this.#ls.key(i);
      if (k && k.startsWith(this.#prefix)) out.push(k.slice(this.#prefix.length));
    }
    return out;
  }
}

/** IndexedDB if it works, else localStorage. Reports which one, for the About screen. */
export async function openBrowserStore(): Promise<{ store: KeyValueStore; kind: 'indexeddb' | 'localstorage' }> {
  try {
    const s = await IndexedDbStore.open();
    // Probe a write so a broken IndexedDB (some private modes) falls back early.
    await s.set('__probe', '1');
    await s.delete('__probe');
    return { store: s, kind: 'indexeddb' };
  } catch {
    return { store: new LocalStorageStore(), kind: 'localstorage' };
  }
}

/** Asks the browser not to evict this site's storage. Returns whether storage is persistent. */
export async function requestPersistence(): Promise<boolean> {
  try {
    if (!navigator.storage?.persist) return false;
    if (await navigator.storage.persisted()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}
