/**
 * Builds the chain backend from the user's endpoints. There is no default endpoint.
 *
 * One endpoint: an EsploraBackend. Several: a FallbackBackend that
 * - refuses to use any member that does not report the wallet's network (genesis block hash,
 *   `expectedNetwork`), so a mainnet indexer behind a testnet wallet (or the reverse) is caught;
 * - with an agreement count (quorum) of 2 or more, requires that many endpoints to give the same
 *   answer for UTXO lists, transactions, single outputs, the tip height AND address histories
 *   (new in 0.2.0: history agreement), or the read fails instead of guessing.
 *
 * The wallet additionally checks every member's network itself (see Wallet.#verifyNetworks) so it
 * can name the endpoint that is wrong, and it never trusts coin values from any server: every coin
 * it spends is checked against its full previous transaction.
 */

import { EsploraBackend, FallbackBackend, type AgreementMethod, type ChainBackend } from '@dogejs/backends';
import type { WalletNetwork } from './settings.js';
import { isPublicUrl, PRACTICE_FREE_URL, publicBackend } from './public-service.js';
import { t } from './i18n.js';

/** Makes the backend for ONE endpoint URL. */
export type EndpointFactory = (url: string, index: number) => ChainBackend;

/** Legacy (0.1.0) factory: makes the combined backend for all URLs. Still accepted by Wallet (tests). */
export type BackendFactory = (urls: readonly string[], quorum: number) => ChainBackend;

export const AGREEMENT_METHODS: readonly AgreementMethod[] = ['getAddressUtxos', 'getTransaction', 'getTipHeight', 'getAddressTransactions', 'getUtxo'];

export const endpointLabel = (i: number): string => t('backend.server', { v: i + 1 });

/**
 * 0.10.0: the free public service's URL gets the free-services backend (one per page and network; 0.17.0: the
 * pool of SoChain, Dogechain.com, BlockCypher and Blockchair, or SoChain's test network); any other URL an EsploraBackend.
 */
export const defaultEndpointFactory: EndpointFactory = (url, i) =>
  isPublicUrl(url) ? publicBackend(url.replace(/\/+$/, '') === PRACTICE_FREE_URL ? 'testnet' : 'mainnet') : new EsploraBackend({ baseUrl: url, name: endpointLabel(i), timeoutMs: 20_000 });

/** Combines member backends: one is used directly, several go through a FallbackBackend with network and agreement checks. */
export function combineEndpoints(members: readonly ChainBackend[], quorum: number, network: WalletNetwork): ChainBackend {
  if (members.length === 0) throw new RangeError('No endpoint configured.');
  if (members.length === 1) return members[0]!;
  return new FallbackBackend(members, {
    name: 'your servers',
    expectedNetwork: network,
    ...(quorum >= 2 ? { agreement: { quorum, critical: AGREEMENT_METHODS, tipHeightTolerance: 1 } } : {}),
  });
}
