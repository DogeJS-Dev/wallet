#!/usr/bin/env node
// Builds two pseudo-locales from the English table, for testing only (never shipped; build.mjs takes them only
// with --test-locales in a TEST build):
//   en-XA  accented and about 40% longer, in brackets: shows text that was not moved to the table, clipped
//          buttons and layouts that break with long languages (German, Finnish).
//   ar-XB  right to left: Latin letters replaced by Hebrew letters (strong right-to-left characters, no
//          direction-control characters), every plural form Arabic uses (zero, one, two, few, many, other).
// Placeholders, protected terms (DOGE, MAINNET, URLs...), numbers and edge spaces stay exactly as in English, so
// both pass `translate.mjs --check`.
//
//   node scripts/pseudo-locales.mjs OUT_DIR      (writes OUT_DIR/en-XA.json and OUT_DIR/ar-XB.json)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProject, pluralCategories, protectedIn } from './i18n-check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ACCENT = { a: 'ȧ', b: 'ƀ', c: 'ç', d: 'ḓ', e: 'ḗ', f: 'ƒ', g: 'ɠ', h: 'ħ', i: 'ī', j: 'ĵ', k: 'ķ', l: 'ŀ', m: 'ḿ', n: 'ƞ', o: 'ǿ', p: 'ƥ', q: 'ɋ', r: 'ř', s: 'ş', t: 'ŧ', u: 'ŭ', v: 'ṽ', w: 'ẇ', x: 'ẋ', y: 'ẏ', z: 'ẑ', A: 'Ȧ', B: 'Ɓ', C: 'Ç', D: 'Ḓ', E: 'Ḗ', F: 'Ƒ', G: 'Ɠ', H: 'Ħ', I: 'Ī', J: 'Ĵ', K: 'Ķ', L: 'Ŀ', M: 'Ḿ', N: 'Ƞ', O: 'Ǿ', P: 'Ƥ', Q: 'Ɋ', R: 'Ř', S: 'Ş', T: 'Ŧ', U: 'Ŭ', V: 'Ṽ', W: 'Ẇ', X: 'Ẋ', Y: 'Ẏ', Z: 'Ẑ' };
const HEBREW = 'אבגדהוזחטיכלמנסעפצקרשתךםןף';

/** Splits a text into [kept, changeable] runs: placeholders, protected terms and numbers are kept. */
function runs(text, guide) {
  const keep = [...protectedIn(text, guide), '\\{\\w+\\}', '\\d+(?:\\.\\d+)?'];
  const re = new RegExp(keep.map((k) => (k.startsWith('\\') ? k : k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('|'), 'g');
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push([false, text.slice(last, m.index)]);
    out.push([true, m[0]]);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push([false, text.slice(last)]);
  return out;
}

function accented(text, guide) {
  const body = runs(text.trim(), guide).map(([k, s]) => (k ? s : s.replace(/[A-Za-z]/g, (c) => ACCENT[c] ?? c))).join('');
  const pad = '~'.repeat(Math.max(2, Math.round(text.trim().length * 0.4)));
  return `[${body} ${pad}]`;
}

function rtl(text, guide) {
  return runs(text.trim(), guide)
    .map(([k, s]) => (k ? s : s.replace(/[A-Za-z]/g, (c) => HEBREW[(c.toLowerCase().charCodeAt(0) - 97) % HEBREW.length])))
    .join('');
}

export function makePseudo(project) {
  const out = { 'en-XA': {}, 'ar-XB': {} };
  for (const [k, v] of Object.entries(project.en)) {
    if (typeof v === 'string') {
      out['en-XA'][k] = accented(v, project.guide);
      out['ar-XB'][k] = rtl(v, project.guide);
    } else {
      for (const [code, fn] of [['en-XA', accented], ['ar-XB', rtl]]) {
        const forms = {};
        for (const c of pluralCategories(code)) forms[c] = fn(c === 'one' && v.one ? v.one : v.other, project.guide);
        out[code][k] = forms;
      }
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = resolve(process.argv[2] ?? join(here, '../.pseudo-locales'));
  const project = loadProject(join(here, '../translate.config.json'));
  mkdirSync(dir, { recursive: true });
  for (const [code, table] of Object.entries(makePseudo(project))) writeFileSync(join(dir, `${code}.json`), JSON.stringify(table, null, 1) + '\n');
  console.log(`pseudo-locales en-XA, ar-XB -> ${dir}`);
}
