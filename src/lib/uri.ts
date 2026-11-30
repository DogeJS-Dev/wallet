/** dogecoin: payment URIs (BIP21 style, as @dogejs/pay builds them) and QR code matrices. */

import { formatDoge, parseDoge } from '@dogejs/core';
import qrcode from 'qrcode-generator';

/** `dogecoin:ADDRESS` with an optional `amount` (canonical DOGE decimal). */
export function paymentUri(address: string, amountKoinu?: bigint, message?: string): string {
  const q: string[] = [];
  if (amountKoinu !== undefined && amountKoinu > 0n) q.push(`amount=${encodeURIComponent(formatDoge(amountKoinu))}`);
  // 0.12.0: an optional note for the payer (BIP21 "message"), cleaned like an incoming one.
  const m = message === undefined ? '' : cleanParam(message).slice(0, REQUEST_NOTE_MAX);
  if (m) q.push(`message=${encodeURIComponent(m)}`);
  return q.length ? `dogecoin:${address}?${q.join('&')}` : `dogecoin:${address}`;
}

/** 0.12.0: longest note on a payment request (keeps the QR code easy to scan). */
export const REQUEST_NOTE_MAX = 60;

/** 0.12.0: the text shared with a payment request ("Please pay 25 DOGE for Lunch: dogecoin:…"). */
export function requestShareText(uri: string, amountKoinu?: bigint, note?: string): string {
  const n = note ? cleanParam(note).slice(0, REQUEST_NOTE_MAX) : '';
  const what = amountKoinu !== undefined && amountKoinu > 0n ? `Please pay ${formatDoge(amountKoinu)} DOGE` : 'Please pay me in Dogecoin';
  return `${what}${n ? ` for ${n}` : ''}: ${uri}`;
}

/** Parses an optional amount field for the receive screen. Empty means "no amount". */
export function parseOptionalAmount(text: string): { ok: true; koinu?: bigint } | { ok: false; reason: string } {
  const t = (text ?? '').trim();
  if (t === '') return { ok: true };
  if (!/^\d+(\.\d{1,8})?$/.test(t)) return { ok: false, reason: 'Use a number of DOGE with at most 8 decimal places, like 25 or 0.5.' };
  try {
    const v = parseDoge(t);
    return v > 0n ? { ok: true, koinu: v } : { ok: false, reason: 'The amount must be more than zero.' };
  } catch {
    return { ok: false, reason: 'That amount is not valid.' };
  }
}

/** QR code as a boolean matrix (error correction M). */
export function qrMatrix(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const rows: boolean[][] = [];
  for (let r = 0; r < n; r++) {
    const row: boolean[] = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

/** SVG path data ("M x y h1 v1 h-1 z" per dark module, merged per row run) for a QR matrix, quiet zone `margin`. */
export function qrPath(m: boolean[][], margin = 4): { d: string; size: number } {
  const n = m.length;
  let d = '';
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!m[r]![c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && m[r]![c]) c++;
      d += `M${start + margin} ${r + margin}h${c - start}v1h-${c - start}z`;
    }
  }
  return { d, size: n + 2 * margin };
}

export interface ParsedPaymentText {
  address: string;
  /** Amount in koinu, if the link asked for one. */
  amount?: bigint;
  /** Plain-text label and message from the link (cleaned; show as text only). */
  label?: string;
  message?: string;
}

const MAX_LINK = 2000;

function cleanParam(v: string): string {
  let t = '';
  for (const ch of v) {
    const cp = ch.codePointAt(0)!;
    // Drop control, format and bidi characters: a link must not be able to reorder what is shown.
    t += cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff ? ' ' : ch;
  }
  t = t.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}

/**
 * Reads what the user pasted or scanned into the recipient field: a bare address, or a
 * `dogecoin:ADDRESS?amount=..&label=..&message=..` payment link (BIP21 style). The address is NOT
 * validated here (send.ts checks checksum and network). Refuses links with a `req-` parameter it
 * does not understand (BIP21: the payer must not ignore those) and amounts that are not plain DOGE
 * decimals.
 */
export function parsePaymentText(input: string): { ok: true; value: ParsedPaymentText } | { ok: false; reason: string } {
  const text = (input ?? '').trim();
  if (text.length === 0) return { ok: false, reason: 'Enter or paste the recipient address.' };
  if (text.length > MAX_LINK) return { ok: false, reason: 'That text is too long to be an address or payment link.' };
  if (!/^dogecoin:/i.test(text)) {
    if (/\s/.test(text)) return { ok: false, reason: 'An address has no spaces. Check what you pasted.' };
    return { ok: true, value: { address: text } };
  }
  const body = text.slice('dogecoin:'.length).replace(/^\/\//, '');
  const q = body.indexOf('?');
  const address = (q < 0 ? body : body.slice(0, q)).trim();
  if (!address) return { ok: false, reason: 'This payment link has no address.' };
  const out: ParsedPaymentText = { address };
  if (q >= 0) {
    const seen = new Set<string>();
    for (const part of body.slice(q + 1).split('&')) {
      if (!part) continue;
      const eq = part.indexOf('=');
      let key: string;
      let value: string;
      try {
        key = decodeURIComponent(eq < 0 ? part : part.slice(0, eq)).toLowerCase();
        value = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, ' '));
      } catch {
        return { ok: false, reason: 'This payment link is not encoded correctly.' };
      }
      if (seen.has(key)) return { ok: false, reason: `This payment link repeats "${cleanParam(key)}".` };
      seen.add(key);
      if (key === 'amount') {
        const a = parseOptionalAmount(value);
        if (!a.ok || a.koinu === undefined) return { ok: false, reason: 'The amount in this payment link is not a valid DOGE amount.' };
        out.amount = a.koinu;
      } else if (key === 'label') {
        const l = cleanParam(value);
        if (l) out.label = l;
      } else if (key === 'message') {
        const m = cleanParam(value);
        if (m) out.message = m;
      } else if (key.startsWith('req-')) {
        return { ok: false, reason: `This payment link needs a feature this wallet does not have ("${cleanParam(key)}"). It was not used.` };
      }
      // Other parameters are optional by BIP21 and ignored.
    }
  }
  return { ok: true, value: out };
}
