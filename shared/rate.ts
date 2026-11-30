/** Exchange rates for the apps: parsing without floats, one fetch with a timeout, and a once-a-minute feed. */
export const FIAT_CURRENCIES = ['USD', 'CAD', 'EUR', 'GBP', 'AUD'] as const;
export type FiatCurrency = (typeof FIAT_CURRENCIES)[number];
export function isFiat(v: unknown): v is FiatCurrency {
  return typeof v === 'string' && (FIAT_CURRENCIES as readonly string[]).includes(v);
}

/** Rate scale: priceE8 = fiat per DOGE * 1e8. */
export const RATE_SCALE = 100_000_000n;

/**
 * Parses a price token as it appears in JSON ("0.0812", "1.2e-1") into priceE8, rounding half up at the 8th decimal.
 * Never goes through a float. Returns null for anything that is not a positive plain number.
 */
export function parsePriceE8(token: string): bigint | null {
  if (typeof token !== 'string') return null;
  const m = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(token.trim());
  if (!m) return null;
  let digits = (m[1] as string) + (m[2] ?? '');
  let pointAt = (m[1] as string).length + Number(m[3] ?? 0); // position of the decimal point within `digits`
  if (Math.abs(Number(m[3] ?? 0)) > 30) return null;
  if (pointAt < 0) {
    digits = '0'.repeat(-pointAt) + digits;
    pointAt = 0;
  }
  if (pointAt > digits.length) digits = digits.padEnd(pointAt, '0');
  const whole = digits.slice(0, pointAt) || '0';
  let frac = digits.slice(pointAt);
  let roundUp = false;
  if (frac.length > 8) {
    roundUp = (frac.charCodeAt(8) as number) >= 53; // '5'
    frac = frac.slice(0, 8);
  }
  let v = BigInt(whole) * RATE_SCALE + BigInt(frac.padEnd(8, '0'));
  if (roundUp) v += 1n;
  return v > 0n ? v : null;
}

export const RATE_SOURCE = 'CoinGecko';
export const RATE_URL = 'https://api.coingecko.com/api/v3/simple/price?ids=dogecoin&vs_currencies=usd,cad,eur,gbp,aud&include_last_updated_at=true';
/** The live rate is asked for at most this often. */
export const RATE_MIN_INTERVAL_MS = 60_000;
/** A quote older than this is flagged as old. */
export const RATE_OLD_MS = 15 * 60_000;

export interface RateQuote {
  currency: FiatCurrency;
  /** Fiat price of one DOGE, scaled by 1e8, as a decimal string (JSON safe). */
  priceE8: string;
  /** When we fetched it, ms since epoch. */
  fetchedAt: number;
  /** The source's own timestamp, ms since epoch, when it gave one. */
  sourceTime?: number;
  source: string;
  manual?: boolean;
}

/** Reads the CoinGecko answer from its raw TEXT, so that no price is ever turned into a float. */
export function parseQuotes(text: string, fetchedAt: number): Partial<Record<FiatCurrency, RateQuote>> {
  const out: Partial<Record<FiatCurrency, RateQuote>> = {};
  const block = /"dogecoin"\s*:\s*\{([^}]*)\}/.exec(text);
  if (!block) return out;
  const body = block[1] as string;
  const t = /"last_updated_at"\s*:\s*(\d{9,11})\b/.exec(body);
  const sourceTime = t ? Number(t[1]) * 1000 : undefined;
  for (const cur of ['usd', 'cad', 'eur', 'gbp', 'aud']) {
    const m = new RegExp(`"${cur}"\\s*:\\s*([0-9.eE+-]+)`).exec(body);
    if (!m) continue;
    const p = parsePriceE8(m[1] as string);
    const code = cur.toUpperCase();
    if (p !== null && isFiat(code)) {
      const q: RateQuote = { currency: code, priceE8: p.toString(), fetchedAt, source: RATE_SOURCE };
      if (sourceTime !== undefined) q.sourceTime = sourceTime;
      out[code] = q;
    }
  }
  return out;
}

export type FetchFn = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** One request for every currency; null when the source cannot be read. Never throws. */
export async function fetchQuotes(fetchFn: FetchFn, now: number = Date.now(), timeoutMs = 10_000): Promise<Partial<Record<FiatCurrency, RateQuote>> | null> {
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchFn(RATE_URL, ctl ? { signal: ctl.signal } : undefined);
    if (!res.ok) return null;
    const q = parseQuotes(await res.text(), now);
    return Object.keys(q).length === 0 ? null : q;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** One rate for one currency; null when the source cannot be read. */
export async function fetchQuote(fetchFn: FetchFn, currency: FiatCurrency, now: number = Date.now(), timeoutMs = 10_000): Promise<RateQuote | null> {
  return (await fetchQuotes(fetchFn, now, timeoutMs))?.[currency] ?? null;
}

export class RateFeed {
  private last = 0;
  private quotes: Partial<Record<FiatCurrency, RateQuote>> = {};
  private inflight: Promise<boolean> | null = null;
  constructor(private readonly fetchFn: FetchFn, private readonly now: () => number = Date.now) {}

  get(currency: FiatCurrency): RateQuote | undefined {
    return this.quotes[currency];
  }
  seed(quotes: Partial<Record<FiatCurrency, RateQuote>>): void {
    for (const k of Object.keys(quotes) as FiatCurrency[]) {
      const q = quotes[k];
      if (q) {
        this.quotes[k] = q;
        this.last = Math.max(this.last, q.fetchedAt);
      }
    }
  }
  all(): Partial<Record<FiatCurrency, RateQuote>> {
    return { ...this.quotes };
  }
  /** True when a refresh would be allowed now (the last try was over a minute ago). */
  canRefresh(): boolean {
    return this.last === 0 || this.now() - this.last >= RATE_MIN_INTERVAL_MS;
  }
  /** Fetches at most once a minute (a failed try counts too). Resolves true when quotes are held after the call. */
  async refresh(): Promise<boolean> {
    const t = this.now();
    if (this.inflight) return this.inflight;
    if (!this.canRefresh()) return Object.keys(this.quotes).length > 0;
    this.last = t;
    this.inflight = (async () => {
      try {
        const q = await fetchQuotes(this.fetchFn, t);
        if (!q) return false;
        this.quotes = { ...this.quotes, ...q };
        return true;
      } finally {
        this.inflight = null;
      }
    })();
    return this.inflight;
  }
}

/** Parses what a person typed as "1 DOGE = ? currency" ("0.08" or "0,08"). Returns priceE8 as a decimal string, or null. */
export function parseManualRate(text: string): string | null {
  const p = parsePriceE8(text.trim().replace(/,/g, '.'));
  return p === null ? null : p.toString();
}
