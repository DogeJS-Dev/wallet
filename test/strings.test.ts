/**
 * 0.13.0 (translation-ready): every visible word of the wallet comes from the English table
 * (src/strings/en.json), with a translator note for each key (src/strings/en.notes.json). This test reads the
 * code and fails when visible text is written straight into it (scan-strings.mjs says what counts as visible),
 * when t() is given a key the table does not have, when the table has a key nothing uses, or a key without a
 * note. Lines marked "i18n-ignore" are not text for people (protocol words that are signed or sent to sites,
 * the typed word MAINNET, CSV column names, search keywords).
 * Same approach as the Shop (shop-mode/test/strings.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { scanSource } from './scan-strings.mjs';
import EN from '../src/strings/en.json';
import NOTES from '../src/strings/en.notes.json';

const root = new URL('../', import.meta.url);
/**
 * Not UI text: the table and its helper, the language data, and the three files of the verification worker
 * (kept byte-identical; their technical messages are shown in English on the confirmation-check screen).
 */
const NOT_UI = new Set(['src/lib/i18n.ts', 'src/strings/languages.ts', 'src/lib/verify/engine.ts', 'src/lib/verify/protocol.ts', 'src/lib/verify/policy.ts', 'src/worker/verify-worker.ts', 'src/ui/ledger-sim-hook.test-build.ts', 'src/lib/bytes.ts', 'src/lib/storage-browser.ts']);
const files = execSync('find src -name "*.ts"', { cwd: root }).toString().trim().split('\n').filter((f) => !NOT_UI.has(f)).sort();
const read = (f: string) => readFileSync(new URL(f, root), 'utf8');
/**
 * 0.15.0: keys no longer used by the code but kept in the table, because the translated locale files already
 * hold them and a locale entry whose key is not in the English table fails the build's check (the whole
 * language would stop being built). Remove one only together with a translation run that drops it.
 */
// 0.16.0: the first-run question and "Switch back to testnet" are gone; the shipped locale files hold these keys and a
// locale key missing from the English table makes the build refuse that language, so they stay (unused).
// 0.17.0: the free public services are a pool that connects by itself; the BlockCypher-only wording is unused.
const RETIRED = new Set(['home.translate50Px', 'start.useRealDogecoinOr', 'start.practiseFirst', 'start.chooseWhereTheWallet', 'more.switchBackToTestnet', 'start.startWithACommunity', 'free.freePublicServiceBlockcypher', 'home.theFreePublicService', 'start.blockcypher', 'start.freeNoAccountOr', 'start.ofFreeRequestsLeft']);

describe('the string table', () => {
  it('no visible text is hard-coded in the code', () => {
    const found: string[] = [];
    for (const f of files) {
      const src = read(f);
      const lines = src.split('\n');
      for (const x of scanSource(f, src).found) {
        if (lines[x.line - 1]?.includes('i18n-ignore')) continue;
        found.push(`${f}:${x.line} ${JSON.stringify(x.text)}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('the scanner finds text in the positions it should (and not CSS classes or codes)', () => {
    const src = [
      "h('p', {}, 'Hello there');",
      "h('button', { 'aria-label': 'Close' });",
      'node.textContent = `${n} items`;',
      "ctx.announce('Saved');",
      "return { text: 'Payment seen. Waiting.' };",
      "button('Send', go, 'btn primary big');",
      "throw new WalletError('INVALID_AMOUNT', 'That amount is not valid.');",
      "badge.className = `net ${network}`;",
      "if (kind === 'paid') x.addEventListener('click', f);",
      "stop(host, 'requests a payment');",
      "value: n === 1 ? '1 server' : x,",
    ].join('\n');
    expect(scanSource('x.ts', src).found.map((x) => x.text)).toEqual(['Hello there', 'Close', '{} items', 'Saved', 'Payment seen. Waiting.', 'Send', 'That amount is not valid.', 'requests a payment', '1 server']);
  });

  it('every key used exists, every key in the table is used, and every key has a translator note', () => {
    const all = files.map(read).join('\n');
    const used = new Set([...all.matchAll(/\b(?:t|tEn)\(\s*'([\w.]+)'/g)].map((m) => m[1] as string));
    const keys = Object.keys(EN);
    expect([...used].filter((k) => !(k in EN))).toEqual([]);
    expect(keys.filter((k) => !used.has(k) && !RETIRED.has(k))).toEqual([]);
    // A retired key really is unused (else it must leave the list).
    expect([...RETIRED].filter((k) => used.has(k) || !(k in EN))).toEqual([]);
    expect(keys.filter((k) => typeof (NOTES as Record<string, unknown>)[k] !== 'string')).toEqual([]);
    expect(Object.keys(NOTES).filter((k) => !(k in EN))).toEqual([]);
  });

  it('entries are well formed: plural objects have "other", placeholders are {names}, no markup', () => {
    const bad: string[] = [];
    for (const [k, v] of Object.entries(EN as Record<string, unknown>)) {
      if (!/^[a-z][a-zA-Z0-9]*\.[a-zA-Z0-9]+$/.test(k)) bad.push(`${k}: key form`);
      const forms = typeof v === 'string' ? [v] : Object.values(v as Record<string, string>);
      if (typeof v !== 'string' && typeof (v as { other?: unknown }).other !== 'string') bad.push(`${k}: no other`);
      for (const s of forms) {
        if (/<[a-z/!]/i.test(s)) bad.push(`${k}: markup`);
        if (/\{[^}]*[^\w}][^}]*\}/.test(s)) bad.push(`${k}: odd placeholder`);
        if (/[\u0000-\u001f‪-‮⁦-⁩]/.test(s)) bad.push(`${k}: control character`);
      }
    }
    expect(bad).toEqual([]);
  });
});
