/**
 * The free public service (0.10.0): BlockCypher's keyless Dogecoin MAINNET API, cross-checked with
 * Blockchair. Offered on mainnet only (BlockCypher has no Dogecoin test network), above the community
 * servers, and used only after "Use this". It is stored like any server: its URL in the endpoint list.
 *
 * What changes when it is the wallet's server (see Wallet):
 * - the request budget (3 per second, 100 per hour, 1000 per day, counted on this device in
 *   localStorage, shared with the other DogeJS pages of this site because the allowance is per IP);
 * - address discovery uses a small gap (3 receive, 1 change) after one full scan (gap 20) per network,
 *   and "New address" stays within the small gap;
 * - polling is slower (receive watcher every 5 minutes, sent payments every 2 minutes);
 * - confirmations cannot be verified on this device (the service sends no block headers): they show as
 *   "Reported by server";
 * - before signing, the previous transactions are fetched from Blockchair when it can be asked (they must
 *   hash to their txids, as always).
 *
 * A TEST build (build.mjs --test-rules ... --test-public FILE, never written into the site) replaces the
 * two base URLs with local fakes.
 */
import { PublicServiceBackend, type BudgetStore } from '@dogejs/backends';
import type { WalletNetwork } from './settings.js';
import { fmtTime, t } from './i18n.js';

declare const __DOGEJS_TEST_PUBLIC__: string | undefined;
const TEST: { blockcypher?: string; blockchair?: string } = typeof __DOGEJS_TEST_PUBLIC__ === 'string' && __DOGEJS_TEST_PUBLIC__ ? (JSON.parse(__DOGEJS_TEST_PUBLIC__) as { blockcypher?: string; blockchair?: string }) : {};

/** BlockCypher's Dogecoin mainnet API root: the "server URL" the wallet stores for the free service. */
export const PUBLIC_SERVICE_URL = TEST.blockcypher ?? 'https://api.blockcypher.com/v1/doge/main';
export const BLOCKCHAIR_URL = TEST.blockchair ?? 'https://api.blockchair.com/dogecoin';
export const publicServiceName = (): string => t('free.freePublicServiceBlockcypher');

/** Small gaps used with the free service after the first full scan (see scan.ts for the full rule). */
export const FREE_RECEIVE_GAP = 3;
export const FREE_CHANGE_GAP = 1;
/** History read per address with the free service: one request. */
export const FREE_HISTORY_LIMIT = 50;
export const FREE_HEALTH_SECONDS = 300;
export const FREE_TRACK_SECONDS = 120;
/** localStorage keys of the budgets (the same keys as the Shop, Links and Watch pages). */
export const BUDGET_KEYS = { blockcypher: 'dogejs.free-service.blockcypher', blockchair: 'dogejs.free-service.blockchair' } as const;

export function isPublicUrl(url: string): boolean {
  return url.replace(/\/+$/, '') === PUBLIC_SERVICE_URL;
}

/** The free service exists for this network. */
export function publicServiceFor(network: WalletNetwork): boolean {
  return network === 'mainnet';
}

/** Both origins the free service contacts (the runtime connect-src must allow both). */
export function publicOrigins(): string[] {
  return [new URL(PUBLIC_SERVICE_URL).origin, new URL(BLOCKCHAIR_URL).origin];
}

function localBudgetStore(key: string): BudgetStore | undefined {
  let ls: Storage | undefined;
  try {
    ls = globalThis.localStorage;
    if (!ls) return undefined;
  } catch {
    return undefined;
  }
  const s = ls;
  return {
    get: () => {
      try {
        return s.getItem(key);
      } catch {
        return null;
      }
    },
    set: (v) => {
      try {
        s.setItem(key, v);
      } catch {
        /* blocked or full: memory only */
      }
    },
  };
}

let shared: PublicServiceBackend | undefined;

/**
 * One backend for the whole page, so the probe, the check before saving and the wallet share their
 * short caches (and the budget, which is also shared through localStorage).
 */
export function publicBackend(): PublicServiceBackend {
  if (!shared) {
    const bc = localBudgetStore(BUDGET_KEYS.blockcypher);
    const ch = localBudgetStore(BUDGET_KEYS.blockchair);
    shared = new PublicServiceBackend({
      name: 'the free public service',
      blockcypher: { baseUrl: PUBLIC_SERVICE_URL, timeoutMs: 20_000, cacheMs: 8_000, name: 'BlockCypher', ...(bc ? { budgetStore: bc } : {}) },
      blockchair: { baseUrl: BLOCKCHAIR_URL, timeoutMs: 10_000, name: 'Blockchair', ...(ch ? { budgetStore: ch } : {}) },
    });
  }
  return shared;
}

/** Tests: forget the shared backend. */
export function resetPublicBackend(): void {
  shared = undefined;
}

/** "3:00 PM" in the reader's clock format. */
export function clockTime(ms: number): string {
  try {
    return fmtTime(ms, { hour: 'numeric', minute: '2-digit' });
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

/** The one sentence for a used-up allowance. */
export function pausedText(retryAt: number | undefined, now = Date.now()): string {
  const at = retryAt !== undefined && Number.isFinite(retryAt) && retryAt > now ? retryAt : now + 60_000;
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return sameDay ? t('free.pausedToStayWithin', { time: clockTime(at) }) : t('free.pausedUntilTomorrow', { time: clockTime(at) });
}
