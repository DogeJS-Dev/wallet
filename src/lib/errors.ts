/**
 * User-facing errors. Messages are written for people, never include secrets (the wallet never puts
 * key material into any error), and text coming from a server is cleaned and shortened before it is
 * shown.
 */

import { BackendError } from '@dogejs/backends';
import { DogeError } from '@dogejs/core';
import { LedgerError } from '@dogejs/ledger';
import { isInvisible } from './message.js';
import { ScanError } from './scan.js';
import { VaultError } from './vault.js';
import { pausedText } from './public-service.js';

export type WalletErrorCode =
  | 'INVALID_ADDRESS'
  | 'WRONG_NETWORK_ADDRESS'
  | 'INVALID_AMOUNT'
  | 'DUST'
  | 'INSUFFICIENT_FUNDS'
  | 'FEE_GUARD'
  | 'UTXO_MISMATCH'
  | 'ENDPOINT'
  | 'DISAGREEMENT'
  | 'NO_ENDPOINT'
  | 'WRONG_NETWORK_ENDPOINT'
  | 'WATCH_ONLY'
  | 'FILE'
  | 'REJECTED'
  | 'BROADCAST_UNKNOWN'
  | 'LOCKED'
  | 'BAD_STATE'
  | 'LOCKED_OUT'
  | 'DEVICE'
  | 'DEVICE_REJECTED'
  /** 0.9.0, Pay many. */
  | 'TOO_MANY'
  | 'TOO_LARGE'
  | 'DUPLICATE'
  | 'NOT_AVAILABLE'
  | 'INTERNAL';

export class WalletError extends Error {
  readonly code: WalletErrorCode;
  readonly causeError: unknown;
  constructor(code: WalletErrorCode, message: string, cause?: unknown) {
    super(message);
    this.name = 'WalletError';
    this.code = code;
    this.causeError = cause;
  }
}

/** Removes control characters and shortens untrusted text (for example a node's reject reason). */
export function cleanText(text: string, max = 240): string {
  let t = '';
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0)!;
    t += isInvisible(cp) ? ' ' : ch;
  }
  t = t.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function backendMessage(e: BackendError): string {
  switch (e.code) {
    case 'NETWORK':
      return 'Could not reach the server. Check your connection and the server URL (it must allow requests from this page: CORS).';
    case 'TIMEOUT':
      return 'The server took too long to answer. Try again.';
    case 'HTTP':
      return `The server answered with an error${e.status ? ` (HTTP ${e.status})` : ''}.`;
    case 'WRONG_NETWORK':
      return `A server serves ${e.actualNetwork ?? 'another network'}${e.expectedNetwork ? `, but this wallet is on ${e.expectedNetwork}` : ''}. It was refused. Check the server URL.`;
    case 'BAD_RESPONSE':
      return e.disagreement || /agreement|agree/.test(e.message)
        ? 'Your servers did not agree on this data. One may be behind or dishonest. Nothing was sent. Try again in a minute; if it keeps happening, check your servers.'
        : 'The server sent data that does not check out. It may be faulty or dishonest. Nothing was sent.';
    case 'UNSUPPORTED':
      return 'Your server does not support what the wallet needs (an Esplora-style address index).';
    case 'RATE_LIMITED':
      return pausedText(e.retryAt);
    case 'REJECTED':
      return `The network refused the transaction: ${cleanText(e.message.replace(/^.*?Broadcast rejected:\s*/i, ''))}`;
    default:
      return 'The server failed.';
  }
}

/** Finds a BackendError of `code` anywhere in an error chain (wrapped, or a FallbackBackend cause). */
export function findBackendError(e: unknown, pred: (b: BackendError) => boolean, depth = 0): BackendError | undefined {
  if (depth > 6 || e === null || typeof e !== 'object') return undefined;
  if (e instanceof BackendError) {
    if (pred(e)) return e;
    for (const c of e.causes ?? []) {
      const hit = findBackendError(c, pred, depth + 1);
      if (hit) return hit;
    }
    return undefined;
  }
  const inner = (e as { causeError?: unknown }).causeError;
  return inner === undefined ? undefined : findBackendError(inner, pred, depth + 1);
}

export function userMessage(e: unknown): string {
  if (e instanceof WalletError) return e.message;
  if (e instanceof VaultError) return e.message;
  // 0.8.0: Ledger errors are written as plain sentences and never hold secrets (there are none).
  if (e instanceof LedgerError) return e.message;
  if (e instanceof ScanError) {
    const inner = e.causeError instanceof BackendError ? ` ${backendMessage(e.causeError)}` : '';
    return `${e.message}${inner} The balance shown may be out of date.`;
  }
  if (e instanceof BackendError) return backendMessage(e);
  if (e instanceof DogeError) {
    switch (e.code) {
      case 'WRONG_NETWORK':
        return 'That address belongs to a different network.';
      case 'INSUFFICIENT_FUNDS':
        return 'Not enough spendable coins for this amount plus the fee.';
      case 'DUST_OUTPUT':
        return 'The amount is too small. The smallest payment is 0.01 DOGE.';
      case 'FEE_TOO_HIGH':
        return `Stopped by a fee safety check: ${cleanText(e.message, 400)}`;
      case 'FEE_TOO_LOW':
        return 'The fee would be below what nodes relay.';
      case 'UTXO_MISMATCH':
      case 'UTXO_UNVERIFIED':
        return 'The server described a coin that does not match its own transaction data. It may be dishonest. Nothing was sent.';
      case 'INVALID_CHECKSUM':
      case 'INVALID_ENCODING':
      case 'INVALID_LENGTH':
      case 'INVALID_VERSION':
        return 'That is not a valid Dogecoin address. Check for typos.';
      case 'INVALID_AMOUNT':
        return 'That amount is not valid. Use a number of DOGE with at most 8 decimal places.';
      default:
        return `The transaction could not be built (${e.code}).`;
    }
  }
  return 'Something went wrong. Nothing was sent.';
}
