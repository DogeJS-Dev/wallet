import { testnet } from '@dogejs/core';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import type { ChainBackend } from '@dogejs/backends';

export const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
export const PASS = 'violet tractor puzzle ember lagoon';
export const FAST_VAULT = { iterations: 1000, minIterations: 1000 };

export async function setupWallet(opts: { chain?: FakeChain; backend?: ChainBackend; phrase?: string; store?: MemoryStore; healthPollSeconds?: number; trackPollSeconds?: number } = {}) {
  const chain = opts.chain ?? new FakeChain(testnet);
  const store = opts.store ?? new MemoryStore();
  const backend = opts.backend ?? chain;
  const factoryCalls: { urls: readonly string[]; quorum: number }[] = [];
  const wallet = new Wallet({
    store,
    vault: FAST_VAULT,
    sleep: async () => undefined,
    healthPollSeconds: opts.healthPollSeconds ?? 0,
    trackPollSeconds: opts.trackPollSeconds ?? 0,
    backendFactory: (urls, quorum) => {
      factoryCalls.push({ urls, quorum });
      return backend;
    },
  });
  await wallet.init();
  await wallet.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
  if (!wallet.hasVault) await wallet.createFromPhrase(opts.phrase ?? PHRASE, PASS);
  return { wallet, chain, store, factoryCalls };
}

import { mnemonicToSeedSync, mainnet } from '@dogejs/core';
import { AccountView, accountFromSeed } from '../src/lib/account.js';
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const otherTest = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(OTHER), testnet));
const otherMain = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(OTHER), mainnet));
/** A valid testnet address that is not in the test wallet. */
export const externalAddress = (i = 0): string => otherTest.derive(0, i).address;
/** A valid mainnet address. */
export const mainnetAddress = (i = 0): string => otherMain.derive(0, i).address;

import { STORE_KEYS } from '../src/lib/storage.js';
/**
 * 0.16.0: a device with no wallet starts on mainnet. Tests written for the test network (fake chains, n…
 * addresses) start from a store whose saved settings say testnet: the state after "Advanced" > "Practice
 * network (testnet)" on the first screen (tested on its own in ui-an.test.ts). Pass it as the app's uiStore too.
 */
export function testnetStore(): MemoryStore {
  const store = new MemoryStore();
  store.data.set(STORE_KEYS.settings, JSON.stringify(defaultSettings()));
  store.data.set('ui:practice-card', '0'); // chosen on purpose: no "Switch to real Dogecoin" card on Home
  return store;
}
