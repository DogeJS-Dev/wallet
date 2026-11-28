/**
 * Watch-only file: the account's PUBLIC information, so another copy of this wallet (or other
 * software) can show addresses, balance and history, and prepare unsigned transaction files,
 * without being able to spend.
 *
 * Format "dogejs-watch-only" version 1 (a wallet format: @dogejs/core has no watch-only format yet):
 *
 *   { "format": "dogejs-watch-only", "version": 1, "network": "testnet" | "mainnet",
 *     "xpub": "<account-level extended PUBLIC key, depth 3>", "path": "m/44'/1'/0'",
 *     "scriptType": "p2pkh", "gapLimit": 20, "receiveIndex": <int>, "changeIndex": <int>,
 *     "checksum": "sha256:<hex>" }
 *
 * Rules:
 * - the writer only ever takes an AccountView (which holds an xpub, never a private key);
 * - the reader uses core's strict JSON parser (duplicate keys, prototype keys and non-integers are
 *   refused), checks every field, the checksum (core's canonical JSON construction, the same as the
 *   transaction files), and that the key is public, at account depth and for the stated network;
 * - a private extended key (xprv/tprv) is refused with an explicit warning, never imported;
 * - the checksum catches damage and careless edits; it is not a signature.
 */

import { HDNode, jsonChecksum, parseStrictJson, type Network } from '@dogejs/core';
import { AccountView, accountPath, coreNetwork } from './account.js';
import { WalletError } from './errors.js';
import { GAP_LIMIT } from './scan.js';
import type { WalletNetwork } from './settings.js';

export const WATCH_ONLY_FORMAT = 'dogejs-watch-only';
export const WATCH_ONLY_VERSION = 1;
const LIMITS = { maxTextLength: 10_000, maxDepth: 2, maxStringLength: 200, maxArrayLength: 0, maxObjectKeys: 16 };
const FIELDS = ['format', 'version', 'network', 'xpub', 'path', 'scriptType', 'gapLimit', 'receiveIndex', 'changeIndex', 'checksum'] as const;

export interface WatchOnlyInfo {
  network: WalletNetwork;
  xpub: string;
  path: string;
  receiveIndex: number;
  changeIndex: number;
}

function body(info: WatchOnlyInfo): Record<string, string | number> {
  return {
    format: WATCH_ONLY_FORMAT,
    version: WATCH_ONLY_VERSION,
    network: info.network,
    xpub: info.xpub,
    path: info.path,
    scriptType: 'p2pkh',
    gapLimit: GAP_LIMIT,
    receiveIndex: info.receiveIndex,
    changeIndex: info.changeIndex,
  };
}

/** The file text for an account (public data only). */
export function exportWatchOnly(view: AccountView, network: WalletNetwork, receiveIndex: number, changeIndex: number): string {
  if (coreNetwork(network).name !== view.network.name) throw new WalletError('BAD_STATE', 'The account and the network do not match.');
  const node = HDNode.fromExtendedKey(view.xpub, view.network);
  if (node.isPrivate) throw new WalletError('INTERNAL', 'Refusing to export a private key.');
  const b = body({ network, xpub: view.xpub, path: view.path, receiveIndex, changeIndex });
  const out = { ...b, checksum: jsonChecksum(b) };
  // Same key order as FIELDS, two-space indentation, final line break.
  return `${JSON.stringify(out, FIELDS as unknown as string[], 2)}\n`;
}

const fail = (reason: string): never => {
  throw new WalletError('FILE', reason);
};

/** Reads and checks a watch-only file. Throws WalletError FILE with a plain reason. */
export function parseWatchOnly(text: string, expectNetwork?: WalletNetwork): WatchOnlyInfo {
  if (typeof text !== 'string' || text.trim() === '') fail('The file is empty.');
  if (/\b[xt]prv[1-9A-HJ-NP-Za-km-z]{20,}/.test(text)) {
    fail('This file contains a PRIVATE key (xprv/tprv). It is not a watch-only file and was not imported. Anyone with it can spend your coins: delete it from places you do not control.');
  }
  let v: unknown;
  try {
    v = parseStrictJson(text.replace(/^﻿/, ''), LIMITS);
  } catch {
    fail('This is not a valid watch-only file (it is not strict JSON, or it is too large).');
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('This is not a watch-only file.');
  const o = v as Record<string, unknown>;
  if (o.format !== WATCH_ONLY_FORMAT) fail(`This is not a watch-only file (format "${String(o.format ?? 'missing').slice(0, 40)}").`);
  if (o.version !== WATCH_ONLY_VERSION) fail('This watch-only file comes from a newer version of the wallet.');
  for (const k of Object.keys(o)) if (!(FIELDS as readonly string[]).includes(k)) fail(`Unknown field "${k.slice(0, 40)}" in the watch-only file.`);
  for (const k of FIELDS) if (!(k in o)) fail(`The watch-only file has no "${k}".`);
  if (o.network !== 'testnet' && o.network !== 'mainnet') fail('Unknown network in the watch-only file.');
  if (o.scriptType !== 'p2pkh') fail('Only P2PKH accounts are supported.');
  if (o.gapLimit !== GAP_LIMIT) fail(`Only a gap limit of ${GAP_LIMIT} is supported.`);
  const idx = (x: unknown) => Number.isInteger(x) && (x as number) >= 0 && (x as number) < 100_000;
  if (!idx(o.receiveIndex) || !idx(o.changeIndex)) fail('The address counters in the watch-only file are not valid.');
  if (typeof o.xpub !== 'string' || typeof o.path !== 'string' || typeof o.checksum !== 'string') fail('The watch-only file has a field of the wrong type.');
  const { checksum, ...rest } = o;
  if (jsonChecksum(rest) !== checksum) fail('The watch-only file was changed or damaged (its checksum does not match).');
  const network = o.network as WalletNetwork;
  const net: Network = coreNetwork(network);
  let view: AccountView;
  try {
    view = new AccountView(o.xpub as string, net);
  } catch {
    fail(`The key in this file is not an account-level public key for ${network}.`);
  }
  if (o.path !== accountPath(net)) fail(`This wallet uses the account path ${accountPath(net)}; the file says ${String(o.path).slice(0, 40)}.`);
  if (expectNetwork && expectNetwork !== network) fail(`This watch-only file is for ${network}, but the wallet is on ${expectNetwork}. Switch network in Settings first.`);
  return { network, xpub: view!.xpub, path: o.path as string, receiveIndex: o.receiveIndex as number, changeIndex: o.changeIndex as number };
}
