/**
 * 0.8.0, beta: a Ledger account. Its keys never touch the browser: the wallet holds only the
 * account's extended PUBLIC key, read from the device, and derives addresses from it, like a
 * watch-only wallet. Payments are built and checked here as usual, then signed on the device
 * (@dogejs/ledger), then checked here again before anything is broadcast.
 *
 * Built to Ledger's published protocol. Not yet confirmed on a real device.
 *
 * Stored record "dogejs-ledger-account" version 1 (key "ledger"; public data only):
 *   { "format": "dogejs-ledger-account", "version": 1, "network": "testnet" | "mainnet",
 *     "xpub": "<account-level extended public key>", "path": "m/44'/3'/0'",
 *     "app": "Dogecoin 2.4.15", "receiveIndex": <int>, "changeIndex": <int>, "checksum": "sha256:<hex>" }
 * The path is m/44'/3'/0' on BOTH networks: the Ledger Dogecoin app derives keys only under coin
 * type 3' (app-bitcoin-legacy Makefile, PATH_APP_LOAD_PARAMS "*\/3'").
 */

import { HDNode, jsonChecksum, parseStrictJson } from '@dogejs/core';
import { LedgerError, deviceAddressForScript, deviceAmount, type DogecoinLedger, type SignStep } from '@dogejs/ledger';
import { AccountView, coreNetwork } from './account.js';
import { WalletError } from './errors.js';
import { postSignCheck, preSignCheck, type DeviceProgress, type Review, type SignedTx } from './send.js';
import type { WalletNetwork } from './settings.js';

export const LEDGER_ACCOUNT_FORMAT = 'dogejs-ledger-account';
export const LEDGER_ACCOUNT_VERSION = 1;
export const LEDGER_ACCOUNT_PATH = "m/44'/3'/0'";
const FIELDS = ['format', 'version', 'network', 'xpub', 'path', 'app', 'receiveIndex', 'changeIndex', 'checksum'] as const;
const LIMITS = { maxTextLength: 10_000, maxDepth: 2, maxStringLength: 200, maxArrayLength: 0, maxObjectKeys: 16 };

export interface LedgerAccountInfo {
  network: WalletNetwork;
  xpub: string;
  path: string;
  /** App name and version seen when the account was connected, e.g. "Dogecoin 2.4.15". */
  app: string;
  receiveIndex: number;
  changeIndex: number;
}

export function serializeLedgerAccount(info: LedgerAccountInfo): string {
  const node = HDNode.fromExtendedKey(info.xpub, coreNetwork(info.network));
  if (node.isPrivate) throw new WalletError('INTERNAL', 'Refusing to store a private key.');
  const body = {
    format: LEDGER_ACCOUNT_FORMAT,
    version: LEDGER_ACCOUNT_VERSION,
    network: info.network,
    xpub: info.xpub,
    path: info.path,
    app: info.app,
    receiveIndex: info.receiveIndex,
    changeIndex: info.changeIndex,
  };
  return `${JSON.stringify({ ...body, checksum: jsonChecksum(body) }, FIELDS as unknown as string[], 2)}\n`;
}

const fail = (reason: string): never => {
  throw new WalletError('FILE', reason);
};

export function parseLedgerAccount(text: string): LedgerAccountInfo {
  if (/\b[xt]prv[1-9A-HJ-NP-Za-km-z]{20,}|dgpv/.test(text)) fail('The Ledger account record holds a private key. It was not used.');
  let v: unknown;
  try {
    v = parseStrictJson(text, LIMITS);
  } catch {
    fail('The Ledger account record cannot be read.');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('The Ledger account record cannot be read.');
  const o = v as Record<string, unknown>;
  if (o.format !== LEDGER_ACCOUNT_FORMAT || o.version !== LEDGER_ACCOUNT_VERSION) fail('Unknown Ledger account record.');
  for (const k of Object.keys(o)) if (!(FIELDS as readonly string[]).includes(k)) fail('Unknown field in the Ledger account record.');
  for (const k of FIELDS) if (!(k in o)) fail('The Ledger account record is incomplete.');
  if (o.network !== 'testnet' && o.network !== 'mainnet') fail('Unknown network in the Ledger account record.');
  if (o.path !== LEDGER_ACCOUNT_PATH) fail('Unknown account path in the Ledger account record.');
  if (typeof o.xpub !== 'string' || typeof o.app !== 'string' || typeof o.checksum !== 'string') fail('A field of the Ledger account record has the wrong type.');
  const idx = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 100_000;
  if (!idx(o.receiveIndex) || !idx(o.changeIndex)) fail('The address counters of the Ledger account are not valid.');
  const { checksum, ...rest } = o;
  if (jsonChecksum(rest) !== checksum) fail('The Ledger account record was changed or damaged.');
  try {
    new AccountView(o.xpub as string, coreNetwork(o.network as WalletNetwork), LEDGER_ACCOUNT_PATH);
  } catch {
    fail('The key in the Ledger account record is not an account-level public key for this network.');
  }
  return { network: o.network as WalletNetwork, xpub: o.xpub as string, path: LEDGER_ACCOUNT_PATH, app: o.app as string, receiveIndex: o.receiveIndex as number, changeIndex: o.changeIndex as number };
}

/** What the Ledger should show for a reviewed payment: every output except the change, then the fee. */
export function deviceScreens(review: Review): { outputs: { amount: string; address: string; yours: boolean }[]; fee: string } {
  const tx = review.built.tx;
  const outputs = tx.outputs
    .map((o, i) => ({ o, i }))
    .filter(({ i }) => i !== review.built.changeIndex)
    .map(({ o }) => ({ amount: deviceAmount(o.value), address: deviceAddressForScript(o.script) ?? '?', yours: review.toSelf }));
  return { outputs, fee: deviceAmount(review.fee) };
}

function deviceError(e: unknown): WalletError {
  if (e instanceof WalletError) return e;
  if (e instanceof LedgerError) return new WalletError(e.code === 'USER_REJECTED' ? 'DEVICE_REJECTED' : 'DEVICE', `${e.message}${e.code === 'USER_REJECTED' ? '' : ' Nothing was sent.'}`, e);
  return new WalletError('DEVICE', 'The Ledger could not sign the payment. Nothing was sent.', e);
}

/**
 * Signs a reviewed payment on the device. The same checks as for local keys run before (the
 * second fee check) and after (signatures, exact outputs, fee) on the returned bytes. The device
 * gets the full previous transaction of every coin (it computes the amounts and the fee itself).
 */
export async function signReviewOnDevice(review: Review, view: AccountView, device: DogecoinLedger, progress: (p: DeviceProgress) => void): Promise<SignedTx> {
  preSignCheck(review);
  if (review.changeAddress) {
    if (review.changeKeyIndex === undefined || view.derive(1, review.changeKeyIndex).address !== review.changeAddress) throw new WalletError('INTERNAL', 'The change address is not this account\'s. Nothing was signed.');
  }
  const inputs = review.built.prevouts.map((p, i) => {
    const m = review.inputs[i];
    if (!m || !p.prevTxHex) throw new WalletError('INTERNAL', 'A coin has no previous transaction. Nothing was signed.');
    const d = view.derive(m.chain, m.index);
    if (!d.publicKey) throw new WalletError('INTERNAL', 'A key is missing. Nothing was signed.');
    return { prevTxHex: p.prevTxHex, path: d.path, publicKey: d.publicKey };
  });
  let signed: { hex: string };
  try {
    signed = await device.signTransaction({
      network: review.network,
      tx: review.built.tx,
      inputs,
      ...(review.changeAddress ? { changePath: view.derive(1, review.changeKeyIndex!).path } : {}),
      onStep: (s: SignStep) => progress({ kind: s.kind, ...('index' in s ? { index: s.index, total: s.total } : {}) }),
    });
  } catch (e) {
    throw deviceError(e);
  }
  return postSignCheck(review, signed.hex);
}

export { deviceError };
