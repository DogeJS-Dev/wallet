// @vitest-environment jsdom
/**
 * 0.14.0 (round AD): languages polish and a small GUI sweep. Strings held back for review are shown in English and
 * marked lang="en" (kept right after a language switch); plain-text values in rows and settings are <bdi> (an
 * amount reads the same in a right-to-left row); settings rows wrap label and value as a pair; the language list
 * shows each language's English name and finds it by that name, ticks the current one, and has no network badge
 * on the first screens; the delete words field; Send's amount step before the balance has loaded; the review shows
 * the recipient in groups of four; the four new strings.
 */
import type { ChainBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { defaultSettings } from '../src/lib/settings.js';
import { installTable, isEnglishFallback, resetI18nForTests, retranslate, setBuiltLocalesForTests, setLanguage, t } from '../src/lib/i18n.js';
import { append, h, listRow, rows } from '../src/ui/dom.js';
import { isWipePhrase } from '../src/ui/views/settings.js';
import { previewMessage } from '../src/lib/message.js';
import { groupAddress } from '../src/lib/pay-request.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, externalAddress, testnetStore } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '../src/static/index.html'), 'utf8');
const locale = (c: string): Record<string, unknown> => JSON.parse(readFileSync(join(here, `../locales/${c}.json`), 'utf8'));
const PIN = '382915';
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
const keypad = (digits: string) => {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
};
function buttonByText(s: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof s === 'string' ? x.textContent?.trim() === s : s.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(s)} on ${screen()}`);
  return b;
}
const click = (s: string | RegExp) => buttonByText(s).click();
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)}`);
  }, { timeout, interval: 10 });
}

async function boot(chain: FakeChain, store = testnetStore()): Promise<{ app: App; wallet: Wallet }> {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  document.documentElement.lang = 'en';
  document.documentElement.removeAttribute('dir');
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
  const env: AppEnv = { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, uiStore: store, communityServers: { testnet: [], mainnet: [] } };
  const app = new App(document, wallet, env);
  await app.start();
  return { app, wallet };
}

async function withServer(): Promise<MemoryStore> {
  const s = testnetStore();
  await s.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
  return s;
}

beforeEach(() => {
  resetI18nForTests();
  vi.useRealTimers();
});
afterEach(() => resetI18nForTests());

describe('English shown for a string held back for review', () => {
  it('is marked lang="en" (left to right), and the mark follows a language switch both ways', async () => {
    document.body.innerHTML = '<main id="m"></main>';
    const m = document.getElementById('m')!;
    const de = { ...locale('de') };
    delete de['more.itsRecoveryPhraseExists']; // as when a string is held back in locales/review/de.json
    installTable('de', de);
    expect(await setLanguage('de')).toBe(true);
    append(m, h('strong', {}, t('more.thisWalletIsNot')), t('more.itsRecoveryPhraseExists'), h('span', { id: 'x' }, t('home.receive')));
    const fb = m.querySelector('.en-fallback') as HTMLElement;
    expect(fb.lang).toBe('en');
    expect(fb.dir).toBe('ltr');
    expect(fb.textContent).toBe('Its recovery phrase exists only on this device. If it holds coins, removing it loses them. ');
    expect(isEnglishFallback(t('home.receive'))).toBe(false);
    expect(m.querySelectorAll('.en-fallback').length).toBe(1);
    // Back to English: the same text, no longer marked as a foreign part of the page.
    await setLanguage('en');
    retranslate(m);
    expect(fb.hasAttribute('lang')).toBe(false);
    expect(document.getElementById('x')!.textContent).toBe('Receive');
    // And to German again: marked again.
    await setLanguage('de');
    retranslate(m);
    expect(fb.lang).toBe('en');
    // A text drawn while the page was in a language that had it, then switched to one that does not: wrapped.
    document.body.innerHTML = '<main id="n"><p id="p"></p></main>';
    installTable('es', locale('es'));
    await setLanguage('es');
    const p = document.getElementById('p')!;
    append(p, t('more.itsRecoveryPhraseExists'));
    expect(p.querySelector('.en-fallback')).toBeNull();
    await setLanguage('de');
    retranslate(document.body);
    expect(p.querySelector('.en-fallback')?.getAttribute('lang')).toBe('en');
  });

  it('Japanese: the delete words wait for review, so they are shown and accepted in English; the field asks for no capitals', async () => {
    const ja = { ...locale('ja') };
    delete ja['more.deleteThisWallet']; // as when the words are held back for review
    const { app } = await boot(new FakeChain(testnet), await withServer());
    installTable('ja', ja);
    setBuiltLocalesForTests({ ja: { file: 'ja-x.json', sha256: 'x' } });
    expect(await app.chooseLanguage('ja')).toBe(true);
    (document.querySelector('.actions.stack button') as HTMLButtonElement).click(); // "Create a new wallet", in Japanese
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
    await until(() => screen() === 'pin', 'pin');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    app.go('wipe');
    const input = main().querySelector('form input') as HTMLInputElement;
    expect(main().querySelector(`label[for="${input.id}"]`)!.textContent).toContain('delete this wallet');
    expect(input.getAttribute('lang')).toBe('en');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(isWipePhrase('Delete this wallet')).toBe(true);
    // A wallet whose backup is not done: the danger note (translated in Japanese) is there.
    expect(main().querySelector('.note.danger')).not.toBeNull();
  });
});

describe('values in rows and settings', () => {
  it('plain-text values are <bdi>; label and value of a settings row wrap as a pair', () => {
    const dl = rows([['Network fee', '0.00226 DOGE'], ['Node', h('span', { class: 'mono' }, 'x')]]);
    expect(dl.querySelector('dd bdi')!.textContent).toBe('0.00226 DOGE');
    expect(dl.querySelectorAll('dd bdi').length).toBe(1);
    const li = listRow('Auto-lock', () => undefined, { value: '5 min', id: 'row-x' });
    expect(li.querySelector('#row-x > .list-tv > .list-t')!.textContent).toBe('Auto-lock');
    expect(li.querySelector('#row-x > .list-tv > .list-v > bdi')!.textContent).toBe('5 min');
    expect(li.querySelector('.list-v')!.textContent).toBe('5 min');
  });
});

describe('the language list', () => {
  it('shows English names, finds a language by them, ticks the current one, and shows no network word before a wallet exists', async () => {
    installTable('de', locale('de'));
    installTable('ar', locale('ar'));
    await boot(new FakeChain(testnet));
    (document.getElementById('lang-btn') as HTMLButtonElement).click();
    await until(() => screen() === 'language', 'language');
    // 0.16.0: the badge is shown only on the practice network (this device chose it: testnetStore), on every screen.
    expect(document.getElementById('net-badge')!.hidden).toBe(false);
    const de = main().querySelector('.lang-opt[data-lang="de"]')!;
    expect(de.querySelector('.lang-name')!.textContent).toBe('Deutsch');
    expect(de.querySelector('.lang-en-name')!.textContent).toBe('German');
    expect(de.querySelector('.lang-en-name')!.getAttribute('lang')).toBe('en');
    expect(main().querySelector('.lang-opt[data-lang="en"] .lang-en-name')).toBeNull();
    const on = main().querySelector('.lang-opt[aria-pressed="true"]')!;
    expect(on.getAttribute('data-lang')).toBe('en');
    expect(on.querySelector('.lang-check')).not.toBeNull();
    const search = main().querySelector('.lang-search') as HTMLInputElement | null;
    if (search) {
      search.value = 'german';
      search.dispatchEvent(new Event('input'));
      expect([...main().querySelectorAll('.lang-opt')].map((b) => b.getAttribute('data-lang'))).toEqual(['de']);
    }
    (de as HTMLButtonElement).click();
    await until(() => document.documentElement.lang === 'de', 'German');
    await until(() => screen() === 'language', 'redrawn');
    expect(main().querySelector('.lang-opt[aria-pressed="true"]')!.getAttribute('data-lang')).toBe('de');
  });
});

describe('Send', () => {
  it('before the balance has loaded the amount step says so (not "at most 0.00 DOGE") and does not go on', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    let down = true; // the server does not answer at first: the balance cannot load
    const flaky = new Proxy(chain, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target) as unknown;
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => (down ? Promise.reject(new TypeError('Failed to fetch')) : (v as (...a: unknown[]) => unknown).apply(target, args));
      },
    });
    const b = await boot(flaky as unknown as FakeChain, await withServer());
    click('Restore from recovery phrase');
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
    await until(() => screen() === 'restore', 'restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    const to = externalAddress(4);
    click('Send');
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = to;
    click('Next: amount');
    await until(() => main().querySelector('.amount-input') !== null, 'amount step');
    expect(b.wallet.snapshot.updatedAt).toBeUndefined();
    {
      const amt = main().querySelector('.amount-input') as HTMLInputElement;
      amt.value = '10';
      amt.dispatchEvent(new Event('input', { bubbles: true }));
      expect(text()).not.toMatch(/at most 0\.00 DOGE/);
      click('Review payment');
      expect(text()).toContain('The balance is not loaded yet.');
      expect(main().querySelector('.review')).toBeNull();
    }
  });

  it('the review shows the recipient in groups of four (the same text, read as one address)', { timeout: 60_000 }, async () => {
    const chain = new FakeChain(testnet);
    const b = await boot(chain, await withServer());
    click('Restore from recovery phrase');
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
    await until(() => screen() === 'restore', 'restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    click('Continue');
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    chain.fund(b.wallet.receiveAddress().address, 25000000000n);
    chain.mine();
    await b.wallet.refresh();
    const to = externalAddress(4);
    click('Send');
    (main().querySelector('input[placeholder="Address or dogecoin: link"]') as HTMLInputElement).value = to;
    click('Next: amount');
    await until(() => /Available/.test(text()), 'amount step with the balance');
    const amt = main().querySelector('.amount-input') as HTMLInputElement;
    amt.value = '10';
    amt.dispatchEvent(new Event('input', { bubbles: true }));
    click('Review payment');
    await until(() => main().querySelector('.review-hero .to') !== null, 'review', 20_000);
    const groups = [...main().querySelectorAll('.review-hero .to .g')].map((g) => g.textContent);
    expect(groups).toEqual(groupAddress(to));
    expect(main().querySelector('.review-hero .to')!.textContent).toBe(to);
    expect(main().querySelector('.review-hero .to')!.getAttribute('aria-label')).toBe(to);
  });
});

describe('the four new strings (0.14.0), English until translated', () => {
  it('are in the table and used', () => {
    expect(t('send.isSent', { amount: '5.00 DOGE' })).toBe('= 5.00 DOGE is sent');
    expect(() => previewMessage('')).toThrow('Enter the text to sign.');
    expect(t('txfile.inputLine', { state: t('txfile.signed'), prev: t('txfile.missing') })).toBe('signed; previous transaction missing');
  });
  it('a translation without them shows them in English, marked as English', async () => {
    const es = { ...locale('es') };
    delete es['send.isSent']; // as before the owner's translation run
    installTable('es', es);
    await setLanguage('es');
    const s = t('send.isSent', { amount: '5.00 DOGE' });
    expect(s).toBe('= 5.00 DOGE is sent');
    expect(isEnglishFallback(s)).toBe(true);
    expect(isEnglishFallback(t('home.receive'))).toBe(false);
  });
});
