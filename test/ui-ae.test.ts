// @vitest-environment jsdom
/**
 * 0.15.0 (round AE): the GUI round. Pull to refresh (states, only from the top, only downwards, on Home and a
 * transaction, cleaned up on leave), the activity list as one card without "Pending" twice, the friendly empty
 * state, the loading placeholders, the app icon on the lock screen, the vibration setting, the waiting-payment
 * count (icon badge and title), the home-screen shortcuts and the return to the open tab after an automatic lock.
 * Nothing here touches keys, the vault, payments or a safety check.
 */
import type { ChainBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, waitingPayments, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { defaultSettings } from '../src/lib/settings.js';
import { resetI18nForTests } from '../src/lib/i18n.js';
import { HAPTICS_KEY } from '../src/lib/display.js';
import { pullToRefresh, rollAmount, skeletonRows, type PullResult } from '../src/ui/views/main.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, testnetStore } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '../src/static/index.html'), 'utf8');
const manifest = JSON.parse(readFileSync(join(here, '../src/static/manifest.webmanifest'), 'utf8')) as { shortcuts: { name: string; url: string }[] };
const PIN = '382915';
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
const keypad = (digits: string) => {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
};
function click(s: string): void {
  const b = ([...document.querySelectorAll('button')] as HTMLButtonElement[]).find((x) => x.textContent?.trim() === s);
  if (!b) throw new Error(`no button ${s} on ${screen()}`);
  b.click();
}
async function until(cond: () => boolean, what: string, timeout = 15_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)}`);
  }, { timeout, interval: 10 });
}

interface Booted {
  app: App;
  wallet: Wallet;
  env: AppEnv;
  buzz: (number | number[])[];
  badges: number[];
}

async function boot(chain: FakeChain, store: MemoryStore, extra: Partial<AppEnv> = {}): Promise<Booted> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  document.title = 'DogeJS Wallet';
  window.scrollTo = () => undefined;
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: () => chain as unknown as ChainBackend,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
  });
  await wallet.init();
  const buzz: (number | number[])[] = [];
  const badges: number[] = [];
  const env: AppEnv = {
    version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, uiStore: store, communityServers: { testnet: [], mainnet: [] },
    vibrate: (p) => (buzz.push(p), true),
    setBadge: (n) => badges.push(n),
    ...extra,
  };
  const app = new App(document, wallet, env);
  await app.start();
  return { app, wallet, env, buzz, badges };
}

async function withServer(): Promise<MemoryStore> {
  const s = testnetStore();
  await s.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
  return s;
}

/** A restored practice wallet with a PIN, on Home. */
async function restored(chain: FakeChain, store?: MemoryStore, extra: Partial<AppEnv> = {}): Promise<Booted> {
  const b = await boot(chain, store ?? (await withServer()), extra);
  click('Restore from recovery phrase');
  (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
  await until(() => screen() === 'restore', 'restore');
  (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
  click('Continue');
  await until(() => screen() === 'pin', 'pin');
  keypad(PIN);
  await until(() => /same PIN again/.test(text()), 'confirm');
  keypad(PIN);
  await until(() => screen() === 'home', 'home', 30_000);
  return b;
}

/** A touch event jsdom can carry (it has no TouchEvent constructor with touches). */
function touch(type: string, x?: number, y?: number): void {
  const e = new Event(type, { bubbles: true });
  Object.defineProperty(e, 'touches', { value: x === undefined ? [] : [{ clientX: x, clientY: y }] });
  document.dispatchEvent(e);
}
function pull(dx: number, dy: number, steps = 10): void {
  touch('touchstart', 100, 100);
  for (let i = 1; i <= steps; i++) touch('touchmove', 100 + (dx * i) / steps, 100 + (dy * i) / steps);
}

beforeEach(() => {
  resetI18nForTests();
  vi.useRealTimers();
});

describe('pull to refresh', () => {
  async function bare(onPull: () => Promise<PullResult>) {
    document.body.innerHTML = '<main id="main"></main>';
    const announced: string[] = [];
    const buzz: string[] = [];
    const leave: (() => void)[] = [];
    const ctx = {
      app: { doc: document, haptic: (k: string) => buzz.push(k) },
      main: document.getElementById('main')!,
      announce: (s: string) => announced.push(s),
      onLeave: (f: () => void) => leave.push(f),
    } as unknown as Parameters<typeof pullToRefresh>[0];
    const stop = pullToRefresh(ctx, onPull);
    return { stop, announced, buzz, pill: () => document.querySelector('.ptr') as HTMLElement | null };
  }

  it('a long pull from the top arms it, releasing refreshes, then a tick and one line, then it goes away', async () => {
    let calls = 0;
    let finish!: (r: PullResult) => void;
    const p = await bare(() => {
      calls++;
      return new Promise((r) => (finish = r));
    });
    const pill = p.pill()!;
    expect(pill.parentElement).toBe(document.body); // not inside the screen, which moves down with the finger
    pull(0, 30);
    expect(pill.className).toContain('pulling');
    expect(pill.className).not.toContain('ready');
    expect(pill.textContent).toBe('Pull to refresh');
    expect(main().style.transform).toMatch(/translateY\(\d+px\)/);
    touch('touchend');
    expect(calls).toBe(0);
    expect(pill.className).toBe('ptr');
    expect(main().style.transform).toBe('');
    pull(4, 160);
    expect(pill.className).toContain('ready');
    expect(pill.textContent).toBe('Release to refresh');
    expect(p.buzz).toEqual(['tick']); // once, when it arms
    touch('touchend');
    expect(calls).toBe(1);
    expect(pill.className).toContain('busy');
    expect(pill.textContent).toBe('Refreshing'); // no closing full stop in the indicator
    expect(p.announced).toEqual(['Refreshing.']);
    // A second pull while it works is ignored.
    pull(0, 160);
    touch('touchend');
    expect(calls).toBe(1);
    finish({ ok: true, text: 'Updated 10:42 · block 5' });
    await until(() => pill.className.includes('ok'), 'ok');
    expect(pill.textContent).toBe('Updated 10:42 · block 5');
    expect(p.buzz).toEqual(['tick', 'ok']);
    await until(() => pill.className === 'ptr', 'gone', 3000);
    p.stop();
    expect(document.querySelector('.ptr')).toBeNull();
  });

  it('a failed refresh shows a warning; a sideways swipe, an upward drag, a scrolled page or two fingers do nothing', async () => {
    let calls = 0;
    const p = await bare(async () => {
      calls++;
      return { ok: false, text: 'Could not refresh.' };
    });
    const pill = p.pill()!;
    pull(160, 40);
    touch('touchend');
    pull(0, -120);
    touch('touchend');
    expect(calls).toBe(0);
    expect(pill.className).toBe('ptr');
    Object.defineProperty(window, 'scrollY', { value: 200, configurable: true });
    pull(0, 160);
    touch('touchend');
    expect(calls).toBe(0);
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    const e = new Event('touchstart', { bubbles: true });
    Object.defineProperty(e, 'touches', { value: [{ clientX: 1, clientY: 1 }, { clientX: 50, clientY: 50 }] });
    document.dispatchEvent(e);
    for (let i = 1; i <= 10; i++) touch('touchmove', 1, 1 + i * 16);
    touch('touchend');
    expect(calls).toBe(0);
    pull(0, 160);
    touch('touchend');
    expect(calls).toBe(1);
    await until(() => pill.className.includes('bad'), 'bad');
    expect(pill.textContent).toBe('Could not refresh.');
    expect(p.buzz).toEqual(['tick']); // no success buzz for a failure
    p.stop();
  });

  it('is on Home and on a transaction, refreshes the wallet, and is gone on Receive', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const { wallet, app } = await restored(chain);
    await until(() => wallet.snapshot.status === 'ready', 'ready');
    expect(document.querySelectorAll('.ptr').length).toBe(1);
    chain.fund(wallet.receiveAddress().address, 5_000_000_000n);
    await new Promise((r) => setTimeout(r, 30));
    const spy = vi.spyOn(wallet, 'refresh');
    pull(0, 160);
    touch('touchend');
    expect(spy).toHaveBeenCalledTimes(1);
    await until(() => document.querySelector('.ptr')!.className.includes('ok') || document.querySelector('.ptr')!.className.includes('bad'), 'pull finished');
    app.go('tx', { txid: 'ab'.repeat(32) });
    expect(document.querySelectorAll('.ptr').length).toBe(1);
    app.go('receive');
    expect(document.querySelectorAll('.ptr').length).toBe(0);
    expect(main().style.transform).toBe('');
  });
});

describe('Home', () => {
  it('the activity is one card; a pending payment does not say "Pending" twice; a new wallet shows the Doge and Receive', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await restored(chain);
    await until(() => main().querySelector('.state-box.friendly') !== null, 'empty state');
    const empty = main().querySelector('.state-box.friendly')!;
    expect(empty.querySelector('.empty-art img')!.getAttribute('src')).toBe('icons/icon-192.png');
    expect(empty.textContent).toContain('No activity yet.');
    const addr = wallet.receiveAddress().address;
    chain.fund(addr, 1_000_000_000n);
    chain.fund(addr, 250_000_000n, { confirmed: false });
    await wallet.refresh();
    await until(() => main().querySelectorAll('.tx-row').length === 2, 'two rows');
    expect(main().querySelectorAll('.act-card').length).toBe(1);
    expect(main().querySelectorAll('.act-card .day-t').length).toBeGreaterThanOrEqual(1);
    const pending = [...main().querySelectorAll('.tx-row')].find((r) => r.querySelector('.chip')?.textContent === 'Pending')!;
    expect(pending.querySelector('.tx-sub')!.textContent).not.toContain('Pending');
    expect(pending.querySelector('.tx-sub')!.textContent).toBe('Not in a block yet');
    // Receive from the empty state went away with the first payment.
    expect(main().querySelector('.state-box.friendly')).toBeNull();
  });

  it('loading placeholders keep their words for screen readers; the number roll is off without animation frames', () => {
    const sk = skeletonRows('Loading your activity...');
    expect(sk.getAttribute('role')).toBe('status');
    expect(sk.textContent).toBe('Loading your activity...');
    expect(sk.querySelectorAll('.skel-row[aria-hidden="true"]').length).toBe(3);
    const num = document.createElement('span');
    num.textContent = '12.00';
    rollAmount(num, 1_200_000_000n, 4_500_000_000n, window);
    expect(num.textContent).toBe('12.00'); // jsdom: no matchMedia, treated as reduced motion: nothing animates
  });

  it('the number rolls with fixed decimals and ends exactly on the new amount', async () => {
    const frames: FrameRequestCallback[] = [];
    let now = 0;
    const win = { requestAnimationFrame: (f: FrameRequestCallback) => (frames.push(f), 1), matchMedia: () => ({ matches: false }), performance: { now: () => now } } as unknown as Window;
    document.body.innerHTML = '<span id="n">100.00</span>';
    const num = document.getElementById('n')!;
    rollAmount(num, 10_000_000_000n, 45_012_500_000n, win);
    expect(num.textContent).toBe('100.000');
    const seen: string[] = [];
    while (frames.length) {
      now += 100;
      frames.shift()!(now);
      seen.push(num.textContent!);
    }
    expect(seen.at(-1)).toBe('450.125');
    expect(seen.every((s) => /^\d{1,3}(,\d{3})*\.\d{3}$/.test(s))).toBe(true);
  });
});

describe('app icon, vibration, waiting payments, shortcuts, resume', () => {
  it('the lock screen shows the app icon; vibration on unlock, and none after it is turned off', { timeout: 60_000 }, async () => {
    const store = await withServer();
    const b1 = await restored(new FakeChain(testnet), store);
    b1.wallet.lock();
    await until(() => screen() === 'unlock', 'unlock');
    expect(main().querySelector('.hero-mark img')!.getAttribute('src')).toBe('icons/icon-192.png');
    expect(document.querySelector('.bar .mark')!.getAttribute('src')).toBe('icons/icon-192.png');
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 30_000);
    expect(b1.buzz.length).toBe(1);
    // More, Display: the setting is there because the device can vibrate.
    b1.app.go('settings', { section: 'display' });
    const box = document.getElementById('haptics-set') as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    click('Save');
    await vi.waitFor(async () => expect(await store.get(HAPTICS_KEY)).toBe('0'));
    b1.app.haptic('ok');
    expect(b1.buzz.length).toBe(1);
    // A device without vibration: no setting.
    const b2 = await boot(new FakeChain(testnet), store, { vibrate: undefined });
    expect(b2.app.haptics).toBe(false);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 30_000);
    b2.app.go('settings', { section: 'display' });
    expect(document.getElementById('haptics-set')).toBeNull();
  });

  it('counts payments on their way for the icon badge and the title; nothing while locked or hidden', { timeout: 60_000 }, async () => {
    expect(waitingPayments({ history: [], outbox: [] })).toBe(0);
    const chain = new FakeChain(testnet);
    const { wallet, app, badges } = await restored(chain);
    chain.fund(wallet.receiveAddress().address, 250_000_000n, { confirmed: false });
    await wallet.refresh();
    expect(badges.at(-1)).toBe(1);
    expect(document.title).toBe('(1) DogeJS Wallet');
    await app.setHideBalance(true);
    expect(badges.at(-1)).toBe(0);
    expect(document.title).toBe('DogeJS Wallet');
    await app.setHideBalance(false);
    expect(badges.at(-1)).toBe(1);
    chain.mine();
    await wallet.refresh();
    expect(badges.at(-1)).toBe(0);
    chain.fund(wallet.receiveAddress().address, 250_000_000n, { confirmed: false });
    await wallet.refresh();
    expect(badges.at(-1)).toBe(1);
    wallet.lock();
    expect(badges.at(-1)).toBe(0);
    expect(document.title).toBe('DogeJS Wallet');
  });

  it('home-screen shortcuts open Receive, Send or the scanner after unlock; the manifest lists them', { timeout: 60_000 }, async () => {
    expect(manifest.shortcuts.map((s) => s.url)).toEqual(['./?go=receive', './?go=send', './?go=scan']);
    const store = await withServer();
    const b = await restored(new FakeChain(testnet), store);
    b.wallet.lock();
    await until(() => screen() === 'unlock', 'unlock');
    b.app.pendingGo = 'receive';
    keypad(PIN);
    await until(() => screen() === 'receive', 'receive', 30_000);
    b.wallet.lock();
    await until(() => screen() === 'unlock', 'unlock');
    let opened = 0;
    class Detector {
      async detect() {
        return [];
      }
    }
    (b.env as { barcodeDetector?: unknown }).barcodeDetector = Detector;
    (b.env as { getCamera?: unknown }).getCamera = () => {
      opened++;
      return new Promise(() => undefined);
    };
    b.app.pendingGo = 'scan';
    keypad(PIN);
    await until(() => screen() === 'send', 'send', 30_000);
    await until(() => opened === 1, 'camera asked for');
    expect(b.app.pendingGo).toBeUndefined();
  });

  it('after an automatic lock, unlocking returns to the open tab; after the lock button, to Home', { timeout: 60_000 }, async () => {
    const store = await withServer();
    const b = await restored(new FakeChain(testnet), store);
    b.app.go('receive');
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await until(() => screen() === 'unlock', 'locked when hidden');
    keypad(PIN);
    await until(() => screen() === 'receive', 'back on Receive', 30_000);
    (document.getElementById('lock-btn') as HTMLButtonElement).click();
    await until(() => screen() === 'unlock', 'locked by the button');
    keypad(PIN);
    await until(() => screen() === 'home', 'Home', 30_000);
  });
});
