/**
 * Attempt limiter for PIN unlocks (0.5.0), kept in storage so a reload does not reset it.
 *
 * The first 5 wrong PINs cost nothing extra. After the 5th wrong PIN the next try waits 1 minute,
 * after the 6th 5 minutes, after the 7th 30 minutes, and after the 8th and every later one 2 hours.
 * A correct PIN resets it. Nothing is ever erased on failures.
 *
 * An attempt is counted BEFORE the slow key derivation starts and only taken back by a success, so
 * closing or reloading the page in the middle of a try does not give a free guess.
 *
 * What this protects: someone holding the unlocked-looking device, typing at the keypad. What it
 * cannot protect: anyone who copies the browser's storage can read the encrypted vault and try PINs
 * offline without this counter (that cost is set by the PBKDF2 iteration count, see vault.ts). The
 * counter itself is plain, non-secret data; changing the device clock or clearing site data also
 * clears it, which only helps someone who already has full access to the device's storage.
 */
import type { KeyValueStore } from './storage.js';
import { t } from './i18n.js';

export const LIMITER_KEY = 'unlock-limiter';
export const FREE_ATTEMPTS = 5;
/** Waits after the 5th, 6th, 7th and 8th+ wrong PIN. */
export const LIMITER_WAITS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;
const MAX_WAIT_MS = LIMITER_WAITS_MS[LIMITER_WAITS_MS.length - 1]!;

/** The wait that follows `failures` wrong PINs in a row (0 = none). */
export function waitAfter(failures: number): number {
  if (!Number.isInteger(failures) || failures < FREE_ATTEMPTS) return 0;
  return LIMITER_WAITS_MS[Math.min(failures - FREE_ATTEMPTS, LIMITER_WAITS_MS.length - 1)]!;
}

export interface LimiterStatus {
  /** Wrong PINs in a row (including an attempt that never finished). */
  failures: number;
  /** Milliseconds until the next try is allowed (0 = now). */
  waitMs: number;
  /** Tries left before the next wait starts (0 while waiting). */
  freeLeft: number;
}

interface Stored {
  failures: number;
  /** Epoch ms of the last counted attempt. */
  at: number;
}

export class AttemptLimiter {
  readonly #store: KeyValueStore;
  readonly #now: () => number;
  constructor(store: KeyValueStore, now: () => number = Date.now) {
    this.#store = store;
    this.#now = now;
  }

  async #read(): Promise<Stored> {
    const raw = await this.#store.get(LIMITER_KEY);
    if (!raw) return { failures: 0, at: 0 };
    try {
      const o = JSON.parse(raw) as Partial<Stored>;
      const failures = Number.isInteger(o.failures) && (o.failures as number) >= 0 && (o.failures as number) < 1_000_000 ? (o.failures as number) : 0;
      const at = Number.isFinite(o.at) && (o.at as number) >= 0 ? (o.at as number) : 0;
      return { failures, at };
    } catch {
      return { failures: 0, at: 0 };
    }
  }

  async status(): Promise<LimiterStatus> {
    const s = await this.#read();
    const now = this.#now();
    const wait = waitAfter(s.failures);
    // A clock set back cannot stretch a wait beyond its own length.
    const at = Math.min(s.at, now);
    const waitMs = Math.max(0, Math.min(at + wait - now, MAX_WAIT_MS));
    const nextStage = s.failures < FREE_ATTEMPTS ? FREE_ATTEMPTS - s.failures : 1;
    return { failures: s.failures, waitMs, freeLeft: waitMs > 0 ? 0 : nextStage };
  }

  /**
   * Call before checking a PIN. Throws LimiterWait while a wait is running. Otherwise counts the
   * attempt as a failure in storage (taken back by success()).
   */
  async begin(): Promise<void> {
    const st = await this.status();
    if (st.waitMs > 0) throw new LimiterWait(st.waitMs);
    await this.#store.set(LIMITER_KEY, JSON.stringify({ failures: st.failures + 1, at: this.#now() }));
  }

  /** The PIN was right: back to zero. */
  async success(): Promise<void> {
    await this.#store.delete(LIMITER_KEY);
  }
}

export class LimiterWait extends Error {
  readonly waitMs: number;
  constructor(waitMs: number) {
    super(t('limiter.tooManyWrongPins', { waitText: waitText(waitMs) }));
    this.name = 'LimiterWait';
    this.waitMs = waitMs;
  }
}

/** "0:42", "4:59", "1:59:30". */
export function waitText(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
