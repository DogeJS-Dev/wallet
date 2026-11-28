/**
 * 0.8.0: the production build's version of this module: no test device. The TEST build
 * (build.mjs --test-ledger-sim, only with --test-rules) replaces this file with
 * ledger-sim-hook.test-build.ts, which installs a simulated Ledger. build.mjs checks that the
 * production bundle holds no simulator code.
 */
import type { HidLike } from '@dogejs/ledger';

export function testHid(): HidLike | undefined {
  return undefined;
}
