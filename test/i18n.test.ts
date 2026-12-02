// @vitest-environment jsdom
/**
 * 0.13.0: languages. t() (placeholders, CLDR plurals, English fallback per key, right-to-left isolation of
 * inserted values), checking a locale file (SHA-256 against the build's map, then each entry), the first choice
 * from the browser's languages, the Language screen and the small language button, switching without a reload
 * and without losing what a payment form holds, "Show in English" on safety screens, and the upgrade case (no
 * preference stored: English, as before). The hostile-locale proof is in i18n-hostile.test.ts.
 */
import type { ChainBackend } from '@dogejs/backends';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { defaultSettings } from '../src/lib/settings.js';
import { FakeChain } from './fake-chain.js';
import { testnet } from '@dogejs/core';
import { availableLanguages, chosenLocale, EN, installTable, LANGUAGE_KEY, lazy, loadLocale, pickFromBrowser, resetI18nForTests, retranslate, sanitizeTable, setBuiltLocalesForTests, setLanguage, setShowEnglish, t, tEn } from '../src/lib/i18n.js';
// @ts-expect-error plain .mjs without types
import { makePseudo } from '../scripts/pseudo-locales.mjs';
// @ts-expect-error plain .mjs without types
import { checkLocale, loadProject } from '../scripts/i18n-check.mjs';
// @ts-expect-error plain .mjs without types
import { main as translateMain } from '../scripts/translate.mjs';
import { PHRASE, testnetStore } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '../src/static/index.html'), 'utf8');
const project = loadProject(join(here, '../translate.config.json'));
const PSEUDO = makePseudo(project) as Record<string, Record<string, unknown>>;
const PIN = '382915';
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
const keypad = (digits: string) => {
  for (const d of digits) (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
};
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)}`);
  }, { timeout, interval: 10 });
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** A fetch for locale files served from memory. */
function fakeFetch(files: Record<string, string>, calls: string[] = []) {
  return async (url: string) => {
    calls.push(url);
    const name = url.replace(/^locales\//, '');
    const body = files[name];
    if (body === undefined) return new Response('', { status: 404 });
    return new Response(body, { status: 200 });
  };
}
/** "Builds" pseudo-locales into the i18n module's map and returns a fetch that serves them. */
function buildLocales(codes: string[], calls: string[] = [], tamper?: string) {
  const files: Record<string, string> = {};
  const map: Record<string, { file: string; sha256: string }> = {};
  for (const c of codes) {
    const body = JSON.stringify(PSEUDO[c]);
    const file = `${c}-${sha(body).slice(0, 12)}.json`;
    files[file] = c === tamper ? body.replace('ȧ', 'a') : body;
    map[c] = { file, sha256: sha(body) };
  }
  setBuiltLocalesForTests(map);
  return fakeFetch(files, calls);
}

async function boot(opts: { store?: MemoryStore; env?: Partial<AppEnv> } = {}) {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  document.documentElement.removeAttribute('dir');
  document.documentElement.lang = 'en';
  window.scrollTo = () => undefined;
  const store = opts.store ?? testnetStore();
  const chain = new FakeChain(testnet);
  const wallet = new Wallet({
    store,
    vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
    sleep: async () => undefined,
    endpointFactory: () => chain as unknown as ChainBackend,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
  });
  await wallet.init();
  const env: AppEnv = { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, uiStore: store, communityServers: { testnet: [], mainnet: [] }, ...opts.env };
  const app = new App(document, wallet, env);
  await app.start();
  return { app, wallet, store, chain };
}

beforeEach(() => resetI18nForTests());
afterEach(() => resetI18nForTests());

describe('t()', () => {
  it('fills {names}, chooses CLDR plural forms, falls back to English per key, keeps edge spaces', async () => {
    expect(t('home.hour', { n: 1 })).toBe('1 hour');
    expect(t('home.hour', { n: 3 })).toBe('3 hours');
    expect(t('more.servers', { n: 1234 })).toBe('1,234 servers');
    installTable('ar-XB', PSEUDO['ar-XB']);
    setBuiltLocalesForTests({});
    expect(await setLanguage('ar-XB')).toBe(true);
    const forms = PSEUDO['ar-XB']!['home.hour'] as Record<string, string>;
    // Arabic rules: 0 zero, 1 one, 2 two, 3-10 few, 11-99 many, 100 other (with the values isolated).
    expect(t('home.hour', { n: 0 })).toBe(forms.zero!.replace('{n}', '⁨0⁩'));
    expect(t('home.hour', { n: 2 })).toBe(forms.two!.replace('{n}', '⁨2⁩'));
    expect(t('home.hour', { n: 5 })).toBe(forms.few!.replace('{n}', '⁨5⁩'));
    expect(t('home.hour', { n: 11 })).toBe(forms.many!.replace('{n}', '⁨11⁩'));
    // Latin digits in every language (amounts and counts read the same everywhere).
    expect(t('home.hour', { n: 100 })).toContain('100');
    // An inserted amount or address is isolated so it cannot reorder the sentence.
    const s = t('send.youAreSendingTo', { what: '40.00 DOGE', to: 'nXyz', amount: '0.01 DOGE', v: '', amount2: '40.01 DOGE', v2: '' });
    expect(s).toContain('⁨40.00 DOGE⁩');
    expect(s).toContain('⁨nXyz⁩');
    // A key the translation lacks: English for that key only.
    installTable('en-XA', { 'home.home': '[Ħǿḿḗ]' });
    await setLanguage('en-XA');
    expect(t('home.home')).toBe('[Ħǿḿḗ]');
    expect(t('home.receive')).toBe('Receive');
    // A fragment keeps the English leading space even if the translation lost it.
    installTable('en-XA', { 'home.copyId': 'Ƈǿƥẏ īḓ' });
    await setLanguage('en-XA');
    expect(t('home.copyId')).toBe(' Ƈǿƥẏ īḓ');
    expect(tEn('home.copyId')).toBe(' Copy id');
  });

  it('lazy tables follow the language', async () => {
    const steps = lazy(() => [t('home.home'), t('home.send')] as const);
    expect([...steps]).toEqual(['Home', 'Send']);
    installTable('en-XA', { 'home.home': '[Ħǿḿḗ]' });
    await setLanguage('en-XA');
    expect(steps[0]).toBe('[Ħǿḿḗ]');
    expect(steps.length).toBe(2);
    expect(steps.map((x) => x.length).length).toBe(2);
  });

  it('retranslate() rewrites texts in place and leaves inputs and nodes alone', async () => {
    document.body.innerHTML = '<main><p id="a"></p><input id="i" placeholder=""><button id="b"></button></main>';
    const p = document.getElementById('a')!;
    const i = document.getElementById('i') as HTMLInputElement;
    p.textContent = t('home.receive');
    i.placeholder = t('lang.search');
    i.value = 'typed by the person';
    installTable('en-XA', PSEUDO['en-XA']);
    await setLanguage('en-XA');
    expect(retranslate(document.body)).toBe(2);
    expect(document.getElementById('a')).toBe(p);
    expect(p.textContent).toBe(PSEUDO['en-XA']!['home.receive']);
    expect(i.placeholder).toBe(PSEUDO['en-XA']!['lang.search']);
    expect(i.value).toBe('typed by the person');
    setShowEnglish(true);
    retranslate(document.body);
    expect(p.textContent).toBe('Receive');
  });
});

describe('locale files', () => {
  it('a file is used only when its SHA-256 matches the build; a changed file is refused and English stays', async () => {
    const calls: string[] = [];
    const fetchOk = buildLocales(['en-XA', 'ar-XB'], calls);
    expect(availableLanguages().map((l) => l.code)).toEqual(['en', 'en-XA', 'ar-XB']);
    expect(await loadLocale('en-XA', fetchOk)).toBeDefined();
    expect(calls[0]).toMatch(/^locales\/en-XA-[0-9a-f]{12}\.json$/);
    resetI18nForTests();
    const fetchBad = buildLocales(['en-XA'], [], 'en-XA');
    expect(await loadLocale('en-XA', fetchBad)).toBeUndefined();
    expect(await setLanguage('en-XA', fetchBad)).toBe(false);
    expect(chosenLocale()).toBe('en');
    expect(t('home.receive')).toBe('Receive');
    // Not in this build at all, or the network is down: refused, English stays.
    expect(await setLanguage('fr', fetchOk)).toBe(false);
    resetI18nForTests();
    buildLocales(['en-XA']);
    expect(await setLanguage('en-XA', async () => { throw new TypeError('offline'); })).toBe(false);
  });

  it('each entry is checked again in the app: wrong placeholders, markup, control characters and absurd lengths fall back to English', () => {
    const { table, dropped } = sanitizeTable(
      {
        'home.receive': 'Recibir',
        'send.youAreSendingTo': 'Envías {what} a {to}.', // placeholders lost
        'home.send': '<img src=x onerror=alert(1)>',
        'home.home': 'In‮icio',
        'home.more': 'x'.repeat(5000),
        'not.a.key': 'x',
        'home.hour': { one: '{n} hora', other: '{n} horas' },
      },
      'es',
    );
    expect(Object.keys(table)).toEqual(['home.receive']);
    expect(dropped.sort()).toEqual(['home.home', 'home.hour', 'home.more', 'home.send', 'not.a.key', 'send.youAreSendingTo'].sort()); // es needs "many" too
  });

  it('first choice from navigator.languages, only among languages this build has', () => {
    expect(pickFromBrowser(['de-DE', 'fr'])).toBe('en');
    installTable('es', { 'home.receive': 'Recibir' });
    installTable('zh-Hant', { 'home.receive': '接收' });
    installTable('nb', { 'home.receive': 'Motta' });
    expect(pickFromBrowser(['de-DE', 'es-MX', 'en'])).toBe('es');
    expect(pickFromBrowser(['en-GB', 'es'])).toBe('en');
    expect(pickFromBrowser(['zh-TW'])).toBe('zh-Hant');
    expect(pickFromBrowser(['zh-CN'])).toBe('en');
    expect(pickFromBrowser(['no'])).toBe('nb');
    expect(pickFromBrowser(undefined)).toBe('en');
  });

  it('the language list: 99 languages plus English, the owner\'s order and native names, right-to-left marked', () => {
    const langs = project.languages as { code: string; name: string; rtl?: boolean }[];
    expect(langs).toHaveLength(100);
    expect(langs[0]).toEqual({ code: 'en', name: 'English', english: 'English' });
    expect(langs.slice(1, 6).map((l) => l.name)).toEqual(['中文 (简体)', 'हिन्दी', 'Español', 'Français', 'العربية']);
    expect(langs.at(-1)).toMatchObject({ code: 'mt', name: 'Malti' });
    expect(langs.filter((l) => l.rtl).map((l) => l.code).sort()).toEqual(['ar', 'fa', 'he', 'ps', 'sd', 'ur']);
    expect(new Set(langs.map((l) => l.code)).size).toBe(100);
  });
});

describe('the locale files of this package', () => {
  it('pass the same check as the build (translate.mjs --check, offline); the pseudo-locales pass it too', async () => {
    const lines: string[] = [];
    expect(await translateMain(['--check'], (l: string) => lines.push(l))).toBe(0);
    for (const code of ['en-XA', 'ar-XB']) expect(checkLocale(code, PSEUDO[code], project).problems).toEqual([]);
  });
});

describe('in the app', () => {
  it('upgrade from 0.12.0 (no language stored, English browser): English as before, no language button with only English', async () => {
    const { store } = await boot({ env: { languages: ['en-US'] } });
    expect(await store.get(LANGUAGE_KEY)).toBeUndefined();
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(screen()).toBe('welcome');
    expect(document.getElementById('lang-btn')).toBeNull();
    expect(text()).toContain('Create a new wallet');
  });

  it('first run picks the browser language when this build has it; the choice is not stored until someone chooses', async () => {
    const fetcher = buildLocales(['en-XA', 'ar-XB']);
    const { store } = await boot({ env: { languages: ['en-XA'], fetchLocale: fetcher } });
    expect(chosenLocale()).toBe('en-XA');
    expect(document.documentElement.lang).toBe('en-XA');
    expect(text()).toContain(String(PSEUDO['en-XA']!['start.createANewWallet']).trim());
    expect(await store.get(LANGUAGE_KEY)).toBeUndefined();
    expect(document.querySelector('#tab-home span')!.textContent).toBe(PSEUDO['en-XA']!['home.home']);
  });

  it('the language button on the first screen opens the picker; choosing Arabic-style RTL sets lang/dir, is stored, and is searchable', async () => {
    const fetcher = buildLocales(['en-XA', 'ar-XB']);
    const { store, app } = await boot({ env: { languages: ['en-US'], fetchLocale: fetcher } });
    const btn = document.getElementById('lang-btn') as HTMLButtonElement;
    expect(btn.textContent).toBe('English');
    expect(btn.getAttribute('aria-label')).toBe('Language: English');
    btn.click();
    expect(screen()).toBe('language');
    const names = [...document.querySelectorAll('.lang-opt .lang-name')].map((n) => n.textContent);
    expect(names).toEqual(['English', '[Ƥşḗŭḓǿ ḗẋƥȧƞḓḗḓ]', 'Pseudo RTL (ar-XB)']);
    expect(document.querySelector('.lang-note')!.textContent).toContain('Translated by machine. English is the original.');
    expect((document.querySelector('.lang-note a') as HTMLAnchorElement).href).toMatch(/^https:\/\/github\.com\//);
    (document.querySelector('.lang-opt[data-lang="ar-XB"]') as HTMLButtonElement).click();
    await until(() => document.documentElement.dir === 'rtl', 'rtl');
    expect(await store.get(LANGUAGE_KEY)).toBe('ar-XB');
    expect(document.documentElement.lang).toBe('ar-XB');
    expect(document.querySelector('.lang-opt.on')!.getAttribute('data-lang')).toBe('ar-XB');
    // Back to the first screen, in the new language; a new start keeps it.
    (document.querySelector('.screen-head .back') as HTMLButtonElement).click();
    expect(screen()).toBe('welcome');
    expect(text()).toContain(String(PSEUDO['ar-XB']!['start.createANewWallet']).trim());
    void app;
    resetI18nForTests();
    const again = buildLocales(['en-XA', 'ar-XB']);
    await boot({ store, env: { languages: ['en-US'], fetchLocale: again } });
    expect(chosenLocale()).toBe('ar-XB');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('More, Language; switching keeps a payment form as it is (no reload, nothing reset); "Show in English" on Send', async () => {
    const fetcher = buildLocales(['en-XA']);
    const store = testnetStore();
    await store.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
    const { app, wallet } = await boot({ store, env: { languages: ['en'], fetchLocale: fetcher } });
    // Restore a wallet (practise), PIN.
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Restore from recovery phrase')!.click();
    (document.getElementById('start-practice') as HTMLButtonElement | null)?.click(); // 0.16.0: not asked (testnet store)
    await until(() => screen() === 'restore', 'restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Continue')!.click();
    keypad(PIN);
    keypad(PIN);
    await until(() => screen() === 'home', 'home', 20_000);
    expect(wallet.unlocked).toBe(true);
    // More shows the Language row with the language's own name.
    app.go('settings');
    const row = document.getElementById('row-language')!;
    expect(row.textContent).toContain('Language');
    expect(row.textContent).toContain('English');
    // Send: type something, then switch the language in place (as a language change from any window would).
    app.go('send');
    const input = main().querySelector('input') as HTMLInputElement;
    input.value = 'nSomethingTyped';
    const before = main().firstElementChild;
    // English UI: no "Show in English" button.
    expect(document.getElementById('lang-en')).toBeNull();
    expect(await app.chooseLanguage('en-XA')).toBe(true);
    expect(screen()).toBe('send');
    expect(main().firstElementChild).toBe(before);
    expect(input.value).toBe('nSomethingTyped');
    expect(main().querySelector('h1')!.textContent).not.toBe('Send');
    // Now a translation is in use: Send (a safety screen) has the small English button.
    app.go('send');
    const en = document.getElementById('lang-en') as HTMLButtonElement;
    expect(en).not.toBeNull();
    expect(en.getAttribute('aria-pressed')).toBe('false');
    const h1 = main().querySelector('h1')!.textContent;
    en.click();
    const h1en = main().querySelector('h1')!.textContent ?? '';
    expect(h1en).not.toBe(h1);
    expect(h1en).toMatch(/^[\x20-\x7E]+$/);
    expect(document.documentElement.lang).toBe('en');
    expect(en.getAttribute('aria-pressed')).toBe('true');
    expect(main().textContent).toMatch(/Recipient|Amount|Send/);
    // Leaving the screen ends "Show in English".
    app.go('settings');
    expect(document.documentElement.lang).toBe('en-XA');
    expect(document.getElementById('row-language')!.textContent).toContain('[Ƥşḗŭḓǿ ḗẋƥȧƞḓḗḓ]');
    expect(EN['lang.title']).toBe('Language');
  });
});
