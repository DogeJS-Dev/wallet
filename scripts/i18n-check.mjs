// Checks for translations (no dependencies; Node 20+). Used by scripts/translate.mjs (every returned string and
// `--check`), by build.mjs (a locale file is built into the app only if it passes) and by the unit tests.
//
// A project is described by a small JSON config (translate.config.json in wallet): where the English
// table, the translator notes, the translation guide (protected terms, glossary, safety-critical keys) and the
// language list are, and where the locale files go. The same checks work for any table in this format (the
// Shop would need a JSON export of its table and notes; see docs/TRANSLATING.md).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
/** Control characters (except tab/newline), bidi marks, embeddings, overrides and isolates, BOM. */
export const BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩﻿]/;
/** Anything that reads as markup or a script URL. */
export const MARKUP = /<\s*\/?\s*[A-Za-z!?]|&[#A-Za-z0-9]+;|javascript:|\]\(|\*\*|`/i;
/** Digits other than 0-9 (the app writes amounts and numbers with Latin digits in every language). */
const OTHER_DIGITS = /(?![0-9])\p{Nd}/u;

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

/** Loads a project from its config file. Paths in the config are relative to the config file. */
export function loadProject(configPath) {
  const cfgPath = resolve(configPath);
  const cfg = readJson(cfgPath);
  const base = dirname(cfgPath);
  const at = (p) => (isAbsolute(p) ? p : join(base, p));
  const en = readJson(at(cfg.source));
  const notes = existsSync(at(cfg.notes)) ? readJson(at(cfg.notes)) : {};
  const guide = readJson(at(cfg.guide));
  const languages = readJson(at(cfg.languages));
  return { cfg, base, en, notes, guide, languages, outDir: at(cfg.out), name: cfg.name ?? 'app' };
}

export const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
const uniqSorted = (a) => [...new Set(a)].sort();
const formsOf = (v) => (typeof v === 'string' ? [v] : Object.values(v ?? {}).filter((x) => typeof x === 'string'));

/** CLDR plural categories of a language, as this Node's Intl knows them. */
export function pluralCategories(code) {
  try {
    return new Intl.PluralRules(code).resolvedOptions().pluralCategories;
  } catch {
    return ['one', 'other'];
  }
}

/** SHA-256 (hex, 16 chars) of an English entry: the "source hash" that tells when a key must be translated again. */
export function sourceHash(entry) {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 16);
}

/** The protected terms and patterns that occur in an English text (each must appear unchanged in a translation). */
export function protectedIn(text, guide) {
  const out = [];
  for (const term of guide.protected ?? []) {
    const re = new RegExp(`(^|[^A-Za-z0-9])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^A-Za-z0-9])`);
    if (re.test(text)) out.push(term);
  }
  for (const p of guide.protectedPatterns ?? []) for (const m of text.matchAll(new RegExp(p, 'g'))) out.push(m[0]);
  return uniqSorted(out);
}

/** Numbers written in the English text (0.01, 24, 6): they must appear, with Latin digits, in the translation. */
export const numbersIn = (text) => uniqSorted([...text.replace(/\{\w+\}/g, ' ').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]));

/**
 * Problems of one translated entry (empty array: acceptable). `value` is a string, or for a plural key an object
 * of the language's CLDR categories.
 */
export function checkEntry(code, key, value, project, opts = {}) {
  const { en, guide } = project;
  const src = en[key];
  const problems = [];
  if (src === undefined) return ['not a key of the English table'];
  const plural = typeof src !== 'string';
  const srcForms = formsOf(src);
  const srcPh = uniqSorted(srcForms.flatMap(placeholders));
  let forms;
  if (plural) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ['must be an object of plural forms'];
    const cats = pluralCategories(code);
    for (const c of Object.keys(value)) if (!CATEGORIES.includes(c)) problems.push(`unknown plural category "${c}"`);
    for (const c of cats) if (typeof value[c] !== 'string') problems.push(`plural form "${c}" is missing (${code} uses ${cats.join(', ')})`);
    for (const c of Object.keys(value)) if (CATEGORIES.includes(c) && !cats.includes(c) && c !== 'zero') problems.push(`plural form "${c}" is not used by ${code}`);
    forms = Object.entries(value).filter(([c, v]) => CATEGORIES.includes(c) && typeof v === 'string');
    const other = typeof value.other === 'string' ? value.other : '';
    // Every form keeps every placeholder except {n}, which only "other" must keep ("one" may say "a payment").
    for (const [c, s] of forms) {
      const ph = uniqSorted(placeholders(s));
      const extra = ph.filter((p) => !srcPh.includes(p));
      const lost = srcPh.filter((p) => p !== 'n' && !ph.includes(p));
      if (extra.length) problems.push(`form "${c}": unknown placeholder ${extra.map((p) => `{${p}}`).join(' ')}`);
      if (lost.length) problems.push(`form "${c}": placeholder ${lost.map((p) => `{${p}}`).join(' ')} is missing`);
    }
    if (srcPh.includes('n') && !placeholders(other).includes('n')) problems.push('form "other" must contain {n}');
    forms = forms.map(([, s]) => s);
  } else {
    if (typeof value !== 'string') return ['must be a string'];
    forms = [value];
    const ph = uniqSorted(placeholders(value));
    if (ph.join() !== srcPh.join()) problems.push(`placeholders differ: English has ${srcPh.map((p) => `{${p}}`).join(' ') || 'none'}, translation has ${ph.map((p) => `{${p}}`).join(' ') || 'none'}`);
  }
  const srcAll = srcForms.join('\n');
  for (const s of forms) {
    if (s.trim() === '') problems.push('empty');
    if (BAD_CHARS.test(s)) problems.push('contains a control, invisible or text-direction character');
    if (MARKUP.test(s)) problems.push('contains markup (HTML, markdown or a script URL)');
    if (/\n/.test(s) && !/\n/.test(srcAll)) problems.push('contains a line break the English does not have');
    if (OTHER_DIGITS.test(s)) problems.push('uses digits other than 0-9 (amounts and numbers stay in Latin digits)');
    for (const term of protectedIn(srcAll, guide)) if (!s.includes(term)) problems.push(`protected term "${term}" must appear unchanged`);
    for (const num of numbersIn(srcAll)) if (!s.replace(/\{\w+\}/g, ' ').includes(num)) problems.push(`the number ${num} must appear unchanged`);
    // {placeholder}s count as their English length on both sides (the app fills them in).
    const len = (x) => x.replace(/\{\w+\}/g, 'xxxx').trim().length;
    const srcLen = Math.max(...srcForms.map(len));
    const lenS = len(s);
    if (srcLen >= 12 && lenS < srcLen * 0.15) problems.push(`too short (${lenS} characters for ${srcLen} in English)`);
    if (lenS > srcLen * 3 + 30) problems.push(`too long (${lenS} characters for ${srcLen} in English)`);
    const allowed = (guide.allowIdentical ?? []).includes(key) || opts.allowIdentical;
    const letters = s.replace(/\{\w+\}/g, '').replace(/[^\p{L}]/gu, '');
    if (!allowed && letters.length >= 20 && srcForms.some((f) => f.trim() === s.trim())) problems.push('identical to the English (not translated?)');
  }
  return uniqSorted(problems);
}

/**
 * Checks a whole locale table: every entry is checked; keys missing from the table are listed (they fall back to
 * English in the app), keys that are not in the English table are problems.
 */
export function checkLocale(code, table, project) {
  const problems = [];
  if (!table || typeof table !== 'object' || Array.isArray(table)) return { problems: [{ key: '(file)', issue: 'not a JSON object' }], missing: Object.keys(project.en), coverage: 0 };
  for (const [k, v] of Object.entries(table)) for (const issue of checkEntry(code, k, v, project)) problems.push({ key: k, issue });
  const missing = Object.keys(project.en).filter((k) => !(k in table));
  const coverage = 1 - missing.length / Object.keys(project.en).length;
  return { problems, missing, coverage };
}

/** The language codes of the project (English excluded). */
export const targetCodes = (project) => project.languages.map((l) => l.code).filter((c) => c !== 'en');
