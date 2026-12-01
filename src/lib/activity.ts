/**
 * 0.11.0: the activity list's helpers (display only; nothing here is stored or sent).
 *
 * - grouping by day ("Today", "Yesterday", "Nov 27");
 * - search and filters (all / received / sent);
 * - "Download activity (CSV)": the history as the wallet already holds it, written only when the
 *   person asks for it (formula injection neutralised like the Pay many receipt);
 * - recent recipients for Send, read from the history (addresses the wallet paid before). No address
 *   book is stored: the history is chain data the wallet already has.
 */

import { formatDoge } from '@dogejs/core';
import type { HistoryEntry } from './history.js';
import { csvEscape } from './payout.js';
import { fmtDate, t } from './i18n.js';

export type ActivityFilter = 'all' | 'in' | 'out';

/** Local calendar day of an entry (pending entries without a time count as today). */
function dayStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Today", "Yesterday", "Nov 27" (with the year when it is not this year). */
export function dayLabel(timeSec: number | undefined, now: number = Date.now()): string {
  if (timeSec === undefined) return t('activity.today');
  const tq = timeSec * 1000;
  const today = dayStart(now);
  const day = dayStart(tq);
  if (day >= today) return t('activity.today');
  if (day >= dayStart(today - 1)) return t('activity.yesterday');
  const sameYear = new Date(tq).getFullYear() === new Date(now).getFullYear();
  return fmtDate(tq, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Consecutive entries grouped under their day label (the history is already newest first). */
export function groupByDay(entries: readonly HistoryEntry[], now: number = Date.now()): { label: string; entries: HistoryEntry[] }[] {
  const out: { label: string; entries: HistoryEntry[] }[] = [];
  for (const e of entries) {
    const label = dayLabel(e.time, now);
    const last = out[out.length - 1];
    if (last && last.label === label) last.entries.push(e);
    else out.push({ label, entries: [e] });
  }
  return out;
}

/** The amount a person would search for: "250", "250.5", "12.50". */
function amountTexts(e: HistoryEntry): string[] {
  const v = e.kind === 'receive' ? e.received : e.kind === 'send' ? e.toOthers : e.net < 0n ? -e.net : e.net;
  const tq = formatDoge(v, { minDecimals: 2 });
  return [tq, tq.replace(/\.?0+$/, ''), tq.replace(/\B(?=(\d{3})+(?!\d))/g, ',')];
}

/**
 * Entries that match a filter and a search text. The search looks at the transaction id, the
 * addresses paid, the amount and the kind ("received", "sent"); letter case does not matter.
 */
export function filterActivity(entries: readonly HistoryEntry[], filter: ActivityFilter, query: string): HistoryEntry[] {
  const q = query.trim().toLowerCase().replace(/\s*doge$/, '');
  return entries.filter((e) => {
    if (filter === 'in' && e.kind !== 'receive') return false;
    if (filter === 'out' && e.kind === 'receive') return false;
    if (!q) return true;
    const words = [e.txid, ...e.counterparties, ...(e.paid ?? []).map((p) => p.address), e.kind === 'receive' ? 'received' : e.kind === 'send' ? 'sent paid' : 'moved self', ...amountTexts(e)].map((x) => x.toLowerCase()); // i18n-ignore
    return words.some((w) => w.includes(q));
  });
}

export const ACTIVITY_CSV_HEADER = 'date,type,amount_doge,fee_doge,status,confirmations,to,txid';

/** The history as CSV (ISO 8601 UTC dates; amounts as positive numbers with the type saying the direction). */
export function activityCsv(entries: readonly HistoryEntry[], network: string): string {
  const lines = entries.map((e) => {
    const when = e.time ? new Date(e.time * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') : '';
    const type = e.kind === 'receive' ? 'received' : e.kind === 'send' ? 'sent' : 'moved to self'; // i18n-ignore
    const amount = e.kind === 'receive' ? e.received : e.kind === 'send' ? e.toOthers : e.net < 0n ? -e.net : e.net;
    const status = e.flag === 'dropped' ? 'dropped' : e.confirmed ? 'confirmed' : 'pending';
    const to = e.kind === 'send' ? (e.paid && e.paid.length > 1 ? e.paid.map((p) => p.address) : e.counterparties).join(' ') : '';
    return [when, type, formatDoge(amount), e.fee !== undefined && e.kind !== 'receive' ? formatDoge(e.fee) : '', status, String(e.confirmations), csvEscape(to), e.txid].join(',');
  });
  return [`# DogeJS Wallet activity, ${network}`, ACTIVITY_CSV_HEADER, ...lines].join('\n') + '\n';
}

/** File name for the activity download: "dogejs-activity-mainnet-2026-11-29.csv". */
export function activityFileName(network: string, now: Date = new Date()): string {
  const d = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  return `dogejs-activity-${network}-${d}.csv`;
}

/**
 * Addresses this wallet paid before (single payments, newest first, no repeats), for one-tap reuse
 * on Send. Read from the history the wallet already holds; nothing is stored.
 */
export function recentRecipients(entries: readonly HistoryEntry[], max = 4): { address: string; lastAmount: bigint; time?: number }[] {
  const out: { address: string; lastAmount: bigint; time?: number }[] = [];
  for (const e of entries) {
    if (e.kind !== 'send' || e.flag === 'dropped') continue;
    if (e.paid && e.paid.length > 1) continue;
    const a = e.counterparties[0];
    if (!a || e.counterparties.length !== 1 || out.some((r) => r.address === a)) continue;
    out.push({ address: a, lastAmount: e.toOthers, ...(e.time !== undefined ? { time: e.time } : {}) });
    if (out.length >= max) break;
  }
  return out;
}

/** "D7rF…7GJk": the start and end of an address, for short lines (the full address is always shown before sending). */
export function shortAddress(a: string): string {
  // 0.14.0: word joiners (U+2060, invisible) around the ellipsis: a sentence never wraps the address in two.
  return a.length > 14 ? `${a.slice(0, 6)}\u2060…\u2060${a.slice(-4)}` : a;
}

/**
 * 0.12.0: "Has this request been paid?" From the wallet's own history: a payment received after the
 * request was made (or still pending) of at least the amount asked, and the address of the request
 * has been used. Returns the matching entry, or undefined. With no amount, any payment counts.
 */
export function requestPaid(history: readonly HistoryEntry[], opts: { addressUsed: boolean; amount?: bigint; sinceMs: number; slackMs?: number }): HistoryEntry | undefined {
  if (!opts.addressUsed) return undefined;
  const from = opts.sinceMs - (opts.slackMs ?? 10 * 60_000);
  return history.find((e) => e.kind === 'receive' && (e.time === undefined || e.time * 1000 >= from) && (opts.amount === undefined || e.received >= opts.amount));
}
