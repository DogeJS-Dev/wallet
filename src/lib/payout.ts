/**
 * 0.9.0: "Pay many" (batch payouts): the list of payments, read from pasted rows, a CSV file or the
 * row editor, and checked before anything is built.
 *
 * CSV dialect: the same as `dogejs payout` in @dogejs/cli (cli/src/csv.ts), so files are
 * interchangeable:
 * - header "address,amount" or "address,amount,label" (the wallet also reads "address,amount,note");
 * - RFC 4180 subset: fields may be quoted, "" inside quotes is a quote, no multi-line fields;
 * - LF or CRLF line endings, an optional UTF-8 byte order mark, no bare CR;
 * - amounts are plain decimal DOGE strings (no exponents, signs or thousands separators, at most
 *   8 decimals), parsed to integer koinu with core's parseDoge. Never floats.
 * A FILE is read exactly like the CLI reads it (header required, no blank lines, no spaces around
 * values). PASTED text is read more kindly, because it usually comes from a spreadsheet or a chat:
 * the header is optional, cells may be separated by tabs, spaces around values and blank lines are
 * ignored, and a line may hold only an address (fill in the amount in the table).
 *
 * Problems with the shape of a line (a broken quote, too many columns) stop the whole import:
 * nothing from that text is added, and every such line is listed. Problems with a value (an invalid
 * address, a bad amount) are kept as rows marked invalid, so they can be fixed or removed.
 *
 * Files the wallet writes: the template and "Save this list as a template" use the CLI header
 * "address,amount,label" (a saved list has empty amounts: fill them in before paying); the receipt
 * is "address,amount,note,txid,date". Text fields are escaped like the CLI's report (quotes, and a
 * leading ' before = + - @ so a spreadsheet does not run them as formulas).
 */

import { DISCARD_THRESHOLD, MAX_MONEY, addressToScript, estimateSize, feeForSize, formatDoge, parseDoge, type Network } from '@dogejs/core';
import { MAX_PAYMENTS, checkRecipient, DEFAULT_FEE_RATE } from './send.js';
import { userMessage } from './errors.js';
import { fmtNum, t } from './i18n.js';

/**
 * At most this many payments in one batch. One transaction pays them all; 500 P2PKH outputs are
 * about 17 KB, far below the 100,000-byte standard limit (core MAX_STANDARD_TX_WEIGHT / 4), so
 * there is room left for the coins it spends. Larger lists are not split here: split them into
 * several files and pay them one after another (or use `dogejs payout`, which can split and resume).
 */
export const PAYOUT_MAX_ROWS = MAX_PAYMENTS;
/** Pasted text or a file larger than this is refused before it is read. */
export const PAYOUT_MAX_TEXT = 200_000;
export const NOTE_MAX = 200;

export const TEMPLATE_HEADER = 'address,amount,label';
export const RECEIPT_HEADER = 'address,amount,note,txid,date';
const FILE_HEADERS = ['address,amount', 'address,amount,label', 'address,amount,note'];

export interface PayoutRow {
  /** Stable id inside one editing session (not shown). */
  id: number;
  /** Line in the pasted text or file it came from (undefined for rows added by hand). */
  line?: number;
  address: string;
  /** DOGE as written; checked by checkPayout. */
  amount: string;
  note: string;
}

export interface LineProblem {
  line: number;
  message: string;
}

export interface ParsedPayout {
  rows: PayoutRow[];
  /** Problems with the shape of the text. When there are any, nothing is imported (the screen adds no row). */
  problems: LineProblem[];
}

let nextId = 1;
export const newRowId = (): number => nextId++;

/** Splits one CSV line exactly like the CLI (cli/src/csv.ts splitCsvLine). */
export function splitCsvLine(line: string): { fields: string[] } | { error: string } {
  const fields: string[] = [];
  let i = 0;
  for (;;) {
    let field = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) return { error: t('payout.unterminatedQuote') };
        const c = line[i] as string;
        if (c === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        field += c;
        i++;
      }
      if (i < line.length && line[i] !== ',') return { error: t('payout.textAfterAClosing') };
    } else {
      while (i < line.length && line[i] !== ',') {
        if (line[i] === '"') return { error: t('payout.aQuoteInsideAn') };
        field += line[i];
        i++;
      }
    }
    fields.push(field);
    if (i >= line.length) return { fields };
    i++;
    if (i >= line.length) {
      fields.push('');
      return { fields };
    }
  }
}

/** Pasted lines: tabs (spreadsheet copy) or commas; spaces around cells ignored; quotes as in CSV. */
function splitPastedLine(line: string, sep: ',' | '\t'): { fields: string[] } | { error: string } {
  const fields: string[] = [];
  let i = 0;
  const isSpace = (c: string | undefined) => c === ' ' || (sep === ',' && c === '\t');
  for (;;) {
    while (isSpace(line[i])) i++;
    let field = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) return { error: t('payout.aQuoteIsNot') };
        const c = line[i] as string;
        if (c === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        field += c;
        i++;
      }
      while (isSpace(line[i])) i++;
      if (i < line.length && line[i] !== sep) return { error: t('payout.thereIsTextAfter') };
    } else {
      while (i < line.length && line[i] !== sep) {
        if (line[i] === '"') return { error: t('payout.aQuoteIsIn') };
        field += line[i];
        i++;
      }
      field = field.trim();
    }
    fields.push(field);
    if (i >= line.length) return { fields };
    i++;
    if (i >= line.length) {
      fields.push('');
      return { fields };
    }
  }
}

const tooBig = (): ParsedPayout => ({ rows: [], problems: [{ line: 1, message: t('payout.thisIsTooMuch', { chars: fmtNum(PAYOUT_MAX_TEXT), rows: PAYOUT_MAX_ROWS }) }] });

/** Reads a CSV file exactly as `dogejs payout --csv` does (shape only; values are checked by checkPayout). */
export function parsePayoutFile(text: string): ParsedPayout {
  if (text.length > PAYOUT_MAX_TEXT) return tooBig();
  const problems: LineProblem[] = [];
  const rows: PayoutRow[] = [];
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (/\r(?!\n)/.test(src)) problems.push({ line: 1, message: t('payout.theFileHasA') });
  const lines = src.split(/\r\n|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return { rows: [], problems: [{ line: 1, message: t('payout.theFileIsEmpty') }] };
  const header = lines[0] as string;
  if (!FILE_HEADERS.includes(header)) {
    return { rows: [], problems: [...problems, { line: 1, message: t('payout.theFirstLineMust') }] };
  }
  const cols = header.split(',').length;
  for (let idx = 1; idx < lines.length; idx++) {
    const line = idx + 1;
    const tq = lines[idx] as string;
    if (tq === '') {
      problems.push({ line, message: t('payout.theLineIsEmpty') });
      continue;
    }
    const sp = splitCsvLine(tq);
    if ('error' in sp) {
      problems.push({ line, message: t('payout.theLineCannotBe', { error: sp.error }) });
      continue;
    }
    if (sp.fields.length !== cols) {
      problems.push({ line, message: t('payout.expectedColumnsFoundA', { cols, count: sp.fields.length }) });
      continue;
    }
    const [address, amount, note = ''] = sp.fields as [string, string, string?];
    if (address !== address.trim() || amount !== amount.trim()) {
      problems.push({ line, message: t('payout.thereAreSpacesAround') });
      continue;
    }
    rows.push({ id: newRowId(), line, address, amount, note });
  }
  if (rows.length === 0 && problems.length === 0) problems.push({ line: 1, message: t('payout.theFileHasNo') });
  if (rows.length > PAYOUT_MAX_ROWS) problems.push({ line: 1, message: t('payout.theFileHasPayments', { count: rows.length, PAYOUT_MAX_ROWS }) });
  return { rows, problems };
}

const PASTE_HEADER = /^"?address"?\s*[,\t]\s*"?amount"?(\s*[,\t]\s*"?(label|note)"?)?$/i;

/** Reads pasted rows: "address, amount, note" per line, commas or tabs, header optional. */
export function parsePayoutPaste(text: string): ParsedPayout {
  if (text.length > PAYOUT_MAX_TEXT) return tooBig();
  const problems: LineProblem[] = [];
  const rows: PayoutRow[] = [];
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = src.split(/\r\n|\n|\r/);
  let first = true;
  lines.forEach((raw, idx) => {
    const line = idx + 1;
    const tq = raw.trim();
    if (tq === '') return;
    if (first && PASTE_HEADER.test(tq)) {
      first = false;
      return;
    }
    first = false;
    const sp = splitPastedLine(raw, raw.includes('\t') ? '\t' : ',');
    if ('error' in sp) {
      problems.push({ line, message: t('payout.lineCannotBeRead', { line, error: sp.error }) });
      return;
    }
    if (sp.fields.length > 3) {
      problems.push({ line, message: t('payout.lineHasCellsUse', { line, count: sp.fields.length }) });
      return;
    }
    const [address = '', amount = '', note = ''] = sp.fields;
    rows.push({ id: newRowId(), line, address, amount, note });
  });
  if (rows.length === 0 && problems.length === 0) problems.push({ line: 1, message: t('payout.thereAreNoRows') });
  if (rows.length > PAYOUT_MAX_ROWS) problems.push({ line: 1, message: t('payout.thatIsRowsPay', { count: rows.length, PAYOUT_MAX_ROWS }) });
  return { rows, problems };
}

/* --------------------------------------------------------------------------------- checks */

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** Bidirectional overrides and invisible characters: they can make a note look like something else. */
const HIDDEN = /[؜​-‏‪-‮⁠-⁩﻿]/;

export interface AddressStatus {
  ok: boolean;
  /** Plain-language error when not ok (empty text: nothing typed yet). */
  error?: string;
}

/** Live check of one address field. */
export function checkPayoutAddress(address: string, network: Network): AddressStatus {
  const a = address.trim();
  if (!a) return { ok: false, error: t('payout.enterTheAddress') };
  try {
    checkRecipient(a, network);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: userMessage(e) };
  }
}

/** Parses one amount to koinu, or returns a plain-language error. Same rule as the CLI (parseDoge). */
export function checkPayoutAmount(amount: string): { ok: true; koinu: bigint } | { ok: false; error: string } {
  const a = amount.trim();
  if (!a) return { ok: false, error: t('payout.enterAnAmount') };
  let v: bigint;
  try {
    v = parseDoge(a);
  } catch {
    return { ok: false, error: t('payout.writeTheAmountIn') };
  }
  if (v === 0n) return { ok: false, error: t('payout.theAmountMustBe') };
  if (v < DISCARD_THRESHOLD) return { ok: false, error: t('payout.theSmallestPaymentIs', { amount: formatDoge(DISCARD_THRESHOLD) }) };
  if (v > MAX_MONEY) return { ok: false, error: t('payout.thatAmountIsToo') };
  return { ok: true, koinu: v };
}

export function checkPayoutNote(note: string): string | undefined {
  if (note.length > NOTE_MAX) return t('payout.theNoteIsLonger', { NOTE_MAX });
  if (CONTROL.test(note) || HIDDEN.test(note)) return t('payout.theNoteHasHidden');
  return undefined;
}

export interface CheckedRow {
  row: PayoutRow;
  /** 1-based position in the list (what the person sees). */
  n: number;
  errors: string[];
  addressOk: boolean;
  amountKoinu?: bigint;
  duplicate: boolean;
  own: boolean;
}

export interface PayoutCheck {
  rows: CheckedRow[];
  invalid: number;
  /** Addresses that appear on more than one row. */
  duplicates: string[];
  ownCount: number;
  /** Sum of the valid amounts, integer koinu. */
  total: bigint;
  /** Problems with the list as a whole (too many rows, more than the balance, ...). */
  problems: string[];
  /** True when the list may go to the review: no invalid row, no problem, duplicates acknowledged. */
  ready: boolean;
  needsDuplicateTick: boolean;
}

export interface PayoutCheckContext {
  network: Network;
  /** What the wallet can spend now (confirmed, not reserved), koinu. Undefined: not loaded. */
  spendable?: bigint;
  isOwnAddress?: (address: string) => boolean;
  duplicatesConfirmed?: boolean;
}

/** Checks every row and the list as a whole. Nothing proceeds while `ready` is false. */
export function checkPayout(rows: readonly PayoutRow[], ctx: PayoutCheckContext): PayoutCheck {
  const count = new Map<string, number>();
  for (const r of rows) {
    const a = r.address.trim();
    if (a) count.set(a, (count.get(a) ?? 0) + 1);
  }
  let total = 0n;
  let invalid = 0;
  let ownCount = 0;
  const checked = rows.map((row, i): CheckedRow => {
    const errors: string[] = [];
    const a = checkPayoutAddress(row.address, ctx.network);
    if (!a.ok) errors.push(a.error!);
    const m = checkPayoutAmount(row.amount);
    if (!m.ok) errors.push(m.error);
    const nErr = checkPayoutNote(row.note);
    if (nErr) errors.push(nErr);
    const duplicate = (count.get(row.address.trim()) ?? 0) > 1;
    const own = a.ok && (ctx.isOwnAddress?.(row.address.trim()) ?? false);
    if (own) ownCount++;
    if (errors.length) invalid++;
    else if (m.ok) total += m.koinu;
    return { row, n: i + 1, errors, addressOk: a.ok, ...(m.ok ? { amountKoinu: m.koinu } : {}), duplicate, own };
  });
  const duplicates = [...count.entries()].filter(([, c]) => c > 1).map(([addr]) => addr);
  const problems: string[] = [];
  if (rows.length === 0) problems.push(t('payout.addAtLeastOne'));
  if (rows.length > PAYOUT_MAX_ROWS) problems.push(t('payout.thereAreRowsPay', { count: rows.length, PAYOUT_MAX_ROWS }));
  if (ctx.spendable !== undefined && total > ctx.spendable) problems.push(t('payout.thePaymentsAddUp', { amount: formatDoge(total, { minDecimals: 2 }), amount2: formatDoge(ctx.spendable, { minDecimals: 2 }) }));
  if (ctx.spendable === undefined) problems.push(t('payout.theBalanceIsNot'));
  const needsDuplicateTick = duplicates.length > 0;
  const ready = invalid === 0 && problems.length === 0 && (!needsDuplicateTick || ctx.duplicatesConfirmed === true);
  return { rows: checked, invalid, duplicates, ownCount, total, problems, ready, needsDuplicateTick };
}

/**
 * An estimate of the network fee for the check screen ("about"): the largest coins first until they
 * cover the payments and the fee, P2PKH inputs, one output per payment plus change. The review shows
 * the exact fee of the transaction actually built.
 */
export function estimatePayoutFee(network: Network, coins: readonly bigint[], payments: readonly { address: string; amount: bigint }[], feeRate: bigint = DEFAULT_FEE_RATE): bigint | undefined {
  if (payments.length === 0) return undefined;
  const outputs = payments.map((p) => {
    try {
      return { script: addressToScript(p.address.trim(), network) };
    } catch {
      return { script: new Uint8Array(25) };
    }
  });
  outputs.push({ script: new Uint8Array(25) }); // change
  const total = payments.reduce((s, p) => s + p.amount, 0n);
  const sorted = [...coins].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  let sum = 0n;
  for (let n = 1; n <= sorted.length; n++) {
    sum += sorted[n - 1]!;
    const fee = feeForSize(estimateSize({ inputs: Array.from({ length: n }, () => ({ type: 'p2pkh' as const, compressed: true })), outputs }), feeRate);
    if (sum >= total + fee) return fee;
  }
  return undefined;
}

/* --------------------------------------------------------------------------------- files */

/** Escapes one CSV field like the CLI's report (formula injection neutralised). */
export function csvEscape(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** "Download a template": the CLI header only. */
export function templateCsv(): string {
  return `${TEMPLATE_HEADER}\n`;
}

/** "Save this list as a template": addresses and notes, amounts left empty. */
export function listTemplateCsv(rows: readonly { address: string; note: string }[]): string {
  return [TEMPLATE_HEADER, ...rows.map((r) => `${csvEscape(r.address)},,${csvEscape(r.note)}`)].join('\n') + '\n';
}

/** The receipt after paying: one line per payment, with the txid and the date (ISO 8601, UTC). */
export function receiptCsv(rows: readonly { address: string; amount: bigint; note: string }[], txid: string, date: Date): string {
  const when = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return [RECEIPT_HEADER, ...rows.map((r) => [csvEscape(r.address), formatDoge(r.amount), csvEscape(r.note), txid, when].join(','))].join('\n') + '\n';
}
