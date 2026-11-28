/**
 * "Verified confirmations" (new in 0.3.0): limits, rules and the difficulty floor.
 *
 * What the check is: for a transaction your server says is confirmed, this device fetches the
 * merkle proof and the block headers from the server and checks them itself with the light node's
 * code (@dogejs/node/verify): the transaction is in the block's merkle tree, the block header
 * hashes to the block the server named, the following headers link to it by hash, and every header
 * carries real proof of work (scrypt, plus the merged-mining AuxPoW proof where the block has one)
 * for the difficulty it states. A server can still hide data from you. It can no longer invent a
 * confirmation without doing real mining work.
 *
 * What it is NOT: it does not prove the block is on the chain with the most work (that needs every
 * header since the last checkpoint), that the stated difficulty is the network's real difficulty,
 * that the transaction is valid (scripts, double spends), or that the server shows you all your
 * transactions. See README "Verified confirmations" for the full threat model.
 *
 * Every limit below is a hard cap so a server can never make the wallet download unbounded data.
 */

import type { WalletNetwork } from '../settings.js';

/** Consensus rule set used for a check. `regtest` exists only in test builds (see TEST_RULES). */
export type Rules = 'mainnet' | 'testnet' | 'regtest';

/** Confirmations the wallet tries to verify for each transaction (same depth the UI calls "Confirmed"). */
export const VERIFY_DEPTH = 6;
/** Most headers downloaded for one transaction (the 6 above, extended to reach a nearby checkpoint). */
export const MAX_HEADERS_PER_CHECK = 12;
/** Most header downloads per unlocked session (cleared on lock). */
export const MAX_HEADER_DOWNLOADS_PER_SESSION = 300;
/** Most merkle-proof downloads per unlocked session. */
export const MAX_PROOF_DOWNLOADS_PER_SESSION = 100;
/** Response size caps, in characters of the body (hex is 2 characters per byte). */
export const MAX_PROOF_CHARS = 200_000;
export const MAX_HEADER_CHARS = 65_536;
export const MAX_JSON_CHARS = 16_384;
export const MAX_HASH_CHARS = 200;
/** Timeout for one request. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** Timeout for one job in the worker (scrypt for at most MAX_HEADERS_PER_CHECK headers). */
export const WORKER_TIMEOUT_MS = 60_000;

/**
 * Mainnet difficulty floor: a header must state a target at most FLOOR_DIVISOR times the target of
 * the newest checkpoint block (at least 1/16 of that block's difficulty).
 *
 * Why a policy number and not a consensus rule: Dogecoin Core's DigiShield retarget lets the target
 * grow by at most 1.5x per block (nMaxTimespan = retargetTimespan + retargetTimespan / 2,
 * src/dogecoin.cpp:56, clamped at :68-72, applied at :78-79), but only per block. Starting from the
 * checkpoint's target, 1.5^n exceeds mainnet's powLimit (2^236 - 1, chainparams.cpp:88) after a few
 * dozen blocks, and the checkpoint (height 5,050,000, chainparams.cpp:204) lies millions of blocks
 * back. So the consensus rules alone give NO useful lower bound on difficulty for a recent block
 * unless you check every header in between. The floor below is a sanity rule instead: it costs an
 * attacker at least 1/16 of a 2024-era real block's work per forged header (for the 6 headers of a
 * full check: 6/16 of one real block's work). Weaknesses: (1) it is not consensus; if the real
 * network difficulty ever fell below 1/16 of the checkpoint's, honest blocks would fail this check
 * (the wallet then shows "verification FAILED" and the setting can be turned off); (2) an attacker
 * with that much scrypt hash power (a sizeable mining pool) can still forge a confirmation;
 * (3) it says nothing for blocks at or below the checkpoint (those are only verified when a
 * checkpoint lies within MAX_HEADERS_PER_CHECK blocks after them).
 * On testnet no floor is possible: minimum-difficulty blocks are valid there (fPowAllowMinDifficultyBlocks,
 * chainparams.cpp:237 and :294, rule at src/pow.cpp:54-62 and src/dogecoin.cpp:26-39).
 */
export const FLOOR_DIVISOR = 16n;

/**
 * Test builds only (`node build.mjs --test-rules regtest-for-testnet`, written outside the site):
 * the testnet wallet then checks headers against REGTEST proof-of-work rules, so the end-to-end test
 * can mine a real chain at an easy target in a few milliseconds. Production builds define this as
 * an empty string and the code below folds away.
 */
declare const __DOGEJS_TEST_RULES__: string | undefined;
export const TEST_RULES: string = typeof __DOGEJS_TEST_RULES__ === 'string' ? __DOGEJS_TEST_RULES__ : '';

export function rulesFor(network: WalletNetwork): Rules {
  if (network === 'testnet' && TEST_RULES === 'regtest-for-testnet') return 'regtest';
  return network;
}

/** How much a successful check means on these rules. */
export function assurance(rules: Rules): 'standard' | 'weak' | 'test' {
  return rules === 'mainnet' ? 'standard' : rules === 'testnet' ? 'weak' : 'test';
}

export const RULES_LABEL: Record<Rules, string> = {
  mainnet: 'Dogecoin mainnet rules',
  testnet: 'Dogecoin testnet rules (minimum-difficulty blocks allowed: weak)',
  regtest: 'regtest proof-of-work rules (TEST BUILD, not a real network)',
};
