/**
 * Gap-limit address discovery (BIP44 "account discovery", per chain).
 *
 * For each chain (0 receive, 1 change) addresses are checked in order. An address is "used" if the
 * endpoint reports any transaction for it (confirmed or not). Scanning stops after GAP_LIMIT (20)
 * consecutive unused addresses following the last used one, so indexes 0 .. lastUsed + 20 are known.
 * This is the BIP44 rule; wallets that skip more than 20 addresses in a row may have funds this scan
 * does not find.
 *
 * Failures are not hidden: if any request fails the whole scan fails with ScanError, because a
 * partial scan would show a balance that looks complete but is not.
 */

import type { ChainBackend, Transaction as BackendTx } from '@dogejs/backends';
import type { AccountView, Chain, DerivedAddress } from './account.js';

export const GAP_LIMIT = 20;
/** Hard cap so a server that claims every address is used cannot make the scan run forever. */
export const MAX_SCAN_ADDRESSES = 2000;
export const HISTORY_LIMIT = 500;

export interface ScannedAddress extends DerivedAddress {
  used: boolean;
  txs: BackendTx[];
}

export interface ChainScan {
  chain: Chain;
  /** Every address checked, index 0 .. lastUsed + gapLimit. */
  addresses: ScannedAddress[];
  /** Highest used index, -1 if none. */
  lastUsed: number;
  /** First index after the last used one (the next fresh address). */
  nextUnused: number;
}

export class ScanError extends Error {
  readonly causeError: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.name = 'ScanError';
    this.causeError = cause;
  }
}

export interface ScanOptions {
  backend: Pick<ChainBackend, 'getAddressTransactions'>;
  account: AccountView;
  chain: Chain;
  gapLimit?: number;
  /** Requests in flight at once. */
  concurrency?: number;
  historyLimit?: number;
  signal?: AbortSignal;
}

export async function scanChain(o: ScanOptions): Promise<ChainScan> {
  const gap = o.gapLimit ?? GAP_LIMIT;
  const concurrency = o.concurrency ?? 5;
  if (!Number.isInteger(gap) || gap < 1) throw new RangeError('gapLimit must be a positive integer');
  const addresses: ScannedAddress[] = [];
  let lastUsed = -1;
  let next = 0;
  while (next <= lastUsed + gap) {
    if (next >= MAX_SCAN_ADDRESSES) {
      throw new ScanError(`Stopped after ${MAX_SCAN_ADDRESSES} addresses: the server reports more used addresses than this wallet supports.`, undefined);
    }
    if (o.signal?.aborted) throw new ScanError('Scan cancelled.', undefined);
    const end = Math.min(next + concurrency - 1, lastUsed + gap);
    const batch: DerivedAddress[] = [];
    for (let i = next; i <= end; i++) batch.push(o.account.derive(o.chain, i));
    const results = await Promise.all(
      batch.map(async (d) => {
        try {
          const txs = await o.backend.getAddressTransactions(d.address, { limit: o.historyLimit ?? HISTORY_LIMIT, ...(o.signal ? { signal: o.signal } : {}) });
          return { ...d, used: txs.length > 0, txs } as ScannedAddress;
        } catch (e) {
          throw new ScanError(`The server failed while checking ${o.chain === 0 ? 'receive' : 'change'} address #${d.index}.`, e);
        }
      }),
    );
    for (const r of results) {
      addresses.push(r);
      if (r.used) lastUsed = Math.max(lastUsed, r.index);
    }
    next = end + 1;
  }
  return { chain: o.chain, addresses, lastUsed, nextUnused: lastUsed + 1 };
}
