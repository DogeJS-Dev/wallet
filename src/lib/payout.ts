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
        if (i >= line.length) return { error: 'unterminated quote' };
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
      if (i < line.length && line[i] !== ',') return { error: 'text after a closing quote' };
    } else {
      while (i < line.length && line[i] !== ',') {
        if (line[i] === '"') return { error: 'a quote inside an unquoted field' };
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
        if (i >= line.length) return { error: 'a quote is not closed' };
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
      if (i < line.length && line[i] !== sep) return { error: 'there is text after a closing quote' };
    } else {
      while (i < line.length && line[i] !== sep) {
        if (line[i] === '"') return { error: 'a quote is in the middle of a cell (put the whole cell in quotes)' };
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

const tooBig = (): ParsedPayout => ({ rows: [], problems: [{ line: 1, message: `This is too much text (more than ${PAYOUT_MAX_TEXT.toLocaleString('en-US')} characters). Pay at most ${PAYOUT_MAX_ROWS} people at a time.` }] });

/** Reads a CSV file exactly as `dogejs payout --csv` does (shape only; values are checked by checkPayout). */
export function parsePayoutFile(text: string): ParsedPayout {
  if (text.length > PAYOUT_MAX_TEXT) return tooBig();
  const problems: LineProblem[] = [];
  const rows: PayoutRow[] = [];
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (/\r(?!\n)/.test(src)) problems.push({ line: 1, message: 'The file has a bare carriage return. Save it with LF or CRLF line endings.' });
  const lines = src.split(/\r\n|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return { rows: [], problems: [{ line: 1, message: 'The file is empty.' }] };
  const header = lines[0] as string;
  if (!FILE_HEADERS.includes(header)) {
    return { rows: [], problems: [...problems, { line: 1, message: 'The first line must be the header "address,amount" or "address,amount,label". Download the template to see the format.' }] };
  }
  const cols = header.split(',').length;
  for (let idx = 1; idx < lines.length; idx++) {
    const line = idx + 1;
    const t = lines[idx] as string;
    if (t === '') {
      problems.push({ line, message: 'The line is empty.' });
      continue;
    }
    const sp = splitCsvLine(t);
    if ('error' in sp) {
      problems.push({ line, message: `The line cannot be read: ${sp.error}.` });
      continue;
    }
    if (sp.fields.length !== cols) {
      problems.push({ line, message: `Expected ${cols} columns, found ${sp.fields.length}. A note with a comma needs quotes around it.` });
      continue;
    }
    const [address, amount, note = ''] = sp.fields as [string, string, string?];
    if (address !== address.trim() || amount !== amount.trim()) {
      problems.push({ line, message: 'There are spaces around a value.' });
      continue;
    }
    rows.push({ id: newRowId(), line, address, amount, note });
  }
  if (rows.length === 0 && problems.length === 0) problems.push({ line: 1, message: 'The file has no payments.' });
  if (rows.length > PAYOUT_MAX_ROWS) problems.push({ line: 1, message: `The file has ${rows.length} payments. Pay at most ${PAYOUT_MAX_ROWS} at a time: split it into smaller files.` });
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
    const t = raw.trim();
    if (t === '') return;
    if (first && PASTE_HEADER.test(t)) {
      first = false;
      return;
    }
    first = false;
    const sp = splitPastedLine(raw, raw.includes('\t') ? '\t' : ',');
    if ('error' in sp) {
      problems.push({ line, message: `Line ${line} cannot be read: ${sp.error}.` });
      return;
    }
    if (sp.fields.length > 3) {
      problems.push({ line, message: `Line ${line} has ${sp.fields.length} cells; use address, amount, note. A note with a comma needs quotes around it.` });
      return;
    }
    const [address = '', amount = '', note = ''] = sp.fields;
    rows.push({ id: newRowId(), line, address, amount, note });
  });
  if (rows.length === 0 && problems.length === 0) problems.push({ line: 1, message: 'There are no rows to add. Write one payment per line: address, amount, note.' });
  if (rows.length > PAYOUT_MAX_ROWS) problems.push({ line: 1, message: `That is ${rows.length} rows. Pay at most ${PAYOUT_MAX_ROWS} at a time.` });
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
  if (!a) return { ok: false, error: 'Enter the address.' };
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
  if (!a) return { ok: false, error: 'Enter an amount.' };
  let v: bigint;
  try {
    v = parseDoge(a);
  } catch {
    return { ok: false, error: 'Write the amount in DOGE, like 12.5: digits, a dot, at most 8 decimals. No signs, spaces or thousands separators.' };
  }
  if (v === 0n) return { ok: false, error: 'The amount must be more than zero.' };
  if (v < DISCARD_THRESHOLD) return { ok: false, error: `The smallest payment is ${formatDoge(DISCARD_THRESHOLD)} DOGE. Smaller payments are "dust" that nodes do not relay.` };
  if (v > MAX_MONEY) return { ok: false, error: 'That amount is too large.' };
  return { ok: true, koinu: v };
}

export function checkPayoutNote(note: string): string | undefined {
  if (note.length > NOTE_MAX) return `The note is longer than ${NOTE_MAX} characters.`;
  if (CONTROL.test(note) || HIDDEN.test(note)) return 'The note has hidden or control characters. Type it again.';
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
  if (rows.length === 0) problems.push('Add at least one payment.');
  if (rows.length > PAYOUT_MAX_ROWS) problems.push(`There are ${rows.length} rows. Pay at most ${PAYOUT_MAX_ROWS} people at a time: remove some rows and pay them in a second batch.`);
  if (ctx.spendable !== undefined && total > ctx.spendable) problems.push(`The payments add up to ${formatDoge(total, { minDecimals: 2 })} DOGE, but you can spend ${formatDoge(ctx.spendable, { minDecimals: 2 })} DOGE (before the fee). Coins still waiting for a confirmation cannot be spent yet.`);
  if (ctx.spendable === undefined) problems.push('The balance is not loaded yet.');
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
