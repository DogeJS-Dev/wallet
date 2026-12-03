// @vitest-environment jsdom
/**
 * 0.10.0 screens in jsdom: the free public service card on mainnet (first, probed, "Use this"), the
 * plain "no free service" line on testnet, the hourly allowance in Settings, Servers, and the
 * confirmation check shown as not available with it. The services are the fakes of
 * backends/test/fake-public.mjs (captured response shapes).
 */
import type { ChainBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { PublicServiceBackend } from '@dogejs/backends';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet } from '../src/lib/settings.js';
import { PRACTICE_FREE_URL, PUBLIC_SERVICE_URL, isPublicUrl } from '../src/lib/public-service.js';
// @ts-expect-error plain JavaScript test helper without types
import { createFakePublic } from './vendor/fake-public.mjs';
import { PHRASE, testnetStore } from './helpers.js';

const PIN = '382915';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';

function buttonByText(text: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof text === 'string' ? x.textContent?.trim() === text : text.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(text)} on ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
const click = (t: string | RegExp) => buttonByText(t).click();
function keypad(digits: string): void {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
}
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${main().textContent?.slice(0, 400)}`);
  }, { timeout, interval: 10 });
}

/** 0.11.0: the first-run question "Use real Dogecoin or practise first?": practise (test network). */
async function practise(next: string): Promise<void> {
  if ((document.getElementById('main') as HTMLElement).dataset.screen !== 'start') return; // 0.16.0: no question (testnet store)
  (document.getElementById('start-practice') as HTMLButtonElement).click();
  await until(() => (document.getElementById('main') as HTMLElement).dataset.screen === next, 'practise first');
}

interface Boot {
  app: App;
  wallet: Wallet;
  store: MemoryStore;
  reloads: number;
}

async function boot(opts: { store?: MemoryStore; backend: (url: string) => ChainBackend; now?: () => number; community?: AppEnv['communityServers'] }): Promise<Boot> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = opts.store ?? testnetStore();
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: (url) => opts.backend(url),
    healthPollSeconds: 0,
    trackPollSeconds: 0,
    ...(opts.now ? { now: opts.now } : {}),
  });
  await wallet.init();
  const b: Boot = { app: undefined as unknown as App, wallet, store, reloads: 0 };
  const env: AppEnv = {
    version: 'test',
    buildHash: 'test',
    storageKind: 'memory',
    persisted: async () => false,
    canConnect: () => true,
    narrowConnect: () => undefined,
    uiStore: store, reload: () => void b.reloads++,
    communityServers: opts.community ?? { testnet: [{ url: 'https://community.example', operator: 'QED' }], mainnet: [] },
  };
  b.app = new App(document, wallet, env);
  await b.app.start();
  return b;
}

async function restoreWithPin(app?: App): Promise<void> {
  click('Restore from recovery phrase');
  // 0.16.0: a new wallet on mainnet connects the free service by itself; `app` turns that off, for a mainnet
  // wallet with no server (as after the typed MAINNET switch), where it is used only after "Use this".
  if (app) app.autoFree = false;
  if (screen() === 'start') await practise('restore');
  const ta = document.querySelector('textarea.phrase-input') as HTMLTextAreaElement;
  ta.value = PHRASE;
  click('Continue');
  expect(screen()).toBe('pin');
  keypad(PIN);
  keypad(PIN);
  await until(() => screen() === 'home', 'home');
}


async function mainnetStore(): Promise<MemoryStore> {
  const store = testnetStore();
  const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
  if (!m.ok) throw new Error('mainnet');
  await store.set('settings', JSON.stringify(m.settings));
  return store;
}

describe('the free public service on the server screens', () => {
  beforeEach(() => vi.useRealTimers());

  // 0.17.0: with automatic connection turned off for this page (app.autoFree = false, as after "Use your own
  // server only"), the card is how the free services come back; its wording names the pool.
  it('mainnet: shown first, checked like the others, used only after "Use this"; the balance then loads', { timeout: 60_000 }, async () => {
    const fake = createFakePublic();
    const pub = new PublicServiceBackend({ blockcypher: { fetch: fake.fetch() }, blockchair: { fetch: fake.fetch() } });
    const own = new FakeChain(testnet);
    const b = await boot({ store: await mainnetStore(), backend: (url) => (isPublicUrl(url) ? pub : own), community: { testnet: [], mainnet: [{ url: 'https://community.example', operator: 'QED' }] } });
    await restoreWithPin(b.app);
    await until(() => document.querySelector('.free-service .cs-use') !== null, 'free service online');
    const card = document.querySelector('.free-service') as HTMLElement;
    expect(card.querySelector('h2')!.textContent).toBe('Free public services');
    expect(card.textContent).toMatch(/The services see the addresses you look up; they cannot move your coins\./);
    expect(card.textContent).toMatch(/Latest block \d+\. Checked: it serves mainnet\./);
    // The card's line reads the page's own pool (nothing asked yet: every reading service counts as available).
    expect(document.getElementById('free-budget')!.textContent).toBe('Free services: SoChain, Dogechain, BlockCypher · sending available');
    // It comes before the community servers and its button is the main one.
    const cards = [...document.querySelectorAll('section.community')];
    expect(cards[0]).toBe(card);
    expect((card.querySelector('.cs-use') as HTMLElement).classList.contains('primary')).toBe(true);
    expect(card.querySelector('.cs-use')!.textContent).toBe('Use this');
    // Nothing chosen yet, and no address was sent.
    expect(b.wallet.settings.endpoints.mainnet).toEqual([]);
    expect(fake.state.log.some((l: string) => l.includes('/addrs/'))).toBe(false);
    (card.querySelector('.cs-use') as HTMLButtonElement).click();
    await until(() => b.wallet.settings.endpoints.mainnet.length === 1, 'saved');
    expect(b.wallet.settings.endpoints.mainnet).toEqual([PUBLIC_SERVICE_URL]);
    // A restored wallet's first scan with the free service is the full one (43 requests at 3 per second: about 15 s).
    await until(() => /0\.00 DOGE/.test(main().textContent ?? ''), 'balance', 40_000);
    // Settings: the allowance, quietly; confirmations not checkable with this service.
    click('More');
    click(/^Servers/);
    expect(main().textContent).toMatch(/Free public services/);
    // 0.17.0: which services answer, and one line each (from the pool, not from this device's count alone).
    expect(document.getElementById('free-pool-line')!.textContent).toBe('Free services: BlockCypher · sending available');
    expect(main().textContent).toMatch(/BlockCypher: \d+ of 100 free requests left this hour\./);
    // 0.12.0: the allowance stays out of sight while more than a quarter of the hour is left.
    expect(document.getElementById('free-budget-line')?.textContent ?? '').toBe('');
    expect(main().textContent).toMatch(/The service sees the addresses you look up\./);
    click('More');
    click(/^Confirmation checks/);
    expect(document.getElementById('verify-free')!.textContent).toMatch(/Not available with the free public service/);
  });

  // 0.17.0 (deliberate change): when no community server answers, the practice network falls back to SoChain's
  // test network for the balance and history by itself; sending still needs a community server.
  it('testnet: when no community server answers, SoChain\'s test network is used for the balance; Send says it needs a community server', async () => {
    const chain = new FakeChain(testnet);
    const down = new Proxy({}, { get: () => async () => { throw new Error('down'); } }) as unknown as FakeChain;
    const b = await boot({ backend: (url) => (url.includes('community') ? down : chain) });
    await restoreWithPin();
    await until(() => b.wallet.settings.endpoints.testnet.length === 1, 'fallback saved');
    expect(b.wallet.settings.endpoints.testnet).toEqual([PRACTICE_FREE_URL]);
    expect(b.wallet.freeService).toBe(true);
    await until(() => /0\.00 DOGE/.test(main().textContent ?? ''), 'balance');
    expect(main().textContent).toMatch(/Sending on the practice network needs a community server\./);
    expect(b.wallet.sendBlocker()).toMatchObject({ code: 'NO_ENDPOINT', message: expect.stringMatching(/needs a community server/) });
    // "Use your own server only" removes it and keeps it off.
    b.app.go('settings', { section: 'servers' });
    click('Use your own server only');
    await until(() => screen() === 'endpoint', 'endpoint');
    expect(b.wallet.settings.endpoints.testnet).toEqual([]);
    expect(b.wallet.settings.freeServices).toBe(false);
  });

  it('testnet, free services off: Home says calmly that practice needs a community server, "Connect your server" says what the free one can do', async () => {
    const chain = new FakeChain(testnet);
    const down = new Proxy({}, { get: () => async () => { throw new Error('down'); } }) as unknown as FakeChain;
    const b = await boot({ backend: (url) => (url.includes('community') ? down : chain) });
    b.app.autoFree = false;
    await restoreWithPin();
    await until(() => /Practice coins need a community server, and none is answering right now\./.test(main().textContent ?? ''), 'calm practice line');
    expect(b.wallet.settings.endpoints.testnet).toEqual([]);
    expect(document.getElementById('no-free')).toBeNull();
    expect(main().textContent).not.toMatch(/No community server is answering/);
    expect(document.querySelector('.free-service')).toBeNull();
    click('Use your own server');
    expect(screen()).toBe('endpoint');
    expect(document.getElementById('no-free')!.textContent).toBe('Sending on the practice network needs a community server. The free service shows your balance and history only.');
    expect(main().textContent).toMatch(/Your server|Or use your own server/);
  });
});
