/** 0.5.0: PIN rules, the stored attempt limiter, PIN and passphrase vault round trips, changing the lock, old-vault compatibility. */
import { webcrypto } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AttemptLimiter, FREE_ATTEMPTS, LIMITER_KEY, LimiterWait, waitAfter, waitText } from '../src/lib/limiter.js';
import { checkPin, isPinShape } from '../src/lib/pin.js';
import { MemoryStore } from '../src/lib/storage.js';
import {
  KDF_ITERATIONS,
  MAX_PIN_KDF_ITERATIONS,
  PIN_KDF_ITERATIONS,
  VaultError,
  decryptSeed,
  describeEnvelope,
  encryptSeed,
  envelopeMethod,
  parseEnvelope,
} from '../src/lib/vault.js';
import { LockedOutError, Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE } from './helpers.js';
import { testnet } from '@dogejs/core';

const FAST = { iterations: 1000, pinIterations: 1000, minIterations: 1000 };
const seed = () => Uint8Array.from({ length: 64 }, (_, i) => (i * 5 + 1) & 255);
const PIN = '382915';
const PASS = 'violet tractor puzzle ember lagoon';
/** The 0.1.0 fixture from compat.test.ts: the same envelope format 0.2-0.4 write for a passphrase. */
const OLD_ENVELOPE =
  '{"format":"dogejs-wallet-vault","v":1,"kdf":{"name":"PBKDF2","hash":"SHA-256","iterations":600000,"salt":"0ZVdBLOtuvCqUkwEGGCBeg=="},"cipher":{"name":"AES-GCM","iv":"AxUZ/ppeJnB1TKLi"},"ct":"txwXvDNR4yeQgXQa25MkLYhDGUse5Ygwlr1hJdv4TrJD/DIh5kv9008E+/AjRLROheHHosYpnQYpIRZuBifEBoIR3UgzEbxX08HIbpVrXqwl"}';
const OLD_PASS = 'old vault fixture passphrase';

describe('PIN rules', () => {
  it('needs exactly six digits', () => {
    for (const p of ['', '12345', '1234567', 'abcdef', '12 345', '١٢٣٤٥٦', '38291a']) {
      expect(isPinShape(p)).toBe(false);
      expect(checkPin(p)).toEqual({ ok: false, reason: 'Use exactly 6 digits.' });
    }
  });

  it('refuses trivially weak PINs with a friendly reason', () => {
    const weak = [
      '000000', '111111', '999999', // one digit
      '123456', '654321', '234567', '012345', '890123', '987654', '210987', // runs, also wrapping
      '121212', '101010', '909090', // repeated pair
      '123123', '456456', '007007', // repeated triple
      '112233', '998877', '001122', // doubled digits
      '111222', '000999', // tripled digits
      '123321', '987789', // mirrored run
      '900000', '111112', '000001', // one odd digit
      '696969', '159753', '147258', '789456', '102030', '520520', // common
    ];
    for (const p of weak) {
      const c = checkPin(p);
      expect(c.ok, p).toBe(false);
      if (!c.ok) expect(c.reason).toBe('That PIN is easy to guess. Try six digits without a pattern.');
    }
  });

  it('accepts ordinary PINs', () => {
    for (const p of ['382915', '507146', '940273', '615830', '270419', '839102']) expect(checkPin(p), p).toEqual({ ok: true });
  });

  it('refuses only a small part of all PINs', () => {
    let refused = 0;
    for (let i = 0; i < 1_000_000; i += 7) if (!checkPin(String(i).padStart(6, '0')).ok) refused++;
    expect(refused / (1_000_000 / 7)).toBeLessThan(0.01);
  });
});

describe('attempt limiter', () => {
  const clock = () => {
    let t = 1_700_000_000_000;
    return { now: () => t, add: (ms: number) => (t += ms) };
  };

  it('waits 1, 5, 30 minutes, then 2 hours, after the 5th, 6th, 7th and 8th+ wrong PIN', () => {
    expect([0, 1, 4].map(waitAfter)).toEqual([0, 0, 0]);
    expect([5, 6, 7, 8, 9, 50].map(waitAfter)).toEqual([60_000, 300_000, 1_800_000, 7_200_000, 7_200_000, 7_200_000]);
    expect(waitText(59_001)).toBe('1:00');
    expect(waitText(299_000)).toBe('4:59');
    expect(waitText(7_200_000)).toBe('2:00:00');
  });

  it('counts each attempt before the check, makes you wait, survives a reload, and resets on success', async () => {
    const c = clock();
    const store = new MemoryStore();
    let lim = new AttemptLimiter(store, c.now);
    for (let i = 0; i < FREE_ATTEMPTS - 1; i++) await lim.begin();
    expect(await lim.status()).toEqual({ failures: 4, waitMs: 0, freeLeft: 1 });
    await lim.begin(); // 5th: counted at once (as if the page were closed during the check)
    expect((await lim.status()).waitMs).toBe(60_000);
    await expect(lim.begin()).rejects.toBeInstanceOf(LimiterWait);
    // "Reload": a new limiter over the same storage still waits.
    lim = new AttemptLimiter(store, c.now);
    c.add(30_000);
    expect((await lim.status()).waitMs).toBe(30_000);
    await expect(lim.begin()).rejects.toMatchObject({ waitMs: 30_000 });
    c.add(30_000);
    expect(await lim.status()).toEqual({ failures: 5, waitMs: 0, freeLeft: 1 });
    await lim.begin();
    expect((await lim.status()).waitMs).toBe(300_000);
    c.add(300_000);
    await lim.begin();
    expect((await lim.status()).waitMs).toBe(1_800_000);
    c.add(1_800_000);
    await lim.begin();
    expect((await lim.status()).waitMs).toBe(7_200_000);
    c.add(7_200_000);
    await lim.begin();
    expect((await lim.status()).waitMs).toBe(7_200_000);
    await lim.success();
    expect(await store.get(LIMITER_KEY)).toBeUndefined();
    expect(await lim.status()).toEqual({ failures: 0, waitMs: 0, freeLeft: 5 });
  });

  it('a clock set back cannot stretch the wait; damaged data reads as zero', async () => {
    const c = clock();
    const store = new MemoryStore();
    await store.set(LIMITER_KEY, JSON.stringify({ failures: 8, at: c.now() + 365 * 86_400_000 }));
    const lim = new AttemptLimiter(store, c.now);
    expect((await lim.status()).waitMs).toBe(7_200_000);
    await store.set(LIMITER_KEY, '{not json');
    expect((await lim.status()).failures).toBe(0);
    await store.set(LIMITER_KEY, JSON.stringify({ failures: -3, at: 'x' }));
    expect((await lim.status()).failures).toBe(0);
  });
});

describe('PIN vault envelope', () => {
  it('round-trips with method "pin", authenticated in the associated data', async () => {
    const env = await encryptSeed(seed(), PIN, FAST, 'pin');
    const o = JSON.parse(env);
    expect(o.method).toBe('pin');
    expect(Object.keys(o)).toEqual(['format', 'v', 'method', 'kdf', 'cipher', 'ct']);
    expect(envelopeMethod(env)).toBe('pin');
    expect(describeEnvelope(env).method).toBe('pin');
    expect([...(await decryptSeed(env, PIN, FAST))]).toEqual([...seed()]);
    await expect(decryptSeed(env, '382916', FAST)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    // Removing the method field (making it look like a passphrase vault) breaks the tag.
    const stripped = JSON.parse(env);
    delete stripped.method;
    await expect(decryptSeed(JSON.stringify(stripped), PIN, FAST)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    // An unknown method is refused before any key work.
    await expect(decryptSeed(JSON.stringify({ ...o, method: 'face' }), PIN, FAST)).rejects.toMatchObject({ code: 'MALFORMED' });
  });

  it('a passphrase envelope has no method field (the 0.1-0.4 format), and adding one breaks it', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    const o = JSON.parse(env);
    expect('method' in o).toBe(false);
    expect(Object.keys(o)).toEqual(['format', 'v', 'kdf', 'cipher', 'ct']);
    expect(envelopeMethod(env)).toBe('passphrase');
    await expect(decryptSeed(JSON.stringify({ ...o, method: 'pin' }), PASS, FAST)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
  });

  it('refuses a PIN that is not six digits, and keeps the passphrase iteration bound', async () => {
    await expect(encryptSeed(seed(), '12345', FAST, 'pin')).rejects.toBeInstanceOf(TypeError);
    await expect(encryptSeed(seed(), 'abcdef', FAST, 'pin')).rejects.toBeInstanceOf(TypeError);
    const env = JSON.parse(await encryptSeed(seed(), PIN, FAST, 'pin'));
    expect(() => parseEnvelope(JSON.stringify({ ...env, kdf: { ...env.kdf, iterations: MAX_PIN_KDF_ITERATIONS + 1 } }), 1000)).toThrow(VaultError);
    expect(parseEnvelope(JSON.stringify({ ...env, kdf: { ...env.kdf, iterations: 30_000_000 } }), 1000).kdf.iterations).toBe(30_000_000);
    const p = JSON.parse(await encryptSeed(seed(), PASS, FAST));
    expect(() => parseEnvelope(JSON.stringify({ ...p, kdf: { ...p.kdf, iterations: 11_000_000 } }), 1000)).toThrow(VaultError);
  });

  it(`uses ${PIN_KDF_ITERATIONS.toLocaleString('en-US')} iterations for a PIN by default (real KDF), ${KDF_ITERATIONS.toLocaleString('en-US')} for a passphrase`, async () => {
    expect(PIN_KDF_ITERATIONS).toBe(11_000_000);
    const subtle = webcrypto.subtle as unknown as SubtleCrypto;
    const env = await encryptSeed(seed(), PIN, { subtle }, 'pin');
    expect(JSON.parse(env).kdf.iterations).toBe(11_000_000);
    const t0 = Date.now();
    expect([...(await decryptSeed(env, PIN, { subtle }))]).toEqual([...seed()]);
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThan(300); // really slow per guess
    expect(JSON.parse(await encryptSeed(seed(), PASS, { subtle, iterations: undefined })).kdf.iterations).toBe(600_000);
  }, 60_000);
});

function walletOn(store: MemoryStore, now: () => number) {
  const chain = new FakeChain(testnet);
  const sleeps: number[] = [];
  const w = new Wallet({ store, vault: FAST, now, sleep: async (ms) => void sleeps.push(ms), healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
  return { w, sleeps };
}

describe('PIN wallets', () => {
  it('create with a PIN, wrong PINs lead to waits that survive a reload, the vault is never erased, the right PIN resets', async () => {
    let t = 1_800_000_000_000;
    const now = () => t;
    const store = new MemoryStore();
    let { w } = walletOn(store, now);
    await w.init();
    await expect(w.createFromPhrase(PHRASE, '123456', 'pin')).rejects.toThrow(/easy to guess/);
    expect(w.hasVault).toBe(false);
    await w.createFromPhrase(PHRASE, PIN, 'pin');
    expect(w.lockMethod).toBe('pin');
    const vault = await store.get('vault');
    expect(JSON.parse(vault!).method).toBe('pin');
    w.lock();
    for (let i = 0; i < 5; i++) await expect(w.unlock('000001')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    const st = await w.unlockLimit();
    expect(st.waitMs).toBe(60_000);
    // Even the right PIN waits: the limit applies before any check.
    const e = await w.unlock(PIN).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LockedOutError);
    expect((e as LockedOutError).code).toBe('LOCKED_OUT');
    expect((e as LockedOutError).message).toMatch(/Too many wrong PINs\. Try again in 1:00/);
    // Reload: a fresh Wallet over the same storage.
    ({ w } = walletOn(store, now));
    await w.init();
    expect(w.lockMethod).toBe('pin');
    expect((await w.unlockLimit()).waitMs).toBe(60_000);
    t += 60_000;
    await expect(w.unlock('000002')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    expect((await w.unlockLimit()).waitMs).toBe(300_000);
    t += 300_000;
    expect(await store.get('vault')).toBe(vault); // never erased
    await w.unlock(PIN);
    expect(w.unlocked).toBe(true);
    expect(await w.unlockLimit()).toEqual({ failures: 0, waitMs: 0, freeLeft: 5 });
  });

  it('passphrase wallets keep the 0.4 behaviour: no stored limiter, the in-page delay only', async () => {
    const store = new MemoryStore();
    const { w, sleeps } = walletOn(store, () => 0);
    await w.init();
    await w.createFromPhrase(PHRASE, PASS);
    expect(w.lockMethod).toBe('passphrase');
    w.lock();
    for (let i = 0; i < 8; i++) await expect(w.unlock(`wrong passphrase ${i}`)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    expect(await store.get(LIMITER_KEY)).toBeUndefined();
    expect(sleeps).toEqual([1000, 2000, 4000, 8000, 16000]);
    await w.unlock(PASS);
    expect(w.unlocked).toBe(true);
  });

  it('changes the lock: PIN -> new PIN -> passphrase -> PIN, checking the current secret each time', async () => {
    const store = new MemoryStore();
    const { w } = walletOn(store, () => 5);
    await w.init();
    await w.createFromPhrase(PHRASE, PIN, 'pin');
    const address = w.account.derive(0, 0).address;
    await expect(w.changeLock('111119', '507146', 'pin')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    await expect(w.changeLock(PIN, '654321', 'pin')).rejects.toThrow(/easy to guess/);
    await expect(w.verifyLock('000001')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    await w.verifyLock(PIN);
    await w.changeLock(PIN, '507146', 'pin');
    expect(w.unlocked).toBe(true);
    await w.changeLock('507146', PASS, 'passphrase');
    expect(w.lockMethod).toBe('passphrase');
    expect('method' in JSON.parse((await store.get('vault'))!)).toBe(false);
    w.lock();
    await expect(w.unlock('507146')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    await w.unlock(PASS);
    await w.changeLock(PASS, '940273', 'pin');
    w.lock();
    await w.unlock('940273');
    expect(w.account.derive(0, 0).address).toBe(address); // the same keys throughout
    w.lock();
    await expect(w.changeLock('940273', '615830', 'pin')).rejects.toMatchObject({ code: 'LOCKED' });
  });

  it('an existing passphrase vault (0.1-0.4 format, no method field) opens exactly as before', async () => {
    const store = new MemoryStore();
    await store.set('vault', OLD_ENVELOPE);
    const { w } = walletOn(store, () => 0);
    const deps = new Wallet({ store, healthPollSeconds: 0, trackPollSeconds: 0, sleep: async () => undefined, backendFactory: () => new FakeChain(testnet) });
    await deps.init();
    expect(deps.lockMethod).toBe('passphrase');
    await expect(deps.unlock(OLD_PASS)).resolves.toBeUndefined();
    expect(deps.unlocked).toBe(true);
    expect(await store.get('vault')).toBe(OLD_ENVELOPE); // not rewritten
    await w.init();
    expect(w.lockMethod).toBe('passphrase');
  });
});
