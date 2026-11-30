// @vitest-environment jsdom
/**
 * 0.7.0: the payment request in jsdom, through the real App, the real bridge and the real send flow,
 * with a FAKE opener window and a fake chain: unlock banner, approval sheet (site large, "requests a
 * payment", amount, full grouped address, fee, total, balance after, Pay armed after a delay), Pay ->
 * exactly one broadcast of a transaction paying exactly that amount to that address -> {txid} to the
 * opener origin only -> green check -> closes; Cancel; closing the window; wrong network (refused,
 * the site is told only "rejected"); insufficient funds; no server; servers disagree (send path
 * guard); mainnet needs the PIN again; one request per window; unknown types ignored; refusals
 * before unlock; never auto-approved.
 */
import { decodeTransaction, mainnet, parseDoge, testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, withEndpoints } from '../src/lib/settings.js';
import { MSG_READY } from '../src/lib/signin-request.js';
import { MSG_PAY_REQUEST, MSG_PAY_RESULT } from '../src/lib/pay-request.js';
import { startSigninBridge, type BridgeWindow } from '../src/ui/signin-bridge.js';
import { APPROVE_DELAY_MS } from '../src/ui/views/signin.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, externalAddress, mainnetAddress } from './helpers.js';

const PIN = '382915';
const ORIGIN = 'https://shop.example';
const TO = externalAddress(4);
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
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 400)}`);
  }, { timeout, interval: 10 });
}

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

const payReq = (id = 'q1', payment: Record<string, unknown> = {}) => ({ type: MSG_PAY_REQUEST, v: 1, id, payment: { address: TO, amount: String(parseDoge('25')), network: 'testnet', label: 'Order 42', ...payment } });

interface Boot { app: App; wallet: Wallet; chain: FakeChain; b2: FakeChain; second: string; closes: number; w: ReturnType<typeof fakeWindows>; locks: { taken: number } }

async function boot(opts: { fund?: string; server?: boolean; mainnet?: boolean; lockFree?: boolean; pair?: boolean; opener?: { open: boolean }; focus?: { n: number }; sendLock?: AppEnv['sendLock'] } = {}): Promise<Boot> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const net = opts.mainnet ? mainnet : testnet;
  const chain = new FakeChain(net, 'a');
  const b2 = new FakeChain(net, 'b', chain); // honest mirror of a (two servers, both must agree)
  const store = new MemoryStore();
  const vault = { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 };
  // A PIN vault restored from the test phrase, locked, with (or without) a server.
  const setup = new Wallet({ store, vault, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0 });
  await setup.init();
  let s = defaultSettings();
  if (opts.mainnet) {
    const m = enableMainnet(s, MAINNET_CONFIRM_PHRASE);
    if (m.ok) s = m.settings;
  }
  if (opts.server !== false) s = opts.pair ? withEndpoints(s, s.network, ['https://a.example', 'https://b.example'], 2) : withEndpoints(s, s.network, ['https://fake.example'], 1);
  await setup.saveSettings(s);
  await setup.createFromPhrase(PHRASE, PIN, 'pin');
  if (opts.fund) chain.fund(setup.account.derive(0, 0).address, parseDoge(opts.fund));
  const second = setup.account.derive(0, 1).address;
  setup.lock();
  const wallet = new Wallet({ store, vault, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: (url) => (url.includes('b.example') ? b2 : chain) });
  await wallet.init();
  const b = { app: undefined as unknown as App, wallet, chain, b2, second, closes: 0, w: fakeWindows(), locks: { taken: 0 } };
  const env: AppEnv = {
    version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false,
    canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
    closeWindow: () => void b.closes++,
    ...(opts.opener ? { openerOpen: () => opts.opener!.open } : {}),
    ...(opts.focus ? { focusOpener: () => void opts.focus!.n++ } : {}),
    ...(opts.sendLock ? { sendLock: opts.sendLock } : {}),
  };
  b.app = new App(document, wallet, env);
  await b.app.start();
  startSigninBridge(b.w.win, {
    network: () => wallet.settings.network,
    onSession: (x) => b.app.onSigninRequest(x),
    onPaySession: (x) => b.app.onPayRequest(x),
    acquirePayLock: async () => {
      if (opts.lockFree === false) return undefined;
      b.locks.taken++;
      return () => void b.locks.taken--;
    },
  });
  return b;
}

const bannerShown = () => until(() => document.querySelector('.signin-banner') !== null, 'banner');
const results = (b: Boot) => b.w.posted.filter(([m]) => m['type'] === MSG_PAY_RESULT);
const armed = (label = 'Pay') => until(() => !buttonByText(label).disabled, `${label} armed`, APPROVE_DELAY_MS + 3000);

afterEach(() => vi.useRealTimers());

describe('payment request (popup)', () => {
  it('ready -> unlock banner -> approval sheet -> Pay -> one exact broadcast -> {txid} to the opener origin only -> green check -> closes', async () => {
    const b = await boot({ fund: '100' });
    expect(b.w.posted).toEqual([[{ type: MSG_READY, v: 1 }, '*']]);
    b.w.send(payReq('x', {}), ORIGIN, {}); // another window: ignored
    expect(document.querySelector('.signin-banner')).toBeNull();
    b.w.send(payReq());
    await until(() => document.querySelector('.signin-banner') !== null, 'banner');
    expect(document.querySelector('.signin-banner')!.textContent).toBe('shop.example requests a payment. Unlock to continue.');
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    expect(screen()).toBe('payreq');
    expect(document.querySelector('h1')!.textContent).toBe('shop.example');
    expect(text()).toContain('requests a payment');
    expect(document.querySelector('.signin-origin')!.textContent).toBe(ORIGIN);
    expect(document.querySelector('.pay-amount')!.textContent).toBe('25.00 DOGE');
    expect(document.querySelector('.pay-label')!.textContent).toBe('Order 42');
    expect([...document.querySelectorAll('.pay-addr .g')].map((g) => g.textContent).join('')).toBe(TO);
    expect(document.querySelectorAll('.pay-addr .g').length).toBe(Math.ceil(TO.length / 4));
    expect(text()).toMatch(/Network fee/);
    expect(text()).toMatch(/Total25\.\d+ DOGE/);
    expect(text()).toMatch(/Balance after74\.\d+ DOGE/);
    expect(text()).toMatch(/Fee checked/);
    expect(results(b)).toEqual([]); // nothing told before approval
    // Never auto-approved: Pay is off until armed, and nothing is sent by waiting.
    expect(buttonByText('Pay').disabled).toBe(true);
    await armed();
    await new Promise((r) => setTimeout(r, 200));
    expect(b.chain.broadcasts).toHaveLength(0);
    click('Pay');
    await until(() => results(b).length === 1, 'answer');
    expect(b.chain.broadcasts).toHaveLength(1);
    const tx = decodeTransaction(b.chain.broadcasts[0]!);
    const pay = tx.outputs.filter((o) => o.value === parseDoge('25'));
    expect(pay).toHaveLength(1);
    const [answer, target] = results(b)[0]!;
    expect(target).toBe(ORIGIN);
    expect(answer).toMatchObject({ type: MSG_PAY_RESULT, v: 1, id: 'q1', ok: true });
    expect(Object.keys(answer).sort()).toEqual(['id', 'ok', 'txid', 'type', 'v']);
    expect(answer['txid']).toMatch(/^[0-9a-f]{64}$/);
    // The same outbox as a normal send.
    expect(b.wallet.snapshot.outbox.map((e) => e.txid)).toContain(answer['txid']);
    await until(() => /Payment sent/.test(text()), 'green check');
    expect(document.querySelector('.done-mark')).not.toBeNull();
    await until(() => b.closes === 1, 'closes', 4000);
    expect(b.locks.taken).toBe(0); // the cross-window lock is released
    // One request per window.
    b.w.send(payReq('q2'));
    expect(results(b).at(-1)![0]).toMatchObject({ id: 'q2', ok: false, error: 'busy' });
    expect(b.chain.broadcasts).toHaveLength(1);
  });

  it('Cancel answers "rejected" and pays nothing; closing the window does too', async () => {
    const b = await boot({ fund: '100' });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed('Cancel');
    click('Cancel');
    expect(results(b).map(([m]) => m)).toEqual([{ type: MSG_PAY_RESULT, v: 1, id: 'q1', ok: false, error: 'rejected' }]);
    expect(text()).toContain('Nothing was paid');
    expect(b.chain.broadcasts).toHaveLength(0);
    const c = await boot({ fund: '100' });
    c.w.send(payReq());
    c.w.hide();
    expect(results(c).map(([m]) => m['error'])).toEqual(['rejected']);
  });

  it('network mismatch: refused before unlock, said plainly, the site is told only "rejected" on close', async () => {
    const b = await boot({ fund: '100' });
    b.w.send(payReq('n1', { address: mainnetAddress(), network: 'mainnet' }));
    expect(screen()).toBe('payreq');
    expect(text()).toMatch(/Refused\..*different network/);
    expect(text()).toContain('Nothing was paid and nothing was shared.');
    expect(document.querySelector('.pin-key')).toBeNull();
    expect(b.wallet.unlocked).toBe(false);
    expect(results(b)).toEqual([]);
    click('Close');
    expect(results(b).map(([m]) => m)).toEqual([{ type: MSG_PAY_RESULT, v: 1, id: 'n1', ok: false, error: 'rejected' }]);
    expect(b.closes).toBe(1);
  });

  it('a bad request is refused at once with its reason; unknown message types are ignored', async () => {
    const b = await boot({ fund: '100' });
    b.w.send({ type: 'dogejs-pay:sign', v: 1, id: 'u1' });
    b.w.send({ type: 'dogejs-wallet:anything', v: 1, id: 'u2' });
    expect(results(b)).toEqual([]);
    expect(screen()).toBe('unlock');
    b.w.send(payReq('b1', { amount: '0' }));
    expect(results(b).map(([m, o]) => [m, o])).toEqual([[{ type: MSG_PAY_RESULT, v: 1, id: 'b1', ok: false, error: 'refused', reason: 'bad_amount' }, ORIGIN]]);
    expect(text()).toMatch(/Refused\./);
  });

  it('insufficient funds: said plainly with what you can spend, nothing sent, Close answers "rejected"', async () => {
    const b = await boot({ fund: '10' });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => /Not enough DOGE/.test(text()), 'insufficient');
    expect(text()).toMatch(/This payment needs 25\.00 DOGE plus the network fee\. You can spend 10\.00 DOGE\./);
    expect(b.chain.broadcasts).toHaveLength(0);
    click('Close');
    expect(results(b).map(([m]) => m['error'])).toEqual(['rejected']);
  });

  it('no server connected: says so, with "Connect a server"', async () => {
    const b = await boot({ server: false });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => /No server is connected/.test(text()), 'no server');
    expect(buttonByText('Connect a server')).toBeTruthy();
    click('Connect a server');
    expect(screen()).toBe('endpoint');
    click('Back');
    expect(screen()).toBe('payreq');
  });

  it('the send-path guards apply: servers that disagree block the payment', async () => {
    const b = await boot({ fund: '100', pair: true });
    // Server b hides a payment from the address history: the servers disagree.
    const extra = b.chain.fund(b.second, parseDoge('1'));
    b.b2.hidden.add(extra);
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-stop') !== null, 'stop');
    expect(text()).toMatch(/disagree/);
    expect(document.querySelector('.pay-sheet')).toBeNull();
    expect(b.chain.broadcasts).toHaveLength(0);
    // Agreement again: the payment can go ahead (Check again).
    b.b2.hidden.delete(extra);
    click('Check again');
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet once they agree');
  });

  it('mainnet: Pay asks for the PIN again on the sheet; a wrong PIN pays nothing', async () => {
    const b = await boot({ fund: '100', mainnet: true });
    const to = mainnetAddress(2);
    b.w.send(payReq('m1', { address: to, network: 'mainnet' }));
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed();
    click('Pay');
    expect(text()).toContain('Enter your PIN to pay');
    keypad('000001');
    await until(() => /Wrong PIN/.test(text()), 'wrong PIN');
    expect(b.chain.broadcasts).toHaveLength(0);
    expect(results(b)).toEqual([]);
    keypad(PIN);
    await until(() => results(b).length === 1, 'answer');
    expect(results(b)[0]![0]).toMatchObject({ ok: true });
    expect(b.chain.broadcasts).toHaveLength(1);
  });

  it('refuses while another wallet window has a payment request open (cross-window lock)', async () => {
    const b = await boot({ fund: '100', lockFree: false });
    b.w.send(payReq());
    await until(() => results(b).length === 1, 'busy');
    expect(results(b)[0]![0]).toMatchObject({ id: 'q1', ok: false, error: 'busy' });
    expect(text()).toMatch(/Another payment request is open in another wallet window/);
  });

  it('a sign-in and a payment cannot share one window', async () => {
    const b = await boot({ fund: '100' });
    b.w.send(payReq());
    b.w.send({ type: 'dogejs-signin:request', v: 1, id: 's1', challenge: {} });
    expect(b.w.posted.filter(([m]) => m['id'] === 's1').map(([m]) => m['error'])).toEqual(['busy']);
  });
});

describe('0.12.0: the pay sheet when the site goes away, back to the site, one sender at a time', () => {
  it('the site page closed before Pay: nothing is signed or sent, the person is told', async () => {
    const opener = { open: true };
    const b = await boot({ fund: '100', opener });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed();
    opener.open = false;
    click('Pay');
    await until(() => /The site was closed/.test(text()), 'site closed');
    expect(text()).toMatch(/nothing was paid/);
    expect(b.chain.broadcasts).toHaveLength(0);
    expect(results(b).at(-1)![0]).toMatchObject({ ok: false, error: 'rejected' });
    expect(b.closes).toBe(0); // the window stays so the message can be read
  });

  it('paid while the site is open: the site window is brought forward and this one closes', async () => {
    const opener = { open: true };
    const focus = { n: 0 };
    const b = await boot({ fund: '100', opener, focus });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed();
    click('Pay');
    await until(() => /Taking you back to the site/.test(text()), 'sent');
    expect(b.chain.broadcasts).toHaveLength(1);
    await until(() => b.closes === 1, 'closed', 5000);
    expect(focus.n).toBeGreaterThanOrEqual(1);
  });

  it('the site page closed during sending: the window stays open and shows the transaction id', async () => {
    const opener = { open: true };
    const b = await boot({ fund: '100', opener });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed();
    const orig = b.chain.broadcastTransaction.bind(b.chain);
    b.chain.broadcastTransaction = async (hex: string) => {
      opener.open = false;
      return orig(hex);
    };
    click('Pay');
    await until(() => /Payment sent/.test(text()), 'sent');
    expect(text()).toMatch(/The site's page was closed, so it was not told\. Keep this transaction id: [0-9a-f]{64}/);
    await new Promise((r) => setTimeout(r, 1900));
    expect(b.closes).toBe(0);
  });

  it('another wallet window is sending: Pay sends nothing and can be tapped again', async () => {
    let busy = true;
    const b = await boot({ fund: '100', sendLock: async (run) => {
      if (busy) return false;
      await run();
      return true;
    } });
    b.w.send(payReq());
    await bannerShown();
    keypad(PIN);
    await until(() => document.querySelector('.pay-sheet') !== null, 'sheet');
    await armed();
    click('Pay');
    await until(() => !buttonByText('Pay').disabled, 'Pay again');
    expect(b.chain.broadcasts).toHaveLength(0);
    expect(document.getElementById('toasts')!.textContent).toMatch(/Another wallet window is sending a payment right now/);
    busy = false;
    click('Pay');
    await until(() => b.chain.broadcasts.length === 1, 'sent once');
  });
});
