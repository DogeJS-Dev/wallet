// @vitest-environment jsdom
/**
 * 0.7.0: shorter setup with the backup later. Vault payload 0x02 (seed + phrase entropy inside the
 * same AES-GCM ciphertext) and its rewrite to 0x01; the wallet's backup state and its rules:
 *   (a) on mainnet the Receive screen (and the xpub export, and a sign-in) shows no address until
 *       the backup is done;
 *   (b) on testnet everything works, the card stays;
 *   (c) the phrase is shown only after the PIN or password again (through the limiter);
 *   (d) the wallet counts as backed up only after the check passed, and the check is enforced in
 *       Wallet.completeBackup itself.
 * Restored wallets and every wallet made before 0.7.0 are backed up.
 */
import { mnemonicToSeedSync, testnet, mnemonicToEntropy } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { Wallet } from '../src/lib/wallet.js';
import { MAINNET_CONFIRM_PHRASE, enableMainnet } from '../src/lib/settings.js';
import { decryptSeed, decryptVault, encryptSeed, parseEnvelope, resealWithoutPhrase, vaultMayHoldPhrase, VaultError } from '../src/lib/vault.js';
import { LIMITER_KEY } from '../src/lib/limiter.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, testnetStore } from './helpers.js';

const subtle = webcrypto.subtle as unknown as SubtleCrypto;
const VAULT = { subtle, iterations: 1000, pinIterations: 1000, minIterations: 1000 };
const PIN = '382915';
const PHRASE24 = 'legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth useful legal winner thank year wave sausage worth title';
const ctLen = (env: string) => Buffer.from(JSON.parse(env).ct, 'base64').length;

function newWallet(store = testnetStore()) {
  return new Wallet({ store, vault: VAULT, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => new FakeChain(testnet) });
}
const answersFor = (words: string[], positions: number[]) => positions.map((p) => words[p]!);

describe('vault payload 0x02 (phrase kept until the backup)', () => {
  const seed = mnemonicToSeedSync(PHRASE24);
  const entropy = mnemonicToEntropy(PHRASE24);

  it('round-trips seed and entropy; decryptSeed still returns only the seed; 0x01 vaults unchanged', async () => {
    const env = await encryptSeed(seed, PIN, VAULT, 'pin', entropy);
    expect(ctLen(env)).toBe(1 + 64 + 32 + 16);
    expect(vaultMayHoldPhrase(env)).toBe(true);
    const c = await decryptVault(env, PIN, VAULT);
    expect(Buffer.from(c.seed).equals(Buffer.from(seed))).toBe(true);
    expect(Buffer.from(c.entropy!).equals(Buffer.from(entropy))).toBe(true);
    expect(Buffer.from(await decryptSeed(env, PIN, VAULT)).equals(Buffer.from(seed))).toBe(true);
    // Header unchanged: same fields as 0.5/0.6 (nothing new in the clear).
    expect(Object.keys(JSON.parse(env)).sort()).toEqual(['cipher', 'ct', 'format', 'kdf', 'method', 'v']);
    const old = await encryptSeed(seed, PIN, VAULT, 'pin');
    expect(ctLen(old)).toBe(1 + 64 + 16);
    expect(vaultMayHoldPhrase(old)).toBe(false);
    expect((await decryptVault(old, PIN, VAULT)).entropy).toBeUndefined();
    // Every BIP39 size; anything else refused.
    for (const n of [16, 20, 24, 28, 32]) expect(ctLen(await encryptSeed(seed, 'pass phrase words', VAULT, 'passphrase', new Uint8Array(n).fill(7)))).toBe(1 + 64 + n + 16);
    await expect(encryptSeed(seed, PIN, VAULT, 'pin', new Uint8Array(17))).rejects.toThrow(TypeError);
  });

  it('a wrong secret or any tampering fails the same way; odd lengths are malformed', async () => {
    const env = await encryptSeed(seed, PIN, VAULT, 'pin', entropy);
    await expect(decryptVault(env, '111111', VAULT)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    const o = JSON.parse(env);
    const ct = Buffer.from(o.ct, 'base64');
    ct[70] = ct[70]! ^ 1;
    await expect(decryptVault(JSON.stringify({ ...o, ct: ct.toString('base64') }), PIN, VAULT)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    const short = Buffer.from(o.ct, 'base64').subarray(0, 1 + 64 + 15 + 16);
    expect(() => parseEnvelope(JSON.stringify({ ...o, ct: short.toString('base64') }), 1000)).toThrow(VaultError);
  });

  it('resealWithoutPhrase: same key (salt, iterations, method), fresh nonce, seed kept, entropy gone; wrong secret changes nothing', async () => {
    const env = await encryptSeed(seed, PIN, VAULT, 'pin', entropy);
    await expect(resealWithoutPhrase(env, '111111', VAULT)).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    const next = await resealWithoutPhrase(env, PIN, VAULT);
    const a = JSON.parse(env);
    const b = JSON.parse(next);
    expect(b.kdf).toEqual(a.kdf);
    expect(b.method).toBe('pin');
    expect(b.cipher.iv).not.toBe(a.cipher.iv);
    expect(ctLen(next)).toBe(1 + 64 + 16);
    const c = await decryptVault(next, PIN, VAULT);
    expect(c.entropy).toBeUndefined();
    expect(Buffer.from(c.seed).equals(Buffer.from(seed))).toBe(true);
    // Already without phrase: returned as is.
    expect(await resealWithoutPhrase(next, PIN, VAULT)).toBe(next);
  });
});

describe('Wallet backup state', () => {
  it('created with backupLater: pending; the phrase needs the secret again; the check is enforced; then backed up for good', async () => {
    const store = testnetStore();
    const w = newWallet(store);
    await w.init();
    await w.createFromPhrase(PHRASE24, PIN, 'pin', { backupLater: true });
    expect(w.backupPending).toBe(true);
    expect(w.receiveBlocked).toBe(false); // testnet
    // The phrase only with the PIN; a wrong PIN counts in the limiter and shows nothing.
    await expect(w.revealPhrase('000001')).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    expect(JSON.parse((await store.get(LIMITER_KEY))!).failures).toBe(1);
    const words = (await w.revealPhrase(PIN))!;
    expect(words.join(' ')).toBe(PHRASE24);
    expect(await store.get(LIMITER_KEY)).toBeUndefined(); // success clears it
    // Locked: no phrase at all.
    const before = await store.get('vault');
    // The check: wrong answers, too few, repeated or out-of-range positions change nothing.
    await expect(w.completeBackup(PIN, [0, 5, 10, 23], ['legal', 'winner', 'thank', 'nope'])).rejects.toThrow(/do not match/);
    await expect(w.completeBackup(PIN, [0, 5, 10], ['legal', 'sausage', 'winner'])).rejects.toThrow(/not complete/);
    await expect(w.completeBackup(PIN, [0, 0, 0, 0], ['legal', 'legal', 'legal', 'legal'])).rejects.toThrow(/not complete/);
    await expect(w.completeBackup(PIN, [0, 5, 10, 24], ['legal', 'sausage', 'winner', 'x'])).rejects.toThrow(/not complete/);
    await expect(w.completeBackup('000001', [0, 5, 10, 23], answersFor(words, [0, 5, 10, 23]))).rejects.toMatchObject({ code: 'UNLOCK_FAILED' });
    expect(await store.get('vault')).toBe(before);
    expect(w.backupPending).toBe(true);
    await w.completeBackup(PIN, [0, 5, 10, 23], answersFor(words, [0, 5, 10, 23]).map((x) => ` ${x.toUpperCase()} `));
    expect(w.backupPending).toBe(false);
    expect(ctLen((await store.get('vault'))!)).toBe(1 + 64 + 16);
    expect(await w.revealPhrase(PIN)).toBeUndefined();
    // Survives a reload; the same PIN opens the same account.
    const addr = w.account.derive(0, 0).address;
    w.lock();
    const w2 = newWallet(store);
    await w2.init();
    expect(w2.backupPending).toBe(false);
    await w2.unlock(PIN);
    expect(w2.account.derive(0, 0).address).toBe(addr);
  });

  it('the pending state survives a reload and a change of PIN or password (the phrase stays in the new vault)', async () => {
    const store = testnetStore();
    const w = newWallet(store);
    await w.init();
    await w.createFromPhrase(PHRASE24, PIN, 'pin', { backupLater: true });
    w.lock();
    const w2 = newWallet(store);
    await w2.init();
    expect(w2.backupPending).toBe(true);
    await w2.unlock(PIN);
    await w2.changeLock(PIN, 'violet tractor puzzle ember lagoon', 'passphrase');
    expect(w2.backupPending).toBe(true);
    expect(ctLen((await store.get('vault'))!)).toBe(1 + 64 + 32 + 16);
    expect((await w2.revealPhrase('violet tractor puzzle ember lagoon'))!.join(' ')).toBe(PHRASE24);
  });

  it('restored wallets and wallets made before 0.7.0 are backed up', async () => {
    const w = newWallet();
    await w.init();
    await w.createFromPhrase(PHRASE, PIN, 'pin');
    expect(w.backupPending).toBe(false);
    expect(await w.revealPhrase(PIN)).toBeUndefined();
    // A 0.6.0-style vault (payload 0x01) in storage: backed up.
    const store = testnetStore();
    await store.set('vault', await encryptSeed(mnemonicToSeedSync(PHRASE), PIN, VAULT, 'pin'));
    const w2 = newWallet(store);
    await w2.init();
    expect(w2.backupPending).toBe(false);
    expect(w2.receiveBlocked).toBe(false);
  });

  it('mainnet: a pending backup blocks receiving; testnet does not', async () => {
    const store = testnetStore();
    const w = newWallet(store);
    await w.init();
    await w.createFromPhrase(PHRASE24, PIN, 'pin', { backupLater: true });
    const m = enableMainnet(w.settings, MAINNET_CONFIRM_PHRASE);
    if (!m.ok) throw new Error('mainnet');
    await w.saveSettings(m.settings);
    expect(w.backupPending).toBe(true);
    expect(w.receiveBlocked).toBe(true);
    await w.unlock(PIN);
    const words = (await w.revealPhrase(PIN))!;
    await w.completeBackup(PIN, [1, 2, 3, 4], answersFor(words, [1, 2, 3, 4]));
    expect(w.receiveBlocked).toBe(false);
  });
});

/* ------------------------------------------------------------------ UI */

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
function buttonByText(t: string): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => x.textContent?.trim() === t);
  if (!b) throw new Error(`no button ${t} on ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
const click = (t: string) => buttonByText(t).click();
const keypad = (digits: string) => {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
};
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)}`);
  }, { timeout, interval: 10 });
}

/** 0.11.0: the first-run question "Use real Dogecoin or practise first?": practise (test network). */
async function practise(next: string): Promise<void> {
  if ((document.getElementById('main') as HTMLElement).dataset.screen !== 'start') return; // 0.16.0: no question (testnet store)
  (document.getElementById('start-practice') as HTMLButtonElement).click();
  await until(() => (document.getElementById('main') as HTMLElement).dataset.screen === next, 'practise first');
}

async function bootUi(opts: { mainnet?: boolean } = {}) {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = testnetStore();
  const chain = new FakeChain(testnet);
  const w = new Wallet({ store, vault: VAULT, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: () => chain });
  await w.init();
  if (opts.mainnet) {
    const m = enableMainnet(w.settings, MAINNET_CONFIRM_PHRASE);
    if (m.ok) await w.saveSettings(m.settings);
  }
  const env: AppEnv = { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, uiStore: store, reload: () => undefined, communityServers: { testnet: [], mainnet: [] } };
  const app = new App(document, w, env);
  await app.start();
  return { app, w, store };
}

async function createWithPin(): Promise<void> {
  expect(screen()).toBe('welcome');
  click('Create a new wallet');
  if (screen() === 'start') await practise('pin');
  expect(screen()).toBe('pin');
  expect(document.querySelector('.steps')).toBeNull(); // one step: no step bar
  keypad(PIN);
  keypad(PIN);
  await until(() => screen() === 'home', 'home');
}

describe('backup later in the UI', () => {
  it('Welcome -> PIN twice -> ready; the card and the More dot; the phrase only after the PIN; done only after the check', async () => {
    const { w, store, app } = await bootUi();
    await createWithPin();
    expect(w.backupPending).toBe(true);
    expect(document.querySelector('.backup-card')).not.toBeNull();
    expect(document.querySelector('.backup-card')!.compareDocumentPosition(document.querySelector('.balance')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // at the top
    expect(document.getElementById('tab-more')!.querySelector('.tab-dot')).not.toBeNull();
    // (b) testnet: receive works, the card stays.
    click('Receive');
    expect(document.getElementById('recv-address')!.textContent).toBe(w.account.derive(0, 0).address);
    click('Home');
    expect(document.querySelector('.backup-card')).not.toBeNull();
    // The More list starts with "Back up your wallet".
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    expect(document.querySelector('#row-backup')).not.toBeNull();
    (document.querySelector('#row-backup') as HTMLButtonElement).click();
    expect(screen()).toBe('backup');
    // (c) nothing is shown before the PIN; going to the phrase screen directly is refused.
    expect(document.querySelector('.seed-words')).toBeNull();
    app.go('seed');
    expect(screen()).toBe('home');
    app.go('quiz');
    expect(screen()).toBe('home');
    click('Back up now');
    keypad('000001');
    await until(() => /Wrong PIN/.test(text()), 'wrong PIN');
    expect(document.querySelector('.seed-words')).toBeNull();
    keypad(PIN);
    await until(() => screen() === 'seed', 'phrase');
    const words = [...document.querySelectorAll('.seed-words .w')].map((e) => e.textContent!);
    expect(words).toHaveLength(24);
    (document.getElementById('wrote-it') as HTMLInputElement).click();
    click('Continue to the check');
    expect(screen()).toBe('quiz');
    // Leaving the check keeps the backup pending (d), and drops the phrase and the secret from memory.
    click('Back');
    expect(screen()).toBe('seed');
    (document.getElementById('tab-home') as HTMLButtonElement).click();
    expect(screen()).toBe('home');
    expect(app.pending).toBeUndefined();
    expect(w.backupPending).toBe(true);
    expect(ctLen((await store.get('vault'))!)).toBe(1 + 64 + 32 + 16);
    // Again, to the end.
    click('Back up now');
    keypad(PIN);
    await until(() => screen() === 'seed', 'phrase again');
    const again = [...document.querySelectorAll('.seed-words .w')].map((e) => e.textContent!);
    expect(again).toEqual(words); // the same phrase
    (document.getElementById('wrote-it') as HTMLInputElement).click();
    click('Continue to the check');
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input.word-input')];
    const labels = [...document.querySelectorAll('label')].filter((l) => /^Word #\d+$/.test(l.textContent!));
    labels.forEach((l, i) => (inputs[i]!.value = words[Number(l.textContent!.slice(6)) - 1]!));
    click('Check');
    await until(() => /Your wallet is backed up/.test(text()), 'done');
    expect(w.backupPending).toBe(false);
    click('Done');
    expect(document.querySelector('.backup-card')).toBeNull();
    expect(document.getElementById('tab-more')!.querySelector('.tab-dot')).toBeNull();
  });

  it('(a) mainnet: Receive shows "Back up first" and no address anywhere; xpub export and wipe warn; the address appears after the backup', async () => {
    const { w } = await bootUi({ mainnet: true });
    await createWithPin();
    expect(w.receiveBlocked).toBe(true);
    const addresses = Array.from({ length: 25 }, (_, i) => w.account.derive(0, i).address);
    const noAddress = () => {
      const all = document.body.innerHTML;
      for (const a of addresses) expect(all.includes(a)).toBe(false);
    };
    expect(text()).toMatch(/before you receive DOGE/);
    noAddress();
    (document.getElementById('tab-receive') as HTMLButtonElement).click();
    expect(screen()).toBe('receive');
    expect(document.querySelector('#bf-h')!.textContent).toBe('Back up first');
    expect(document.getElementById('recv-address')).toBeNull();
    expect(document.querySelector('svg.qr')).toBeNull();
    noAddress();
    // The xpub export (it gives every address) waits too.
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    (document.querySelector('button.list-row:nth-of-type(1)') as HTMLButtonElement | null);
    [...document.querySelectorAll<HTMLButtonElement>('button.list-row')].find((b) => /Watch-only export/.test(b.textContent ?? ''))!.click();
    expect(text()).toMatch(/Back up first/);
    expect(text()).not.toMatch(/tpub|dgub|xpub[A-Za-z0-9]{20}/);
    // Removing an un-backed-up wallet says what that means.
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    [...document.querySelectorAll<HTMLButtonElement>('button.list-row')].find((b) => /Remove this wallet/.test(b.textContent ?? ''))!.click();
    expect(text()).toMatch(/This wallet is not backed up/);
    // Back up from Receive, then the address shows.
    (document.getElementById('tab-receive') as HTMLButtonElement).click();
    click('Back up now');
    expect(screen()).toBe('backup');
    keypad(PIN);
    await until(() => screen() === 'seed', 'phrase');
    const words = [...document.querySelectorAll('.seed-words .w')].map((e) => e.textContent!);
    (document.getElementById('wrote-it') as HTMLInputElement).click();
    click('Continue to the check');
    const inputs = [...document.querySelectorAll<HTMLInputElement>('input.word-input')];
    const labels = [...document.querySelectorAll('label')].filter((l) => /^Word #\d+$/.test(l.textContent!));
    labels.forEach((l, i) => (inputs[i]!.value = words[Number(l.textContent!.slice(6)) - 1]!));
    click('Check');
    await until(() => /Your wallet is backed up/.test(text()), 'done');
    click('Done');
    (document.getElementById('tab-receive') as HTMLButtonElement).click();
    expect(document.getElementById('recv-address')!.textContent).toBe(w.account.derive(0, 0).address);
  });

  it('restoring from a phrase is backed up: no card, no dot; "Restore from recovery phrase" stays on Welcome', async () => {
    const { w } = await bootUi({ mainnet: true });
    click('Restore from recovery phrase');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home');
    expect(w.backupPending).toBe(false);
    expect(document.querySelector('.backup-card')).toBeNull();
    (document.getElementById('tab-receive') as HTMLButtonElement).click();
    expect(document.getElementById('recv-address')!.textContent).toBe(w.account.derive(0, 0).address);
  });

  it('the password path: create with a password, the phrase needs the password again', async () => {
    const { w } = await bootUi();
    click('Create a new wallet');
    await practise('pin');
    click('Use a password instead (stronger)');
    expect(screen()).toBe('passphrase');
    const [p1, p2] = [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    p1!.value = 'violet tractor puzzle ember lagoon';
    p2!.value = 'violet tractor puzzle ember lagoon';
    p1!.dispatchEvent(new Event('input'));
    (document.querySelector('form') as HTMLFormElement).requestSubmit();
    await until(() => screen() === 'home', 'home');
    expect(w.backupPending).toBe(true);
    click('Back up now');
    const pass = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    pass.value = 'wrong password here';
    (document.querySelector('form.secret-card') as HTMLFormElement).requestSubmit();
    await until(() => /Wrong password/.test(text()), 'wrong password');
    expect(document.querySelector('.seed-words')).toBeNull();
    pass.value = 'violet tractor puzzle ember lagoon';
    (document.querySelector('form.secret-card') as HTMLFormElement).requestSubmit();
    await until(() => screen() === 'seed', 'phrase');
    expect(pass.value).toBe('');
  });
});
