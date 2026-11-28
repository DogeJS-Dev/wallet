// @vitest-environment jsdom
/**
 * 0.8.0 screens in jsdom: Settings > Hardware wallet (beta) (off by default, unavailable without
 * WebHID), Connect Ledger, Receive > Show on your Ledger, Send > Confirm on your Ledger, and the
 * device check with its report. The Ledger is the simulated one behind a fake navigator.hid.
 */
import { generateMnemonic, parseDoge, testnet } from '@dogejs/core';
import { FakeHid, SimulatedLedger, type SimPrompt } from '@dogejs/ledger/simulator';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { HARDWARE_STATUS_NOTE } from '../src/ui/views/hardware.js';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, PASS, externalAddress } from './helpers.js';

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
function inputFor(label: string): HTMLInputElement {
  const l = [...main().querySelectorAll('label')].find((x) => x.textContent?.startsWith(label));
  if (!l) throw new Error(`no label ${label}`);
  return document.getElementById(l.htmlFor) as HTMLInputElement;
}
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 500)}`);
  }, { timeout, interval: 10 });
}

async function boot(opts: { hid?: boolean; hardware?: boolean; withVault?: boolean; confirm?: (p: SimPrompt) => boolean | Promise<boolean> } = {}) {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const chain = new FakeChain(testnet);
  const store = new MemoryStore();
  const wallet = new Wallet({ store, vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 }, sleep: async () => undefined, endpointFactory: () => chain, healthPollSeconds: 0, trackPollSeconds: 0 });
  await wallet.init();
  await wallet.saveSettings({ ...withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']), hardwareWallet: opts.hardware ?? false });
  if (opts.withVault) await wallet.createFromPhrase(PHRASE, PASS);
  const sim = new SimulatedLedger({ mnemonic: generateMnemonic(256), ...(opts.confirm ? { confirm: opts.confirm } : {}) });
  const hid = new FakeHid(sim);
  const env: AppEnv = {
    version: 'test',
    buildHash: 'test-build-hash-0000',
    storageKind: 'memory',
    persisted: async () => false,
    canConnect: () => true,
    narrowConnect: () => undefined,
    reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
    ...(opts.hid === false ? {} : { hid }),
  };
  const app = new App(document, wallet, env);
  await app.start();
  return { app, wallet, chain, sim, hid };
}

describe('Hardware wallet (beta) settings', () => {
  it('is off by default; the welcome screen links to it; it carries the one status note', async () => {
    const { app } = await boot();
    expect(screen()).toBe('welcome');
    (document.getElementById('welcome-hardware') as HTMLButtonElement).click();
    expect(screen()).toBe('hardware');
    expect(text()).toContain(HARDWARE_STATUS_NOTE);
    expect((document.getElementById('hw-on') as HTMLInputElement).checked).toBe(false);
    expect(document.getElementById('hw-connect')).toBeNull();
    expect(text()).not.toMatch(/Run device check/);
    void app;
  });

  it('without WebHID: the option says it is unavailable and cannot be turned on', async () => {
    await boot({ hid: false });
    click('Hardware wallet (beta)');
    expect((document.getElementById('hw-on') as HTMLInputElement).disabled).toBe(true);
    expect(text()).toMatch(/Not available in this browser.*Chrome and Edge on a computer/);
  });

  it('turning it on shows Connect Ledger and the device check; a wallet with keys cannot connect one', async () => {
    const { wallet } = await boot();
    click('Hardware wallet (beta)');
    const t = document.getElementById('hw-on') as HTMLInputElement;
    t.checked = true;
    t.dispatchEvent(new Event('change'));
    await until(() => document.getElementById('hw-connect') !== null, 'Connect Ledger');
    expect(wallet.settings.hardwareWallet).toBe(true);
    expect(text()).toMatch(/mainnet form \(starting with D\)/);
    buttonByText('Run device check');
    await boot({ hardware: true, withVault: true });
    expect(screen()).toBe('unlock');
  });
});

describe('Connect Ledger, receive, send', () => {
  it('connects, opens a Ledger account, shows the address on the device and pays with device approval', async () => {
    const shown: SimPrompt[] = [];
    const { wallet, chain, hid } = await boot({ hardware: true, confirm: (p) => (shown.push(p), true) });
    click('Hardware wallet (beta)');
    (document.getElementById('hw-connect') as HTMLButtonElement).click();
    await until(() => screen() === 'home', 'home after connecting');
    expect(hid.requests).toBe(1);
    expect(wallet.hardware).toBe(true);
    expect(text()).toMatch(/keys of this account are on your Ledger/);
    // Receive: show on device.
    const addr = wallet.receiveAddress();
    chain.fund(addr.address, parseDoge('30'));
    await wallet.refresh();
    (document.getElementById('tab-receive') as HTMLButtonElement).click();
    expect(screen()).toBe('receive');
    (document.getElementById('recv-show-device') as HTMLButtonElement).click();
    await until(() => /approved this address/.test(text()), 'device approval');
    const p = shown.find((x) => x.kind === 'address') as { address: string };
    expect(document.getElementById('recv-device')!.textContent).toContain(p.address);
    expect(text()).toMatch(/mainnet form of this testnet address/);
    // Send.
    (document.getElementById('tab-send') as HTMLButtonElement).click();
    expect(screen()).toBe('send');
    const recip = inputFor('Recipient address');
    recip.value = externalAddress();
    recip.dispatchEvent(new Event('input'));
    click(/^Next/);
    await until(() => main().querySelector('input[inputmode="decimal"]') !== null, 'amount step');
    const amt = main().querySelector('input[inputmode="decimal"]') as HTMLInputElement;
    amt.value = '10';
    amt.dispatchEvent(new Event('input'));
    click('Review payment');
    await until(() => /Check every line/.test(text()), 'review');
    expect(document.getElementById('device-screens')!.textContent).toMatch(/Your Ledger should show.*10 DOGE.*Fees/);
    const ack = document.getElementById('ack') as HTMLInputElement;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    click('Confirm on your Ledger');
    await until(() => main().querySelector('.done-card h2')?.textContent === 'Sent', 'sent');
    expect(chain.broadcasts).toHaveLength(1);
    expect(shown.map((x) => x.kind)).toEqual(['address', 'output', 'fee']);
  });

  it('rejected on the device: the review comes back with the reason, nothing sent', async () => {
    const { wallet, chain } = await boot({ hardware: true, confirm: (p) => p.kind !== 'fee' });
    click('Hardware wallet (beta)');
    (document.getElementById('hw-connect') as HTMLButtonElement).click();
    await until(() => screen() === 'home', 'home');
    chain.fund(wallet.receiveAddress().address, parseDoge('30'));
    await wallet.refresh();
    (document.getElementById('tab-send') as HTMLButtonElement).click();
    const recip = inputFor('Recipient address');
    recip.value = externalAddress();
    recip.dispatchEvent(new Event('input'));
    click(/^Next/);
    await until(() => main().querySelector('input[inputmode="decimal"]') !== null, 'amount step');
    const amt = main().querySelector('input[inputmode="decimal"]') as HTMLInputElement;
    amt.value = '1';
    amt.dispatchEvent(new Event('input'));
    click('Review payment');
    await until(() => /Check every line/.test(text()), 'review');
    const ack = document.getElementById('ack') as HTMLInputElement;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    click('Confirm on your Ledger');
    await until(() => /Not signed/.test(text()), 'device error on the review');
    expect(text()).toMatch(/rejected it on your Ledger/);
    expect(chain.broadcasts).toHaveLength(0);
  });
});

describe('device check', () => {
  it('runs every step against the simulated device and makes a report without keys or addresses', async () => {
    const { app } = await boot({ hardware: true });
    app.go('ledgercheck');
    click('Start the check');
    await until(() => /Did your Ledger show exactly this address/.test(text()), 'address question');
    const expected = main().querySelector('.ask .mono.address')?.textContent ?? '';
    expect(expected.startsWith('D')).toBe(true);
    click('Yes, it matches');
    await until(() => !(document.querySelector('.report')?.closest('.card') as HTMLElement | null)?.hidden, 'report', 20_000);
    const report = (document.querySelector('.report') as HTMLTextAreaElement).value;
    expect(report).toMatch(/Step 1 Connect: OK/);
    expect(report).toMatch(/Step 2 App and version: OK - Dogecoin app 2\.4\.15/);
    expect(report).toMatch(/Step 3 Address on the device: OK/);
    expect(report).toMatch(/Step 4 Sign a test message: OK/);
    expect(report).toMatch(/Step 5 Sign a test payment \(not sent\): OK/);
    expect(report).toMatch(/b0 01 00 00 lc=0 -> 9000/);
    expect(report).toMatch(/e0 48 00 00 lc=\d+ -> 9000/);
    expect(report).not.toContain(expected);
    expect(report).not.toMatch(/tpub|dgub|[DAn9][1-9A-HJ-NP-Za-km-z]{33}/);
  });

  it('a locked device fails step 2 with a plain reason, and the report says so', async () => {
    const { app, sim } = await boot({ hardware: true });
    sim.state = 'locked';
    app.go('ledgercheck');
    click('Start the check');
    await until(() => !(document.querySelector('.report')?.closest('.card') as HTMLElement | null)?.hidden, 'report');
    const report = (document.querySelector('.report') as HTMLTextAreaElement).value;
    expect(report).toMatch(/Step 2 App and version: BAD - Your Ledger is locked/);
    expect(report).toMatch(/-> 5515/);
  });
});
