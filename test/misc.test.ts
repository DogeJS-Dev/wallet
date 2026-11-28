import { mnemonicToSeedSync, parseDoge, testnet, verifyMessage } from '@dogejs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountView, accountFromSeed, privateKeyFor } from '../src/lib/account.js';
import { AutoLock } from '../src/lib/autolock.js';
import { fromBase64, fromHex, toBase64, toHex } from '../src/lib/bytes.js';
import { cleanText } from '../src/lib/errors.js';
import { previewMessage, signWithKey } from '../src/lib/message.js';
import { MemoryStore, wipeStore } from '../src/lib/storage.js';
import { Store } from '../src/lib/store.js';
import { parseOptionalAmount, paymentUri, qrMatrix, qrPath } from '../src/lib/uri.js';
import { PASS, PHRASE, setupWallet } from './helpers.js';

describe('auto-lock timers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('locks after the idle timeout, and activity pushes the deadline back', () => {
    const onLock = vi.fn();
    const a = new AutoLock({ timeoutMs: 5 * 60_000, lockOnHide: true, onLock });
    a.start();
    vi.advanceTimersByTime(4 * 60_000);
    a.activity();
    vi.advanceTimersByTime(4 * 60_000);
    expect(onLock).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000 + 1);
    expect(onLock).toHaveBeenCalledWith('idle');
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(a.running).toBe(false);
    vi.advanceTimersByTime(60 * 60_000);
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  it('locks immediately when hidden if configured, not otherwise', () => {
    const onLock = vi.fn();
    const a = new AutoLock({ timeoutMs: 60_000, lockOnHide: false, onLock });
    a.start();
    a.visibility(true);
    expect(onLock).not.toHaveBeenCalled();
    a.configure(60_000, true);
    a.visibility(false);
    expect(onLock).not.toHaveBeenCalled();
    a.visibility(true);
    expect(onLock).toHaveBeenCalledWith('hidden');
  });

  it('does nothing when stopped, and reconfigures the timeout', () => {
    const onLock = vi.fn();
    const a = new AutoLock({ timeoutMs: 60_000, lockOnHide: true, onLock });
    a.activity();
    a.visibility(true);
    vi.advanceTimersByTime(120_000);
    expect(onLock).not.toHaveBeenCalled();
    a.start();
    a.configure(10_000, true);
    vi.advanceTimersByTime(10_001);
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(() => new AutoLock({ timeoutMs: 0, lockOnHide: true, onLock })).toThrow(RangeError);
  });

  it('a locked wallet forgets keys and data; unlock brings back the same account', async () => {
    vi.useRealTimers();
    const { wallet, chain } = await setupWallet();
    chain.fund(wallet.account.derive(0, 0).address, parseDoge('3'));
    await wallet.refresh();
    const xpub = wallet.xpub();
    const lockEvents = vi.fn();
    wallet.onLock(lockEvents);
    const a = new AutoLock({ timeoutMs: 50, lockOnHide: true, onLock: () => wallet.lock() });
    a.start();
    await new Promise((r) => setTimeout(r, 80));
    expect(wallet.unlocked).toBe(false);
    expect(lockEvents).toHaveBeenCalledTimes(1);
    expect(() => wallet.xpub()).toThrow(/locked/);
    expect(wallet.snapshot.balance.total).toBe(0n);
    expect(wallet.snapshot.history).toEqual([]);
    await wallet.unlock(PASS);
    expect(wallet.xpub()).toBe(xpub);
  });
});

describe('message signing', () => {
  const view = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(PHRASE), testnet));
  it('signs in Core format and the signature verifies for the address', () => {
    const node = accountFromSeed(mnemonicToSeedSync(PHRASE), testnet);
    const addr = view.derive(0, 0).address;
    const key = privateKeyFor(node, 0, 0);
    const msg = 'Sign in with Doge\nDomain: example.com\nNonce: 8f3a1c';
    const sig = signWithKey(msg, key, addr);
    expect(key.every((b) => b === 0)).toBe(true); // wiped
    expect(verifyMessage(msg, addr, sig)).toBe(true);
    expect(verifyMessage(msg + ' ', addr, sig)).toBe(false);
  });

  it('previews invisible characters and warns about unusual text', () => {
    const p = previewMessage('Nonce: 1​2');
    expect(p.visible).toBe('Nonce: 1\\u{200b}2');
    expect(p.warnings.some((w) => /invisible/.test(w))).toBe(true);
    const q = previewMessage('I agree to transfer my house');
    expect(q.warnings.some((w) => /payments or agreements/.test(w))).toBe(true);
    expect(q.warnings.some((w) => /does not look like a usual sign-in/.test(w))).toBe(true);
    expect(previewMessage('Sign in to example.com, nonce 42').warnings).toEqual([]);
    expect(previewMessage(' login nonce 1 ').warnings.some((w) => /spaces/.test(w))).toBe(true);
    expect(() => previewMessage('')).toThrow(RangeError);
    expect(() => previewMessage('x'.repeat(4001))).toThrow(RangeError);
  });

  it('wallet.signMessage works offline (no endpoint call)', async () => {
    const { wallet, chain } = await setupWallet();
    const before = Object.values(chain.calls).reduce((a, b) => a + b, 0);
    const r = wallet.signMessage('Sign in with Doge nonce 1', 0);
    expect(verifyMessage('Sign in with Doge nonce 1', r.address, r.signature)).toBe(true);
    expect(Object.values(chain.calls).reduce((a, b) => a + b, 0)).toBe(before);
  });
});

describe('receive URI and QR', () => {
  it('builds dogecoin: URIs with canonical amounts', () => {
    expect(paymentUri('nABC')).toBe('dogecoin:nABC');
    expect(paymentUri('nABC', parseDoge('12.50'))).toBe('dogecoin:nABC?amount=12.5');
    expect(paymentUri('nABC', 0n)).toBe('dogecoin:nABC');
    expect(parseOptionalAmount('')).toEqual({ ok: true });
    expect(parseOptionalAmount('0.5')).toEqual({ ok: true, koinu: parseDoge('0.5') });
    for (const bad of ['0', '-1', '1e2', '0.123456789', 'x']) expect(parseOptionalAmount(bad).ok, bad).toBe(false);
  });
  it('makes a square QR matrix and a compact path', () => {
    const m = qrMatrix('dogecoin:nABC?amount=1');
    expect(m.length).toBeGreaterThanOrEqual(21);
    expect(m.every((r) => r.length === m.length)).toBe(true);
    const p = qrPath(m);
    expect(p.size).toBe(m.length + 8);
    expect(p.d).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
  });
});

describe('small pieces', () => {
  it('base64 and hex round-trip and are strict', () => {
    const b = Uint8Array.from({ length: 50 }, (_, i) => i * 5);
    for (let n = 0; n < 6; n++) expect([...fromBase64(toBase64(b.slice(0, n)))]).toEqual([...b.slice(0, n)]);
    expect(toBase64(new TextEncoder().encode('wow'))).toBe(Buffer.from('wow').toString('base64'));
    expect(() => fromBase64('abc')).toThrow();
    expect(() => fromBase64('ab=c')).toThrow();
    expect(() => fromBase64('AB==')).toThrow(); // non-canonical
    expect(toHex(fromHex('00ff10'))).toBe('00ff10');
    expect(() => fromHex('0g')).toThrow();
  });
  it('cleanText strips control and bidi characters and shortens', () => {
    expect(cleanText('a\u0000b‮c\n\nd')).toBe('a b c d');
    expect(cleanText('x'.repeat(500)).length).toBe(240);
  });
  it('MemoryStore and wipeStore', async () => {
    const s = new MemoryStore();
    await s.set('a', '1');
    await s.set('b', '2');
    expect(await s.get('a')).toBe('1');
    expect((await s.keys()).sort()).toEqual(['a', 'b']);
    await wipeStore(s);
    expect(await s.keys()).toEqual([]);
    await expect(s.set('x', 1 as unknown as string)).rejects.toThrow(TypeError);
  });
  it('Store merges and notifies', () => {
    const st = new Store({ a: 1, b: 'x' });
    const seen: number[] = [];
    const un = st.subscribe((s, p) => seen.push(s.a * 10 + p.a));
    st.set({ a: 2 });
    un();
    st.set({ a: 3 });
    expect(seen).toEqual([21]);
    expect(st.get()).toEqual({ a: 3, b: 'x' });
  });
});

describe('wallet controller lifecycle', () => {
  it('stores only the encrypted envelope; wrong passphrase fails; wipe removes everything', async () => {
    const { wallet, store } = await setupWallet();
    const dump = [...store.data.values()].join('\n');
    expect(dump).not.toContain('abandon');
    expect(dump).not.toContain(PASS);
    expect(JSON.parse(store.data.get('vault')!).format).toBe('dogejs-wallet-vault');
    wallet.lock();
    await expect(wallet.unlock('not the passphrase')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    await wallet.unlock(PASS);
    expect(wallet.unlocked).toBe(true);
    await wallet.wipe();
    expect(store.data.size).toBe(0);
    expect(wallet.hasVault).toBe(false);
    expect(wallet.settings.endpoints.testnet).toEqual([]);
  });
  it('refuses an invalid phrase and a second wallet', async () => {
    const { wallet } = await setupWallet();
    await expect(wallet.createFromPhrase(PHRASE, PASS)).rejects.toThrow(/already exists/);
    await wallet.wipe();
    await expect(wallet.createFromPhrase('abandon abandon', PASS)).rejects.toThrow(/not valid/);
  });
  it('has no endpoint by default: refresh reports it instead of using any default URL', async () => {
    const { wallet } = await setupWallet();
    await wallet.saveSettings({ ...wallet.settings, endpoints: { testnet: [], mainnet: [] }, quorum: { testnet: 1, mainnet: 1 } });
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.error).toMatch(/No server is connected/);
  });
  it('switching network locks the wallet', async () => {
    const { wallet } = await setupWallet();
    await wallet.saveSettings({ ...wallet.settings, network: 'mainnet', mainnetEnabled: true });
    expect(wallet.unlocked).toBe(false);
    await wallet.unlock(PASS);
    expect(wallet.account.derive(0, 0).address[0]).toBe('D');
  });
  it('fresh receive addresses stay within the gap limit', async () => {
    const { wallet } = await setupWallet();
    let last = { atLimit: false, address: wallet.receiveAddress() };
    for (let i = 0; i < 30; i++) last = wallet.nextReceiveAddress();
    expect(last.atLimit).toBe(true);
    expect(last.address.index).toBe(19);
    expect(wallet.receiveList()).toHaveLength(20);
  });
});
