/**
 * 0.3.0 verified confirmations inside the Wallet: states in the snapshot, a FAILED check keeps the
 * coins out of the balance and out of every way to spend them, unverified changes nothing, the
 * setting turns it off, lock forgets it, and settings from 0.2.0 read as "on".
 */
import { addressToScript, createTxFile, serializeTxFile, testnet, type Transaction } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { defaultSettings, validateSettings } from '../src/lib/settings.js';
import { externalAddress, PASS } from './helpers.js';
import { D, setup } from './verify-setup.js';

describe('verified confirmations in the wallet', () => {
  it('honest server: both payments verified by this device; balance unchanged', async () => {
    const { wallet, a, b } = await setup();
    await wallet.refresh();
    expect(wallet.snapshot.verifyActive).toBe(true);
    await wallet.verificationIdle();
    const v = wallet.snapshot.verification;
    expect(v[a]).toMatchObject({ state: 'verified', depth: 6 });
    expect(v[b]).toMatchObject({ state: 'verified', depth: 5 });
    expect(wallet.snapshot.balance.confirmed).toBe(D('80'));
    expect(wallet.snapshot.balance.held).toBeUndefined();
    expect(wallet.spendable()).toHaveLength(2);
  });

  it('a FAILED check: coins left out of the balance, not spendable, refused in send and in transaction files', async () => {
    const { wallet, chain, b } = await setup({ lieFor: ['b'] });
    await wallet.refresh();
    await wallet.verificationIdle();
    const v = wallet.snapshot.verification;
    expect(v[b]).toMatchObject({ state: 'failed', code: 'merkle' });
    const bal = wallet.snapshot.balance;
    expect(bal.confirmed).toBe(D('50'));
    expect(bal.held).toBe(D('30'));
    expect(bal.spendable).toBe(D('50'));
    expect(wallet.spendable().map((u) => u.txid)).not.toContain(b);
    // Sending more than the verified coins fails; a smaller payment never touches the bad coin.
    const f1 = wallet.newSendFlow();
    await f1.prepare({ recipient: externalAddress(), amount: '60' });
    expect(f1.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
    const f2 = wallet.newSendFlow();
    await f2.prepare({ recipient: externalAddress(), amount: '10' });
    if (f2.state.step !== 'review') throw new Error(JSON.stringify(f2.state));
    expect(f2.state.review.built.tx.inputs.map((i) => i.txid)).not.toContain(b);
    // Max sends only the verified coin.
    const f3 = wallet.newSendFlow();
    await f3.prepare({ recipient: externalAddress(), sweep: true });
    if (f3.state.step !== 'review') throw new Error(JSON.stringify(f3.state));
    expect(f3.state.review.built.tx.inputs.map((i) => i.txid)).toEqual([chain.txs.has(b) ? [...chain.txs.keys()].find((k) => k !== b)! : '']);
    // A transaction file that spends the bad coin is blocked before signing.
    const e = chain.txs.get(b)!;
    const tx: Transaction = { version: 1, inputs: [{ txid: b, vout: 0, scriptSig: new Uint8Array(), sequence: 0xffffffff }], outputs: [{ value: D('29.99'), script: addressToScript(externalAddress(), testnet) }], locktime: 0 };
    const file = createTxFile({ network: testnet, tx, prevouts: [{ value: e.tx.outputs[0]!.value, script: e.tx.outputs[0]!.script, prevTxHex: e.hex }], requirePrevTx: true });
    const review = await wallet.reviewTxFile(serializeTxFile(file));
    expect(review.blockers.some((x) => /confirmation check FAILED/.test(x))).toBe(true);
    expect(() => wallet.signTxFile(review)).toThrow(/cannot be signed/);
  });

  it('withholding server: "could not verify" for both, and nothing is excluded (same as 0.2.0)', async () => {
    const { wallet, a, b } = await setup({ withhold: true });
    await wallet.refresh();
    await wallet.verificationIdle();
    expect(wallet.snapshot.verification[a]).toMatchObject({ state: 'unverified', code: 'withheld' });
    expect(wallet.snapshot.verification[b]).toMatchObject({ state: 'unverified', code: 'withheld' });
    expect(wallet.snapshot.balance.confirmed).toBe(D('80'));
    expect(wallet.spendable()).toHaveLength(2);
  });

  it('testnet rules on a regtest-difficulty chain: every check FAILS (bad target) and all those coins are held back', async () => {
    const { wallet } = await setup({ rules: 'testnet' });
    await wallet.refresh();
    await wallet.verificationIdle();
    expect(Object.values(wallet.snapshot.verification).map((s) => (s.state === 'failed' ? s.code : s.state))).toEqual(['bad-target', 'bad-target']);
    expect(wallet.snapshot.balance.confirmed).toBe(0n);
    expect(wallet.snapshot.balance.held).toBe(D('80'));
    expect(wallet.spendable()).toHaveLength(0);
  });

  it('turning the setting off stops checks and restores the server-reported balance; on again re-checks', async () => {
    const { wallet, b } = await setup({ lieFor: ['b'] });
    await wallet.refresh();
    await wallet.verificationIdle();
    expect(wallet.snapshot.balance.held).toBe(D('30'));
    await wallet.saveSettings({ ...wallet.settings, verifyConfirmations: false });
    expect(wallet.snapshot.verifyActive).toBe(false);
    expect(wallet.snapshot.verification).toEqual({});
    expect(wallet.snapshot.balance.confirmed).toBe(D('80'));
    expect(wallet.spendable()).toHaveLength(2);
    await wallet.refresh();
    expect(wallet.snapshot.verifyActive).toBe(false);
    await wallet.saveSettings({ ...wallet.settings, verifyConfirmations: true });
    await wallet.refresh();
    await wallet.verificationIdle();
    expect(wallet.snapshot.verification[b]).toMatchObject({ state: 'failed' });
  });

  it('lock forgets every result and cached header; unlock checks again', async () => {
    const { wallet, a, server } = await setup();
    await wallet.refresh();
    await wallet.verificationIdle();
    const calls = server.total();
    wallet.lock();
    expect(wallet.snapshot.verification).toEqual({});
    await wallet.unlock(PASS);
    await wallet.refresh();
    await wallet.verificationIdle();
    expect(wallet.snapshot.verification[a]).toMatchObject({ state: 'verified' });
    expect(server.total()).toBeGreaterThan(calls); // fetched again: nothing survived the lock
  });

  it('without a verifier the wallet behaves as 0.2.0 (nothing checked, nothing excluded)', async () => {
    const { wallet } = await setup({ noVerify: true });
    await wallet.refresh();
    expect(wallet.verificationAvailable).toBe(false);
    expect(wallet.snapshot.verifyActive).toBe(false);
    expect(wallet.snapshot.verification).toEqual({});
    expect(wallet.snapshot.balance.confirmed).toBe(D('80'));
  });

  it('settings: on by default; settings saved by 0.2.0 (no field) read as on; a non-boolean is refused', () => {
    expect(defaultSettings().verifyConfirmations).toBe(true);
    const old = { version: 1, network: 'testnet', mainnetEnabled: false, endpoints: { testnet: [], mainnet: [] }, quorum: { testnet: 1, mainnet: 1 }, autoLockMinutes: 5, lockOnHide: true };
    const r = validateSettings(old);
    expect(r.ok && r.settings.verifyConfirmations).toBe(true);
    expect(validateSettings({ ...old, verifyConfirmations: false })).toMatchObject({ ok: true, settings: { verifyConfirmations: false } });
    expect(validateSettings({ ...old, verifyConfirmations: 'yes' }).ok).toBe(false);
  });
});
