/** Data written by wallet 0.1.0 keeps working in 0.2.0: vault envelope, settings, outbox, meta. */
import { parseDoge, testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptSeed, KDF_ITERATIONS, VaultError } from '../src/lib/vault.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';

/**
 * A v1 envelope written by the 0.1.0 vault code (600,000 iterations, the shipped default) over a
 * synthetic seed (bytes 0..63) with a test passphrase. Not a real wallet: the seed is a counting
 * pattern. The browser upgrade test (e2e/run.py) also unlocks a vault created by the real 0.1.0 build.
 */
const V010_ENVELOPE =
  '{"format":"dogejs-wallet-vault","v":1,"kdf":{"name":"PBKDF2","hash":"SHA-256","iterations":600000,"salt":"0ZVdBLOtuvCqUkwEGGCBeg=="},"cipher":{"name":"AES-GCM","iv":"AxUZ/ppeJnB1TKLi"},"ct":"txwXvDNR4yeQgXQa25MkLYhDGUse5Ygwlr1hJdv4TrJD/DIh5kv9008E+/AjRLROheHHosYpnQYpIRZuBifEBoIR3UgzEbxX08HIbpVrXqwl"}';
const V010_PASS = 'old vault fixture passphrase';
const SEED = Uint8Array.from({ length: 64 }, (_, i) => i);

describe('0.1.0 data in 0.2.0', () => {
  it('decrypts the 0.1.0 vault envelope with the unchanged KDF parameters', async () => {
    expect(KDF_ITERATIONS).toBe(600_000);
    const seed = await decryptSeed(V010_ENVELOPE, V010_PASS, { subtle: webcrypto.subtle as unknown as SubtleCrypto });
    expect([...seed]).toEqual([...SEED]);
    await expect(decryptSeed(V010_ENVELOPE, 'wrong passphrase here', { subtle: webcrypto.subtle as unknown as SubtleCrypto })).rejects.toBeInstanceOf(VaultError);
  });

  it('a 0.1.0 store (vault, settings, meta, outbox) opens, unlocks and refreshes in 0.2.0', async () => {
    const store = new MemoryStore();
    await store.set('vault', V010_ENVELOPE);
    // Exactly the shape 0.1.0 wrote (version 1 settings).
    await store.set('settings', JSON.stringify({ version: 1, network: 'testnet', mainnetEnabled: false, endpoints: { testnet: ['https://old.example'], mainnet: [] }, quorum: { testnet: 1, mainnet: 1 }, autoLockMinutes: 5, lockOnHide: true }));
    await store.set('meta:testnet', JSON.stringify({ receive: 2, change: 1 }));
    await store.set('outbox:testnet', JSON.stringify([{ txid: 'ab'.repeat(32), hex: '00', inputs: ['cd'.repeat(32) + ':0'], recipient: 'x', amount: '100', fee: '1', createdAt: 1, state: 'rejected', attempts: 1, lastError: 'old' }]));
    const chain = new FakeChain(testnet);
    const w = new Wallet({ store, healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
    const st = await w.init();
    expect(st.hasVault).toBe(true);
    expect(st.watchOnly).toBe(false);
    expect(st.settings.endpoints.testnet).toEqual(['https://old.example']);
    await w.unlock(V010_PASS);
    expect(w.canSign).toBe(true);
    expect(w.snapshot.nextReceiveIndex).toBe(2);
    expect(w.snapshot.outbox).toHaveLength(1);
    chain.fund(w.account.derive(0, 0).address, parseDoge('3'));
    const s = await w.refresh();
    expect(s.status).toBe('ready');
    expect(s.balance.confirmed).toBe(parseDoge('3'));
    // Nothing about the stored vault changed.
    expect(await store.get('vault')).toBe(V010_ENVELOPE);
  });

  it('the vault reader still refuses newer versions and malformed data', async () => {
    const newer = V010_ENVELOPE.replace('"v":1', '"v":2');
    await expect(decryptSeed(newer, V010_PASS)).rejects.toMatchObject({ code: 'UNSUPPORTED_VERSION' });
    await expect(decryptSeed('{}', V010_PASS)).rejects.toMatchObject({ code: 'MALFORMED' });
  });
});
