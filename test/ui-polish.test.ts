// @vitest-environment jsdom
/**
 * 0.9.1 polish round: the fixes made after walking every screen. One primary action on Home, the
 * bottom navigation on More's sub-screens, plain words for a payment in progress, one wording for a
 * wrong PIN, "password" (not "passphrase") on screen, no stale step bar on the watch-only setup,
 * Receive without a server, no list rows ending in "...".
 */
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { Wallet } from '../src/lib/wallet.js';
import { wrongPinText } from '../src/ui/views/main.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, testnetStore } from './helpers.js';

const PIN = '382915';
const PASS = 'violet tractor puzzle ember lagoon';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';

function buttonByText(t: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof t === 'string' ? x.textContent?.trim() === t : t.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(t)} on ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
const click = (t: string | RegExp) => buttonByText(t).click();
/** A row of the More list, by its label. */
const row = (name: string) => {
  const t = [...document.querySelectorAll('.list-t')].find((x) => x.textContent === name);
  if (!t) throw new Error(`no row ${name} on ${screen()}`);
  (t.closest('button') as HTMLButtonElement).click();
};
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
const label = (name: string) => [...document.querySelectorAll('label')].find((l) => l.textContent === name);

async function boot(chain: FakeChain): Promise<{ app: App; wallet: Wallet }> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = testnetStore();
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: () => chain,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
  });
  await wallet.init();
  const env: AppEnv = {
    version: 'test',
    buildHash: 'test',
    storageKind: 'memory',
    persisted: async () => false,
    canConnect: () => true,
    narrowConnect: () => undefined,
    uiStore: store, reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
  };
  const app = new App(document, wallet, env);
  await app.start();
  return { app, wallet };
}

async function restore(method: 'pin' | 'password'): Promise<void> {
  click('Restore from recovery phrase');
  if (screen() === 'start') await practise('restore');
  (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
  click('Continue');
  if (method === 'pin') {
    keypad(PIN);
    keypad(PIN);
  } else {
    click('Use a password instead (stronger)');
    expect(screen()).toBe('passphrase');
    expect(main().querySelector('h1')!.textContent).toBe('Choose a password');
    expect(text()).not.toMatch(/passphrase/i);
    for (const name of ['Password', 'Type it again']) (document.getElementById(label(name)!.htmlFor) as HTMLInputElement).value = PASS;
    click('Restore wallet');
  }
  await until(() => screen() === 'home', 'home', 20_000);
}

describe('0.9.1 polish', () => {
  it('Home has one primary action; Receive and the backup card button are secondary', async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await boot(chain);
    // Without a server neither tile is primary (the server card holds the main action).
    click('Create a new wallet');
    await practise('pin');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    expect(document.querySelector('.tile.send')!.classList.contains('primary')).toBe(false);
    expect(buttonByText('Back up now').classList.contains('primary')).toBe(false);
    // The no-server home has no second, empty "Activity" box under the server card.
    expect(text()).not.toMatch(/Activity appears once a server is connected/);
    // Receive without a server: says where the address comes from, not "Offline".
    click('Receive');
    expect(text()).toMatch(/Made on this device\. Connect a server to see payments arrive\./);
    expect(text()).not.toMatch(/Offline/);
    // With a server: Send is the one primary tile.
    await wallet.saveSettings({ ...wallet.settings, endpoints: { ...wallet.settings.endpoints, testnet: ['https://a.example'] } });
    click('Home');
    expect(document.querySelector('.tile.send')!.classList.contains('primary')).toBe(true);
    expect(document.querySelector('.tile.receive')!.classList.contains('primary')).toBe(false);
    expect(main().querySelectorAll('.btn.primary, .tile.primary').length).toBe(1);
  });

  it('the bottom navigation stays on More\'s sub-screens (servers, mainnet switch, remove) and More is highlighted', async () => {
    const chain = new FakeChain(testnet);
    await boot(chain);
    await restore('pin');
    const bar = document.getElementById('tabbar')!;
    for (const [r, then, scr] of [['Servers', 'Add a server', 'endpoint'], ['Network', 'Switch to mainnet', 'mainnet'], ['Remove this wallet', null, 'wipe']] as const) {
      document.getElementById('tab-more')!.click();
      row(r);
      if (then) click(then);
      expect(screen()).toBe(scr);
      expect(bar.hidden).toBe(false);
      expect(document.getElementById('tab-more')!.getAttribute('aria-current')).toBe('page');
    }
    // List rows open screens: no trailing "..." on any of them.
    click('More');
    for (const r of document.querySelectorAll('.list-t')) expect(r.textContent).not.toMatch(/\.\.\.$/);
  });

  it('a payment in progress is described in words on its detail screen, not by its internal state', async () => {
    const chain = new FakeChain(testnet);
    const { app, wallet } = await boot(chain);
    await restore('pin');
    const st = wallet as unknown as { snapshot: { outbox: unknown[] } };
    const entry = { txid: 'ab'.repeat(32), hex: '00', recipient: 'nUCAGGgZEPN1QyknmQe1oAku817bQAFKFt', amount: '100000000', fee: '226000', state: 'unknown', createdAt: Date.now() };
    Object.defineProperty(wallet, 'snapshot', { value: { ...wallet.snapshot, outbox: [entry] }, configurable: true });
    app.go('tx', { txid: entry.txid });
    expect(st.snapshot.outbox.length).toBe(1);
    expect(text()).toMatch(/StatusNot sure it reached the network/);
    expect(text()).not.toMatch(/Statusunknown/);
  });

  it('one wording for a wrong PIN everywhere', () => {
    expect(wrongPinText({ failures: 1, freeLeft: 4, waitMs: 0 })).toBe('Wrong PIN. 4 tries left.');
    expect(wrongPinText({ failures: 3, freeLeft: 2, waitMs: 0 })).toBe('Wrong PIN. 2 tries left before a 1 minute wait.');
    expect(wrongPinText({ failures: 4, freeLeft: 1, waitMs: 0 })).toBe('Wrong PIN. 1 try left before a 1 minute wait.');
    expect(wrongPinText({ failures: 5, freeLeft: 0, waitMs: 60_000 })).toBe('Too many wrong PINs. Try again in 1:00.');
  });

  it('a password wallet says "password" on unlock and in settings; the stored method stays "passphrase"', async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await boot(chain);
    await restore('password');
    expect(wallet.lockMethod).toBe('passphrase');
    click('More');
    row('PIN and password');
    expect(text()).toMatch(/opens with a password/);
    expect(text()).not.toMatch(/passphrase/i);
    wallet.lock();
    expect(screen()).toBe('unlock');
    expect(label('Password')).toBeDefined();
    expect(text()).toMatch(/Forgot your password\?/);
    expect(text()).not.toMatch(/passphrase/i);
    // A manual lock shows the normal prompt, not a bare "Locked."
    expect(text()).toMatch(/Enter your password\./);
  });

  it('text typed into Send and Pay many survives the redraw when the balance arrives', async () => {
    const chain = new FakeChain(testnet);
    const { app, wallet } = await boot(chain);
    await restore('pin');
    await wallet.saveSettings({ ...wallet.settings, endpoints: { ...wallet.settings.endpoints, testnet: ['https://a.example'] } });
    chain.fund(wallet.account.derive(0, 0).address, 500_000_000n, { confirmed: true, height: 1 });
    const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    // Send: the redraw happens when the refresh started by the screen finishes.
    app.go('send');
    const typed = 'nUCAGGgZEPN1Qykn';
    typeInto(document.getElementById(label('Recipient address')!.htmlFor) as HTMLInputElement, typed);
    await wallet.refresh();
    await until(() => wallet.snapshot.status === 'ready', 'ready');
    expect((document.getElementById(label('Recipient address')!.htmlFor) as HTMLInputElement).value).toBe(typed);
    // Pay many: the paste box keeps its text.
    app.go('paymany');
    typeInto(document.getElementById('pm-paste') as HTMLTextAreaElement, 'some pasted rows');
    const before = document.getElementById('pm-paste');
    await wallet.refresh();
    await until(() => wallet.snapshot.status === 'ready', 'ready');
    await wallet.refresh();
    expect((document.getElementById('pm-paste') as HTMLTextAreaElement).value).toBe('some pasted rows');
    void before;
  });

  it('the watch-only setup has no stale step bar (there is no server step any more)', async () => {
    await boot(new FakeChain(testnet));
    click('Set up watch-only from a file');
    expect(screen()).toBe('watch');
    expect(main().querySelector('.stepper')).toBeNull();
  });
});
