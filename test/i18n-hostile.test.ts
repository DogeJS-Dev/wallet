// @vitest-environment jsdom
/**
 * 0.13.0: a translation is untrusted text. This test loads a HOSTILE locale (tags, scripts, attribute breakers,
 * HTML entities, bidi controls, absurd lengths) straight into the app, skipping every check (as if a bad file had
 * got past the build, the hash map and the app's own entry check), and walks the screens: nothing executes, no
 * element or attribute comes from the text, and every screen still renders. It also shows the normal path
 * refuses all of it (entry check in the app; the build's check is in translate.test.ts). The real-browser layout
 * check with the same file is in e2e/i18n_e2e.py.
 */
import type { ChainBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import type { Screen } from '../src/ui/views/index.js';
import { Wallet } from '../src/lib/wallet.js';
import { defaultSettings } from '../src/lib/settings.js';
import { FakeChain } from './fake-chain.js';
import { EN, installTable, resetI18nForTests, sanitizeTable, setLanguage, t } from '../src/lib/i18n.js';
import { PHRASE, testnetStore } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '../src/static/index.html'), 'utf8');

export const PAYLOADS = [
  '<img src=x onerror="window.__pwned=1">',
  '<script>window.__pwned=2</script>',
  '"><svg onload=window.__pwned=3>',
  "' onfocus='window.__pwned=4' autofocus x='",
  '</p><iframe srcdoc="<script>parent.__pwned=5</script>"></iframe>',
  '&lt;b&gt;entity&lt;/b&gt; &#60;i&#62;',
  'javascript:window.__pwned=6',
  '‮⁦reversed ‭text⁩ ‏؜ mark',
  'W'.repeat(4000),
  '{amount} {address} {n} {name}',
];

/** Every key of the English table gets a payload (plural keys: every Arabic form). */
function hostileTable(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  Object.keys(EN).forEach((k, i) => {
    const p = PAYLOADS[i % PAYLOADS.length]!;
    const v = (EN as Record<string, unknown>)[k];
    out[k] = typeof v === 'string' ? `${p} ${k}` : Object.fromEntries(['zero', 'one', 'two', 'few', 'many', 'other'].map((c) => [c, `${p} ${k}#${c}`]));
  });
  return out;
}

afterAll(() => resetI18nForTests());

describe('a hostile locale file', () => {
  it('the app refuses every hostile entry when it loads a file (English is shown for them)', () => {
    const { table, dropped } = sanitizeTable(hostileTable(), 'ar');
    // The only payloads that survive the entry check are plain text: the long run of W (4000 characters fits
    // 4x the longest English strings only for those) is refused for short keys, {placeholders} must match.
    for (const v of Object.values(table)) {
      const s = typeof v === 'string' ? v : Object.values(v as Record<string, string>).join(' ');
      expect(s).not.toMatch(/[<>]|&[#a-z0-9]+;|javascript:|[‪-‮⁦-⁩‎‏؜]/i);
    }
    expect(dropped.length).toBeGreaterThan(Object.keys(EN).length * 0.75);
  });

  it('even unchecked, its text only ever reaches the page as text: nothing runs, no element or attribute comes from it', async () => {
    document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
    window.scrollTo = () => undefined;
    const w = window as unknown as { __pwned?: number };
    delete w.__pwned;
    installTable('ar-XB', hostileTable(), { unchecked: true });
    expect(await setLanguage('ar-XB')).toBe(true);
    expect(t('home.receive')).toContain('home.receive');
    const store = testnetStore();
    await store.set('settings', JSON.stringify({ ...defaultSettings(), endpoints: { testnet: ['https://a.example'], mainnet: [] } }));
    const chain = new FakeChain(testnet);
    const wallet = new Wallet({ store, vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 }, sleep: async () => undefined, endpointFactory: () => chain as unknown as ChainBackend, healthPollSeconds: 0, trackPollSeconds: 0 });
    await wallet.init();
    const env: AppEnv = { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined, uiStore: store, communityServers: { testnet: [], mainnet: [] } };
    const app = new App(document, wallet, env);
    await app.start();
    expect(document.documentElement.dir).toBe('rtl');
    const allowedTags = new Set(['DIV', 'SECTION', 'P', 'SPAN', 'H1', 'H2', 'H3', 'BUTTON', 'UL', 'OL', 'LI', 'A', 'SVG', 'PATH', 'INPUT', 'TEXTAREA', 'LABEL', 'FORM', 'DL', 'DT', 'DD', 'BDI', 'WBR', 'STRONG', 'DETAILS', 'SUMMARY', 'SELECT', 'OPTION', 'NAV', 'MAIN', 'HEADER', 'IMG', 'CODE', 'EM', 'SMALL', 'BR', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'FIELDSET', 'LEGEND', 'CANVAS', 'VIDEO', 'CIRCLE', 'RECT', 'G', 'KBD', 'NOSCRIPT', 'B', 'I', 'TIME', 'FIGURE', 'FIGCAPTION', 'HR', 'PRE', 'ABBR', 'MARK', 'OUTPUT', 'PROGRESS', 'METER']);
    const inspect = (where: string) => {
      expect(w.__pwned, where).toBeUndefined();
      expect(document.querySelectorAll('script, iframe, object, embed').length, where).toBe(0);
      for (const el of document.body.querySelectorAll('*')) {
        expect(allowedTags.has(el.tagName.toUpperCase()), `${where}: <${el.tagName}>`).toBe(true);
        for (const a of el.getAttributeNames()) expect(a.startsWith('on') || a === 'srcdoc' || a === 'autofocus', `${where}: ${el.tagName} ${a}`).toBe(false);
        if (el.tagName === 'IMG') expect(el.getAttribute('src'), where).toMatch(/^icons\//);
        if (el.tagName === 'A') expect(el.getAttribute('href') ?? '', where).not.toMatch(/^javascript:/i);
      }
      // The payloads are on the page, as text.
      expect(document.body.textContent!.length, where).toBeGreaterThan(0);
    };
    inspect('welcome');
    // (0.14.0: which payload lands on the first screen depends on the key order; any of the markup payloads, as text.)
    expect(['&lt;img src=x onerror=', '&lt;script&gt;window.__pwned=2', '&gt;&lt;svg onload=', '&lt;/p&gt;&lt;iframe'].some((x) => document.body.innerHTML.includes(x))).toBe(true);
    // Through restore and PIN to an open wallet, then every main screen.
    // 0.16.0: the first-run "Advanced" screen (practice network) with the hostile text, then back.
    (document.getElementById('welcome-advanced') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.getElementById('start-practice')).not.toBeNull());
    inspect('start');
    (document.getElementById('start-practice') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.getElementById('welcome-advanced')).not.toBeNull());
    (document.querySelectorAll('.actions.stack button')[1] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('textarea.phrase-input')).not.toBeNull());
    inspect('restore');
    (document.querySelector('textarea.phrase-input') as HTMLTextAreaElement).value = PHRASE;
    (document.querySelector('form button[type=submit], .actions button.primary') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('.pin-key')).not.toBeNull());
    for (const d of '382915382915') (document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement).click();
    await vi.waitFor(() => expect(wallet.unlocked).toBe(true), { timeout: 20_000 });
    const screens: Screen[] = ['home', 'receive', 'send', 'paymany', 'settings', 'language', 'about', 'storage', 'sign', 'txfile', 'xpub', 'mainnet', 'wipe', 'backup', 'endpoint', 'hardware', 'lock'];
    for (const s of screens) {
      app.go(s);
      await new Promise((r) => setTimeout(r, 5));
      inspect(s);
    }
    for (const section of ['network', 'servers', 'verify', 'lock', 'security', 'display', 'device']) {
      app.go('settings', { section });
      inspect(`settings/${section}`);
    }
    // "Show in English" on a safety screen swaps the hostile text for English, still as text.
    app.go('send');
    (document.getElementById('lang-en') as HTMLButtonElement).click();
    inspect('send (English)');
    expect(main().querySelector('h1')!.textContent).toMatch(/^[\x20-\x7E]+$/);
    // A toast and the screen-reader announcer get the same treatment.
    app.go('home');
    expect(document.getElementById('status')!.children.length).toBe(0);
    inspect('final');
  });
});

function main(): HTMLElement {
  return document.getElementById('main')!;
}
