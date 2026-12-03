// @vitest-environment jsdom
/**
 * 0.5.0 screens in jsdom: community servers (online / not answering / wrong network), the
 * "No server connected" home, "Use this server", and the PIN unlock with the stored attempt limiter
 * (countdown, survives a reload, green check). 0.7.0: there is no server step after creating or
 * restoring any more; the community-server card is on the home screen ("Connect a server") with
 * "Use your own server" for the manual field.
 */
import { BackendError, type ChainBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { LIMITER_KEY } from '../src/lib/limiter.js';
import { FakeChain } from './fake-chain.js';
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

async function restoreWithPin(): Promise<void> {
  click('Restore from recovery phrase');
  if (screen() === 'start') await practise('restore');
  const ta = document.querySelector('textarea.phrase-input') as HTMLTextAreaElement;
  ta.value = PHRASE;
  click('Continue');
  expect(screen()).toBe('pin');
  keypad(PIN);
  keypad(PIN);
  await until(() => screen() === 'home', 'home');
}

describe('Connect your server: community servers', () => {
  beforeEach(() => vi.useRealTimers());

  it('none answering (timeout): a calm message on the home screen, the wallet works with no server', async () => {
    const chain = new FakeChain(testnet);
    const hang: ChainBackend = Object.assign(Object.create(chain), { getNetwork: () => new Promise(() => undefined) });
    const probes: string[] = [];
    const b = await boot({ backend: (url) => (probes.push(url), url === 'https://community.example' ? hang : chain) });
    b.app.autoFree = false; // 0.17.0: the card's own states (the practice fallback is tested in ui-public)
    // Short probe time for the test: wrap probeServer.
    const real = b.wallet.probeServer.bind(b.wallet);
    b.wallet.probeServer = (url: string) => real(url, 60);
    await restoreWithPin();
    await until(() => /Practice coins need a community server, and none is answering right now\. Tap Check to try again, or Use your own server to add one\./.test(main().textContent ?? ''), 'none answering', 15_000);
    expect(main().textContent).toMatch(/Not answering right now/);
    expect(document.querySelector('.cs-use')).toBeNull();
    expect(main().textContent).not.toMatch(/Enter at least one/);
    expect(probes.every((u) => u === 'https://community.example')).toBe(true);
    expect(screen()).toBe('home');
    expect(main().textContent).toMatch(/Connect a server to see your balance/);
    expect(document.querySelector('.no-server h2')!.textContent).toBe('Connect a server');
    expect(main().textContent).toMatch(/You can already receive/);
    expect(main().textContent).not.toMatch(/Could not|error|failed/i);
    expect(document.getElementById('health')!.textContent).toMatch(/No server/);
    expect(document.getElementById('health')!.hidden).toBe(false);
    expect(chain.calls.getAddressTransactions).toBeUndefined(); // no refresh attempted
    expect(b.wallet.settings.endpoints.testnet).toEqual([]);
    // Receive works without a server.
    click('Receive');
    expect(screen()).toBe('receive');
    expect(document.getElementById('recv-address')!.textContent).toBe(b.wallet.account.derive(0, 0).address);
    // Send explains that a server is needed.
    click('Send');
    expect(main().textContent).toMatch(/Connect a server first/);
    // A later unlock opens the wallet (not the server step), still in the no-server state.
    b.wallet.lock();
    expect(screen()).toBe('unlock');
    keypad(PIN);
    await until(() => screen() === 'home', 'home after unlock');
    expect(main().textContent).toMatch(/Connect a server to see your balance/);
    // The probe result is reused for a few minutes: no second probe on this visit.
    const before = probes.length;
    click('Home');
    expect(probes.length).toBe(before);
    click('Use your own server');
    expect(screen()).toBe('endpoint');
    click('Home');
    expect(screen()).toBe('home');
  });

  it('online: "Use this server" runs the network check, saves it and opens the wallet; nothing is chosen before', async () => {
    const chain = new FakeChain(testnet);
    const b = await boot({ backend: () => chain });
    await restoreWithPin();
    await until(() => document.querySelector('.cs-use') !== null, 'online');
    expect(main().textContent).toMatch(/Online/);
    expect(main().textContent).toMatch(/Latest block 1000\. Checked: it serves testnet\./);
    expect(main().textContent).toMatch(/Run by volunteers at QED\. A server can see your addresses; it cannot move your coins\./);
    expect(b.wallet.settings.endpoints.testnet).toEqual([]);
    expect(chain.calls.getAddressTransactions).toBeUndefined();
    const networkChecks = chain.calls.getNetwork ?? 0;
    click('Use this server');
    await until(() => b.wallet.settings.endpoints.testnet.length === 1, 'server saved');
    expect(screen()).toBe('home');
    expect(chain.calls.getNetwork).toBeGreaterThan(networkChecks); // checked again before saving
    expect(b.wallet.settings.endpoints.testnet).toEqual(['https://community.example']);
    await until(() => /0\.00 DOGE/.test(main().textContent ?? ''), 'balance');
  });

  it('wrong network: shown as not usable, no "Use this server"; the manual field works as before', async () => {
    const wrong = new FakeChain(testnet);
    wrong.reportNetwork = 'mainnet';
    const own = new FakeChain(testnet);
    const b = await boot({ backend: (url) => (url === 'https://community.example' ? wrong : own) });
    b.app.autoFree = false; // 0.17.0: the card's own states (the practice fallback is tested in ui-public)
    await restoreWithPin();
    await until(() => /Not usable: serves mainnet/.test(main().textContent ?? ''), 'wrong network');
    expect(document.querySelector('.cs-use')).toBeNull();
    expect(main().textContent).toMatch(/Practice coins need a community server/); // 0.16.0: the calm practice line
    click('Use your own server');
    expect(screen()).toBe('endpoint');
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    area.value = 'https://own.example';
    area.dispatchEvent(new Event('input'));
    click('Check and save');
    await until(() => screen() === 'home', 'home');
    expect(b.wallet.settings.endpoints.testnet).toEqual(['https://own.example']);
  });

  it('an unreachable server is "Not answering right now", never an error box', async () => {
    const chain = new FakeChain(testnet);
    chain.failures.getNetwork = [new BackendError('NETWORK', 'refused')];
    const b = await boot({ backend: () => chain });
    b.app.autoFree = false; // 0.17.0: the card's own states (the practice fallback is tested in ui-public)
    await restoreWithPin();
    await until(() => /Not answering right now/.test(main().textContent ?? ''), 'not answering');
    expect(document.querySelector('[role="alert"].state-card')).toBeNull();
  });
});

describe('PIN unlock with the stored limiter', () => {
  it('wrong PINs shake and say so, the wait counts down and survives a reload, the right PIN shows a green check', async () => {
    let t = 1_900_000_000_000;
    const now = () => t;
    const chain = new FakeChain(testnet);
    const store = testnetStore();
    let b = await boot({ store, backend: () => chain, now });
    await restoreWithPin();
    b.wallet.lock();
    expect(screen()).toBe('unlock');
    expect(main().textContent).toMatch(/Enter your PIN\./);
    for (let i = 1; i <= 4; i++) {
      keypad('000001');
      await until(() => /Wrong PIN/.test(main().textContent ?? '') && !document.querySelector('.pinpad.off'), `miss ${i}`);
    }
    expect(main().textContent).toMatch(/Wrong PIN\. 1 try left before a 1 minute wait\./);
    expect(document.querySelector('.pin-dots.shake')).not.toBeNull();
    keypad('000001');
    await until(() => /Too many wrong PINs\. Try again in 1:00\./.test(main().textContent ?? ''), 'wait');
    expect((document.querySelector('.pin-key') as HTMLButtonElement).disabled).toBe(true);
    // Reload: a new app over the same storage still shows the wait.
    t += 20_000;
    b = await boot({ store, backend: () => chain, now });
    expect(screen()).toBe('unlock');
    await until(() => /Try again in 0:40/.test(main().textContent ?? ''), 'wait after reload');
    expect(JSON.parse((await store.get(LIMITER_KEY))!).failures).toBe(5);
    expect(await store.get('vault')).toBeDefined(); // nothing erased
    t += 40_000;
    // The page timer runs on the real clock; the wallet's clock is what decides. Trigger a check.
    b.app.go('unlock');
    await until(() => !document.querySelector('.pinpad.off'), 'keys back');
    keypad(PIN);
    await until(() => document.querySelector('.pin-ok:not([hidden])') !== null, 'green check');
    await until(() => screen() === 'home', 'home');
    expect(await store.get(LIMITER_KEY)).toBeUndefined();
  });
});
