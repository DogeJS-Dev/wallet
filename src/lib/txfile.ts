/**
 * Transaction files: import, review, sign with this wallet's keys, export.
 *
 * Reads core's shared "dogejs-tx" v2 and the older formats core accepts (command-line tool
 * "dogejs-tx" v1, browser tools "dogejs-unsigned-tx" v1), always for the wallet's network.
 * Writes version 2 (core's serializeTxFile). A file only ever holds the unsigned transaction,
 * previous outputs and transactions, public keys and signatures: never private material.
 *
 * A file is untrusted input. Before anything is signed:
 * - core re-derives the summary, state and every signature from the transaction itself;
 * - every input must come with its full previous transaction, from the file or fetched from the
 *   user's server (hash-checked), and the stated value and script must match it exactly: a file
 *   that understates an input to hide a fee is refused (requirePrevTx, as for normal sends);
 * - the fee is checked with core's checkTransactionFee against THIS wallet's fee rate, not the rate
 *   the file states (a file could claim a high rate to widen the guard);
 * - which inputs and outputs are this wallet's is worked out here from its own addresses, never
 *   taken from the file ("change" in a file is only a statement).
 * Any problem is a blocker: the review is shown, signing is not offered.
 */

import {
  DogeError,
  addTxFileSignatures,
  checkTransactionFee,
  decodeTransaction,
  formatDoge,
  getTxid,
  parseTxFile,
  scriptToAddress,
  serializeTxFile,
  signP2pkhInput,
  verifyInput,
  verifyUtxo,
  type FeeCheckResult,
  type Network,
  type TxFile,
} from '@dogejs/core';
import type { Chain } from './account.js';
import { toHex, wipe } from './bytes.js';
import { WalletError, cleanText } from './errors.js';

export interface OwnAddress {
  chain: Chain;
  index: number;
  address: string;
}

export interface ImportedInput {
  index: number;
  txid: string;
  vout: number;
  value: bigint;
  address: string | null;
  kind: 'p2pkh' | 'p2sh-multisig';
  /** Set when the input spends one of this wallet's addresses. */
  ours?: OwnAddress;
  complete: boolean;
  signatures: number;
  required: number;
  /** Where its previous transaction came from. */
  prevTx: 'file' | 'server' | 'missing';
}

export interface ImportedOutput {
  index: number;
  address: string | null;
  value: bigint;
  /** Pays one of this wallet's addresses (worked out here). */
  ours: boolean;
  /** The file says this is change (a statement, not checked). */
  statedChange: boolean;
}

export interface TxFileReview {
  file: TxFile;
  network: Network;
  sourceLabel: string;
  checksummed: boolean;
  state: TxFile['state'];
  note?: string;
  created?: string;
  inputs: ImportedInput[];
  outputs: ImportedOutput[];
  inputTotal: bigint;
  outputTotal: bigint;
  fee: bigint;
  /** Value of the inputs that are this wallet's. */
  ourInputTotal: bigint;
  /** Value of outputs paying this wallet. */
  backToUs: bigint;
  /** Value of outputs paying anyone else. */
  toOthers: bigint;
  /** ourInputTotal - backToUs: what this wallet loses if the transaction confirms. */
  leavesWallet: bigint;
  feeCheck?: FeeCheckResult;
  /** Inputs this wallet can sign now (ours, P2PKH, not yet signed). */
  toSign: number[];
  /** Reasons signing is refused. Empty means signing is allowed (if toSign is not empty). */
  blockers: string[];
  warnings: string[];
  /** Previous transaction hex per input (from the file or the server), for the fee check. */
  prevTxHex: (string | undefined)[];
  /** Txid once complete (legacy txids include the signatures). */
  txid?: string;
}

export interface TxFileContext {
  network: Network;
  feeRate: bigint;
  /** This wallet's address for a scriptPubKey (hex), if it is one. */
  findOwn: (scriptHex: string) => OwnAddress | undefined;
  /** Fetches a raw transaction from the user's server (hash-checked), or null when unknown. */
  getRawTx?: (txid: string) => Promise<string | null>;
  /**
   * 0.3.0: a reason when an input spends a coin created by a transaction whose verification FAILED
   * on this device (see verify/service.ts). Such an input is a blocker.
   */
  blockedInput?: (txid: string) => string | undefined;
}

const FILE_MESSAGES: Partial<Record<string, string>> = {
  FILE_TOO_LARGE: 'The file is too large, or nested too deeply, to be a transaction file.',
  FILE_SYNTAX: 'This is not a valid transaction file (it is not strict JSON).',
  FILE_FORMAT: 'This is not a DogeJS transaction file.',
  FILE_VERSION: 'This transaction file comes from a newer version of DogeJS. Update the wallet first.',
  FILE_SCHEMA: 'The transaction file is missing a field or has a field in the wrong form.',
  FILE_CHECKSUM: 'The transaction file was changed or damaged after it was written (its checksum does not match). Do not sign it.',
  FILE_MISMATCH: 'The transaction file is inconsistent: what it states does not match the transaction inside it. Do not sign it.',
  UTXO_MISMATCH: 'An input in the file does not match its previous transaction: the file states a wrong value or script. A file like this can hide a large fee. Do not sign it.',
  INVALID_SCRIPT: 'The file spends a kind of output this wallet does not support.',
};

/** Parses and reviews a transaction file. Throws WalletError FILE for files that cannot be read at all. */
export async function reviewTxFile(text: string, ctx: TxFileContext): Promise<TxFileReview> {
  let file: TxFile;
  try {
    file = parseTxFile(text, { network: ctx.network });
  } catch (e) {
    if (e instanceof DogeError) {
      if (e.code === 'WRONG_NETWORK') throw new WalletError('FILE', `This transaction file is for another network. This wallet is on ${ctx.network.name}. Nothing was signed.`, e);
      const path = (e as DogeError & { path?: string }).path;
      const where = path ? ` (at ${cleanText(path, 80)})` : '';
      throw new WalletError('FILE', `${FILE_MESSAGES[e.code] ?? `The transaction file was refused (${e.code}).`}${where}`, e);
    }
    throw new WalletError('FILE', 'The transaction file could not be read.', e);
  }

  const blockers: string[] = [];
  const warnings: string[] = [];
  const prevTxHex: (string | undefined)[] = [];
  const inputs: ImportedInput[] = [];
  for (const [i, inp] of file.inputs.entries()) {
    let hex = inp.prevTxHex;
    let prevTx: ImportedInput['prevTx'] = hex ? 'file' : 'missing';
    if (!hex && ctx.getRawTx) {
      try {
        const fetched = await ctx.getRawTx(inp.txid);
        if (fetched && getTxid(decodeTransaction(fetched)) === inp.txid.toLowerCase()) {
          verifyUtxo({ txid: inp.txid, vout: inp.vout, value: inp.value, script: inp.script, prevTxHex: fetched });
          hex = fetched;
          prevTx = 'server';
        }
      } catch (e) {
        if (e instanceof DogeError && e.code === 'UTXO_MISMATCH') {
          blockers.push(`Input #${i + 1}: the file states ${formatDoge(inp.value)} DOGE, but its previous transaction (from your server) says otherwise. The file may be hiding a fee. Do not sign it.`);
          prevTx = 'missing';
        } else {
          prevTx = 'missing';
        }
      }
    }
    if (prevTx === 'missing' && !blockers.some((b) => b.startsWith(`Input #${i + 1}:`))) {
      blockers.push(`Input #${i + 1}: the file does not include its previous transaction, and your server could not provide it. Without it the input's value cannot be checked, so a hidden fee cannot be ruled out.`);
    }
    const blocked = ctx.blockedInput?.(inp.txid.toLowerCase());
    if (blocked) blockers.push(`Input #${i + 1}: ${blocked}`);
    prevTxHex.push(hex);
    const scriptHex = toHex(inp.script);
    const own = inp.kind === 'p2pkh' ? ctx.findOwn(scriptHex) : undefined;
    const address = own?.address ?? scriptAddress(inp.script, ctx.network);
    inputs.push({
      index: i,
      txid: inp.txid,
      vout: inp.vout,
      value: inp.value,
      address,
      kind: inp.kind,
      ...(own ? { ours: own } : {}),
      complete: inp.complete,
      signatures: inp.signatures.length,
      required: inp.required,
      prevTx,
    });
  }

  const outputs: ImportedOutput[] = file.tx.outputs.map((o, i) => ({
    index: i,
    address: file.summary.outputs[i]?.address ?? null,
    value: o.value,
    ours: ctx.findOwn(toHex(o.script)) !== undefined,
    statedChange: file.summary.outputs[i]?.change === true,
  }));

  const inputTotal = inputs.reduce((s, x) => s + x.value, 0n);
  const outputTotal = outputs.reduce((s, x) => s + x.value, 0n);
  const ourInputTotal = inputs.filter((x) => x.ours).reduce((s, x) => s + x.value, 0n);
  const backToUs = outputs.filter((x) => x.ours).reduce((s, x) => s + x.value, 0n);
  const toOthers = outputTotal - backToUs;

  let feeCheck: FeeCheckResult | undefined;
  if (prevTxHex.every((h) => h !== undefined)) {
    try {
      feeCheck = checkTransactionFee(
        file.tx,
        file.inputs.map((inp, i) => ({ value: inp.value, script: inp.script, ...(inp.redeemScript ? { redeemScript: inp.redeemScript } : {}), ...(inp.compressed === false ? { compressed: false } : {}), prevTxHex: prevTxHex[i]! })),
        { feeRate: ctx.feeRate, requirePrevTx: true },
      );
      if (!feeCheck.ok) for (const f of feeCheck.failures) blockers.push(`Fee check: ${cleanText(f.message, 300)}`);
      if (feeCheck.fee !== file.fee) blockers.push('The fee recomputed from the transaction differs from the file.');
    } catch (e) {
      blockers.push(e instanceof DogeError && e.code === 'UTXO_MISMATCH' ? FILE_MESSAGES.UTXO_MISMATCH! : 'The fee could not be checked.');
    }
  }

  const toSign = inputs.filter((x) => x.ours && x.kind === 'p2pkh' && !x.complete).map((x) => x.index);
  if (inputs.every((x) => !x.ours)) warnings.push('None of the inputs are from this wallet. There is nothing here for it to sign.');
  else if (toSign.length === 0) warnings.push("This wallet's inputs are already signed.");
  if (inputs.some((x) => !x.ours && !x.complete)) warnings.push('Some inputs are not from this wallet and are not signed yet. Someone else has to sign them before the transaction can be sent.');
  if (ourInputTotal > 0n && toOthers > 0n && backToUs === 0n && inputs.every((x) => x.ours)) {
    // Normal for a sweep; just make it visible.
    warnings.push('Nothing comes back to this wallet: every coin spent goes to the outputs listed and the fee.');
  }
  if (!file.source.checksummed) warnings.push('This older file format has no checksum, so damage to it cannot be detected. Its contents were still checked against the transaction.');

  return {
    file,
    network: file.network,
    sourceLabel: `${file.source.format} v${file.source.version}`,
    checksummed: file.source.checksummed,
    state: file.state,
    ...(file.note ? { note: cleanText(file.note, 2000) } : {}),
    ...(file.created ? { created: file.created } : {}),
    inputs,
    outputs,
    inputTotal,
    outputTotal,
    fee: file.fee,
    ourInputTotal,
    backToUs,
    toOthers,
    leavesWallet: ourInputTotal - backToUs,
    ...(feeCheck ? { feeCheck } : {}),
    toSign,
    blockers,
    warnings,
    prevTxHex,
    ...(file.state === 'signed' ? { txid: getTxid(file.tx) } : {}),
  };
}

function scriptAddress(script: Uint8Array, network: Network): string | null {
  try {
    return scriptToAddress(script, network);
  } catch {
    return null;
  }
}

export interface SignedFile {
  file: TxFile;
  text: string;
  signedInputs: number[];
  state: TxFile['state'];
  txid?: string;
}

/**
 * Signs this wallet's inputs of a reviewed file and returns the updated file (version 2 text).
 * Refuses when the review has blockers. Every new signature is verified, the outputs and fee are
 * compared with the review, and the fee is checked again on the result.
 */
export function signTxFile(review: TxFileReview, ctx: TxFileContext, getKey: (chain: Chain, index: number) => Uint8Array): SignedFile {
  if (review.blockers.length > 0) throw new WalletError('FILE', 'This file cannot be signed: see the problems listed.');
  if (review.toSign.length === 0) throw new WalletError('FILE', 'There is nothing in this file for this wallet to sign.');
  let tx = review.file.tx;
  for (const i of review.toSign) {
    const inp = review.inputs[i]!;
    const prev = review.file.inputs[i]!;
    if (!inp.ours || inp.kind !== 'p2pkh') throw new WalletError('INTERNAL', 'Refusing to sign an input that is not ours.');
    // Re-check ownership against the script itself, not the review object.
    const again = ctx.findOwn(toHex(prev.script));
    if (!again || again.chain !== inp.ours.chain || again.index !== inp.ours.index) throw new WalletError('INTERNAL', 'Refusing to sign an input that is not ours.');
    const key = getKey(inp.ours.chain, inp.ours.index);
    try {
      tx = signP2pkhInput(tx, i, key, prev.script);
    } catch (e) {
      throw new WalletError('INTERNAL', `Signing input #${i + 1} failed. Nothing was saved.`, e);
    } finally {
      wipe(key);
    }
    if (!verifyInput(tx, i, prev.script).valid) throw new WalletError('INTERNAL', `The new signature on input #${i + 1} does not verify. Nothing was saved.`);
  }
  let next: TxFile;
  try {
    next = addTxFileSignatures(review.file, tx);
  } catch (e) {
    throw new WalletError('INTERNAL', 'The signatures could not be added to the file.', e);
  }
  const sameOutputs =
    next.tx.outputs.length === review.outputs.length && next.tx.outputs.every((o, i) => o.value === review.outputs[i]!.value && toHex(o.script) === toHex(review.file.tx.outputs[i]!.script));
  if (!sameOutputs || next.fee !== review.fee) throw new WalletError('INTERNAL', 'The signed file does not match the review. Nothing was saved.');
  const post = checkTransactionFee(
    next.tx,
    next.inputs.map((inp, i) => ({ value: inp.value, script: inp.script, ...(inp.redeemScript ? { redeemScript: inp.redeemScript } : {}), ...(inp.compressed === false ? { compressed: false } : {}), prevTxHex: review.prevTxHex[i]! })),
    { feeRate: ctx.feeRate, requirePrevTx: true },
  );
  if (!post.ok) throw new WalletError('FEE_GUARD', 'The signed file failed the fee check. Nothing was saved.');
  const text = serializeTxFile(next);
  return { file: next, text, signedInputs: [...review.toSign], state: next.state, ...(next.state === 'signed' ? { txid: getTxid(next.tx) } : {}) };
}

/** A file name for an exported transaction file. */
export function txFileName(state: TxFile['state'], txidHint: string): string {
  return `dogejs-tx-${state}-${txidHint.slice(0, 12)}.json`;
}
