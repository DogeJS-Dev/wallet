// @vitest-environment jsdom
/**
 * 0.9.0 "Pay many" in jsdom, through the real App and the real send flow with a fake chain: paste
 * rows -> live checks -> totals -> review (every payment, fee, privacy sentence, required tick) ->
 * "Pay N people" -> one transaction with N outputs + change -> green check, receipt and template
 * files; invalid rows and "Remove invalid rows"; duplicates need the tick; insufficient funds; rows
 * typed by hand (green check); a CSV file; nothing added when a line cannot be read; mainnet asks
 * for the PIN again; servers that disagree block it; watch-only and Ledger accounts get a plain
 * message; the activity shows one "Paid N people" entry that expands to the payments.
 */
import { addressToScript, decodeTransaction, generateMnemonic, mainnet, parseDoge, testnet, type Network } from '@dogejs/core';
import { FakeHid, SimulatedLedger } from '@dogejs/ledger/simulator';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, withEndpoints } from '../src/lib/settings.js';
import { PRIVACY_SENTENCE } from '../src/ui/views/paymany.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, externalAddress, mainnetAddress } from './helpers.js';

const PIN = '382915';
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T | null;
function buttonByText(t: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof t === 'string' ? x.textContent?.trim() === t : t.test(x.textContent?.trim() ?? '')));
  if (!b) throw new Error(`no button ${t} on ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
const click = (t: string | RegExp) => buttonByText(t).click();
const keypad = (digits: string) => {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
};
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 600)}`);
  }, { timeout, interval: 10 });
}
const typeInto = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input'));
};
const blur = (el: HTMLElement) => el.dispatchEvent(new Event('blur'));

/** Files the app offered for download (Blob URLs), name and text. */
let saved: { name: string; blob: Blob }[] = [];
beforeEach(() => {
  saved = [];
  let last: Blob | undefined;
  (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b: Blob) => ((last = b), 'blob:test');
  (URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (last && this.download) saved.push({ name: this.download, blob: last });
  };
});
afterEach(() => vi.useRealTimers());
// jsdom's File has no text(); browsers do.
if (!('text' in File.prototype)) {
  Object.defineProperty(File.prototype, 'text', { value(this: Blob) { return blobText(this); } });
}
const blobText = (b: Blob) => new Promise<string>((res) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result));
  r.readAsText(b);
});

async function boot(opts: { fund?: string[]; net?: Network; pair?: boolean } = {}) {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const net = opts.net ?? testnet;
  const chain = new FakeChain(net, 'a');
  const b2 = new FakeChain(net, 'b', chain);
  const store = new MemoryStore();
  const vault = { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 };
  const setup = new Wallet({ store, vault, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0 });
  await setup.init();
  let s = defaultSettings();
  if (net === mainnet) {
    const m = enableMainnet(s, MAINNET_CONFIRM_PHRASE);
    if (m.ok) s = m.settings;
  }
  s = opts.pair ? withEndpoints(s, s.network, ['https://a.example', 'https://b.example'], 2) : withEndpoints(s, s.network, ['https://fake.example'], 1);
  await setup.saveSettings(s);
  await setup.createFromPhrase(PHRASE, PIN, 'pin');
  (opts.fund ?? ['1000']).forEach((a, i) => chain.fund(setup.account.derive(0, i).address, parseDoge(a)));
  const own = setup.account.derive(0, 5).address;
  setup.lock();
  const wallet = new Wallet({ store, vault, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: (url) => (url.includes('b.example') ? b2 : chain) });
  await wallet.init();
  const env: AppEnv = {
    version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false,
    canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
  };
  const app = new App(document, wallet, env);
  await app.start();
  keypad(PIN);
  await until(() => screen() === 'home', 'home');
  await until(() => wallet.snapshot.status === 'ready', 'balance');
  return { app, wallet, chain, b2, own, net };
}

async function openPayMany() {
  (document.getElementById('tab-more') as HTMLButtonElement).click();
  (document.getElementById('row-paymany') as HTMLButtonElement).click();
  expect(screen()).toBe('paymany');
  await until(() => $('#pm-rows') !== null, 'the list');
}
const rowsShown = () => [...document.querySelectorAll('.pm-row')] as HTMLElement[];
const reviewBtn = () => $<HTMLButtonElement>('#pm-review')!;
function paste(lines: string) {
  typeInto($<HTMLTextAreaElement>('#pm-paste')!, lines);
  $<HTMLButtonElement>('#pm-paste-add')!.click();
}
const five = () => Array.from({ length: 5 }, (_v, i) => ({ address: externalAddress(20 + i), amount: `${i + 1}.25`, note: `Staff ${i + 1}` }));

describe('Pay many: paste -> review -> pay', () => {
  it('pays 5 people in one transaction with 5 outputs + change, then offers the receipt and the template', async () => {
    const { wallet, chain } = await boot();
    await openPayMany();
    const list = five();
    paste(['address\tamount\tnote', ...list.map((r) => `${r.address}\t${r.amount}\t${r.note}`)].join('\n'));
    expect(rowsShown()).toHaveLength(5);
    expect(text()).toMatch(/Added 5 payments/);
    expect(rowsShown().every((r) => !(r.querySelector('.pm-ok') as HTMLElement).hidden)).toBe(true); // green checks
    const totals = $('#pm-totals')!.textContent!;
    expect(totals).toMatch(/Recipients5/);
    expect(totals).toMatch(/Total to pay16\.25 DOGE/);
    expect(totals).toMatch(/Network feeabout 0\.00362 DOGE/);
    expect(totals).toMatch(/Leaves your walletabout 16\.25362 DOGE/);
    expect(totals).toMatch(/Balance afterabout 983\.74638 DOGE/);
    expect(reviewBtn().disabled).toBe(false);
    expect(reviewBtn().textContent).toBe('Review 5 payments');
    reviewBtn().click();
    await until(() => $('#pm-review-table') !== null, 'review');
    const table = $('#pm-review-table')!;
    expect(table.querySelectorAll('tbody tr')).toHaveLength(5);
    list.forEach((r, i) => {
      const tr = table.querySelectorAll('tbody tr')[i]!;
      expect(tr.textContent).toContain(r.address);
      expect(tr.textContent).toContain(r.note);
      expect(tr.querySelector('.amt')!.textContent).toBe(r.amount);
    });
    expect(text()).toContain(PRIVACY_SENTENCE);
    expect(text()).toMatch(/Network fee0\.00362 DOGE/);
    expect(text()).toMatch(/0\.01 DOGE per 1000 bytes/);
    expect(text()).toMatch(/Leaves your wallet16\.25362 DOGE/);
    const pay = buttonByText('Pay 5 people');
    expect(pay.disabled).toBe(true); // the tick is required
    const ack = $<HTMLInputElement>('#pm-ack')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    expect(pay.disabled).toBe(false);
    expect(chain.broadcasts).toHaveLength(0);
    pay.click();
    await until(() => main().querySelector('.done-card h2')?.textContent === 'Paid 5 people', 'done');
    expect(chain.broadcasts).toHaveLength(1);
    const tx = decodeTransaction(chain.broadcasts[0]!);
    expect(tx.outputs).toHaveLength(6);
    list.forEach((r, i) => {
      expect(tx.outputs[i]!.script).toEqual(addressToScript(r.address, testnet));
      expect(tx.outputs[i]!.value).toBe(parseDoge(r.amount));
    });
    expect(tx.outputs[5]!.script).toEqual(addressToScript(wallet.account.derive(1, 0).address, testnet));
    expect($('.done-mark')).not.toBeNull();
    const txid = wallet.snapshot.outbox[0]!.txid;
    expect(text()).toContain(txid);
    $<HTMLButtonElement>('#pm-receipt')!.click();
    $<HTMLButtonElement>('#pm-save-template')!.click();
    expect(saved.map((s) => s.name)).toEqual([`dogejs-receipt-${txid.slice(0, 8)}.csv`, 'dogejs-pay-many-list.csv']);
    const receipt = (await blobText(saved[0]!.blob)).trim().split('\n');
    expect(receipt[0]).toBe('address,amount,note,txid,date');
    expect(receipt[1]).toMatch(new RegExp(`^${list[0]!.address},1\\.25,Staff 1,${txid},\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ$`));
    expect(receipt).toHaveLength(6);
    const tpl = await blobText(saved[1]!.blob);
    expect(tpl).toBe(['address,amount,label', ...list.map((r) => `${r.address},,${r.note}`)].join('\n') + '\n');
    // Activity: one entry "Paid 5 people", expandable to the payments.
    await wallet.refresh();
    click('Back to wallet');
    await until(() => screen() === 'home' && /Paid 5 people/.test(text()), 'activity entry');
    const det = $('.tx-paid')!;
    expect(det.querySelector('summary')!.textContent).toBe('Show the 5 payments');
    expect(det.querySelectorAll('li')).toHaveLength(5);
    expect(det.textContent).toContain(list[4]!.address);
    expect(det.textContent).toContain('5.25 DOGE');
  });

  it('invalid rows are listed in plain language; nothing proceeds until "Remove invalid rows"', async () => {
    const { chain } = await boot();
    await openPayMany();
    paste([`${externalAddress(1)}, 5, ok`, `${mainnetAddress(1)}, 5, wrong network`, `notanaddress, 5`, `${externalAddress(2)}, 0.001, dust`, `${externalAddress(3)}, 1e3`].join('\n'));
    expect(rowsShown()).toHaveLength(5);
    expect(reviewBtn().disabled).toBe(true);
    const errs = $('#pm-errors')!.textContent!;
    expect(errs).toMatch(/4 rows need fixing/);
    expect(errs).toMatch(/Payment 2: That is a mainnet address, but this wallet is on testnet/);
    expect(errs).toMatch(/Payment 3: That is not a valid Dogecoin address/);
    expect(errs).toMatch(/Payment 4: The smallest payment is 0\.01 DOGE/);
    expect(errs).toMatch(/Payment 5: Write the amount in DOGE/);
    expect(rowsShown()[1]!.classList.contains('invalid')).toBe(true);
    reviewBtn().click(); // disabled: nothing happens
    expect($('#pm-review-table')).toBeNull();
    click('Remove 4 invalid rows');
    expect(rowsShown()).toHaveLength(1);
    expect($('#pm-errors')).toBeNull();
    expect(reviewBtn().disabled).toBe(false);
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('a pasted line that cannot be read adds nothing and says which line', async () => {
    await boot();
    await openPayMany();
    paste(`${externalAddress(1)},1,ok\n${externalAddress(2)},2,"broken\n`);
    expect(text()).toMatch(/Nothing was added/);
    expect(text()).toMatch(/Line 2 cannot be read/);
    expect(rowsShown()).toHaveLength(1); // only the empty starting row
    expect($<HTMLTextAreaElement>('#pm-paste')!.value).not.toBe('');
  });

  it('duplicates are flagged and allowed only after the "these are intended" tick', async () => {
    const { chain } = await boot();
    await openPayMany();
    const a = externalAddress(7);
    paste(`${a},1,first\n${a},2,second\n${externalAddress(8)},3`);
    expect($('#pm-dups')!.textContent).toMatch(/One address is in the list more than once \(payments 1, 2\)/);
    expect(rowsShown()[0]!.querySelector('.pm-n')!.textContent).toBe('1');
    expect(rowsShown()[0]!.querySelector('.pm-err')!.textContent).toMatch(/more than once/);
    expect(reviewBtn().disabled).toBe(true);
    const tick = $<HTMLInputElement>('#pm-dup')!;
    tick.checked = true;
    tick.dispatchEvent(new Event('change'));
    expect(reviewBtn().disabled).toBe(false);
    reviewBtn().click();
    await until(() => $('#pm-review-table') !== null, 'review');
    const ack = $<HTMLInputElement>('#pm-ack')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    click('Pay 3 people');
    await until(() => main().querySelector('.done-card h2')?.textContent === 'Paid 3 people', 'done');
    const tx = decodeTransaction(chain.broadcasts[0]!);
    expect(tx.outputs.slice(0, 2).map((o) => o.value)).toEqual([parseDoge('1'), parseDoge('2')]);
  });

  it('insufficient funds: the totals say so and Review stays off; the fee on top is refused plainly', async () => {
    const { chain } = await boot({ fund: ['10'] });
    await openPayMany();
    paste(`${externalAddress(1)},6\n${externalAddress(2)},5`);
    expect($('#pm-totals')!.textContent).toMatch(/add up to 11\.00 DOGE, but you can spend 10\.00 DOGE/);
    expect(reviewBtn().disabled).toBe(true);
    // Exactly the balance: the list is fine, but the fee does not fit. The build refuses it.
    $<HTMLButtonElement>('[aria-label="Remove payment 2"]')!.click();
    const amt = rowsShown()[0]!.querySelector('.pm-amt') as HTMLInputElement;
    typeInto(amt, '10');
    expect(reviewBtn().disabled).toBe(false);
    reviewBtn().click();
    await until(() => /Not enough DOGE/.test(text()), 'insufficient funds');
    expect(rowsShown()).toHaveLength(1); // the list is kept
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('rows typed by hand: live address check with a green check, add and remove rows', async () => {
    await boot();
    await openPayMany();
    const r0 = rowsShown()[0]!;
    const addr = r0.querySelector('.pm-addr') as HTMLInputElement;
    const ok = r0.querySelector('.pm-ok') as HTMLElement;
    typeInto(addr, externalAddress(1).slice(0, 20));
    expect(ok.hidden).toBe(true);
    blur(addr);
    expect(r0.querySelector('.pm-err')!.textContent).toMatch(/not a valid Dogecoin address/);
    typeInto(addr, externalAddress(1));
    expect(ok.hidden).toBe(false);
    typeInto(r0.querySelector('.pm-amt') as HTMLInputElement, '2.5');
    typeInto(r0.querySelector('.pm-note') as HTMLInputElement, 'Tips');
    expect(r0.querySelector('.pm-err')!.textContent).toBe('');
    $<HTMLButtonElement>('#pm-add')!.click();
    expect(rowsShown()).toHaveLength(2);
    expect(document.activeElement).toBe(rowsShown()[1]!.querySelector('.pm-addr'));
    expect(reviewBtn().disabled).toBe(true); // the empty new row is invalid
    $<HTMLButtonElement>('[aria-label="Remove payment 2"]')!.click();
    expect(rowsShown()).toHaveLength(1);
    expect(reviewBtn().disabled).toBe(false);
    expect(reviewBtn().textContent).toBe('Review 1 payment');
    // The template download is the CLI header.
    $<HTMLButtonElement>('#pm-template')!.click();
    expect(await blobText(saved[0]!.blob)).toBe('address,amount,label\n');
  });

  it('opens a CSV file in the CLI format; a bad file adds nothing', async () => {
    await boot();
    await openPayMany();
    const file = $<HTMLInputElement>('#pm-file')!;
    const choose = async (name: string, body: string) => {
      Object.defineProperty(file, 'files', { value: [new File([body], name, { type: 'text/csv' })], configurable: true });
      file.dispatchEvent(new Event('change'));
    };
    await choose('bad.csv', 'Address;Amount\nx;1\n');
    await until(() => /Nothing was added/.test(text()), 'bad file');
    expect(text()).toMatch(/first line must be the header/);
    await choose('pay.csv', `address,amount,label\n${externalAddress(1)},1.5,"Smith, Jo"\n${externalAddress(2)},2,\n`);
    await until(() => /Added 2 payments from pay\.csv/.test(text()), 'file added');
    expect(rowsShown()).toHaveLength(2);
    expect((rowsShown()[0]!.querySelector('.pm-note') as HTMLInputElement).value).toBe('Smith, Jo');
  });

  it('servers that disagree block Pay many', async () => {
    const { chain, b2, wallet } = await boot({ pair: true });
    const extra = chain.fund(wallet.account.derive(0, 1).address, parseDoge('1'));
    b2.hidden.add(extra);
    await wallet.refresh();
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    (document.getElementById('row-paymany') as HTMLButtonElement).click();
    expect(text()).toMatch(/Sending is blocked: your servers disagree/);
    expect($('#pm-rows')).toBeNull();
  });
});

describe('Pay many on mainnet', () => {
  it('asks for the PIN again before paying; a wrong PIN pays nothing', async () => {
    const { chain } = await boot({ net: mainnet });
    await openPayMany();
    paste(`${mainnetAddress(1)},3,A\n${mainnetAddress(2)},4,B`);
    reviewBtn().click();
    await until(() => $('#pm-review-table') !== null, 'review');
    const ack = $<HTMLInputElement>('#pm-ack')!;
    ack.checked = true;
    ack.dispatchEvent(new Event('change'));
    click('Pay 2 people');
    await until(() => /Enter your PIN to pay 2 people/.test(text()), 'PIN prompt');
    keypad('000000');
    await until(() => /Wrong PIN/.test(text()), 'wrong PIN');
    expect(chain.broadcasts).toHaveLength(0);
    keypad(PIN);
    await until(() => main().querySelector('.done-card h2')?.textContent === 'Paid 2 people', 'done');
    expect(chain.broadcasts).toHaveLength(1);
    expect(decodeTransaction(chain.broadcasts[0]!).outputs).toHaveLength(3);
  });
});

describe('Pay many is not offered where it cannot work', () => {
  it('watch-only: a plain message', async () => {
    document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
    window.scrollTo = () => undefined;
    const chain = new FakeChain(testnet);
    const store = new MemoryStore();
    const src = new Wallet({ store: new MemoryStore(), vault: { iterations: 1000, minIterations: 1000 }, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0 });
    await src.init();
    await src.createFromPhrase(PHRASE, 'violet tractor puzzle ember lagoon');
    const exported = src.exportWatchOnly();
    const wallet = new Wallet({ store, vault: { iterations: 1000, minIterations: 1000 }, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: () => chain });
    await wallet.init();
    await wallet.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
    await wallet.setupWatchOnly(exported);
    const app = new App(document, wallet, { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, communityServers: { testnet: [], mainnet: [] } });
    await app.start();
    if (screen() === 'unlock') click('Open');
    await until(() => screen() === 'home', 'home');
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    expect(document.getElementById('row-paymany')).toBeNull();
    app.go('paymany');
    expect(text()).toMatch(/watch-only wallet: it has no keys and cannot pay/);
    // No link on Send either.
    (document.getElementById('tab-send') as HTMLButtonElement).click();
    expect(document.getElementById('to-paymany')).toBeNull();
  });

  it('Ledger account: a plain message, and no link on Send', async () => {
    document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
    window.scrollTo = () => undefined;
    const chain = new FakeChain(testnet);
    const wallet = new Wallet({ store: new MemoryStore(), vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 }, sleep: async () => undefined, endpointFactory: () => chain, healthPollSeconds: 0, trackPollSeconds: 0 });
    await wallet.init();
    await wallet.saveSettings({ ...withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']), hardwareWallet: true });
    const hid = new FakeHid(new SimulatedLedger({ mnemonic: generateMnemonic(256) }));
    const app = new App(document, wallet, { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, communityServers: { testnet: [], mainnet: [] }, hid });
    await app.start();
    click('Hardware wallet (beta)');
    (document.getElementById('hw-connect') as HTMLButtonElement).click();
    await until(() => screen() === 'home', 'home after connecting');
    (document.getElementById('tab-more') as HTMLButtonElement).click();
    (document.getElementById('row-paymany') as HTMLButtonElement).click();
    expect(screen()).toBe('paymany');
    expect(text()).toMatch(/not available with a Ledger yet/);
    expect($('#pm-rows')).toBeNull();
    (document.getElementById('tab-send') as HTMLButtonElement).click();
    expect(document.getElementById('to-paymany')).toBeNull();
  });
});
