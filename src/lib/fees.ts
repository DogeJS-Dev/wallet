/**
 * Plain-language fee speed hint. The wallet always pays its own fixed rate (0.01 DOGE per 1000
 * bytes, Dogecoin Core's recommended minimum). A hint is shown ONLY when the user's server
 * reported fee estimates; with no estimate there is no hint (the wallet does not guess).
 *
 * Block spacing: Dogecoin targets one block per minute (Dogecoin Core
 * src/chainparams.cpp:90 mainnet, :250 testnet, `nPowTargetSpacing = 60`). Estimates are the
 * server's opinion, not a promise.
 */

export interface FeeEstimatesLike {
  /** Confirmation target in blocks -> koinu per 1000 bytes. */
  koinuPerKb: Record<number, bigint>;
}

export interface FeeHint {
  /** One short sentence for the review screen. */
  text: string;
  /** The server's estimate the hint is based on. */
  target: number;
  estimate: bigint;
}

/** Hint for paying `rate` (koinu/kB), or undefined when the estimates do not support one. */
export function feeHint(estimates: FeeEstimatesLike | undefined, rate: bigint): FeeHint | undefined {
  if (!estimates) return undefined;
  const entries = Object.entries(estimates.koinuPerKb)
    .map(([k, v]) => [Number(k), v] as const)
    .filter(([t, v]) => Number.isInteger(t) && t >= 1 && t <= 1008 && typeof v === 'bigint' && v > 0n)
    .sort((a, b) => a[0] - b[0]);
  if (entries.length === 0) return undefined;
  // The fastest target this rate meets, according to the server.
  const met = entries.find(([, v]) => rate >= v);
  if (met) {
    const [target, estimate] = met;
    const text =
      target <= 1
        ? 'Your server estimates this fee is enough for the next block (blocks come about once a minute).'
        : `Your server estimates this fee is enough to confirm within about ${target} blocks (about ${target} minutes).`;
    return { text, target, estimate };
  }
  const [target, estimate] = entries[entries.length - 1]!;
  return { text: `Your server estimates a higher fee than this for the next ${target} blocks, so this payment may take longer to confirm.`, target, estimate };
}
