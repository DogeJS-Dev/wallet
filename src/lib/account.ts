/**
 * One BIP44 account: m/44'/coinType'/0'. coinType is the network's (3 on mainnet, 1 on testnet:
 * SLIP-0044 "Testnet (all coins)", the @dogejs/core default). External (receive) chain 0, internal
 * (change) chain 1, P2PKH addresses from compressed keys.
 */

import { HDNode, addressToScript, mainnet, testnet, type Network } from '@dogejs/core';
import { toHex } from './bytes.js';
import type { WalletNetwork } from './settings.js';

export type Chain = 0 | 1;

export function coreNetwork(n: WalletNetwork): Network {
  return n === 'mainnet' ? mainnet : testnet;
}

export function accountPath(network: Network): string {
  return `m/44'/${network.bip44CoinType}'/0'`;
}

export interface DerivedAddress {
  chain: Chain;
  index: number;
  address: string;
  /** scriptPubKey */
  script: Uint8Array;
  scriptHex: string;
  /** Full path, e.g. m/44'/1'/0'/0/5 */
  path: string;
  /** 0.8.0: the 33-byte compressed public key (public data; a Ledger account checks the device's key against it). Always set by AccountView.derive. */
  publicKey?: Uint8Array;
}

/** Derives the account node from a BIP39 seed. The returned node holds private keys: wipe() it when done. */
export function accountFromSeed(seed: Uint8Array, network: Network): HDNode {
  const root = HDNode.fromSeed(seed, network);
  try {
    return root.derive(accountPath(network));
  } finally {
    root.wipe();
  }
}

/** Public (watch-only) view of the account: derives addresses from the account xpub. */
export class AccountView {
  readonly network: Network;
  readonly xpub: string;
  readonly #node: HDNode;
  readonly #chains: [HDNode, HDNode];
  readonly #cache = new Map<string, DerivedAddress>();
  readonly #path: string | undefined;

  /**
   * `path` (0.8.0): the account's own path when it is not the network's default, for a Ledger
   * account: the Ledger Dogecoin app derives keys only under coin type 3', also on testnet.
   */
  constructor(xpub: string, network: Network, path?: string) {
    this.network = network;
    this.#path = path;
    this.#node = HDNode.fromExtendedKey(xpub, network);
    if (this.#node.isPrivate) throw new TypeError('AccountView needs a public extended key');
    if (this.#node.depth !== 3) throw new TypeError('Expected an account-level (depth 3) extended public key');
    this.xpub = xpub;
    this.#chains = [this.#node.deriveChild(0), this.#node.deriveChild(1)];
  }

  static fromAccountNode(node: HDNode): AccountView {
    return new AccountView(node.toExtendedPublicKey(), node.network);
  }

  get path(): string {
    return this.#path ?? accountPath(this.network);
  }

  derive(chain: Chain, index: number): DerivedAddress {
    if (chain !== 0 && chain !== 1) throw new RangeError('chain must be 0 or 1');
    if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new RangeError('index out of range');
    const key = `${chain}/${index}`;
    const hit = this.#cache.get(key);
    if (hit) return hit;
    const child = this.#chains[chain].deriveChild(index);
    const address = child.toAddress();
    const script = addressToScript(address, this.network);
    const d: DerivedAddress = Object.freeze({ chain, index, address, script, scriptHex: toHex(script), path: `${this.path}/${chain}/${index}`, publicKey: child.publicKey });
    this.#cache.set(key, d);
    return d;
  }
}

/** Copy of the private key for chain/index from the private account node. The caller must wipe it. */
export function privateKeyFor(accountNode: HDNode, chain: Chain, index: number): Uint8Array {
  const child = accountNode.deriveChild(chain).deriveChild(index);
  try {
    const k = child.privateKey;
    if (!k) throw new TypeError('The account node has no private key');
    return k;
  } finally {
    child.wipe();
  }
}
