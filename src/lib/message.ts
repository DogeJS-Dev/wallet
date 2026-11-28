/**
 * Message signing (Dogecoin Core signmessage format, used by "Sign in with Doge" style challenges).
 *
 * The preview makes the exact text visible: invisible and control characters are shown as
 * escapes, and the UI warns when the text looks like something other than a login challenge.
 */

import { signMessage, verifyMessage } from '@dogejs/core';
import { wipe } from './bytes.js';

export const MAX_MESSAGE_LENGTH = 4000;

export interface MessagePreview {
  /** The message exactly as it will be signed. */
  message: string;
  /** Visible rendering: control / invisible characters replaced by \u{...} escapes. */
  visible: string;
  lines: number;
  bytes: number;
  warnings: string[];
}

// Code point ranges of control, format and invisible characters (written as numbers on purpose).
const INVISIBLE_RANGES: [number, number][] = [
  [0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff],
];
export function isInvisible(cp: number): boolean {
  return INVISIBLE_RANGES.some(([a, b]) => cp >= a && cp <= b);
}
function revealInvisible(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    out += isInvisible(cp) ? `\\u{${cp.toString(16)}}` : ch;
  }
  return out;
}

export function previewMessage(message: string): MessagePreview {
  if (typeof message !== 'string' || message.length === 0) throw new RangeError('Enter the text to sign.');
  if (message.length > MAX_MESSAGE_LENGTH) throw new RangeError(`The text is longer than ${MAX_MESSAGE_LENGTH} characters.`);
  const warnings: string[] = [];
  const visible = revealInvisible(message);
  if (visible !== message) warnings.push('The text contains invisible or control characters (shown as \\u{...}). Be careful: what you see elsewhere may not be what you sign.');
  if (message !== message.trim()) warnings.push('The text starts or ends with spaces or line breaks. They are part of what you sign.');
  if (/\b(transfer|send|pay|withdraw|authori[sz]e|approve|owe|agree)\b/i.test(message)) {
    warnings.push('The text mentions payments or agreements. A signature proves you approved this text. Only sign it if you mean it.');
  }
  if (!/(nonce|challenge|sign in|login|log in|verify|domain|issued)/i.test(message)) {
    warnings.push('This does not look like a usual sign-in challenge. Only sign text you fully understand and expected to sign.');
  }
  return { message, visible, lines: message.split('\n').length, bytes: new TextEncoder().encode(message).length, warnings };
}

/** Signs with a private key copy, wipes it, and self-checks the signature against `address`. */
export function signWithKey(message: string, privateKey: Uint8Array, address: string): string {
  try {
    const sig = signMessage(message, privateKey, { compressed: true });
    if (!verifyMessage(message, address, sig)) throw new Error('Signature self-check failed.');
    return sig;
  } finally {
    wipe(privateKey);
  }
}
