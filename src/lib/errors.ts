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
import { t } from './i18n.js';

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
  let tq = '';
  for (const ch of String(text ?? '')) {
    const cp = ch.codePointAt(0)!;
    tq += isInvisible(cp) ? ' ' : ch;
  }
  tq = tq.replace(/\s+/g, ' ').trim();
  return tq.length > max ? `${tq.slice(0, max - 1)}…` : tq;
}

export function backendMessage(e: BackendError): string {
  // 0.17.0: the free public services name themselves (BackendError.service): plain causes, never "CORS".
  if (e.service !== undefined && (e.code === 'NETWORK' || e.code === 'TIMEOUT' || e.code === 'HTTP')) {
    return e.service === 'all' ? t('free.noneAnswering') : t('free.notAnswering', { name: e.service });
  }
  switch (e.code) {
    case 'NETWORK':
      return t('err.couldNotReachThe');
    case 'TIMEOUT':
      return t('err.theServerTookToo');
    case 'HTTP':
      return t('err.theServerAnsweredWith', { v: e.status ? ` (HTTP ${e.status})` : '' });
    case 'WRONG_NETWORK':
      return t('err.aServerServesIt', { v: e.actualNetwork ?? t('err.anotherNetwork'), v2: e.expectedNetwork ? t('err.butThisWalletIs', { expectedNetwork: e.expectedNetwork }) : '' });
    case 'BAD_RESPONSE':
      return e.disagreement || /agreement|agree/.test(e.message)
        ? t('err.yourServersDidNot')
        : t('err.theServerSentData');
    case 'UNSUPPORTED':
      return t('err.yourServerDoesNot');
    case 'RATE_LIMITED':
      return pausedText(e.retryAt);
    case 'REJECTED':
      return t('err.theNetworkRefusedThe', { reason: cleanText(e.message.replace(/^.*?Broadcast rejected:\s*/i, '')) });
    default:
      return t('err.theServerFailed');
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
    return t('err.theBalanceShownMay', { message: e.message, inner });
  }
  if (e instanceof BackendError) return backendMessage(e);
  if (e instanceof DogeError) {
    switch (e.code) {
      case 'WRONG_NETWORK':
        return t('err.thatAddressBelongsTo');
      case 'INSUFFICIENT_FUNDS':
        return t('err.notEnoughSpendableCoins');
      case 'DUST_OUTPUT':
        return t('err.theAmountIsToo');
      case 'FEE_TOO_HIGH':
        return t('err.stoppedByAFee', { reason: cleanText(e.message, 400) });
      case 'FEE_TOO_LOW':
        return t('err.theFeeWouldBe');
      case 'UTXO_MISMATCH':
      case 'UTXO_UNVERIFIED':
        return t('err.theServerDescribedA');
      case 'INVALID_CHECKSUM':
      case 'INVALID_ENCODING':
      case 'INVALID_LENGTH':
      case 'INVALID_VERSION':
        return t('err.thatIsNotA');
      case 'INVALID_AMOUNT':
        return t('err.thatAmountIsNot');
      default:
        return t('err.theTransactionCouldNot', { code: e.code });
    }
  }
  return t('err.somethingWentWrongNothing');
}
