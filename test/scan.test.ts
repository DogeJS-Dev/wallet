import { BackendError } from '@dogejs/backends';
import { mnemonicToSeedSync, testnet } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { AccountView, accountFromSeed } from '../src/lib/account.js';
import { GAP_LIMIT, MAX_SCAN_ADDRESSES, ScanError, scanChain } from '../src/lib/scan.js';
import { FakeChain } from './fake-chain.js';

const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const view = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(PHRASE), testnet));

describe('gap-limit scanning', () => {
  it('uses a gap limit of 20', () => expect(GAP_LIMIT).toBe(20));

  it('checks exactly 20 addresses for an empty wallet', async () => {
    const chain = new FakeChain(testnet);
    const r = await scanChain({ backend: chain, account: view, chain: 0 });
    expect(r.addresses).toHaveLength(20);
    expect(r.lastUsed).toBe(-1);
    expect(r.nextUnused).toBe(0);
    expect(chain.calls.getAddressTransactions).toBe(20);
  });

  it('continues 20 past the last used address, across gaps shorter than the limit', async () => {
    const chain = new FakeChain(testnet);
    for (const i of [0, 3, 22]) chain.fund(view.derive(0, i).address, 100_000_000n);
    const r = await scanChain({ backend: chain, account: view, chain: 0 });
    expect(r.lastUsed).toBe(22);
    expect(r.nextUnused).toBe(23);
    expect(r.addresses).toHaveLength(43);
    expect(r.addresses.filter((a) => a.used).map((a) => a.index)).toEqual([0, 3, 22]);
  });

  it('does not find an address beyond a gap of 20 (documented BIP44 behaviour)', async () => {
    const chain = new FakeChain(testnet);
    chain.fund(view.derive(0, 0).address, 1n);
    chain.fund(view.derive(0, 21).address, 1n); // indexes 1..20 unused: a gap of exactly 20
    const r = await scanChain({ backend: chain, account: view, chain: 0 });
    expect(r.lastUsed).toBe(0);
    expect(r.addresses).toHaveLength(21);
  });

  it('counts unconfirmed-only addresses as used, and scans the change chain separately', async () => {
    const chain = new FakeChain(testnet);
    chain.fund(view.derive(1, 2).address, 5n, { confirmed: false });
    const ext = await scanChain({ backend: chain, account: view, chain: 0 });
    const int = await scanChain({ backend: chain, account: view, chain: 1 });
    expect(ext.lastUsed).toBe(-1);
    expect(int.lastUsed).toBe(2);
    expect(int.addresses[2]!.address).toBe(view.derive(1, 2).address);
  });

  it('fails the whole scan when the endpoint fails (no partial balance)', async () => {
    const chain = new FakeChain(testnet);
    chain.fund(view.derive(0, 0).address, 1n);
    chain.failures.getAddressTransactions = [new BackendError('TIMEOUT', 'slow')];
    await expect(scanChain({ backend: chain, account: view, chain: 0, concurrency: 1 })).rejects.toBeInstanceOf(ScanError);
    const e = await scanChain({ backend: { getAddressTransactions: async () => Promise.reject(new BackendError('NETWORK', 'down')) }, account: view, chain: 0 }).catch((x) => x);
    expect(e).toBeInstanceOf(ScanError);
    expect((e as ScanError).causeError).toBeInstanceOf(BackendError);
  });

  it('stops a server that claims every address is used', async () => {
    const liar = { getAddressTransactions: async () => [{ txid: 'aa'.repeat(32), outputs: [], status: { confirmed: false } }] };
    const e = await scanChain({ backend: liar, account: view, chain: 0, concurrency: 50 }).catch((x) => x);
    expect(e).toBeInstanceOf(ScanError);
    expect((e as Error).message).toContain(String(MAX_SCAN_ADDRESSES));
  });

  it('can be cancelled', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(scanChain({ backend: new FakeChain(testnet), account: view, chain: 0, signal: ac.signal })).rejects.toBeInstanceOf(ScanError);
  });
});
