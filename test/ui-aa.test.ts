// @vitest-environment jsdom
/**
 * 0.11.0 (round AA): the first-run question "Use real Dogecoin or practise first?" and its safety rule,
 * the free service connected by itself after "Real Dogecoin", Home (hide balance, optional value in a
 * currency that asks for no rate while off, activity by day with search, filters and CSV), Send (paid
 * before, the review as a sentence), Receive ("Offline" only when offline, Copied, larger code).
 */
import type { ChainBackend } from '@dogejs/backends';
import { PublicServiceBackend } from '@dogejs/backends';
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
import { MAINNET_CONFIRM_PHRASE, chooseStartNetwork, defaultSettings, enableMainnet, validateSettings } from '../src/lib/settings.js';
import { PUBLIC_SERVICE_URL, isPublicUrl } from '../src/lib/public-service.js';
import { ACTIVITY_CSV_HEADER, activityCsv, dayLabel, filterActivity, groupByDay, recentRecipients, shortAddress } from '../src/lib/activity.js';
import { FIAT_KEY, HIDE_BALANCE_KEY, fiatCents, fiatText, formatFiat, readFiat } from '../src/lib/display.js';
import type { HistoryEntry } from '../src/lib/history.js';
// @ts-expect-error plain JavaScript test helper without types
import { createFakePublic } from './vendor/fake-public.mjs';
import { PHRASE, externalAddress } from './helpers.js';

const PIN = '382915';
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
function keypad(digits: string): void {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
}
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 400)}`);
  }, { timeout, interval: 10 });
}

interface Boot {
  app: App;
  wallet: Wallet;
  store: MemoryStore;
  reloads: number;
  rateCalls: string[];
  allowed: string[] | undefined;
}

const RATE = '{"dogecoin":{"usd":0.08,"cad":0.11,"eur":0.075,"gbp":0.065,"aud":0.12,"last_updated_at":1764400000}}';

async function boot(opts: { store?: MemoryStore; backend: (url: string) => ChainBackend; popup?: boolean; narrowed?: string[] }): Promise<Boot> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const store = opts.store ?? new MemoryStore();
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: (url) => opts.backend(url),
    healthPollSeconds: 0,
    trackPollSeconds: 0,
  });
  await wallet.init();
  const b: Boot = { app: undefined as unknown as App, wallet, store, reloads: 0, rateCalls: [], allowed: opts.narrowed };
  const env: AppEnv = {
    version: 'test',
    buildHash: 'test',
    storageKind: 'memory',
    persisted: async () => false,
    canConnect: (o) => !b.allowed || o.every((x) => b.allowed!.includes(x)),
    narrowConnect: () => undefined,
    reload: () => void b.reloads++,
    uiStore: store,
    communityServers: { testnet: [], mainnet: [] },
    fetchRate: async (url) => {
      b.rateCalls.push(url);
      return { ok: true, status: 200, text: async () => RATE };
    },
  };
  b.app = new App(document, wallet, env);
  if (opts.popup) b.app.signin = { answered: false } as unknown as App['signin'];
  await b.app.start();
  return b;
}

async function createWithPin(): Promise<void> {
  keypad(PIN);
  keypad(PIN);
  await until(() => screen() === 'home', 'home', 20_000);
}

const entry = (p: Partial<HistoryEntry> & { txid: string; kind: HistoryEntry['kind'] }): HistoryEntry => ({
  net: 0n,
  received: 0n,
  spent: 0n,
  toOthers: 0n,
  counterparties: [],
  confirmed: true,
  confirmations: 6,
  ...p,
});

describe('first run: "Use real Dogecoin or practise first?"', () => {
  beforeEach(() => vi.useRealTimers());

  it('the rule: only before any wallet exists; mainnet is enabled exactly as by the typed confirmation', () => {
    const s = defaultSettings();
    const real = chooseStartNetwork(s, 'mainnet', false);
    expect(real.ok && real.settings.network === 'mainnet' && real.settings.mainnetEnabled).toBe(true);
    const typed = enableMainnet(s, MAINNET_CONFIRM_PHRASE);
    expect(real.ok && typed.ok && JSON.stringify(real.settings) === JSON.stringify(typed.settings)).toBe(true);
    expect(real.ok && validateSettings(real.settings).ok).toBe(true);
    const practise = chooseStartNetwork(real.ok ? real.settings : s, 'testnet', false);
    expect(practise.ok && practise.settings.network === 'testnet' && !practise.settings.mainnetEnabled).toBe(true);
    // With a wallet on the device the question cannot switch anything: the typed MAINNET rule applies.
    expect(chooseStartNetwork(s, 'mainnet', true).ok).toBe(false);
    expect(chooseStartNetwork(s, 'testnet', true).ok).toBe(false);
    expect(chooseStartNetwork(s, 'regtest' as never, false).ok).toBe(false);
  });

  it('"Real Dogecoin": mainnet, a PIN, and the free public service connected by itself (no address before the backup)', { timeout: 60_000 }, async () => {
    const fake = createFakePublic();
    const pub = new PublicServiceBackend({ blockcypher: { fetch: fake.fetch() }, blockchair: { fetch: fake.fetch() } });
    const b = await boot({ backend: (url) => (isPublicUrl(url) ? pub : new FakeChain(testnet)) });
    expect(screen()).toBe('welcome');
    click('Create a new wallet');
    expect(screen()).toBe('start');
    expect(main().querySelector('h1')!.textContent).toBe('Use real Dogecoin or practise first?');
    expect(text()).not.toMatch(/testnet|mainnet/i); // no jargon on the question
    (document.getElementById('start-real') as HTMLButtonElement).click();
    await until(() => screen() === 'pin', 'pin');
    expect(b.wallet.settings.network).toBe('mainnet');
    expect(document.getElementById('net-badge')!.textContent).toBe('Mainnet');
    await createWithPin();
    await until(() => b.wallet.settings.endpoints.mainnet.length === 1, 'free service saved', 30_000);
    expect(b.wallet.settings.endpoints.mainnet).toEqual([PUBLIC_SERVICE_URL]);
    await until(() => /0\.00 DOGE/.test(text()), 'balance', 30_000);
    // Mainnet rules unchanged: the backup comes before any address is shown.
    expect(b.wallet.backupPending).toBe(true);
    click('Receive');
    expect(text()).toMatch(/Back up first/);
    expect(document.getElementById('recv-address')).toBeNull();
    // Only once: a later visit to Home does not connect again by itself.
    expect(b.app.autoFree).toBe(false);
  });

  it('"Practise first" keeps the test network; with mainnet already chosen, or in a site\'s pop-up, nothing is asked', async () => {
    const chain = new FakeChain(testnet);
    const b = await boot({ backend: () => chain });
    click('Restore from recovery phrase');
    expect(screen()).toBe('start');
    (document.getElementById('start-practice') as HTMLButtonElement).click();
    await until(() => screen() === 'restore', 'restore');
    expect(b.wallet.settings.network).toBe('testnet');
    expect(b.app.autoFree).toBe(false);

    const store = new MemoryStore();
    const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
    if (!m.ok) throw new Error('mainnet');
    await store.set('settings', JSON.stringify(m.settings));
    await boot({ store, backend: () => chain });
    click('Create a new wallet');
    expect(screen()).toBe('pin');

    await boot({ backend: () => chain, popup: true });
    click('Restore from recovery phrase');
    expect(screen()).toBe('restore');
  });
});

describe('activity, display and send helpers', () => {
  it('days, search, filters, CSV and recent recipients', () => {
    const now = new Date(2026, 10, 29, 15, 0).getTime();
    const sec = (d: number, h = 12) => Math.floor(new Date(2026, 10, d, h).getTime() / 1000);
    expect(dayLabel(sec(29, 9), now)).toBe('Today');
    expect(dayLabel(sec(28, 23), now)).toBe('Yesterday');
    expect(dayLabel(sec(25), now)).toBe('Nov 25');
    expect(dayLabel(Math.floor(new Date(2025, 0, 3).getTime() / 1000), now)).toBe('Jan 3, 2025');
    expect(dayLabel(undefined, now)).toBe('Today');
    const A = externalAddress(0);
    const B = externalAddress(1);
    const list = [
      entry({ txid: 'aa'.repeat(32), kind: 'receive', received: 1250000000n, net: 1250000000n, confirmed: false, confirmations: 0 }),
      entry({ txid: 'bb'.repeat(32), kind: 'send', toOthers: 5000000000n, fee: 226000n, counterparties: [A], time: sec(29, 8) }),
      entry({ txid: 'cc'.repeat(32), kind: 'send', toOthers: 2000000000n, counterparties: [B], time: sec(28) }),
      entry({ txid: 'dd'.repeat(32), kind: 'send', toOthers: 900000000n, counterparties: [A], time: sec(27) }),
      entry({ txid: 'ee'.repeat(32), kind: 'send', toOthers: 300000000n, counterparties: [A, B], paid: [{ address: A, value: 100000000n }, { address: B, value: 200000000n }], time: sec(26) }),
      entry({ txid: 'ff'.repeat(32), kind: 'receive', received: 25000000000n, net: 25000000000n, time: sec(26) }),
    ];
    expect(groupByDay(list, now).map((g) => [g.label, g.entries.length])).toEqual([['Today', 2], ['Yesterday', 1], ['Nov 27', 1], ['Nov 26', 2]]);
    expect(filterActivity(list, 'in', '').map((e) => e.txid[0])).toEqual(['a', 'f']);
    expect(filterActivity(list, 'out', '').length).toBe(4);
    expect(filterActivity(list, 'all', '250').map((e) => e.txid[0])).toEqual(['f']);
    expect(filterActivity(list, 'all', '12.5 DOGE').map((e) => e.txid[0])).toEqual(['a']);
    expect(filterActivity(list, 'all', A.slice(0, 10).toUpperCase()).map((e) => e.txid[0])).toEqual(['b', 'd', 'e']);
    expect(filterActivity(list, 'all', 'cccc').map((e) => e.txid[0])).toEqual(['c']);
    // Recent recipients: sends to one address, newest first, no repeats; a payout is not one person.
    expect(recentRecipients(list).map((r) => r.address)).toEqual([A, B]);
    expect(recentRecipients(list)[0]!.lastAmount).toBe(5000000000n);
    expect(shortAddress(A)).toBe(`${A.slice(0, 6)}\u2060…\u2060${A.slice(-4)}`);
    const csv = activityCsv(list, 'testnet').split('\n');
    expect(csv[1]).toBe(ACTIVITY_CSV_HEADER);
    expect(csv[2]).toBe(`,received,12.5,,pending,0,,${'aa'.repeat(32)}`);
    expect(csv[3]).toMatch(new RegExp(`^2026-11-29T\\d\\d:00:00Z,sent,50,0.00226,confirmed,6,${A},${'bb'.repeat(32)}$`));
    expect(csv[6]).toContain(`,${A} ${B},`);
    // A value that a spreadsheet would run as a formula is neutralised.
    const evil = activityCsv([entry({ txid: '11'.repeat(32), kind: 'send', toOthers: 1n, counterparties: ['=HYPERLINK("x")'] })], 'testnet');
    expect(evil).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('value in a currency: exact integer maths, off unless chosen', () => {
    expect(fiatCents(100000000n, 8000000n)).toBe(8n); // 1 DOGE at $0.08
    expect(fiatCents(41249774000n, 8000000n)).toBe(3300n); // 412.49774 DOGE -> $33.00
    expect(fiatCents(6250000n, 8000000n)).toBe(1n); // 0.0625 DOGE -> half a cent rounds up
    expect(formatFiat(123456789n, 'EUR')).toBe('€1,234,567.89');
    expect(formatFiat(0n, 'USD')).toBe('under $0.01');
    expect(fiatText(5000000000n, { currency: 'USD', priceE8: '8000000', fetchedAt: 0, source: 'CoinGecko' })).toBe('$4.00');
    expect(fiatText(1n, undefined)).toBeUndefined();
    expect(readFiat('GBP')).toBe('GBP');
    expect(readFiat('BTC')).toBeUndefined();
    expect(readFiat(undefined)).toBeUndefined();
  });
});

async function restoredTestnet(chain: FakeChain, store?: MemoryStore, narrowed?: string[]): Promise<Boot> {
  const s = store ?? new MemoryStore();
  if (!store) await s.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
  const b = await boot({ store: s, backend: () => chain, ...(narrowed ? { narrowed } : {}) });
  if (!store) {
    click('Restore from recovery phrase');
    (document.getElementById('start-practice') as HTMLButtonElement).click();
    await until(() => screen() === 'restore', 'restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    await createWithPin();
  } else {
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
  }
  return b;
}

describe('Home, Receive and Send in 0.11.0', () => {
  beforeEach(() => vi.useRealTimers());

  it('hide balance (remembered), the value line only after a currency is chosen, activity tools', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    const addr = b.wallet.receiveAddress().address;
    for (const v of [25000000000n, 8000000000n, 1250000000n, 300000000n]) chain.fund(addr, v);
    chain.mine();
    await b.wallet.refresh();
    await until(() => /345\.50/.test(text()), 'balance');
    expect(b.rateCalls).toEqual([]); // off by default: the rate source is never asked
    expect(document.getElementById('bal-fiat')).toBeNull();
    // Hide balance.
    (document.getElementById('hide-balance') as HTMLButtonElement).click();
    await until(() => document.querySelector('.hidden-amt') !== null, 'hidden');
    expect(document.querySelector('.balance')!.textContent).not.toMatch(/345/);
    expect(document.querySelector('.act-list')!.textContent).not.toMatch(/250\.00|80\.00/); // activity amounts too
    expect(await b.store.get(HIDE_BALANCE_KEY)).toBe('1');
    (document.getElementById('hide-balance') as HTMLButtonElement).click();
    await until(() => /345\.50/.test(document.querySelector('.balance')!.textContent ?? ''), 'shown');
    expect(await b.store.get(HIDE_BALANCE_KEY)).toBeUndefined();
    // Activity: day headings, search and filters, the CSV link.
    expect(document.querySelector('.day-t')!.textContent).toBe('Today');
    const search = document.querySelector('.act-search') as HTMLInputElement;
    search.value = '80';
    search.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.act-list .tx-row').length).toBe(1);
    search.value = '';
    search.dispatchEvent(new Event('input'));
    (document.querySelector('.seg[data-filter="out"]') as HTMLButtonElement).click();
    expect(text()).toMatch(/Nothing matches\./);
    (document.querySelector('.seg[data-filter="all"]') as HTMLButtonElement).click();
    expect(document.querySelectorAll('.act-list .tx-row').length).toBe(4);
    expect(document.getElementById('act-csv')).not.toBeNull();
    // Choose a currency: the page's connection list does not have the rate source -> saved, reload.
    b.allowed = ['https://a.example'];
    click('More');
    click(/^Display/);
    (document.getElementById('fiat-sel') as HTMLSelectElement).value = 'USD';
    click('Save');
    await until(() => b.reloads === 1, 'reload');
    expect(await b.store.get(FIAT_KEY)).toBe('USD');
    // After the reload (the rate source allowed now): the value line.
    b.allowed = undefined;
    const b2 = await boot({ store: b.store, backend: () => chain });
    keypad(PIN);
    await until(() => document.getElementById('bal-fiat') !== null, 'value line', 20_000);
    expect(document.getElementById('bal-fiat')!.textContent).toBe('about $27.64');
    expect(b2.rateCalls.length).toBe(1);
    expect(b2.rateCalls[0]).toMatch(/^https:\/\/api\.coingecko\.com\//);
  });

  it('Send: the redraw when the balance arrives keeps what is typed, the field in use and the cursor', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    click('Send');
    const field = (): HTMLInputElement => main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement;
    const first = field();
    first.focus();
    first.value = 'nXhalfTyped';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    first.setSelectionRange(3, 3);
    await b.wallet.refresh(); // the balance arrives while the person is typing
    await until(() => field() !== first, 'the form was redrawn');
    expect(field().value).toBe('nXhalfTyped');
    expect(document.activeElement).toBe(field());
    expect(field().selectionStart).toBe(3);
    // typing goes on in the new field and is still remembered
    field().value = 'nXhalfTypedMore';
    field().dispatchEvent(new Event('input', { bubbles: true }));
    await b.wallet.refresh();
    expect(field().value).toBe('nXhalfTypedMore');
  });

  it('Receive says "Offline" only when it is; Copied; the larger code opens and closes. Send: paid before, the review sentence', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    const addr = b.wallet.receiveAddress().address;
    chain.fund(addr, 25000000000n);
    chain.mine();
    await b.wallet.refresh();
    click('Receive');
    expect(text()).not.toMatch(/Offline/);
    (document.getElementById('qr-big') as HTMLButtonElement).click();
    expect(document.querySelector('.qr-full')).not.toBeNull();
    expect(document.querySelector('.qr-full')!.textContent).toContain(document.getElementById('recv-address')!.textContent);
    void addr;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.qr-full')).toBeNull();
    // Send 40 to someone, then the next Send offers them under "Paid before".
    const to = externalAddress(3);
    click('Send');
    expect(document.getElementById('recent-recipients')).toBeNull();
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = to;
    click('Next: amount');
    await until(() => main().querySelector('.amount-input') !== null, 'amount step');
    (main().querySelector('.amount-input') as HTMLInputElement).value = '40';
    click('Review payment');
    await until(() => document.getElementById('review-sentence') !== null, 'review');
    expect(document.getElementById('review-sentence')!.textContent).toMatch(new RegExp(`^You are sending 40\\.00 DOGE to ${shortAddress(to).replace('…', '.')}\\. The network fee is 0\\.\\d+ DOGE, so 40\\.\\d+ DOGE leaves your wallet\\.$`));
    expect(text()).toMatch(/Second fee check passed\./);
    (document.getElementById('ack') as HTMLInputElement).click();
    click('Confirm and send');
    await until(() => /Sent/.test(main().querySelector('.done-card')?.textContent ?? ''), 'sent', 20_000);
    chain.mine();
    await b.wallet.refresh();
    click('Back to wallet');
    click('Send');
    await until(() => document.getElementById('recent-recipients') !== null, 'paid before');
    expect(document.getElementById('recent-recipients')!.textContent).toContain(shortAddress(to));
    (document.querySelector('.recent-row') as HTMLButtonElement).click();
    expect((main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value).toBe(to);
  });
});
