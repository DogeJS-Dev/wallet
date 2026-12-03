// @vitest-environment jsdom
/**
 * 0.16.0 (round AN): wallets start on the real Dogecoin network. No first-run question: Create and Restore
 * go straight on, on mainnet, with every mainnet safeguard (no address before the backup, the free service
 * connected once by itself). The practice network (testnet) is an opt-in: "Advanced" on the first screen,
 * or More, Network. A wallet left on testnet by the old default gets one calm card on Home that leads through
 * the typed MAINNET confirmation. Nothing changes for an existing mainnet wallet, and old data opens on the
 * network it was saved with.
 */
import type { ChainBackend } from '@dogejs/backends';
import { BackendError, PublicServiceBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore, STORE_KEYS } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, newDeviceSettings, withEndpoints, type Settings } from '../src/lib/settings.js';
import { PRACTICE_FREE_URL, PUBLIC_SERVICE_URL, isPublicUrl } from '../src/lib/public-service.js';
import { PRACTICE_CARD_KEY } from '../src/lib/display.js';
// @ts-expect-error plain JavaScript test helper without types
import { createFakePublic } from './vendor/fake-public.mjs';
import { PHRASE } from './helpers.js';

const PIN = '382915';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
const VAULT = { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 };

function buttonByText(t: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof t === 'string' ? x.textContent?.trim() === t : t.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(t)} on ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
const click = (t: string | RegExp) => buttonByText(t).click();
const byId = (id: string) => document.getElementById(id) as HTMLButtonElement;
function keypad(digits: string): void {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
}
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 500)}`);
  }, { timeout, interval: 10 });
}
const badgeShown = () => !(document.getElementById('net-badge') as HTMLElement).hidden;
const stored = async (store: MemoryStore): Promise<Settings> => JSON.parse((await store.get(STORE_KEYS.settings))!);

interface Boot {
  app: App;
  wallet: Wallet;
  store: MemoryStore;
  reloads: number;
}

function backends(chain = new FakeChain(testnet)): (url: string) => ChainBackend {
  const fake = createFakePublic();
  const pub = new PublicServiceBackend({ blockcypher: { fetch: fake.fetch() }, blockchair: { fetch: fake.fetch() } });
  // 0.17.0: SoChain's test network (the practice fallback) is the test chain here.
  return (url) => (url === PRACTICE_FREE_URL ? chain : isPublicUrl(url) ? pub : url.includes('silent') ? silent() : chain);
}

/** A community server that never answers (as the owner's: "No server"). */
function silent(): ChainBackend {
  const fail = async () => {
    throw new BackendError('NETWORK', 'no answer');
  };
  return new Proxy({}, { get: () => fail }) as unknown as ChainBackend;
}

async function boot(opts: { store?: MemoryStore; backend?: (url: string) => ChainBackend; community?: AppEnv['communityServers'] } = {}): Promise<Boot> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = opts.store ?? new MemoryStore();
  const backend = opts.backend ?? backends();
  const wallet = new Wallet({ store, vault: VAULT, sleep: async () => undefined, endpointFactory: (url) => backend(url), healthPollSeconds: 0, trackPollSeconds: 0 });
  await wallet.init();
  const b: Boot = { app: undefined as unknown as App, wallet, store, reloads: 0 };
  const env: AppEnv = {
    version: 'test',
    buildHash: 'test',
    storageKind: 'memory',
    persisted: async () => false,
    canConnect: () => true,
    narrowConnect: () => undefined,
    reload: () => void b.reloads++,
    uiStore: store,
    communityServers: opts.community ?? { testnet: [{ url: 'https://silent.example', operator: 'QED' }], mainnet: [] },
  };
  b.app = new App(document, wallet, env);
  await b.app.start();
  return b;
}

async function choosePin(): Promise<void> {
  expect(screen()).toBe('pin');
  keypad(PIN);
  keypad(PIN);
  await until(() => screen() === 'home', 'home', 20_000);
}

async function unlock(): Promise<void> {
  await until(() => screen() === 'unlock', 'unlock');
  keypad(PIN);
  await until(() => screen() === 'home', 'home', 20_000);
}

/** A wallet as an earlier version left it: a PIN vault (backup not done) and the given saved settings. */
async function oldWallet(settings: Settings | undefined, opts: { backupLater?: boolean } = {}): Promise<MemoryStore> {
  const store = new MemoryStore();
  const w = new Wallet({ store, vault: VAULT, sleep: async () => undefined, endpointFactory: () => new FakeChain(testnet), healthPollSeconds: 0, trackPollSeconds: 0 });
  await w.init();
  if (settings) await w.saveSettings(settings);
  await w.createFromPhrase(PHRASE, PIN, 'pin', { backupLater: opts.backupLater ?? true });
  w.lock();
  // Earlier versions saved settings only when the person changed them (or chose a network).
  if (!settings) await store.delete(STORE_KEYS.settings);
  return store;
}

describe('a new wallet is on the real Dogecoin network', () => {
  beforeEach(() => vi.useRealTimers());

  it('the device starts on mainnet; settings that cannot be read with a wallet present still mean testnet', async () => {
    const empty = new Wallet({ store: new MemoryStore(), vault: VAULT, healthPollSeconds: 0, trackPollSeconds: 0 });
    expect((await empty.init()).settings).toEqual(newDeviceSettings());
    expect(newDeviceSettings()).toMatchObject({ network: 'mainnet', mainnetEnabled: true });
    // A vault saved by 0.15.2 on testnet without a settings record (the old default): still testnet.
    const store = await oldWallet(undefined);
    const w = new Wallet({ store, vault: VAULT, healthPollSeconds: 0, trackPollSeconds: 0 });
    expect((await w.init()).settings.network).toBe('testnet');
    // Unreadable settings with a wallet: testnet as before, never mainnet by itself.
    await store.set(STORE_KEYS.settings, '{"version":1,"network":"mainnet","mainnetEnabled":false}');
    expect((await w.init()).settings).toEqual(defaultSettings());
    // Remove: the device has no wallet again, so it starts on mainnet again.
    await w.wipe();
    expect(w.settings).toEqual(newDeviceSettings());
  });

  it('Create: no question, a PIN, mainnet saved with the vault, the free service once; no address before the backup', { timeout: 60_000 }, async () => {
    const b = await boot();
    expect(screen()).toBe('welcome');
    expect(badgeShown()).toBe(false);
    expect(text()).not.toMatch(/practise first\?/i);
    click('Create a new wallet');
    await choosePin();
    expect(b.wallet.settings.network).toBe('mainnet');
    expect((await stored(b.store)).network).toBe('mainnet'); // written before the vault
    expect(b.reloads).toBe(0); // no typed confirmation, no reload
    await until(() => b.wallet.settings.endpoints.mainnet.length === 1, 'free service saved', 30_000);
    expect(b.wallet.settings.endpoints.mainnet).toEqual([PUBLIC_SERVICE_URL]);
    // 0.17.0: autoFree is now the page's permission to connect by itself (stays on; the server is set, so nothing more happens).
    expect(b.app.autoFree).toBe(true);
    expect(badgeShown()).toBe(false); // the badge is for the practice network only
    expect(document.getElementById('practice-card')).toBeNull();
    // Mainnet safeguard unchanged: the backup comes before the receive address is shared.
    expect(b.wallet.backupPending && b.wallet.receiveBlocked).toBe(true);
    expect(document.querySelector('.backup-card')).not.toBeNull();
    click('Receive');
    await until(() => screen() === 'receive', 'receive');
    expect(text()).toMatch(/Back up first/);
    expect(document.getElementById('recv-address')).toBeNull();
    // Opened again (a new page on the same storage): still mainnet.
    const again = await boot({ store: b.store });
    expect(again.wallet.settings.network).toBe('mainnet');
  });

  it('Restore: straight to the phrase, then mainnet (D… address), no typed confirmation', { timeout: 60_000 }, async () => {
    const b = await boot();
    click('Restore from recovery phrase');
    expect(screen()).toBe('restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    await choosePin();
    expect(b.wallet.settings.network).toBe('mainnet');
    expect(b.reloads).toBe(0);
    expect(b.wallet.backupPending).toBe(false);
    click('Receive');
    await until(() => /^D/.test(document.getElementById('recv-address')?.textContent ?? ''), 'mainnet address');
  });
});

describe('the practice network is an opt-in', () => {
  beforeEach(() => vi.useRealTimers());

  it('from "Advanced" on the first screen: Testnet badge, a testnet wallet, no card; a calm line when no community server answers', { timeout: 60_000 }, async () => {
    const b = await boot();
    byId('welcome-advanced').click();
    await until(() => screen() === 'start', 'advanced');
    expect(main().querySelector('h1')!.textContent).toBe('Advanced');
    expect(byId('start-real').getAttribute('aria-pressed')).toBe('true');
    expect(byId('start-practice').textContent).toMatch(/Practice network \(testnet\)/);
    byId('start-practice').click();
    await until(() => screen() === 'welcome', 'back to welcome');
    expect(b.wallet.settings.network).toBe('testnet');
    expect((await stored(b.store)).network).toBe('testnet');
    expect(await b.store.get(PRACTICE_CARD_KEY)).toBe('0');
    expect(badgeShown()).toBe(true);
    expect(document.getElementById('net-badge')!.textContent).toBe('Testnet');
    // And back: Real Dogecoin is still one tap while no wallet exists.
    byId('welcome-advanced').click();
    await until(() => screen() === 'start', 'advanced');
    expect(byId('start-practice').getAttribute('aria-pressed')).toBe('true');
    byId('start-practice').click();
    await until(() => screen() === 'welcome', 'welcome');
    click('Create a new wallet');
    await choosePin();
    expect(b.wallet.settings.network).toBe('testnet');
    expect(document.getElementById('practice-card')).toBeNull(); // chosen on purpose
    // 0.17.0: no community server answers, so SoChain's test network is used for the balance by itself, calmly.
    await until(() => b.wallet.settings.endpoints.testnet.length === 1, 'practice fallback');
    expect(b.wallet.settings.endpoints.testnet).toEqual([PRACTICE_FREE_URL]);
    await until(() => /Sending on the practice network needs a community server\./.test(text()), 'calm line');
    expect(text()).not.toMatch(/No community server is answering/);
    expect(document.getElementById('welcome-advanced')).toBeNull();
  });

  it('"Advanced" is not offered (and its screen does nothing) once a wallet exists', async () => {
    const store = await oldWallet(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
    const b = await boot({ store });
    expect(screen()).toBe('unlock');
    expect(document.getElementById('welcome-advanced')).toBeNull();
    b.app.go('start');
    expect(screen()).toBe('unlock');
    expect(b.wallet.settings.network).toBe('testnet');
  });

  it('from More, Network on a mainnet wallet: one tap, no typed word; the way back needs MAINNET', { timeout: 60_000 }, async () => {
    const b = await boot();
    click('Restore from recovery phrase');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    await choosePin();
    b.app.go('settings', { section: 'network' });
    expect(text()).toMatch(/This wallet uses the main Dogecoin network\./);
    expect(text()).toMatch(/Free test coins with no value/);
    byId('use-practice').click();
    await until(() => b.reloads === 1, 'reload');
    expect(b.wallet.settings.network).toBe('testnet');
    expect(await b.store.get(PRACTICE_CARD_KEY)).toBe('0');
    const again = await boot({ store: b.store });
    await unlock();
    expect(badgeShown()).toBe(true);
    expect(document.getElementById('practice-card')).toBeNull();
    again.app.go('settings', { section: 'network' });
    click('Switch to mainnet');
    expect(screen()).toBe('mainnet');
  });
});

describe('a wallet left on the practice network by the old default', () => {
  beforeEach(() => vi.useRealTimers());

  it('no server (the owner\'s case): the card, and its button goes through the typed MAINNET, then the backup', { timeout: 60_000 }, async () => {
    const store = await oldWallet(undefined); // 0.15.2: testnet, nothing saved, backup not done
    const b = await boot({ store });
    b.app.autoFree = false; // 0.17.0: this test is about the card; the practice fallback is tested elsewhere
    expect(b.wallet.settings.network).toBe('testnet');
    await unlock();
    const card = document.getElementById('practice-card')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toMatch(/This wallet is on the practice network\./);
    expect(card.getAttribute('role')).toBeNull(); // calm: not an alert
    // One main action: the server card's buttons are not primary while the card shows.
    expect(main().querySelectorAll('.cs-use.primary').length).toBe(0);
    byId('practice-switch').click();
    expect(screen()).toBe('mainnet');
    const input = main().querySelector('input') as HTMLInputElement;
    input.value = 'mainnet please';
    (main().querySelector('form') as HTMLFormElement).requestSubmit();
    await until(() => /Type exactly/.test(text()), 'refused');
    expect(b.wallet.settings.network).toBe('testnet');
    click('Back');
    expect(screen()).toBe('home');
    byId('practice-switch').click();
    (main().querySelector('input') as HTMLInputElement).value = MAINNET_CONFIRM_PHRASE;
    (main().querySelector('form') as HTMLFormElement).requestSubmit();
    await until(() => b.reloads === 1, 'reload');
    expect(await stored(store)).toMatchObject({ network: 'mainnet', mainnetEnabled: true });
    // After the reload: mainnet, the backup first (no address), no practice card, no badge.
    await boot({ store });
    await unlock();
    expect(document.getElementById('practice-card')).toBeNull();
    expect(badgeShown()).toBe(false);
    expect(document.querySelector('.backup-card')).not.toBeNull();
    click('Receive');
    await until(() => screen() === 'receive', 'receive');
    expect(text()).toMatch(/Back up first/);
  });

  it('dismissed with "Not now": gone, and stays gone', async () => {
    const store = await oldWallet(defaultSettings());
    await boot({ store });
    await unlock();
    byId('practice-dismiss').click();
    await until(() => document.getElementById('practice-card') === null, 'card gone');
    expect(await store.get(PRACTICE_CARD_KEY)).toBe('0');
    await boot({ store });
    await unlock();
    expect(document.getElementById('practice-card')).toBeNull();
  });

  it('only then: not for a practice wallet that has received payments; yes for one that has not', { timeout: 60_000 }, async () => {
    // Testnet with a server and payments received: someone practising, not stranded.
    const chain = new FakeChain(testnet);
    const store = await oldWallet(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']), { backupLater: false });
    const probe = new Wallet({ store, vault: VAULT, endpointFactory: () => chain, healthPollSeconds: 0, trackPollSeconds: 0 });
    await probe.init();
    await probe.unlock(PIN);
    chain.fund(probe.account.derive(0, 0).address, 100_000_000n);
    probe.lock();
    const b = await boot({ store, backend: () => chain });
    await unlock();
    await until(() => b.wallet.snapshot.history.length > 0, 'activity');
    expect(document.getElementById('practice-card')).toBeNull();
    // The same wallet with nothing received yet does get it.
    const empty = await oldWallet(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
    await boot({ store: empty, backend: () => new FakeChain(testnet) });
    await unlock();
    await until(() => document.getElementById('practice-card') !== null, 'card for an empty practice wallet');
  });

  it('an existing mainnet wallet: nothing changes (no card, no badge, no typed word, same server)', { timeout: 60_000 }, async () => {
    const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
    if (!m.ok) throw new Error('mainnet');
    const settings = withEndpoints(m.settings, 'mainnet', [PUBLIC_SERVICE_URL]);
    const store = await oldWallet(settings, { backupLater: false });
    const before = await store.get(STORE_KEYS.settings);
    const b = await boot({ store });
    await unlock();
    expect(b.wallet.settings).toEqual(settings);
    expect(document.getElementById('practice-card')).toBeNull();
    expect(badgeShown()).toBe(false);
    expect(b.reloads).toBe(0);
    expect(await store.get(STORE_KEYS.settings)).toBe(before);
    b.app.go('settings');
    expect(text()).toMatch(/NetworkMainnet/);
  });
});
