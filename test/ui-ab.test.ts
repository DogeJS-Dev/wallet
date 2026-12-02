// @vitest-environment jsdom
/**
 * 0.12.0 (round AB): where the wallet is kept (install first on iPhone/iPad tabs, storage protection in
 * More, the urgent backup card), the last balance "as of" after an unlock (memory only, never usable to
 * send), payment progress and receipts (public data only), payment requests with a note and "Check if
 * paid", amounts typed in a currency, one sender at a time, the quiet free-service allowance, update
 * prompt timing, refresh back-off, larger text and stronger contrast.
 */
import type { ChainBackend } from '@dogejs/backends';
import { generateMnemonic, testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv, type InstallSupport } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, withEndpoints } from '../src/lib/settings.js';
import { CONTRAST_KEY, TEXT_LARGE_KEY, fiatToKoinu } from '../src/lib/display.js';
import { INSTALL_FIRST_SKIPPED_KEY, backupUrgent, installFirst, isAppleMobile, protectionText, restoreHint } from '../src/lib/durability.js';
import { paymentTimeline, receiptText } from '../src/lib/receipt.js';
import { requestPaid } from '../src/lib/activity.js';
import { parsePaymentText, paymentUri, requestShareText } from '../src/lib/uri.js';
import { updateWaits } from '../src/lib/install.js';
import { autoRefreshDelay, sentTimeline, wrongPinText } from '../src/ui/views/main.js';
import type { Snapshot } from '../src/lib/wallet.js';
import { budgetText } from '../src/ui/views/settings.js';
import type { HistoryEntry } from '../src/lib/history.js';
import { PHRASE, externalAddress, testnetStore } from './helpers.js';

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

async function boot(opts: { store?: MemoryStore; backend: (url: string) => ChainBackend; popup?: boolean; narrowed?: string[]; env?: Partial<AppEnv> }): Promise<Boot> {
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
    ...opts.env,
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


async function restoredTestnet(chain: FakeChain, store?: MemoryStore, narrowed?: string[], env?: Partial<AppEnv>): Promise<Boot> {
  const s = store ?? testnetStore();
  if (!store) await s.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
  const b = await boot({ store: s, backend: () => chain, ...(narrowed ? { narrowed } : {}), ...(env ? { env } : {}) });
  if (!store) {
    click('Restore from recovery phrase');
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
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


// TESTS
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const install = (standalone: boolean, ua = IPHONE_UA): InstallSupport => ({ hasPrompt: () => false, prompt: async () => false, userAgent: ua, platform: 'iPhone', maxTouchPoints: 5, standalone, onAvailable: () => undefined });

describe('where the wallet is kept (rules)', () => {
  it('Apple mobile detection, install first, restore hint, urgent backup, plain protection words', () => {
    expect(isAppleMobile(IPHONE_UA, 'iPhone', 5)).toBe(true);
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'MacIntel', 5)).toBe(true); // iPadOS
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel', 0)).toBe(false);
    expect(isAppleMobile('Mozilla/5.0 (Linux; Android 14) Chrome/130', 'Linux armv8l', 5)).toBe(false);
    const tab = { apple: true, standalone: false, persisted: false };
    const app = { apple: true, standalone: true, persisted: true };
    expect(installFirst(tab, { hasWallet: false, popup: false, skipped: false })).toBe(true);
    expect(installFirst(tab, { hasWallet: true, popup: false, skipped: false })).toBe(false);
    expect(installFirst(tab, { hasWallet: false, popup: true, skipped: false })).toBe(false);
    expect(installFirst(tab, { hasWallet: false, popup: false, skipped: true })).toBe(false);
    expect(installFirst(app, { hasWallet: false, popup: false, skipped: false })).toBe(false);
    expect(installFirst({ apple: false, standalone: false, persisted: false }, { hasWallet: false, popup: false, skipped: false })).toBe(false);
    expect(restoreHint(app, false)).toBe(true);
    expect(restoreHint(app, true)).toBe(false);
    expect(restoreHint(tab, false)).toBe(false);
    // Urgent only on mainnet with the backup pending, while not protected (or in an iPhone tab).
    expect(backupUrgent({ apple: false, standalone: false, persisted: false }, { mainnet: true, backupPending: true })).toBe(true);
    expect(backupUrgent({ apple: false, standalone: false, persisted: undefined }, { mainnet: true, backupPending: true })).toBe(true);
    expect(backupUrgent({ apple: false, standalone: false, persisted: true }, { mainnet: true, backupPending: true })).toBe(false);
    expect(backupUrgent({ apple: true, standalone: false, persisted: true }, { mainnet: true, backupPending: true })).toBe(true);
    expect(backupUrgent({ apple: false, standalone: false, persisted: false }, { mainnet: false, backupPending: true })).toBe(false);
    expect(backupUrgent({ apple: false, standalone: false, persisted: false }, { mainnet: true, backupPending: false })).toBe(false);
    expect(protectionText({ apple: false, standalone: false, persisted: true })).toMatch(/^Protected/);
    expect(protectionText(tab)).toMatch(/seven days/);
    expect(protectionText({ apple: false, standalone: false, persisted: false })).toMatch(/^Not protected/);
    expect(protectionText({ apple: false, standalone: false, persisted: undefined })).toMatch(/does not say/);
  });
});

describe('where the wallet is kept (screens)', () => {
  beforeEach(() => vi.useRealTimers());

  it('iPhone browser tab: "Install the wallet first" leads; "Continue in the browser" is remembered', async () => {
    const b = await boot({ backend: () => new FakeChain(testnet), env: { install: install(false) } });
    expect(document.getElementById('install-first')).not.toBeNull();
    expect(text()).toMatch(/Install the wallet first/);
    expect(text()).toMatch(/A wallet made in this browser tab does not appear in it\./);
    expect(buttonByText('Create a new wallet').classList.contains('primary')).toBe(false);
    click('Continue in the browser');
    await until(() => document.getElementById('install-first') === null, 'card gone');
    expect(buttonByText('Create a new wallet').classList.contains('primary')).toBe(true);
    expect(await b.store.get(INSTALL_FIRST_SKIPPED_KEY)).toBe('1');
    const b2 = await boot({ store: b.store, backend: () => new FakeChain(testnet), env: { install: install(false) } });
    void b2;
    expect(document.getElementById('install-first')).toBeNull();
    // Not on a computer or Android, not in a site's pop-up.
    await boot({ backend: () => new FakeChain(testnet), env: { install: install(false, 'Mozilla/5.0 (Linux; Android 14) Chrome/130') } });
    expect(document.getElementById('install-first')).toBeNull();
    await boot({ backend: () => new FakeChain(testnet), popup: true, env: { install: install(false) } });
    expect(document.getElementById('install-first')).toBeNull();
  });

  it('installed app with no wallet: the restore hint; "Where is my wallet kept?" explains and goes back', async () => {
    await boot({ backend: () => new FakeChain(testnet), env: { install: install(true) } });
    expect(document.getElementById('install-first')).toBeNull();
    expect(document.getElementById('restore-hint')!.textContent).toMatch(/Made a wallet in Safari before\? It stays in Safari\. Restore it here/);
    (document.getElementById('welcome-storage') as HTMLButtonElement).click();
    expect(screen()).toBe('storage');
    for (const q of ['What protects it?', 'Can the browser delete it?', 'Why install it on iPhone and iPad?', 'What if I lose my phone?']) expect(text()).toContain(q);
    expect(text()).toMatch(/seven days/);
    click('Back');
    expect(screen()).toBe('welcome');
  });

  it('More, This device: where it is kept and whether it is protected; asking again records the answer', async () => {
    let answer = false;
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain, undefined, undefined, { persisted: async () => answer });
    click('More');
    expect(document.getElementById('row-device')!.textContent).toMatch(/Not protected/);
    click(/^This device/);
    expect(document.getElementById('storage-protection')!.textContent).toMatch(/^Not protected/);
    expect(text()).toMatch(/Encrypted, in this browser's storage for this site \(memory\)\./);
    answer = true;
    (document.getElementById('storage-ask') as HTMLButtonElement).click();
    await until(() => /^Protected/.test(document.getElementById('storage-protection')!.textContent ?? ''), 'protected');
    expect(b.app.storagePersisted).toBe(true);
  });

  it('mainnet, backup not done, storage not protected: the urgent card is the one main action', async () => {
    const store = testnetStore();
    const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
    if (!m.ok) throw new Error('mainnet');
    await store.set('settings', JSON.stringify(withEndpoints(m.settings, 'mainnet', ['https://a.example'], 1)));
    let answer = false;
    const chain = new FakeChain((await import('@dogejs/core')).mainnet);
    await boot({ store, backend: () => chain, env: { persisted: async () => answer } });
    click('Create a new wallet');
    await createWithPin();
    const card = document.querySelector('.backup-card')!;
    expect(card.classList.contains('urgent')).toBe(true);
    expect(card.textContent).toMatch(/Back up now: this device has the only copy/);
    expect(card.querySelector('button.primary')).not.toBeNull();
    expect(document.querySelector('.tile.send')!.classList.contains('primary')).toBe(false);
    // Protected storage: the calm card again (still there until the backup is done).
    answer = true;
    await boot({ store, backend: () => chain, env: { persisted: async () => answer } });
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    expect(document.querySelector('.backup-card')!.classList.contains('urgent')).toBe(false);
    expect(document.querySelector('.tile.send')!.classList.contains('primary')).toBe(true);
  });
});

describe('the last balance after an unlock (memory only)', () => {
  beforeEach(() => vi.useRealTimers());

  it('shown "as of" at once after the unlock, never usable to send, replaced by the refresh; gone after removal', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    chain.fund(b.wallet.receiveAddress().address, 12345000000n);
    chain.mine();
    await b.wallet.refresh();
    await until(() => /123\.45/.test(text()), 'balance');
    const at = b.wallet.snapshot.updatedAt!;
    b.wallet.lock();
    expect(screen()).toBe('unlock');
    expect(text()).not.toMatch(/123\.45/); // nothing while locked
    expect([...b.store.data.values()].join(' ')).not.toMatch(/12345000000|123\.45/); // never written down
    // Slow server: the refresh after the unlock waits; the last balance shows meanwhile.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const tip = chain.getTipHeight.bind(chain);
    chain.getTipHeight = async () => {
      await gate;
      return tip();
    };
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    expect(b.wallet.snapshot.asOf).toBe(at);
    expect(b.wallet.snapshot.updatedAt).toBeUndefined();
    expect(document.querySelector('.balance .big')!.textContent).toBe('123.45 DOGE');
    expect(document.getElementById('bal-asof')!.textContent).toMatch(/^As of .+ · updating…$/);
    expect(b.wallet.sendBlocker()?.code).toBe('NOT_LOADED'); // cannot send from remembered numbers
    expect(b.wallet.spendable()).toEqual([]);
    release();
    await until(() => b.wallet.snapshot.status === 'ready', 'refreshed');
    expect(b.wallet.snapshot.asOf).toBeUndefined();
    await until(() => document.getElementById('bal-asof') === null, 'as-of gone');
    // Removed and restored: nothing remembered.
    b.wallet.lock();
    await b.wallet.wipe();
    const w2 = b.wallet;
    await w2.createFromPhrase(PHRASE, PIN, 'pin');
    expect(w2.snapshot.asOf).toBeUndefined();
  });

  it('removing the wallet forgets it: a wallet from another phrase starts empty', async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    chain.fund(b.wallet.receiveAddress().address, 500000000n);
    chain.mine();
    await b.wallet.refresh();
    b.wallet.lock();
    await b.wallet.wipe();
    await b.wallet.createFromPhrase(generateMnemonic(128), PIN, 'pin');
    expect(b.wallet.snapshot.asOf).toBeUndefined();
    expect(b.wallet.snapshot.history).toEqual([]);
  });
});

/** Any two consecutive recovery-phrase words found in the text (there must be none). */
const phrasePairs = (t: string): string[] => {
  const w = PHRASE.split(' ');
  return w.slice(1).map((x, i) => `${w[i]} ${x}`).filter((pair) => t.toLowerCase().includes(pair));
};
const entry = (p: Partial<HistoryEntry> & { txid: string; kind: HistoryEntry['kind'] }): HistoryEntry => ({ net: 0n, received: 0n, spent: 0n, toOthers: 0n, counterparties: [], confirmed: true, confirmations: 6, ...p });

describe('payment progress and receipts', () => {
  it('the four steps follow the payment; trouble is shown as a problem', () => {
    const st = (i: Parameters<typeof paymentTimeline>[0]) => paymentTimeline(i).map((s) => `${s.id}:${s.state}`).join(' ');
    expect(st({ accepted: false, confirmations: 0, settleAt: 6, outbox: 'signed' })).toBe('signed:done accepted:now block:next settled:next');
    expect(st({ accepted: true, confirmations: 0, settleAt: 6 })).toBe('signed:done accepted:done block:now settled:next');
    expect(st({ accepted: true, confirmations: 2, settleAt: 6 })).toBe('signed:done accepted:done block:done settled:now');
    expect(st({ accepted: true, confirmations: 6, settleAt: 6 })).toBe('signed:done accepted:done block:done settled:done');
    expect(st({ accepted: true, confirmations: 0, settleAt: 6, outbox: 'rejected' })).toBe('signed:done accepted:bad block:next settled:next');
    expect(st({ accepted: true, confirmations: 0, settleAt: 6, trouble: 'reorged' })).toBe('signed:done accepted:done block:bad settled:next');
    expect(paymentTimeline({ accepted: true, confirmations: 2, settleAt: 6 })[2]!.detail).toBe('2 confirmations');
  });

  it('a reorganization shows as soon as the newer of the two sources (tracker, history) says so', () => {
    const id = 'ef'.repeat(32);
    const snap = (p: Partial<Snapshot>): Snapshot => ({ status: 'ready', balance: { confirmed: 0n, unconfirmed: 0n, spendable: 0n, reserved: 0n, total: 0n }, history: [], receiveAddresses: [], nextReceiveIndex: 0, nextChangeIndex: 0, rejectedUtxos: 0, outbox: [], endpoints: [], tracking: {}, rawFetches: 0, verification: {}, verifyActive: false, ...p });
    const step = (s: Snapshot) => sentTimeline(s, id).querySelector('[data-step="block"]')!;
    const inBlock = entry({ txid: id, kind: 'send', confirmations: 1 });
    // History (refreshed at 1000) says 1 confirmation; the tracker checked later (2000) and says pending again.
    expect(step(snap({ updatedAt: 1000, history: [inBlock], tracking: { [id]: { txid: id, phase: 'pending', confirmations: 0, lastChecked: 2000 } } })).textContent).toMatch(/^Reorganized/);
    // The history is newer and says it left its block; the tracker still says confirmed from before.
    const left = entry({ txid: id, kind: 'send', confirmed: false, confirmations: 0, flag: 'reorged' });
    expect(step(snap({ updatedAt: 3000, history: [left], tracking: { [id]: { txid: id, phase: 'confirmed', confirmations: 1, lastChecked: 2000 } } })).textContent).toMatch(/^Reorganized/);
    // Both agree it is in a block.
    expect(step(snap({ updatedAt: 3000, history: [inBlock], tracking: { [id]: { txid: id, phase: 'confirmed', confirmations: 1, lastChecked: 2000 } } })).className).toBe('tl-done');
  });

  it('a receipt holds only public chain data', () => {
    const to = externalAddress(2);
    const e = entry({ txid: 'ab'.repeat(32), kind: 'send', toOthers: 4000000000n, fee: 226000n, counterparties: [to], time: 1764500000, confirmations: 3 });
    const t = receiptText(e, 'mainnet', { extra: 'Value then: about $3.20' });
    expect(t).toContain('Dogecoin payment sent');
    expect(t).toContain('Amount: 40.00 DOGE');
    expect(t).toContain(`To: ${to}`);
    expect(t).toContain('Network fee: 0.00226 DOGE');
    expect(t).toContain(`Transaction id: ${'ab'.repeat(32)}`);
    expect(t).toContain('Value then: about $3.20');
    expect(t).not.toMatch(/test network/);
    expect(phrasePairs(t)).toEqual([]);
    expect(t).not.toMatch(/xpub|tpub|dgub|PIN|balance/i);
    const many = receiptText(entry({ txid: 'cd'.repeat(32), kind: 'send', toOthers: 300000000n, paid: [{ address: to, value: 100000000n }, { address: externalAddress(5), value: 200000000n }], confirmed: false, confirmations: 0 }), 'testnet', { now: 0 });
    expect(many).toMatch(/\(test network\)/);
    expect(many).toMatch(/Paid 2 recipients, total 3\.00 DOGE/);
    expect(many).toMatch(/Status: pending/);
  });

  it('Transaction screen: progress for a sent payment, Share receipt passes the receipt text', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const shared: string[] = [];
    const b = await restoredTestnet(chain, undefined, undefined, { share: async (d) => void shared.push(d.text ?? '') });
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    await b.wallet.refresh();
    const to = externalAddress(3);
    click('Send');
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = to;
    click('Next: amount');
    await until(() => main().querySelector('.amount-input') !== null, 'amount step');
    (main().querySelector('.amount-input') as HTMLInputElement).value = '40';
    click('Review payment');
    await until(() => document.getElementById('ack') !== null, 'review');
    (document.getElementById('ack') as HTMLInputElement).click();
    click('Confirm and send');
    await until(() => document.querySelector('.done-card .timeline') !== null, 'timeline on done');
    expect(document.querySelector('.done-card [data-step="accepted"]')!.className).toBe('tl-done');
    expect(document.querySelector('.done-card [data-step="block"]')!.className).toBe('tl-now');
    chain.mine();
    await b.wallet.refresh();
    click('View details');
    await until(() => document.querySelector('.tl-card') !== null, 'progress card');
    expect(document.querySelector('.tl-card [data-step="block"]')!.className).toBe('tl-done');
    expect(document.querySelector('.to-addr')!.getAttribute('class')).toContain('mono');
    (document.getElementById('receipt-share') as HTMLButtonElement).click();
    await until(() => shared.length === 1, 'shared');
    expect(shared[0]).toMatch(/^Dogecoin payment sent \(test network\)/);
    expect(shared[0]).toContain(`To: ${to}`);
    expect(phrasePairs(shared[0]!)).toEqual([]);
  });
});

describe('payment requests: a note, a shareable text, "Check if paid"', () => {
  beforeEach(() => vi.useRealTimers());

  it('the link carries the note (cleaned) and reads back the same', () => {
    const a = externalAddress(1);
    const u = paymentUri(a, 2500000000n, '  Lunch‮ on Friday & co  ');
    expect(u).toBe(`dogecoin:${a}?amount=25&message=${encodeURIComponent('Lunch on Friday & co')}`);
    const p = parsePaymentText(u);
    expect(p.ok && p.value.message).toBe('Lunch on Friday & co');
    expect(p.ok && p.value.amount).toBe(2500000000n);
    expect(paymentUri(a)).toBe(`dogecoin:${a}`);
    expect(paymentUri(a, undefined, 'x'.repeat(200)).length).toBeLessThan(`dogecoin:${a}?message=`.length + 61);
    expect(requestShareText(u, 2500000000n, 'Lunch')).toBe(`Please pay 25 DOGE for Lunch: ${u}`);
    expect(requestShareText(`dogecoin:${a}`)).toBe(`Please pay me in Dogecoin: dogecoin:${a}`);
  });

  it('requestPaid: only on the asked address, after the request, at least the amount', () => {
    const r = (received: bigint, time?: number) => entry({ txid: String(received).padStart(64, '0'), kind: 'receive', received, ...(time === undefined ? { confirmed: false, confirmations: 0 } : { time }) });
    const since = 1_764_500_000_000;
    expect(requestPaid([r(2500000000n)], { addressUsed: false, amount: 2500000000n, sinceMs: since })).toBeUndefined();
    expect(requestPaid([r(2500000000n)], { addressUsed: true, amount: 2500000000n, sinceMs: since })).toBeDefined(); // pending
    expect(requestPaid([r(2400000000n)], { addressUsed: true, amount: 2500000000n, sinceMs: since })).toBeUndefined();
    expect(requestPaid([r(2500000000n, since / 1000 - 3600)], { addressUsed: true, amount: 2500000000n, sinceMs: since })).toBeUndefined(); // older
    expect(requestPaid([r(1n, since / 1000 + 5)], { addressUsed: true, sinceMs: since })).toBeDefined(); // no amount: any
  });

  it('Receive: note in the QR link, "Share request" text, then "Check if paid" before and after the payment', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const shared: string[] = [];
    const b = await restoredTestnet(chain, undefined, undefined, { share: async (d) => void shared.push(d.text ?? '') });
    await b.wallet.refresh();
    click('Receive');
    const addr = document.getElementById('recv-address')!.textContent!;
    expect(document.getElementById('req-check')!.hidden).toBe(true);
    const amt = [...main().querySelectorAll('label')].find((l) => /Amount to request/.test(l.textContent ?? ''))!;
    const amtIn = document.getElementById(amt.htmlFor) as HTMLInputElement;
    amtIn.value = '25';
    amtIn.dispatchEvent(new Event('input'));
    const noteL = [...main().querySelectorAll('label')].find((l) => /Note for the payer/.test(l.textContent ?? ''))!;
    const noteIn = document.getElementById(noteL.htmlFor) as HTMLInputElement;
    noteIn.value = 'Lunch';
    noteIn.dispatchEvent(new Event('input'));
    expect(main().querySelector('.uri')!.textContent).toBe(`dogecoin:${addr}?amount=25&message=Lunch`);
    expect(document.getElementById('recv-share')!.textContent).toMatch(/Share request/);
    (document.getElementById('recv-share') as HTMLButtonElement).click();
    await until(() => shared.length === 1, 'shared');
    expect(shared[0]).toBe(`Please pay 25 DOGE for Lunch: dogecoin:${addr}?amount=25&message=Lunch`);
    const check = document.getElementById('req-check') as HTMLButtonElement;
    expect(check.hidden).toBe(false);
    check.click();
    await until(() => /Not paid yet/.test(document.getElementById('req-paid')!.textContent ?? ''), 'not yet');
    chain.fund(addr, 2500000000n, { confirmed: false });
    check.click();
    await until(() => /^Paid: 25\.00 DOGE arrived \(pending/.test(document.getElementById('req-paid')!.textContent ?? ''), 'paid');
  });
});

describe('amounts typed in a currency', () => {
  beforeEach(() => vi.useRealTimers());

  it('fiatToKoinu rounds down to 0.01 DOGE and refuses junk', () => {
    const p = 8_000_000n; // $0.08 per DOGE
    expect(fiatToKoinu('4', p)).toBe(5000000000n);
    expect(fiatToKoinu('4.00', p)).toBe(5000000000n);
    expect(fiatToKoinu('1,000.50', p)).toBe(1250625000000n);
    expect(fiatToKoinu('0.01', 3_000_000n)).toBe(33000000n); // 0.3333.. -> 0.33
    for (const bad of ['', '0', '0.00', 'abc', '1.234', '-1', '1e3']) expect(fiatToKoinu(bad, p)).toBeUndefined();
    expect(fiatToKoinu('1', 0n)).toBeUndefined();
  });

  it('Send: DOGE | USD; 4.00 USD at $0.08 builds a 50 DOGE payment, reviewed in DOGE', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const store = testnetStore();
    await store.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
    await store.set('ui:fiat', 'USD');
    const b = await boot({ store, backend: () => chain });
    click('Restore from recovery phrase');
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
    await until(() => screen() === 'restore', 'restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    await createWithPin();
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    await b.wallet.refresh();
    await b.app.refreshRate();
    click('Send');
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = externalAddress(3);
    click('Next: amount');
    await until(() => main().querySelector('.amount-input') !== null, 'amount step');
    await until(() => !(main().querySelector('.unit-segs') as HTMLElement).hidden, 'unit toggle');
    (document.getElementById('unit-fiat') as HTMLButtonElement).click();
    expect(main().querySelector('.field label')!.textContent).toBe('Amount (USD)');
    const input = main().querySelector('.amount-input') as HTMLInputElement;
    input.value = '4.00';
    input.dispatchEvent(new Event('input'));
    expect(document.getElementById('amount-fiat')!.textContent).toBe('= 50.00 DOGE is sent');
    click('Review payment');
    await until(() => document.getElementById('ack') !== null, 'review', 20_000);
    expect(document.querySelector('.review-hero')!.textContent).toMatch(/50\.00/);
    expect(b.wallet.snapshot.balance.confirmed).toBe(25000000000n);
  });
});

describe('one sender at a time, quiet allowance, update timing, back-off, display options', () => {
  beforeEach(() => vi.useRealTimers());

  it('Send while another window holds the send lock: nothing is signed or broadcast; later it works', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    let busy = true;
    const b = await restoredTestnet(chain, undefined, undefined, { sendLock: async (run) => {
      if (busy) return false;
      await run();
      return true;
    } });
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    await b.wallet.refresh();
    click('Send');
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = externalAddress(3);
    click('Next: amount');
    await until(() => main().querySelector('.amount-input') !== null, 'amount step');
    (main().querySelector('.amount-input') as HTMLInputElement).value = '40';
    click('Review payment');
    await until(() => document.getElementById('ack') !== null, 'review');
    (document.getElementById('ack') as HTMLInputElement).click();
    click('Confirm and send');
    await until(() => !buttonByText('Confirm and send').disabled, 'button again');
    expect(chain.broadcasts).toHaveLength(0);
    expect(document.getElementById('toasts')!.textContent).toMatch(/Another wallet window is sending/);
    busy = false;
    click('Confirm and send');
    await until(() => chain.broadcasts.length === 1, 'sent');
  });

  it('two tabs: the warning shows and hides', async () => {
    const b = await boot({ backend: () => new FakeChain(testnet) });
    b.app.otherWindows = 1;
    b.app.renderTabWarning();
    expect(document.getElementById('tabwarn')!.hidden).toBe(false);
    expect(document.getElementById('tabwarn')!.textContent).toMatch(/also open in another tab/);
    b.app.otherWindows = 0;
    b.app.renderTabWarning();
    expect(document.getElementById('tabwarn')!.hidden).toBe(true);
  });

  it('the free-service allowance shows only when a quarter or less is left; the pause always', () => {
    const now = 1_000_000;
    const st = (remaining: number, nextAt = now) => ({ windows: [{ label: 'hour', remaining, max: 100, ms: 3_600_000 }], nextAt }) as unknown as Parameters<typeof budgetText>[0];
    expect(budgetText(st(80), now)).toBe('');
    expect(budgetText(st(26), now)).toBe('');
    expect(budgetText(st(25), now)).toBe('25 of 100 free requests left this hour. Refreshes may pause soon.');
    expect(budgetText(st(0, now + 600_000), now)).toMatch(/^Paused/);
  });

  it('update prompt waits during payments, requests and the backup; refresh backs off; wrong PIN counts', () => {
    for (const s of ['send', 'paymany', 'payreq', 'signin', 'seed', 'quiz', 'backup']) expect(updateWaits(s)).toBe(true);
    for (const s of ['home', 'receive', 'settings', 'unlock', 'welcome']) expect(updateWaits(s)).toBe(false);
    const s = { status: 'error' as const };
    expect(autoRefreshDelay(s, 0)).toBe(60_000);
    expect(autoRefreshDelay(s, 1)).toBe(120_000);
    expect(autoRefreshDelay(s, 3)).toBe(480_000);
    expect(autoRefreshDelay(s, 9)).toBe(900_000);
    expect(autoRefreshDelay(s, 0, 1_000 + 30 * 60_000, 1_000)).toBe(30 * 60_000 + 1_000);
    expect(autoRefreshDelay(s, 2, 1_500, 1_000)).toBe(60_000);
    expect(wrongPinText({ failures: 1, freeLeft: 4, waitMs: 0 })).toBe('Wrong PIN. 4 tries left.');
  });

  it('Display: larger text and stronger contrast preview at once, are saved, and apply after a restart', async () => {
    const chain = new FakeChain(testnet);
    const b = await restoredTestnet(chain);
    click('More');
    click(/^Display/);
    (document.getElementById('text-large-set') as HTMLInputElement).click();
    (document.getElementById('contrast-set') as HTMLInputElement).click();
    expect(document.documentElement.classList.contains('text-large')).toBe(true);
    click('Save');
    await until(() => screen() === 'settings' && !main().querySelector('#fiat-sel'), 'saved');
    expect(await b.store.get(TEXT_LARGE_KEY)).toBe('1');
    expect(await b.store.get(CONTRAST_KEY)).toBe('1');
    document.documentElement.className = '';
    await boot({ store: b.store, backend: () => chain });
    expect(document.documentElement.classList.contains('text-large')).toBe(true);
    expect(document.documentElement.classList.contains('contrast-more')).toBe(true);
    document.documentElement.className = '';
  });

  it('auto-lock choices are explained', async () => {
    const chain = new FakeChain(testnet);
    await restoredTestnet(chain);
    click('More');
    click(/^Auto-lock/);
    expect(text()).toMatch(/Locking clears the keys from memory/);
    expect(text()).toMatch(/recommended on a phone/);
  });
});
