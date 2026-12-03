/**
 * The free public services. 0.10.0: BlockCypher's keyless Dogecoin MAINNET API, cross-checked with Blockchair,
 * used after "Use this". 0.17.0: a pool with automatic fall-back (@dogejs/backends 0.4 PublicServiceBackend):
 * SoChain and Dogechain.com read, BlockCypher reads and is the one that sends, Blockchair cross-checks the tip.
 * On mainnet the wallet uses it by itself when no server is set (unless "Use your own server only" is chosen);
 * on the practice network (testnet) SoChain's test network is the fallback when no community server answers
 * (balance and history only: sending needs a community server). It is stored like any server: its URL in the
 * endpoint list (BlockCypher's API root on mainnet, as since 0.10.0; SoChain's test-network root on testnet).
 *
 * What changes when it is the wallet's server (see Wallet):
 * - the request budgets (counted on this device in localStorage, shared with the other DogeJS pages of this
 *   site because the allowances are per IP);
 * - address discovery uses a small gap (3 receive, 1 change) after one full scan (gap 20) per network,
 *   and "New address" stays within the small gap;
 * - polling is slower (receive watcher every 5 minutes, sent payments every 2 minutes);
 * - confirmations cannot be verified on this device (the services send no block headers): they show as
 *   "Reported by server";
 * - before signing, the previous transactions are fetched from Blockchair when it can be asked (they must
 *   hash to their txids, as always).
 *
 * A TEST build (build.mjs --test-rules ... --test-public FILE, never written into the site) replaces the base
 * URLs with local fakes; SoChain and Dogechain are then used only when the file names them.
 */
import { PublicServiceBackend, type BudgetStore, type PublicPoolStatus } from '@dogejs/backends';
import type { WalletNetwork } from './settings.js';
import { fmtTime, t } from './i18n.js';

declare const __DOGEJS_TEST_PUBLIC__: string | undefined;
type TestUrls = { blockcypher?: string; blockchair?: string; sochain?: string; dogechain?: string };
const TEST_BUILD = typeof __DOGEJS_TEST_PUBLIC__ === 'string' && __DOGEJS_TEST_PUBLIC__ !== '';
const TEST: TestUrls = TEST_BUILD ? (JSON.parse(__DOGEJS_TEST_PUBLIC__ as string) as TestUrls) : {};

/** BlockCypher's Dogecoin mainnet API root: the "server URL" the wallet stores for the free services on mainnet. */
export const PUBLIC_SERVICE_URL = TEST.blockcypher ?? 'https://api.blockcypher.com/v1/doge/main';
export const BLOCKCHAIR_URL = TEST.blockchair ?? 'https://api.blockchair.com/dogecoin';
/** 0.17.0: SoChain and Dogechain.com (in a test build only when the test file names them). */
export const SOCHAIN_URL: string | undefined = TEST_BUILD ? TEST.sochain : 'https://sochain.com/api/v3';
export const DOGECHAIN_URL: string | undefined = TEST_BUILD ? TEST.dogechain : 'https://dogechain.com/api/v3';
/** 0.17.0: the "server URL" stored for the free service on the practice network (SoChain's test network). */
export const PRACTICE_FREE_URL: string | undefined = SOCHAIN_URL ? `${SOCHAIN_URL}/DOGETEST` : undefined; // i18n-ignore (a URL)
export const publicServiceName = (): string => t('free.freePublicServices');

/** Small gaps used with the free service after the first full scan (see scan.ts for the full rule). */
export const FREE_RECEIVE_GAP = 3;
export const FREE_CHANGE_GAP = 1;
/** History read per address with the free service: one request. */
export const FREE_HISTORY_LIMIT = 50;
export const FREE_HEALTH_SECONDS = 300;
export const FREE_TRACK_SECONDS = 120;
/** localStorage keys of the budgets (the same keys as the Shop, Links and Watch pages). */
export const BUDGET_KEYS = {
  blockcypher: 'dogejs.free-service.blockcypher',
  blockchair: 'dogejs.free-service.blockchair',
  sochain: 'dogejs.free-service.sochain',
  dogechain: 'dogejs.free-service.dogechain',
} as const;

/** The stored URL of the free services on `network` (undefined: none there in this build). */
export function freeUrlFor(network: WalletNetwork): string | undefined {
  return network === 'mainnet' ? PUBLIC_SERVICE_URL : PRACTICE_FREE_URL;
}

/** The URL stands for the free services (on either network). */
export function isPublicUrl(url: string): boolean {
  const u = url.replace(/\/+$/, '');
  return u === PUBLIC_SERVICE_URL || (PRACTICE_FREE_URL !== undefined && u === PRACTICE_FREE_URL);
}

/** The free services are offered on this network with a card of their own and connect by themselves (mainnet). */
export function publicServiceFor(network: WalletNetwork): boolean {
  return network === 'mainnet';
}

/** 0.17.0: the practice network's fallback (SoChain's test network) exists in this build. */
export function practiceFreeFor(network: WalletNetwork): boolean {
  return network === 'testnet' && PRACTICE_FREE_URL !== undefined;
}

/** Every origin the free services contact on `network` (the runtime connect-src must allow them). */
export function publicOrigins(network: WalletNetwork = 'mainnet'): string[] {
  const so = SOCHAIN_URL ? [new URL(SOCHAIN_URL).origin] : [];
  if (network === 'testnet') return so;
  return [...so, ...(DOGECHAIN_URL ? [new URL(DOGECHAIN_URL).origin] : []), new URL(PUBLIC_SERVICE_URL).origin, new URL(BLOCKCHAIR_URL).origin].filter((o, i, a) => a.indexOf(o) === i);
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

const shared = new Map<WalletNetwork, PublicServiceBackend>();

/**
 * One backend per network for the whole page, so the probe, the check before saving and the wallet share
 * their short caches (and the budgets, which are also shared through localStorage).
 */
export function publicBackend(network: WalletNetwork = 'mainnet'): PublicServiceBackend {
  let b = shared.get(network);
  if (!b) {
    const store = (k: string) => {
      const st = localBudgetStore(k);
      return st ? { budgetStore: st } : {};
    };
    const sochain = SOCHAIN_URL ? { baseUrl: SOCHAIN_URL, timeoutMs: 15_000, cacheMs: 8_000, name: 'SoChain', ...store(BUDGET_KEYS.sochain) } : false;
    b =
      network === 'testnet'
        ? new PublicServiceBackend({ network: 'testnet', name: 'the free service', sochain: sochain || false })
        : new PublicServiceBackend({
            name: 'the free public services',
            sochain,
            dogechain: DOGECHAIN_URL ? { baseUrl: DOGECHAIN_URL, timeoutMs: 15_000, cacheMs: 8_000, name: 'Dogechain', ...store(BUDGET_KEYS.dogechain) } : false,
            blockcypher: { baseUrl: PUBLIC_SERVICE_URL, timeoutMs: 20_000, cacheMs: 8_000, name: 'BlockCypher', ...store(BUDGET_KEYS.blockcypher) },
            blockchair: { baseUrl: BLOCKCHAIR_URL, timeoutMs: 10_000, name: 'Blockchair', ...store(BUDGET_KEYS.blockchair) },
          });
    shared.set(network, b);
  }
  return b;
}

/** Tests: forget the shared backends. */
export function resetPublicBackend(): void {
  shared.clear();
}

/** The one-line summary: which free services answer and whether sending is possible. */
export function poolSummary(st: PublicPoolStatus, now = Date.now()): string {
  const answering = st.services.filter((x) => x.state === 'ok' || x.state === 'unused').filter((x) => x.roles.includes('reads') || x.roles.includes('send'));
  const head = answering.length ? t('free.servicesAnswering', { names: answering.map((x) => x.name).join(', ') }) : t('free.noneAnsweringShort');
  const send = st.network === 'testnet' ? t('free.sendingNeedsCommunity') : st.sending.available ? t('free.sendingAvailable') : t('free.sendingPausedUntil', { time: clockTime(st.sending.retryAt && st.sending.retryAt > now ? st.sending.retryAt : now + 60_000) });
  return `${head} · ${send}`;
}

/** One quiet line per service: its allowance when it answers, or when it is tried again. */
export function poolServiceLines(st: PublicPoolStatus, now = Date.now()): string[] {
  return st.services.map((x) => {
    if ((x.state === 'paused' || x.state === 'down') && x.retryAt !== undefined && x.retryAt > now) return t('free.restingUntil', { name: x.name, time: clockTime(x.retryAt) });
    if (x.state === 'paused' || x.state === 'down') return t('free.restingUntil', { name: x.name, time: clockTime(now + 60_000) });
    if (x.state === 'unused') return t('free.notAskedYet', { name: x.name });
    if (x.remaining !== undefined && x.limit !== undefined && x.per === 'day') return t('free.leftToday', { name: x.name, remaining: x.remaining, max: x.limit });
    if (x.remaining !== undefined && x.limit !== undefined && x.per === 'hour') return t('free.leftThisHour', { name: x.name, remaining: x.remaining, max: x.limit });
    return t('free.answeringName', { name: x.name });
  });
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
