/**
 * 0.11.0: display choices kept on this device ("ui:" keys, no secrets, not part of the settings record):
 *
 * - "Hide balance": amounts on Home are shown as dots until tapped again (for using the wallet in public).
 * - "Show value in": an optional fiat line under the balance and next to amounts, from the same
 *   keyless rate source the DogeJS shop uses (CoinGecko, shared/rate.ts). OFF until the person chooses a
 *   currency; while off, no rate is ever asked for. Display only: every amount that is sent is in DOGE.
 */

import { FIAT_CURRENCIES, RATE_SOURCE, RATE_URL, isFiat, type FiatCurrency, type RateQuote } from '../../shared/rate.js';
import { t } from './i18n.js';

export { FIAT_CURRENCIES, RATE_SOURCE, RATE_URL, isFiat, type FiatCurrency, type RateQuote };

export const HIDE_BALANCE_KEY = 'ui:hide-balance';
export const FIAT_KEY = 'ui:fiat';

/** The origin the rate is read from (added to the page's connection list only while a currency is chosen). */
export const RATE_ORIGIN = new URL(RATE_URL).origin;

/** A stored currency choice, or undefined (off) for anything else. */
export function readFiat(v: string | undefined): FiatCurrency | undefined {
  return isFiat(v) ? v : undefined;
}

/** Value of `koinu` at `priceE8` (fiat per DOGE x 1e8), in cents, rounded half up. No floats. */
export function fiatCents(koinu: bigint, priceE8: bigint): bigint {
  const neg = koinu < 0n;
  const k = neg ? -koinu : koinu;
  // koinu / 1e8 DOGE * priceE8 / 1e8 fiat * 100 cents = koinu * priceE8 / 1e14
  const c = (k * priceE8 + 50_000_000_000_000n) / 100_000_000_000_000n;
  return neg ? -c : c;
}

const SYMBOL: Record<FiatCurrency, string> = { USD: '$', CAD: 'CA$', EUR: '€', GBP: '£', AUD: 'A$' };

/** "$26.40", "€1,204.00", "≈ $0.00" never: under one cent reads "under $0.01". */
export function formatFiat(cents: bigint, cur: FiatCurrency): string {
  const neg = cents < 0n;
  const c = neg ? -cents : cents;
  if (c === 0n) return t('display.under001', { v: SYMBOL[cur] });
  const whole = (c / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = (c % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${SYMBOL[cur]}${whole}.${frac}`;
}

/** "about $26.40" for a DOGE amount, or undefined without a usable quote. */
export function fiatText(koinu: bigint, q: RateQuote | undefined): string | undefined {
  if (!q) return undefined;
  if (koinu === 0n) return `${SYMBOL[q.currency]}0.00`;
  return formatFiat(fiatCents(koinu, BigInt(q.priceE8)), q.currency);
}

/** 0.12.0: Display options (no personal data): larger text and stronger contrast, as classes on <html>. */
export const TEXT_LARGE_KEY = 'ui:text-large';
export const CONTRAST_KEY = 'ui:contrast-more';
/** 0.15.0: '0' = no vibration on success (absent: on, where the device can vibrate). */
export const HAPTICS_KEY = 'ui:haptics';
/**
 * 0.16.0: '0' = do not offer "Switch to real Dogecoin" on Home for a practice (testnet) wallet: set when the
 * card is dismissed, or when someone chooses the practice network themselves (first-run Advanced, More > Network).
 */
export const PRACTICE_CARD_KEY = 'ui:practice-card';

/**
 * 0.12.0: a typed fiat amount ("12.50") to DOGE in koinu at `priceE8`, rounded DOWN to whole
 * hundredths of a DOGE (so the DOGE shown is what is sent, and never more than the typed value).
 * Undefined for anything that is not a positive amount with at most 2 decimals.
 */
export function fiatToKoinu(text: string, priceE8: bigint): bigint | undefined {
  const tq = (text ?? '').trim().replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(tq) || priceE8 <= 0n) return undefined;
  const [w, f = ''] = tq.split('.');
  const cents = BigInt(w!) * 100n + BigInt((f + '00').slice(0, 2));
  if (cents <= 0n) return undefined;
  // cents / 100 fiat / (priceE8 / 1e8) DOGE * 1e8 koinu = cents * 1e14 / priceE8
  const k = (cents * 100_000_000_000_000n) / priceE8;
  const unit = 1_000_000n; // 0.01 DOGE
  const r = (k / unit) * unit;
  return r > 0n ? r : undefined;
}
