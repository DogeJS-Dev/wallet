// @vitest-environment jsdom
/**
 * 0.6.0: the sign-in request in jsdom, through the real App and the real bridge with a FAKE opener
 * window: "ready" handshake, messages from other windows ignored, the unlock banner, the approval
 * sheet (site large, address, statement, full text, the short arming delay), approve -> answer to
 * the opener's origin only -> green check -> window closes; cancel; a phishing request (domain
 * mismatch) refused before unlock; wrong network refused without telling the site; no wallet ->
 * "Create a wallet" -> restore -> back to the request; busy; pagehide; works with no server.
 */
import { verifyMessage } from '@dogejs/core';
import type { ChainBackend } from '@dogejs/backends';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { challengeText, MSG_READY, MSG_REQUEST, MSG_RESULT, parseChallengeText } from '../src/lib/signin-request.js';
import { startSigninBridge, type BridgeWindow } from '../src/ui/signin-bridge.js';
import { APPROVE_DELAY_MS } from '../src/ui/views/signin.js';
import { PHRASE, testnetStore } from './helpers.js';

const PIN = '382915';
const ORIGIN = 'https://shop.example';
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
function keypad(digits: string): void {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
}
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)}`);
  }, { timeout, interval: 10 });
}

/** A fake window.opener (the site) and the popup's own window events. */
function fakeWindows() {
  const posted: [Record<string, unknown>, string][] = [];
  const opener = { postMessage: (m: unknown, o: string) => void posted.push([m as Record<string, unknown>, o]) };
  const ls: Record<string, ((e: MessageEvent) => void)[]> = { message: [], pagehide: [] };
  const win: BridgeWindow = {
    opener,
    addEventListener: (t, f) => void ls[t]!.push(f),
    removeEventListener: (t, f) => void (ls[t] = ls[t]!.filter((x) => x !== f)),
  };
  const send = (data: unknown, origin = ORIGIN, source: unknown = opener) => {
    for (const f of ls.message!) f({ data, origin, source } as unknown as MessageEvent);
  };
  const hide = () => {
    for (const f of ls.pagehide!) f({} as MessageEvent);
  };
  return { win, opener, posted, send, hide };
}

function challenge(over: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Date.now();
  return {
    domain: 'shop.example',
    uri: 'https://shop.example/account',
    statement: 'Sign in to Shop.',
    network: 'testnet',
    nonce: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
    issuedAt: new Date(now - 1000).toISOString(),
    expirationTime: new Date(now + 600_000).toISOString(),
    ...over,
  };
}
const req = (id = 'r1', ch: Record<string, unknown> = {}) => ({ type: MSG_REQUEST, v: 1, id, challenge: challenge(ch) });

interface Boot { app: App; wallet: Wallet; closes: number; w: ReturnType<typeof fakeWindows> }

async function boot(opts: { store?: MemoryStore; network?: 'mainnet' | 'testnet' } = {}): Promise<Boot> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = opts.store ?? testnetStore();
  const noServer = (): ChainBackend => { throw new Error('no server in this test'); };
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: noServer,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
  });
  await wallet.init();
  const b: Boot = { app: undefined as unknown as App, wallet, closes: 0, w: fakeWindows() };
  const env: AppEnv = {
    version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false,
    canConnect: () => true, narrowConnect: () => undefined, uiStore: store, reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
    closeWindow: () => void b.closes++,
  };
  b.app = new App(document, wallet, env);
  await b.app.start();
  startSigninBridge(b.w.win, { network: () => wallet.settings.network, onSession: (s) => b.app.onSigninRequest(s) });
  return b;
}

/** A store holding a PIN vault restored from the test phrase, with no server set. */
async function pinStore(): Promise<MemoryStore> {
  const store = testnetStore();
  const w = new Wallet({ store, vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 }, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0 });
  await w.init();
  await w.createFromPhrase(PHRASE, PIN, 'pin');
  w.lock();
  return store;
}

const results = (b: Boot) => b.w.posted.filter(([m]) => m['type'] === MSG_RESULT);

afterEach(() => vi.useRealTimers());

describe('sign-in request (popup)', () => {
  it('says ready to the opener, unlocks, shows the request, signs, answers the opener origin only, green check, closes', async () => {
    const b = await boot({ store: await pinStore() });
    expect(b.w.posted).toEqual([[{ type: MSG_READY, v: 1 }, '*']]);
    expect(screen()).toBe('unlock');
    // Messages from any other window are ignored.
    b.w.send(req('x1'), ORIGIN, {});
    expect(document.querySelector('.signin-banner')).toBeNull();
    b.w.send(req());
    expect(screen()).toBe('unlock');
    expect(document.querySelector('.signin-banner')?.textContent).toBe('shop.example wants you to sign in. Unlock to continue.');
    keypad(PIN);
    await until(() => screen() === 'signin', 'request sheet');
    expect(document.querySelector('h1')?.textContent).toBe('shop.example');
    expect(text()).toContain('wants you to sign in');
    expect(document.querySelector('.signin-origin')?.textContent).toBe(ORIGIN);
    const address = b.wallet.account.derive(0, 0).address;
    expect(document.querySelector('.signin-sheet .mono')?.getAttribute('title')).toBe(address);
    expect(document.querySelector('.signin-statement')?.textContent).toBe('Sign in to Shop.');
    const full = document.querySelector('.signin-full pre')?.textContent ?? '';
    expect(parseChallengeText(full)).toMatchObject({ domain: 'shop.example', address, network: 'testnet' });
    expect(text()).toContain('It moves no coins and shares no keys.');
    expect(results(b)).toEqual([]); // nothing is said to the site before approval
    // Armed only after a short delay.
    expect(buttonByText('Sign in').disabled).toBe(true);
    await until(() => !buttonByText('Sign in').disabled, 'armed', APPROVE_DELAY_MS + 2000);
    click('Sign in');
    const res = results(b);
    expect(res).toHaveLength(1);
    const [answer, target] = res[0]!;
    expect(target).toBe(ORIGIN);
    expect(answer).toMatchObject({ type: MSG_RESULT, v: 1, id: 'r1', ok: true, address });
    expect(Object.keys(answer).sort()).toEqual(['address', 'id', 'ok', 'signature', 'type', 'v']);
    expect(verifyMessage(full, address, answer['signature'] as string)).toBe(true);
    expect(document.querySelector('.signin-done .done-mark')).not.toBeNull();
    expect(text()).toContain('You signed in to shop.example');
    await until(() => b.closes === 1, 'window closes', 3000);
    // A second request in the same window is answered "busy".
    b.w.send(req('r2'));
    expect(results(b).at(-1)?.[0]).toMatchObject({ id: 'r2', ok: false, error: 'busy' });
  });

  it('Cancel answers "rejected" and signs nothing', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send(req());
    keypad(PIN);
    await until(() => screen() === 'signin', 'sheet');
    await until(() => !buttonByText('Cancel').disabled, 'armed', APPROVE_DELAY_MS + 2000);
    click('Cancel');
    expect(results(b).map(([m]) => m)).toEqual([{ type: MSG_RESULT, v: 1, id: 'r1', ok: false, error: 'rejected' }]);
    expect(text()).toContain('Nothing was signed');
  });

  it('closing the window answers "rejected"', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send(req());
    b.w.hide();
    expect(results(b).map(([m]) => m['error'])).toEqual(['rejected']);
  });

  it('a phishing request (domain of another site) is refused at once, before unlock, and the site is told', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send(req('p1', { domain: 'bank.example', uri: 'https://bank.example/' }), 'https://bank-login.example');
    expect(screen()).toBe('signin');
    expect(document.querySelector('h1')?.textContent).toBe('bank-login.example');
    expect(text()).toMatch(/Refused\..*different site.*phishing/);
    expect(text()).toContain('Nothing was signed and nothing was shared.');
    expect(document.querySelector('.pin-key')).toBeNull();
    expect(results(b).map(([m, o]) => [m, o])).toEqual([[{ type: MSG_RESULT, v: 1, id: 'p1', ok: false, error: 'refused', reason: 'domain_mismatch' }, 'https://bank-login.example']]);
    expect(b.wallet.unlocked).toBe(false);
    click('Close');
    expect(b.closes).toBe(1);
  });

  it('a request for another network is refused without telling the site the wallet network', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send(req('n1', { network: 'mainnet' }));
    expect(text()).toMatch(/different network/);
    expect(results(b)).toEqual([]);
    click('Close');
    expect(results(b).map(([m]) => m)).toEqual([{ type: MSG_RESULT, v: 1, id: 'n1', ok: false, error: 'rejected' }]);
  });

  it('non-challenge text is refused as malformed', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send({ type: MSG_REQUEST, v: 1, id: 'm1', message: 'Transfer all coins' });
    expect(text()).toMatch(/not a valid sign-in request/);
    expect(results(b)[0]?.[0]).toMatchObject({ ok: false, error: 'refused', reason: 'malformed' });
  });

  it('no wallet yet: "Create a wallet", restore, choose a PIN, and the request comes back', async () => {
    const b = await boot();
    expect(screen()).toBe('welcome');
    b.w.send(req());
    expect(screen()).toBe('signin');
    expect(text()).toContain('You need a DogeJS Wallet on this device first.');
    click('Create a wallet');
    expect(screen()).toBe('welcome');
    expect(document.querySelector('.signin-banner')?.textContent).toContain('shop.example wants you to sign in. Create or restore a wallet to continue.');
    click('Restore from recovery phrase');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'signin', 'back to the request after creating the wallet');
    expect(document.querySelector('h1')?.textContent).toBe('shop.example');
    expect(b.wallet.settings.endpoints.testnet).toEqual([]); // no server needed
    await until(() => !buttonByText('Sign in').disabled, 'armed', APPROVE_DELAY_MS + 2000);
    click('Sign in');
    const [answer] = results(b)[0]!;
    expect(answer['ok']).toBe(true);
    const address = b.wallet.account.derive(0, 0).address;
    expect(verifyMessage(lastSigned(b, address), address, answer['signature'] as string)).toBe(true);
  });

  it('a request that expires while the sheet is open is refused when pressed', async () => {
    const b = await boot({ store: await pinStore() });
    b.w.send(req('e1', { expirationTime: new Date(Date.now() + 1500).toISOString() }));
    keypad(PIN);
    await until(() => screen() === 'signin', 'sheet');
    await new Promise((r) => setTimeout(r, 1600));
    click('Sign in');
    expect(results(b)[0]?.[0]).toMatchObject({ id: 'e1', ok: false, error: 'refused', reason: 'expired' });
    expect(text()).toMatch(/expired/);
  });

  it('does nothing without an opener (a normal visit)', async () => {
    const posted: unknown[] = [];
    const r = startSigninBridge({ opener: null, addEventListener: () => posted.push(1), removeEventListener: () => undefined }, { network: () => 'testnet', onSession: () => posted.push(2) });
    expect(r).toBeUndefined();
    expect(posted).toEqual([]);
  });
});

/** The text the wallet signed for `address` (rebuilt from the request it received). */
function lastSigned(b: Boot, address: string): string {
  const s = b.app.signin!;
  return challengeText(s.request!.fields, address);
}
