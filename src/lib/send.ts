/**
 * Send flow: validate -> build (with authenticated previous transactions) -> review -> sign ->
 * verify -> record in outbox -> broadcast once -> track.
 *
 * Rules enforced here (all covered by tests):
 * - The recipient must be a valid address of the wallet's network (checksum and version byte).
 * - The amount must be at least 0.01 DOGE (Core's wallet discard threshold, the builder default).
 * - Every coin spent comes with its full previous transaction (`requirePrevTx: true`), so a server
 *   cannot understate a coin's value to burn the difference as fee.
 * - @dogejs/core's fee guards stay at their defaults (absolute 100 DOGE, relative 10x expected fee).
 * - Sweep ("Send max") uses core's sweepTo: every spendable coin to one output, no change. The fee
 *   is also computed here and the builder's result must match it exactly.
 * - "Take the fee from the amount" uses core's subtractFeeFrom on the recipient output; the review
 *   states what the recipient receives, the fee, and what leaves the wallet.
 * - Every built transaction is checked again with core's checkTransactionFee (a second guard,
 *   independent of the builder) when the review is made AND right before signing.
 * - After signing, every signature is verified with verifyTransaction and the outputs are compared
 *   with the review before anything leaves the device.
 * - The signed transaction is stored in the outbox before broadcasting; retry re-sends the same
 *   bytes and is a no-op once an endpoint accepted it. Concurrent confirm/retry calls share one
 *   request.
 * - 0.9.0, "Pay many": one transaction with one output per payment plus change, through the same
 *   builder, guards and checks. Every payment is checked again here (network, minimum, total),
 *   repeated addresses need an explicit confirmation, at most MAX_PAYMENTS outputs, and the signed
 *   transaction must pay exactly the reviewed list, in order, plus change to the wallet's own change
 *   address, with exactly the reviewed fee. Not offered with a hardware wallet (refused here too).
 */

import { BackendError, type ChainBackend } from '@dogejs/backends';
import {
  DISCARD_THRESHOLD,
  DogeError,
  MAX_MONEY,
  RECOMMENDED_FEE_RATE,
  TransactionBuilder,
  addressToScript,
  decodeAddress,
  decodeTransaction,
  detectAddressNetworks,
  encodeTransactionHex,
  estimateSize,
  feeForSize,
  formatDoge,
  getTxid,
  parseDoge,
  signInputs,
  verifyTransaction,
  checkTransactionFee,
  type BuiltTransaction,
  type FeeCheckResult,
  type Network,
} from '@dogejs/core';
import { equalBytes, wipe } from './bytes.js';
import type { Chain } from './account.js';
import { WalletError, cleanText, userMessage } from './errors.js';
import type { Outbox } from './outbox.js';
import { outpointKey, type WalletUtxo } from './utxos.js';

export const DEFAULT_FEE_RATE = RECOMMENDED_FEE_RATE; // 0.01 DOGE per 1000 bytes
export const MIN_SEND = DISCARD_THRESHOLD; // 0.01 DOGE
/**
 * 0.9.0: most payments in one "Pay many" transaction. 500 P2PKH outputs are about 17 KB, well under
 * the 100,000-byte standard size (core MAX_STANDARD_TX_WEIGHT / 4, Dogecoin Core policy.h:34), which
 * leaves room for many coins as inputs.
 */
export const MAX_PAYMENTS = 500;

/** 0.9.0: one payment of a batch ("Pay many"). */
export interface Payment {
  address: string;
  /** Integer koinu. */
  amount: bigint;
}

/** Validates a recipient for `network`. Returns the trimmed address. */
export function checkRecipient(input: string, network: Network): string {
  const address = (input ?? '').trim();
  if (address.length === 0) throw new WalletError('INVALID_ADDRESS', 'Enter the recipient address.');
  try {
    decodeAddress(address, network);
    return address;
  } catch (e) {
    if (e instanceof DogeError && e.code === 'WRONG_NETWORK') {
      const nets = detectAddressNetworks(address).map((n) => n.name);
      const which = nets.includes('mainnet') ? 'a mainnet' : nets.length ? `a ${nets[0]}` : 'another network';
      throw new WalletError('WRONG_NETWORK_ADDRESS', `That is ${which} address, but this wallet is on ${network.name}. Coins sent across networks are lost, so it was refused.`);
    }
    throw new WalletError('INVALID_ADDRESS', 'That is not a valid Dogecoin address. Check for typos.');
  }
}

/** Parses a DOGE amount typed by the user. Refuses amounts below the 0.01 DOGE minimum. */
export function parseAmountInput(input: string): bigint {
  const text = (input ?? '').trim().replace(/\s+/g, '');
  if (!/^\d+(\.\d{1,8})?$/.test(text) && !/^\.\d{1,8}$/.test(text)) {
    throw new WalletError('INVALID_AMOUNT', 'Enter an amount in DOGE, like 12.5 (at most 8 decimal places, use a dot).');
  }
  let v: bigint;
  try {
    v = parseDoge(text.startsWith('.') ? `0${text}` : text);
  } catch {
    throw new WalletError('INVALID_AMOUNT', 'That amount is not valid.');
  }
  if (v <= 0n) throw new WalletError('INVALID_AMOUNT', 'The amount must be more than zero.');
  if (v < MIN_SEND) throw new WalletError('DUST', `The smallest payment is ${formatDoge(MIN_SEND)} DOGE. Smaller outputs are "dust" that nodes will not relay.`);
  return v;
}

export interface SendRequest {
  recipient: string;
  /** DOGE as typed; ignored when sweep is true. */
  amount?: string;
  /** Send every spendable coin, no change ("Send max": core's sweep). */
  sweep?: boolean;
  /** Take the fee out of the amount: the recipient gets the amount minus the fee (Core's subtractfeefromamount). */
  subtractFee?: boolean;
  /**
   * 0.9.0, "Pay many": pay every one of these in one transaction (fee on top, change back to the
   * wallet). `recipient` and `amount` are then ignored. Not with sweep or subtractFee.
   */
  payments?: readonly Payment[];
  /** 0.9.0: the person ticked "these are intended" for addresses that appear more than once. */
  duplicatesConfirmed?: boolean;
}

export type SendMode = 'standard' | 'subtract-fee' | 'sweep' | 'batch';

export interface InputMeta {
  key: string;
  chain: Chain;
  index: number;
}

export interface Review {
  network: Network;
  recipient: string;
  mode: SendMode;
  /** The amount the user typed (standard and subtract-fee), or the sweep total before the fee. */
  requested: bigint;
  /** What the recipient's output receives. Same as `recipientGets`. */
  amount: bigint;
  recipientGets: bigint;
  fee: bigint;
  feeRate: bigint;
  /** What leaves the wallet: everything spent minus the change that comes back (recipient + fee). */
  total: bigint;
  change: bigint;
  changeAddress?: string;
  /** 0.8.0: index of the change address on the change chain (a Ledger needs its path to hide the change). */
  changeKeyIndex?: number;
  /** Leftover too small for a change output, included in `fee` (standard mode only). */
  discardedChange: bigint;
  /** subtract-fee mode: taken from the payment to lift change that would be dust up to 0.01 DOGE. */
  changeTopUp: bigint;
  inputCount: number;
  inputTotal: bigint;
  estimatedSize: number;
  sweep: boolean;
  /** True if the recipient is one of this wallet's own addresses. */
  toSelf: boolean;
  /** Result of core's checkTransactionFee on the unsigned transaction (the second, independent guard). */
  feeCheck: FeeCheckResult;
  built: BuiltTransaction;
  inputs: InputMeta[];
  /**
   * 0.9.0, mode "batch": the payments exactly as they are paid, in output order (outputs 0..n-1;
   * the change, if any, is output n). `recipient` is then the first address and `recipientGets`
   * and `amount` the sum of the payments.
   */
  payments?: readonly Payment[];
}

export interface PrepareContext {
  network: Network;
  /** Spendable coins (confirmed, not reserved). */
  utxos: readonly WalletUtxo[];
  /** Raw previous transaction hex by txid (cache first, then the endpoint). */
  getRawTx: (txid: string) => Promise<string>;
  changeAddress: { address: string; chain: Chain; index: number };
  feeRate?: bigint;
  isOwnAddress?: (address: string) => boolean;
}

function mapBuildError(e: unknown): never {
  if (e instanceof WalletError) throw e;
  if (e instanceof DogeError) {
    switch (e.code) {
      case 'INSUFFICIENT_FUNDS':
        throw new WalletError('INSUFFICIENT_FUNDS', 'Not enough spendable coins for this amount and the fee. Unconfirmed coins cannot be spent yet.', e);
      case 'DUST_OUTPUT':
        throw new WalletError('DUST', `After the fee, the payment would be below the ${formatDoge(MIN_SEND)} DOGE minimum.`, e);
      case 'FEE_TOO_HIGH':
        throw new WalletError('FEE_GUARD', `Stopped by a fee safety check. ${cleanText(e.message, 400)}`, e);
      case 'UTXO_MISMATCH':
      case 'UTXO_UNVERIFIED':
        throw new WalletError('UTXO_MISMATCH', 'The server described a coin that does not match its own transaction data. It may be faulty or dishonest. Nothing was signed or sent.', e);
      case 'WRONG_NETWORK':
        throw new WalletError('WRONG_NETWORK_ADDRESS', 'That address belongs to a different network.', e);
      case 'NON_STANDARD':
        throw new WalletError('TOO_LARGE', 'The payment would be larger than the network relays (too many coins or payments for one transaction). Pay fewer people at once. Nothing was sent.', e);
      default:
        throw new WalletError('INTERNAL', `The transaction could not be built (${e.code}). Nothing was sent.`, e);
    }
  }
  if (e instanceof BackendError) throw new WalletError('ENDPOINT', userMessage(e), e);
  throw new WalletError('INTERNAL', 'The transaction could not be built. Nothing was sent.', e);
}

/** A P2PKH output script of the standard size (for estimates before the recipient is known). */
const P2PKH_TEMPLATE = Uint8Array.of(0x76, 0xa9, 0x14, ...new Uint8Array(20), 0x88, 0xac);

/** Exact fee of a sweep of `inputCount` compressed P2PKH coins to one output with `script`. */
export function sweepFeeForScript(script: Uint8Array, inputCount: number, feeRate: bigint = DEFAULT_FEE_RATE): bigint {
  const size = estimateSize({ inputs: Array.from({ length: inputCount }, () => ({ type: 'p2pkh' as const, compressed: true })), outputs: [{ script }] });
  return feeForSize(size, feeRate);
}

/** Exact fee of a sweep to `recipient`. */
export function sweepFee(network: Network, recipient: string, inputCount: number, feeRate: bigint = DEFAULT_FEE_RATE): bigint {
  return sweepFeeForScript(addressToScript(recipient, network), inputCount, feeRate);
}

/**
 * The most a "Send max" can deliver: every spendable coin minus the exact sweep fee. With no
 * valid recipient yet, a P2PKH recipient is assumed (a P2SH one is 2 bytes smaller, so the real
 * fee can only be equal or lower). Undefined if nothing would be left above the 0.01 DOGE minimum.
 */
export function maxSendable(network: Network, utxos: readonly WalletUtxo[], recipient?: string, feeRate: bigint = DEFAULT_FEE_RATE): { amount: bigint; fee: bigint } | undefined {
  if (utxos.length === 0) return undefined;
  const total = utxos.reduce((s, u) => s + u.value, 0n);
  let script: Uint8Array = P2PKH_TEMPLATE;
  if (recipient) {
    try {
      script = addressToScript(recipient.trim(), network);
    } catch {
      script = P2PKH_TEMPLATE;
    }
  }
  const fee = sweepFeeForScript(script, utxos.length, feeRate);
  const amount = total - fee;
  return amount >= MIN_SEND ? { amount, fee } : undefined;
}

/**
 * The independent fee check: core's checkTransactionFee recomputes inputs, outputs, size and the
 * builder's guards from the transaction itself and the authenticated previous transactions.
 */
export function independentFeeCheck(built: BuiltTransaction, feeRate: bigint): FeeCheckResult {
  return checkTransactionFee(built.tx, built.prevouts, { feeRate, hasChange: built.changeIndex >= 0, requirePrevTx: true });
}

function feeCheckProblem(check: FeeCheckResult, expectedFee: bigint): string | undefined {
  if (!check.ok) return check.failures.map((f) => cleanText(f.message, 300)).join(' ');
  if (check.fee !== expectedFee) return 'The fee recomputed from the transaction differs from the fee shown.';
  return undefined;
}

/** Builds the unsigned transaction and the review. Never signs. */
export async function prepareSend(ctx: PrepareContext, req: SendRequest): Promise<Review> {
  if (req.payments !== undefined) return prepareBatch(ctx, req);
  const recipient = checkRecipient(req.recipient, ctx.network);
  const sweep = req.sweep === true;
  const subtract = !sweep && req.subtractFee === true;
  const mode: SendMode = sweep ? 'sweep' : subtract ? 'subtract-fee' : 'standard';
  const amountReq = sweep ? undefined : parseAmountInput(req.amount ?? '');
  const feeRate = ctx.feeRate ?? DEFAULT_FEE_RATE;
  if (ctx.utxos.length === 0) throw new WalletError('INSUFFICIENT_FUNDS', 'There are no confirmed coins to spend yet.');
  const total = ctx.utxos.reduce((s, u) => s + u.value, 0n);
  if (amountReq !== undefined && amountReq > total) {
    throw new WalletError('INSUFFICIENT_FUNDS', `You can spend at most ${formatDoge(total)} DOGE${subtract ? '' : ' before the fee'}. Unconfirmed coins cannot be spent yet.`);
  }
  try {
    // Fetch and authenticate the previous transaction of every candidate coin.
    const raws = new Map<string, string>();
    for (const txid of new Set(ctx.utxos.map((u) => u.txid))) raws.set(txid, await ctx.getRawTx(txid));
    const builder = new TransactionBuilder({
      network: ctx.network,
      requirePrevTx: true,
      feeRate,
      ...(sweep ? { coinSelection: 'all' as const } : {}),
      ...(subtract ? { subtractFeeFrom: [0] } : {}),
    });
    for (const u of ctx.utxos) builder.addUtxo({ txid: u.txid, vout: u.vout, value: u.value, script: u.script, prevTxHex: raws.get(u.txid)! });
    let expectedSweepFee = 0n;
    if (sweep) {
      expectedSweepFee = sweepFee(ctx.network, recipient, ctx.utxos.length, feeRate);
      if (total - expectedSweepFee < MIN_SEND) {
        throw new WalletError('INSUFFICIENT_FUNDS', `After the ${formatDoge(expectedSweepFee)} DOGE fee, less than ${formatDoge(MIN_SEND)} DOGE would be left to send.`);
      }
      builder.sweepTo(recipient);
    } else {
      builder.addOutput(recipient, amountReq!);
      builder.setChangeAddress(ctx.changeAddress.address);
    }
    const built = builder.build();
    const recipientGets = built.tx.outputs[0]!.value;
    // Every mode is checked against what we asked for, not just trusted.
    if (built.mode !== mode) throw new WalletError('INTERNAL', 'The transaction came out in another mode than asked. Nothing was sent.');
    if (sweep) {
      if (built.changeIndex !== -1 || built.fee !== expectedSweepFee || built.tx.outputs.length !== 1 || recipientGets !== total - expectedSweepFee || built.inputTotal !== total) {
        throw new WalletError('INTERNAL', 'The sweep did not come out exactly as computed. Nothing was sent.');
      }
    } else if (subtract) {
      if (built.feeFromOutputs.length !== 1 || built.feeFromOutputs[0] !== 0 || recipientGets !== amountReq! - built.fee - built.changeTopUp || built.discardedChange !== 0n) {
        throw new WalletError('INTERNAL', 'Taking the fee from the amount did not come out as computed. Nothing was sent.');
      }
    } else if (recipientGets !== amountReq) {
      throw new WalletError('INTERNAL', 'The payment amount did not come out as asked. Nothing was sent.');
    }
    if (recipientGets < MIN_SEND) throw new WalletError('DUST', `After the fee, the payment would be below the ${formatDoge(MIN_SEND)} DOGE minimum.`);
    const feeCheck = independentFeeCheck(built, feeRate);
    const problem = feeCheckProblem(feeCheck, built.fee);
    if (problem) throw new WalletError('FEE_GUARD', `Stopped by the second fee check. ${problem} Nothing was signed or sent.`);
    const byKey = new Map(ctx.utxos.map((u) => [outpointKey(u.txid, u.vout), u]));
    const inputs: InputMeta[] = built.prevouts.map((p) => {
      const u = byKey.get(outpointKey(p.txid, p.vout));
      if (!u) throw new WalletError('INTERNAL', 'The builder chose a coin the wallet does not know.');
      return { key: outpointKey(p.txid, p.vout), chain: u.chain, index: u.index };
    });
    const change = built.changeIndex >= 0 ? built.tx.outputs[built.changeIndex]!.value : 0n;
    return {
      network: ctx.network,
      recipient,
      mode,
      requested: sweep ? total : amountReq!,
      amount: recipientGets,
      recipientGets,
      fee: built.fee,
      feeRate,
      total: built.inputTotal - change,
      change,
      ...(built.changeIndex >= 0 ? { changeAddress: ctx.changeAddress.address, changeKeyIndex: ctx.changeAddress.index } : {}),
      discardedChange: built.discardedChange,
      changeTopUp: built.changeTopUp,
      inputCount: built.prevouts.length,
      inputTotal: built.inputTotal,
      estimatedSize: built.estimatedSize,
      sweep,
      toSelf: ctx.isOwnAddress?.(recipient) ?? false,
      feeCheck,
      built,
      inputs,
    };
  } catch (e) {
    return mapBuildError(e);
  }
}

/** Checks a batch request before anything is built. Returns the payments (copied, addresses trimmed). */
export function checkPayments(req: SendRequest, network: Network): Payment[] {
  if (req.sweep || req.subtractFee) throw new WalletError('INTERNAL', 'Pay many always adds the fee on top. Nothing was sent.');
  const list = req.payments ?? [];
  if (list.length === 0) throw new WalletError('INVALID_AMOUNT', 'Add at least one payment.');
  if (list.length > MAX_PAYMENTS) throw new WalletError('TOO_MANY', `Pay at most ${MAX_PAYMENTS} people at a time.`);
  const seen = new Set<string>();
  let dup = false;
  const out = list.map((p, i) => {
    let address: string;
    try {
      address = checkRecipient(p.address, network);
    } catch (e) {
      throw new WalletError((e as WalletError).code ?? 'INVALID_ADDRESS', `Payment ${i + 1}: ${userMessage(e)}`, e);
    }
    if (typeof p.amount !== 'bigint' || p.amount < MIN_SEND || p.amount > MAX_MONEY) throw new WalletError('DUST', `Payment ${i + 1}: the amount must be at least ${formatDoge(MIN_SEND)} DOGE.`);
    if (seen.has(address)) dup = true;
    seen.add(address);
    return { address, amount: p.amount };
  });
  if (dup && req.duplicatesConfirmed !== true) throw new WalletError('DUPLICATE', 'Some addresses appear more than once. Confirm that this is intended.');
  return out;
}

/** 0.9.0: builds the one transaction of a "Pay many" batch. Never signs. */
async function prepareBatch(ctx: PrepareContext, req: SendRequest): Promise<Review> {
  const payments = checkPayments(req, ctx.network);
  const feeRate = ctx.feeRate ?? DEFAULT_FEE_RATE;
  const sum = payments.reduce((s, p) => s + p.amount, 0n);
  if (ctx.utxos.length === 0) throw new WalletError('INSUFFICIENT_FUNDS', 'There are no confirmed coins to spend yet.');
  const have = ctx.utxos.reduce((s, u) => s + u.value, 0n);
  if (sum > have) throw new WalletError('INSUFFICIENT_FUNDS', `The payments add up to ${formatDoge(sum)} DOGE, but you can spend at most ${formatDoge(have)} DOGE before the fee. Unconfirmed coins cannot be spent yet.`);
  if (ctx.changeAddress.chain !== 1) throw new WalletError('INTERNAL', 'The change address is not on the change chain. Nothing was built.');
  try {
    const raws = new Map<string, string>();
    for (const txid of new Set(ctx.utxos.map((u) => u.txid))) raws.set(txid, await ctx.getRawTx(txid));
    const builder = new TransactionBuilder({ network: ctx.network, requirePrevTx: true, feeRate });
    for (const u of ctx.utxos) builder.addUtxo({ txid: u.txid, vout: u.vout, value: u.value, script: u.script, prevTxHex: raws.get(u.txid)! });
    for (const p of payments) builder.addOutput(p.address, p.amount);
    builder.setChangeAddress(ctx.changeAddress.address);
    const built = builder.build();
    // The builder's result is checked against the list, not trusted.
    const n = payments.length;
    const outs = built.tx.outputs;
    if (built.mode !== 'standard' || built.feeFromOutputs.length !== 0 || (built.changeIndex !== -1 && built.changeIndex !== n) || outs.length !== n + (built.changeIndex === n ? 1 : 0)) {
      throw new WalletError('INTERNAL', 'The payment did not come out as the list. Nothing was sent.');
    }
    payments.forEach((p, i) => {
      if (!equalBytes(outs[i]!.script, addressToScript(p.address, ctx.network)) || outs[i]!.value !== p.amount) throw new WalletError('INTERNAL', `Payment ${i + 1} did not come out as listed. Nothing was sent.`);
    });
    if (built.changeIndex === n && !equalBytes(outs[n]!.script, addressToScript(ctx.changeAddress.address, ctx.network))) throw new WalletError('INTERNAL', 'The change does not go back to this wallet. Nothing was sent.');
    const feeCheck = independentFeeCheck(built, feeRate);
    const problem = feeCheckProblem(feeCheck, built.fee);
    if (problem) throw new WalletError('FEE_GUARD', `Stopped by the second fee check. ${problem} Nothing was signed or sent.`);
    const byKey = new Map(ctx.utxos.map((u) => [outpointKey(u.txid, u.vout), u]));
    const inputs: InputMeta[] = built.prevouts.map((p) => {
      const u = byKey.get(outpointKey(p.txid, p.vout));
      if (!u) throw new WalletError('INTERNAL', 'The builder chose a coin the wallet does not know.');
      return { key: outpointKey(p.txid, p.vout), chain: u.chain, index: u.index };
    });
    const change = built.changeIndex >= 0 ? outs[built.changeIndex]!.value : 0n;
    if (built.inputTotal !== sum + built.fee + change) throw new WalletError('INTERNAL', 'The amounts do not add up. Nothing was sent.');
    return {
      network: ctx.network,
      recipient: payments[0]!.address,
      mode: 'batch',
      requested: sum,
      amount: sum,
      recipientGets: sum,
      fee: built.fee,
      feeRate,
      total: built.inputTotal - change,
      change,
      ...(built.changeIndex >= 0 ? { changeAddress: ctx.changeAddress.address, changeKeyIndex: ctx.changeAddress.index } : {}),
      discardedChange: built.discardedChange,
      changeTopUp: 0n,
      inputCount: built.prevouts.length,
      inputTotal: built.inputTotal,
      estimatedSize: built.estimatedSize,
      sweep: false,
      toSelf: payments.some((p) => ctx.isOwnAddress?.(p.address) ?? false),
      feeCheck,
      built,
      inputs,
      payments: Object.freeze(payments.map((p) => Object.freeze({ ...p }))),
    };
  } catch (e) {
    return mapBuildError(e);
  }
}

export interface SignedTx {
  hex: string;
  txid: string;
}

/**
 * Signs the reviewed transaction. Before any key is touched, the unsigned transaction is checked
 * again with core's checkTransactionFee (independent of the builder's own guards): if the
 * transaction was changed after the review, or its fee breaks a guard, nothing is signed.
 * `getKey(chain, index)` returns a private key copy; every copy is wiped afterwards (best effort).
 * After signing: all signatures are verified, the outputs are compared with the review, and the
 * fee is checked once more on the signed bytes.
 */
export function signReview(review: Review, getKey: (chain: Chain, index: number) => Uint8Array): SignedTx {
  preSignCheck(review);
  const keys = review.inputs.map((m) => getKey(m.chain, m.index));
  let hex: string;
  try {
    const signed = signInputs(review.built.tx, review.built.prevouts, keys);
    const check = verifyTransaction(signed, review.built.prevouts);
    if (!check.valid) throw new WalletError('INTERNAL', 'A signature did not verify. Nothing was sent.');
    hex = encodeTransactionHex(signed);
  } catch (e) {
    if (e instanceof WalletError) throw e;
    throw new WalletError('INTERNAL', 'Signing failed. Nothing was sent.', e);
  } finally {
    wipe(...keys);
  }
  return postSignCheck(review, hex);
}

/**
 * The checks before any signing (0.8.0: shared by local keys and a Ledger): the unsigned
 * transaction is checked again with core's checkTransactionFee (independent of the builder's own
 * guards) and must still match the review.
 */
export function preSignCheck(review: Review): void {
  let pre: string | undefined;
  try {
    pre = feeCheckProblem(independentFeeCheck(review.built, review.feeRate), review.fee);
  } catch (e) {
    // checkTransactionFee throws (does not report) when a previous transaction is missing or does not match.
    if (e instanceof DogeError && (e.code === 'UTXO_MISMATCH' || e.code === 'UTXO_UNVERIFIED')) {
      throw new WalletError('UTXO_MISMATCH', 'Stopped by the second fee check before signing: a coin does not match its previous transaction. Nothing was signed or sent.', e);
    }
    throw new WalletError('FEE_GUARD', 'Stopped by the second fee check before signing. Nothing was signed or sent.', e);
  }
  if (pre) throw new WalletError('FEE_GUARD', `Stopped by the second fee check before signing. ${pre} Nothing was signed or sent.`);
  if (review.payments) {
    if (!outputsMatch(review.built.tx.outputs, review)) throw new WalletError('INTERNAL', 'The transaction does not match the reviewed list. Nothing was signed.');
    return;
  }
  if (review.built.tx.outputs[0]?.value !== review.recipientGets) throw new WalletError('INTERNAL', 'The transaction does not match the review. Nothing was signed.');
}

/**
 * The outputs are exactly what the review shows: for a batch, payment i is output i (same script,
 * same koinu), then the change (if any) to the reviewed change address, and nothing else.
 */
function outputsMatch(outs: readonly { script: Uint8Array; value: bigint }[], review: Review): boolean {
  const list = review.payments ?? [{ address: review.recipient, amount: review.recipientGets }];
  const expected = list.length + (review.changeAddress ? 1 : 0);
  if (outs.length !== expected) return false;
  for (let i = 0; i < list.length; i++) {
    if (!equalBytes(outs[i]!.script, addressToScript(list[i]!.address, review.network)) || outs[i]!.value !== list[i]!.amount) return false;
  }
  if (review.changeAddress) {
    const c = outs[list.length]!;
    if (!equalBytes(c.script, addressToScript(review.changeAddress, review.network)) || c.value !== review.change) return false;
  }
  return true;
}

/**
 * The checks after signing, on the signed bytes, whoever signed them (0.8.0: also a Ledger):
 * every signature verifies, the outputs are exactly the reviewed ones (recipient, amount, change,
 * nothing else), the inputs are the reviewed coins, and the fee is the reviewed fee and passes the
 * fee check again.
 */
export function postSignCheck(review: Review, hex: string): SignedTx {
  let tx: ReturnType<typeof decodeTransaction>;
  try {
    tx = decodeTransaction(hex);
  } catch (e) {
    throw new WalletError('INTERNAL', 'The signed transaction cannot be read. Nothing was sent.', e);
  }
  if (tx.inputs.length !== review.built.tx.inputs.length || tx.inputs.some((i, k) => i.txid !== review.built.tx.inputs[k]!.txid || i.vout !== review.built.tx.inputs[k]!.vout || i.sequence !== review.built.tx.inputs[k]!.sequence) || tx.version !== review.built.tx.version || tx.locktime !== review.built.tx.locktime) {
    throw new WalletError('INTERNAL', 'The signed transaction does not spend the reviewed coins. Nothing was sent.');
  }
  if (!verifyTransaction(tx, review.built.prevouts).valid) throw new WalletError('INTERNAL', 'A signature did not verify. Nothing was sent.');
  const outs = tx.outputs;
  // 0.9.0: one rule for every mode: exactly the reviewed outputs (for a batch, the reviewed list in
  // order), then the change to the reviewed change address, nothing else, and the reviewed fee.
  const ok =
    outputsMatch(outs, review) &&
    tx.inputs.length === review.inputCount &&
    review.inputTotal - outs.reduce((s, o) => s + o.value, 0n) === review.fee;
  if (!ok) throw new WalletError('INTERNAL', 'The signed transaction does not match the review. Nothing was sent.');
  const post = checkTransactionFee(tx, review.built.prevouts, { feeRate: review.feeRate, hasChange: review.built.changeIndex >= 0, requirePrevTx: true });
  if (!post.ok || post.fee !== review.fee || post.sizeIsEstimate) throw new WalletError('FEE_GUARD', 'The signed transaction failed the fee check. Nothing was sent.');
  return { hex, txid: getTxid(tx) };
}

const ALREADY_KNOWN = /txn-already-in-mempool|txn-already-known|already in block ?chain|transaction already exists/i;

export type SendState =
  | { step: 'idle' }
  | { step: 'preparing' }
  | { step: 'review'; review: Review; deviceError?: string }
  /** 0.8.0: signing on a Ledger; `progress` says what the device is doing. */
  | { step: 'device'; review: Review; progress: DeviceProgress }
  | { step: 'broadcasting'; review?: Review; txid: string }
  | { step: 'sent'; review?: Review; txid: string; alreadyKnown: boolean }
  | { step: 'unknown'; review?: Review; txid: string; message: string }
  | { step: 'rejected'; review?: Review; txid: string; message: string }
  | { step: 'error'; message: string; code: string };

/** 0.8.0: what a hardware wallet is doing while it signs. */
export interface DeviceProgress {
  kind: 'connect' | 'app' | 'trusted-input' | 'public-key' | 'review' | 'signing' | 'verifying';
  index?: number;
  total?: number;
}

export interface SendFlowDeps {
  prepareContext: () => Promise<PrepareContext>;
  backend: Pick<ChainBackend, 'broadcastTransaction'>;
  outbox: Outbox;
  getKey: (chain: Chain, index: number) => Uint8Array;
  /**
   * 0.8.0: signs on a hardware wallet instead of with getKey. It must run preSignCheck before the
   * device sees anything and return postSignCheck's result (signReviewOnDevice in hardware.ts).
   */
  deviceSigner?: (review: Review, progress: (p: DeviceProgress) => void) => Promise<SignedTx>;
  onChange?: (s: SendState) => void;
  /** 0.9.0: true if `address` is this wallet's change address with that index (checked before the outbox). */
  isOwnChange?: (address: string, index: number | undefined) => boolean;
}

/** State machine for one payment. Methods that do not fit the current state throw BAD_STATE. */
export class SendFlow {
  #state: SendState = { step: 'idle' };
  #inflight: Promise<SendState> | undefined;
  readonly #d: SendFlowDeps;

  constructor(deps: SendFlowDeps) {
    this.#d = deps;
  }

  get state(): SendState {
    return this.#state;
  }

  #set(s: SendState): SendState {
    this.#state = s;
    this.#d.onChange?.(s);
    return s;
  }

  async prepare(req: SendRequest): Promise<SendState> {
    if (!['idle', 'review', 'error'].includes(this.#state.step)) throw new WalletError('BAD_STATE', 'A payment is already in progress.');
    this.#set({ step: 'preparing' });
    try {
      // 0.9.0: a batch is not offered on a hardware wallet (each payment would need its own screens
      // on the device, and that has not been tried on a real Ledger).
      if (req.payments !== undefined && this.#d.deviceSigner) throw new WalletError('NOT_AVAILABLE', 'Pay many is not available with a Ledger yet. Send the payments one at a time.');
      const ctx = await this.#d.prepareContext();
      return this.#set({ step: 'review', review: await prepareSend(ctx, req) });
    } catch (e) {
      const we = e instanceof WalletError ? e : new WalletError('INTERNAL', userMessage(e), e);
      return this.#set({ step: 'error', message: we.message, code: we.code });
    }
  }

  /** Back to the form from review or error. */
  cancel(): void {
    if (this.#state.step === 'review' || this.#state.step === 'error') this.#set({ step: 'idle' });
  }

  /** Signs, stores and broadcasts the reviewed transaction. Calling it twice sends one transaction. */
  confirm(): Promise<SendState> {
    if (this.#inflight) return this.#inflight;
    const s = this.#state;
    if (s.step !== 'review') return Promise.reject(new WalletError('BAD_STATE', 'Nothing to confirm.'));
    this.#inflight = (async () => {
      let signed: SignedTx;
      try {
        if (this.#d.deviceSigner) {
          this.#set({ step: 'device', review: s.review, progress: { kind: 'connect' } });
          signed = await this.#d.deviceSigner(s.review, (p) => this.#set({ step: 'device', review: s.review, progress: p }));
          // Whatever the signer did, the signed bytes are checked here once more.
          signed = postSignCheck(s.review, signed.hex);
        } else {
          signed = signReview(s.review, this.#d.getKey);
        }
      } catch (e) {
        // 0.8.0: a device problem (rejected, locked, unplugged, a check failed) returns to the same
        // review, so the person can fix it and confirm again. Nothing was sent.
        if (this.#d.deviceSigner) return this.#set({ step: 'review', review: s.review, deviceError: userMessage(e) });
        return this.#set({ step: 'error', message: userMessage(e), code: e instanceof WalletError ? e.code : 'INTERNAL' });
      }
      // 0.9.0: the change must go to an address of this wallet (checked by the wallet itself).
      if (s.review.changeAddress && this.#d.isOwnChange && !this.#d.isOwnChange(s.review.changeAddress, s.review.changeKeyIndex)) {
        return this.#set({ step: 'error', message: 'The change would not go back to this wallet. Nothing was sent.', code: 'INTERNAL' });
      }
      await this.#d.outbox.add({
        txid: signed.txid,
        hex: signed.hex,
        inputs: s.review.inputs.map((i) => i.key),
        recipient: s.review.recipient,
        amount: s.review.amount.toString(),
        fee: s.review.fee.toString(),
        ...(s.review.payments ? { payees: s.review.payments.length } : {}),
      });
      return this.#broadcast(signed.txid, s.review);
    })().finally(() => (this.#inflight = undefined));
    return this.#inflight;
  }

  /** Re-sends the same signed bytes after an unclear failure. No-op once sent. */
  retry(): Promise<SendState> {
    if (this.#inflight) return this.#inflight;
    const s = this.#state;
    if (s.step === 'sent') return Promise.resolve(s);
    if (s.step !== 'unknown') return Promise.reject(new WalletError('BAD_STATE', 'There is nothing to retry.'));
    this.#inflight = this.#broadcast(s.txid, s.review).finally(() => (this.#inflight = undefined));
    return this.#inflight;
  }

  /** Resumes an outbox entry (for example after a reload) in state "unknown" or "signed". */
  resume(txid: string): SendState {
    const e = this.#d.outbox.get(txid);
    if (!e) throw new WalletError('BAD_STATE', 'Unknown transaction.');
    if (e.state === 'sent') return this.#set({ step: 'sent', txid, alreadyKnown: false });
    if (e.state === 'rejected') return this.#set({ step: 'rejected', txid, message: e.lastError ?? 'Rejected.' });
    return this.#set({ step: 'unknown', txid, message: e.lastError ?? 'The broadcast did not finish.' });
  }

  async #broadcast(txid: string, review: Review | undefined): Promise<SendState> {
    const entry = this.#d.outbox.get(txid);
    if (!entry) return this.#set({ step: 'error', message: 'The signed transaction is missing from the outbox.', code: 'INTERNAL' });
    if (entry.state === 'sent') return this.#set({ step: 'sent', ...(review ? { review } : {}), txid, alreadyKnown: true });
    const r = review ? { review } : {};
    this.#set({ step: 'broadcasting', ...r, txid });
    await this.#d.outbox.update(txid, { attempts: entry.attempts + 1 });
    try {
      const id = await this.#d.backend.broadcastTransaction(entry.hex);
      if (id.toLowerCase() !== txid) throw new BackendError('BAD_RESPONSE', 'Broadcast returned another txid.');
      await this.#d.outbox.update(txid, { state: 'sent' });
      return this.#set({ step: 'sent', ...r, txid, alreadyKnown: false });
    } catch (e) {
      if (e instanceof BackendError && e.code === 'REJECTED') {
        if (ALREADY_KNOWN.test(e.message)) {
          await this.#d.outbox.update(txid, { state: 'sent' });
          return this.#set({ step: 'sent', ...r, txid, alreadyKnown: true });
        }
        const message = userMessage(e);
        await this.#d.outbox.update(txid, { state: 'rejected', lastError: message });
        return this.#set({ step: 'rejected', ...r, txid, message });
      }
      const message = `${userMessage(e)} The transaction may or may not have reached the network. "Try again" re-sends exactly the same signed transaction, so it cannot pay twice.`;
      await this.#d.outbox.update(txid, { state: 'unknown', lastError: message });
      return this.#set({ step: 'unknown', ...r, txid, message });
    }
  }
}
