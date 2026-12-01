/**
 * 0.13.0: the wallet's words and formats.
 *
 * Every visible string lives in one English table (src/strings/en.json, typed through this module) under a
 * stable key; translator notes are in src/strings/en.notes.json. t(key, vars) fills in {names}, picks a plural
 * form with Intl.PluralRules when the entry is an object of CLDR categories (zero/one/two/few/many/other; the
 * count is vars.n), and dates, times and counts are written with Intl in the chosen language.
 *
 * Other languages are separate JSON files (locales/<code>-<hash>.json in the built app), fetched on demand
 * from this site only and accepted only when their SHA-256 matches the value compiled into this (SRI-pinned)
 * bundle by build.mjs. A file that fails is refused and English is used. Each entry is checked again here
 * (shape, placeholders, length, no control or bidi-override characters, no markup); an entry that fails, or a
 * key the file does not have, falls back to English for that key only.
 *
 * Text from a translation only ever reaches the page as text: through t() into text nodes and attribute
 * values set by the DOM helpers (ui/dom.ts never uses innerHTML). test/i18n-hostile.test.ts proves it.
 *
 * Never translated (the translate script verifies it): the recovery words and their entry, the typed word
 * MAINNET, addresses, transaction ids, DOGE amounts (always Latin digits and a dot), "DOGE", "Dogecoin",
 * "DogeJS", URLs and {placeholders}.
 */
import EN_JSON from '../strings/en.json';
import { LANGUAGES, PSEUDO_LANGUAGES, type LanguageInfo } from '../strings/languages.js';

export const EN = EN_JSON;
export type StringKey = keyof typeof EN;
export type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
export type PluralEntry = Partial<Record<PluralCategory, string>> & { other: string };
export type Entry = string | PluralEntry;
export type Table = Partial<Record<string, Entry>>;
export type Vars = Record<string, string | number | bigint | undefined>;

/** The locale files of this build: code -> file name (content-hashed) and SHA-256. Set by build.mjs. */
declare const __LOCALES__: Record<string, { file: string; sha256: string }> | undefined;
let BUILT: Record<string, { file: string; sha256: string }> = typeof __LOCALES__ === 'object' && __LOCALES__ ? __LOCALES__ : {};

/** Preference key (with the other non-secret `ui:` choices). Absent = follow the browser's languages. */
export const LANGUAGE_KEY = 'ui:language';
/** Where people suggest corrections to a translation. */
export const TRANSLATION_REPO_URL = 'https://github.com/DogeJS-Dev/wallet/blob/main/docs/TRANSLATING.md';
const CATEGORIES: readonly PluralCategory[] = ['zero', 'one', 'two', 'few', 'many', 'other'];
const RTL = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'sd']);
/** First-strong isolate / pop directional isolate: keeps an inserted value (amount, address) in its own direction. */
const FSI = '⁨';
const PDI = '⁩';

let locale = 'en';
let table: Table = {};
let english = false; // "Show in English" on a safety screen
let plural = new Intl.PluralRules('en');
let numFmt: Intl.NumberFormat | null = null;
const listeners = new Set<() => void>();
const loaded = new Map<string, Table>();

/** Languages this build can show: English first, then the list order, only those with a locale file. */
export function availableLanguages(): LanguageInfo[] {
  return [...LANGUAGES, ...PSEUDO_LANGUAGES].filter((l) => l.code === 'en' || BUILT[l.code] !== undefined || loaded.has(l.code));
}
export function languageInfo(code: string): LanguageInfo | undefined {
  return [...LANGUAGES, ...PSEUDO_LANGUAGES].find((l) => l.code === code);
}
export function getLocale(): string {
  return english ? 'en' : locale;
}
/** The language chosen (even while "Show in English" is on). */
export function chosenLocale(): string {
  return locale;
}
export function isRtl(code = getLocale()): boolean {
  return RTL.has(code.split('-')[0] as string);
}
export function dirOf(code = getLocale()): 'rtl' | 'ltr' {
  return languageInfo(code)?.rtl || isRtl(code) ? 'rtl' : 'ltr';
}
export function onLanguageChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/* ------------------------------------------------------------------ checking a locale file */

const BAD_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩﻿]/;
const MARKUP = /<\s*\/?\s*[A-Za-z!?]|&[#A-Za-z0-9]+;|javascript:/i;
const placeholders = (s: string): string[] => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string).sort();
const sameSet = (a: string[], b: string[]) => {
  const x = [...new Set(a)];
  const y = [...new Set(b)];
  return x.length === y.length && x.every((v, i) => v === y[i]);
};
function englishForms(e: Entry): string[] {
  return typeof e === 'string' ? [e] : Object.values(e).filter((v): v is string => typeof v === 'string');
}
/** One string of a translation is acceptable for the English `en` it stands for. */
function okText(s: unknown, en: string): s is string {
  if (typeof s !== 'string' || s.length === 0) return false;
  if (s.length > Math.max(400, en.length * 4)) return false;
  if (BAD_CHARS.test(s) || MARKUP.test(s)) return false;
  return true;
}

/**
 * Keeps only the entries of `raw` that are safe to show for `code`; everything else falls back to English.
 * Exported for tests and for the build's own check (scripts/i18n-check.mjs applies the same rules and more).
 */
export function sanitizeTable(raw: unknown, code: string): { table: Table; dropped: string[] } {
  const out: Table = {};
  const dropped: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { table: out, dropped: ['(not an object)'] };
  let cats: string[] = ['one', 'other'];
  try {
    cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories as string[];
  } catch {
    /* unknown to this browser: CLDR's own forms are still accepted below */
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const en = (EN as Record<string, Entry>)[k];
    if (en === undefined || k === '__proto__') {
      dropped.push(k);
      continue;
    }
    const enPh = placeholders(englishForms(en).join(' '));
    if (typeof en === 'string') {
      if (okText(v, en) && sameSet(placeholders(v), enPh)) out[k] = v;
      else dropped.push(k);
      continue;
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      dropped.push(k);
      continue;
    }
    const forms: PluralEntry = { other: '' };
    let good = true;
    for (const [c, s] of Object.entries(v as Record<string, unknown>)) {
      if (!CATEGORIES.includes(c as PluralCategory) || !okText(s, en.other)) good = false;
      else {
        // {n} may be left out of a form that names one exact number ("one" in some languages: "a payment").
        const ph = placeholders(s);
        if (!ph.every((p) => enPh.includes(p))) good = false;
        forms[c as PluralCategory] = s;
      }
    }
    if (!good || !forms.other || !cats.filter((c) => c !== 'zero').every((c) => typeof forms[c as PluralCategory] === 'string' || c === 'other')) {
      dropped.push(k);
      continue;
    }
    out[k] = forms;
  }
  return { table: out, dropped };
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Fetches and checks the locale file of `code`. Resolves to the table, or undefined when this build has no
 * file for it, it could not be fetched (offline and not cached) or its SHA-256 does not match this build.
 */
export async function loadLocale(code: string, fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<Table | undefined> {
  if (code === 'en') return {};
  const hit = loaded.get(code);
  if (hit) return hit;
  const f = BUILT[code];
  if (!f || !/^[a-zA-Z0-9-]+\.json$/.test(f.file)) return undefined;
  try {
    const res = await fetcher(`locales/${f.file}`, { credentials: 'omit', cache: 'default' });
    if (!res.ok) return undefined;
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 4_000_000 || (await sha256Hex(buf)) !== f.sha256) return undefined;
    const { table: tbl } = sanitizeTable(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf)), code);
    loaded.set(code, tbl);
    return tbl;
  } catch {
    return undefined;
  }
}

/** Tests and the pseudo-locale tooling: installs a table without fetching (still sanitized unless `raw`). */
export function installTable(code: string, raw: unknown, opts: { unchecked?: boolean } = {}): Table {
  const tbl = opts.unchecked ? (raw as Table) : sanitizeTable(raw, code).table;
  loaded.set(code, tbl);
  return tbl;
}

/** The language to use when nothing was chosen: the first of the browser's languages this build has. */
export function pickFromBrowser(languages: readonly string[] | undefined): string {
  const have = availableLanguages().map((l) => l.code);
  for (const raw of languages ?? []) {
    const tag = String(raw);
    const lower = tag.toLowerCase();
    // Chinese: Traditional for zh-Hant, zh-TW, zh-HK, zh-MO; Simplified otherwise.
    if (lower.startsWith('zh')) {
      const trad = /hant|-tw|-hk|-mo/.test(lower);
      const c = trad ? 'zh-Hant' : 'zh';
      if (have.includes(c)) return c;
      continue;
    }
    if (lower === 'no' || lower.startsWith('nb') || lower.startsWith('nn') || lower.startsWith('no-')) {
      if (have.includes('nb')) return 'nb';
      continue;
    }
    if (lower.startsWith('fil')) {
      if (have.includes('tl')) return 'tl';
      continue;
    }
    if (lower.startsWith('iw')) {
      if (have.includes('he')) return 'he';
      continue;
    }
    if (have.includes(tag)) return tag;
    const base = lower.split('-')[0] as string;
    if (base === 'en') return 'en';
    if (have.includes(base)) return base;
  }
  return 'en';
}

/** Switches the language (loading its file first). Resolves false, keeping the current one, when it cannot. */
export async function setLanguage(code: string, fetcher?: Fetcher): Promise<boolean> {
  const tbl = code === 'en' ? {} : await loadLocale(code, fetcher);
  if (!tbl) return false;
  locale = code;
  table = tbl;
  english = false;
  plural = new Intl.PluralRules(intlLocale(code));
  numFmt = null;
  for (const fn of [...listeners]) fn();
  return true;
}

/** "Show in English" on a safety screen (cleared when the screen is left). */
export function setShowEnglish(on: boolean): void {
  english = on && locale !== 'en';
  plural = new Intl.PluralRules(intlLocale(getLocale()));
  numFmt = null;
}
export function showingEnglish(): boolean {
  return english;
}

/** The locale for Intl: Latin digits always (amounts and counts read the same in every language). */
export function intlLocale(code = getLocale()): string {
  const base = code === 'zh' ? 'zh-Hans' : code;
  try {
    return Intl.getCanonicalLocales(`${base}-u-nu-latn`)[0] as string;
  } catch {
    return 'en';
  }
}
/** For dates: the device's own format in English (as before 0.13.0), else the chosen language. */
function dateLocale(): string | undefined {
  return getLocale() === 'en' ? undefined : intlLocale();
}

/* ------------------------------------------------------------------ t() */

/** Recently produced texts and how they were made, so a language switch can rewrite them in place. */
const registry = new Map<string, { key: StringKey; vars: Vars | undefined }>();
const REGISTRY_MAX = 6000;
/**
 * 0.14.0: texts shown in English because the chosen language does not have that key (a string held back for
 * review, or a key added after the last translation run). The DOM helpers mark them lang="en".
 */
const fallbacks = new Set<string>();
const LETTERS = /\p{L}{2}/u;

/** 0.14.0: `s` is English shown in place of a missing translation (never true while the page is in English). */
export function isEnglishFallback(s: string): boolean {
  return getLocale() !== 'en' && fallbacks.has(s);
}

function lookup(key: StringKey): { e: Entry; translated: boolean } {
  if (!english) {
    const v = table[key];
    if (v !== undefined) return { e: v, translated: true };
  }
  return { e: (EN as Record<string, Entry>)[key] as Entry, translated: false };
}

/** A translation keeps the English entry's leading and trailing spaces (fragments joined in code need them). */
function edges(key: StringKey, s: string): string {
  const en = (EN as Record<string, Entry>)[key];
  const ref = typeof en === 'string' ? en : en?.other ?? '';
  const lead = /^\s*/.exec(ref)?.[0] ?? '';
  const trail = /\s*$/.exec(ref)?.[0] ?? '';
  return lead + s.trim() + trail;
}

/** The text for `key`, with {names} filled in. A plural entry is chosen by `vars.n`. Missing key: the key itself. */
export function t(key: StringKey, vars?: Vars): string {
  const { e, translated } = lookup(key);
  if (e === undefined) return String(key);
  let s: string;
  if (typeof e === 'string') s = e;
  else {
    const n = Number(vars?.n ?? 0);
    const cat = (n === 0 && e.zero !== undefined ? 'zero' : plural.select(n)) as PluralCategory;
    s = e[cat] ?? e.other;
  }
  if (translated) s = edges(key, s);
  if (vars) {
    const iso = dirOf() === 'rtl';
    s = s.replace(/\{(\w+)\}/g, (m, k: string) => {
      if (!(k in vars)) return m;
      const v = vars[k] as string | number | bigint | undefined;
      const text = k === 'n' && typeof v === 'number' ? fmtNum(v) : String(v);
      // In a right-to-left language every inserted value (amount, address, name) is isolated so it can
      // never reorder the sentence around it, or be reordered by it.
      return iso && text !== '' ? FSI + text + PDI : text;
    });
  }
  if (registry.size >= REGISTRY_MAX) registry.delete(registry.keys().next().value as string);
  registry.set(s, { key, vars });
  if (!translated && !english && locale !== 'en' && LETTERS.test(s)) {
    if (fallbacks.size >= REGISTRY_MAX) fallbacks.clear();
    fallbacks.add(s);
  }
  return s;
}

/** English, whatever the chosen language (for the "Show in English" originals and tests). */
export function tEn(key: StringKey, vars?: Vars): string {
  const keep = english;
  english = true;
  const p = plural;
  plural = new Intl.PluralRules('en');
  try {
    return t(key, vars);
  } finally {
    english = keep;
    plural = p;
  }
}

/**
 * Rewrites, in place, every text node and text attribute under `root` that t() produced, in the current
 * language. Nothing is rebuilt: inputs keep what was typed and a payment being reviewed or sent stays as it is.
 * Returns how many texts changed.
 */
export function retranslate(root: Node): number {
  let changed = 0;
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, 0x1 | 0x4); // elements and text
  const attrs = ['aria-label', 'title', 'placeholder', 'alt'];
  // Names and data are never rewritten: translate="no" (the brand) and .mono (addresses, ids, URLs).
  const keep = (x: Node) => !!(x.nodeType === 1 ? (x as Element) : x.parentElement)?.closest('[translate="no"], .mono');
  for (let n: Node | null = walker.currentNode; n; n = walker.nextNode()) {
    if (keep(n)) continue;
    if (n.nodeType === 3) {
      const was = (n as Text).data;
      const r = registry.get(was);
      if (r) {
        const now = t(r.key, r.vars);
        if (now !== was) {
          (n as Text).data = now;
          changed++;
        }
        markFallback(n as Text, now);
      }
    } else if (n.nodeType === 1) {
      const el = n as Element;
      for (const a of attrs) {
        const was = el.getAttribute(a);
        const r = was === null ? undefined : registry.get(was);
        if (r) {
          const now = t(r.key, r.vars);
          if (now !== was) {
            el.setAttribute(a, now);
            changed++;
          }
        }
      }
    }
  }
  return changed;
}

/** 0.14.0: keeps the lang="en" mark of a text node right after its text changed language. */
function markFallback(n: Text, now: string): void {
  const p = n.parentElement;
  const fb = isEnglishFallback(now);
  if (p?.classList.contains('en-fallback')) {
    if (fb) {
      p.lang = 'en';
      p.dir = 'ltr';
    } else {
      p.removeAttribute('lang');
      p.removeAttribute('dir');
    }
  } else if (fb && p && !p.matches('option, title, textarea, style, script')) {
    const s = n.ownerDocument.createElement('span');
    s.className = 'en-fallback';
    s.lang = 'en';
    s.dir = 'ltr';
    p.insertBefore(s, n);
    s.append(n);
  }
}

/**
 * Module-level tables of text (step names, titles) evaluated each time they are read, so they follow the
 * language. `lazy(() => ({ a: t('x') }))` behaves like the object (or array) it returns.
 */
export function lazy<T extends object>(make: () => T): T {
  return new Proxy(make(), {
    get: (_t, p) => {
      const v = make();
      const r = Reflect.get(v, p, v) as unknown;
      return typeof r === 'function' ? (r as (...a: unknown[]) => unknown).bind(v) : r;
    },
    has: (_t, p) => Reflect.has(make(), p),
    ownKeys: () => Reflect.ownKeys(make()),
    getOwnPropertyDescriptor: (_t, p) => Reflect.getOwnPropertyDescriptor(make(), p),
  });
}

/* ------------------------------------------------------------------ formats */

/**
 * A count: "1,234" in English (as before); in other languages Latin digits WITHOUT a thousands separator, so a
 * "1.234" or "1,234" can never be mistaken for a decimal amount next to DOGE amounts (which always use a dot).
 */
export function fmtNum(n: number): string {
  numFmt ??= getLocale() === 'en' ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }) : new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 2, useGrouping: false });
  return numFmt.format(n);
}
/** "2:05 PM" */
export function fmtTime(ms: number, opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }): string {
  return new Date(ms).toLocaleTimeString(dateLocale() ?? [], opts);
}
/** "Nov 27" (or with the year). */
export function fmtDate(ms: number, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }): string {
  return new Date(ms).toLocaleDateString(dateLocale() ?? [], opts);
}
/** "Nov 27, 2026, 2:05 PM" */
export function fmtDateTime(ms: number, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  return new Date(ms).toLocaleString(dateLocale() ?? [], opts);
}

/** Test helper: the locale files "built" into this app (normally set by build.mjs). */
export function setBuiltLocalesForTests(map: Record<string, { file: string; sha256: string }>): void {
  BUILT = map;
}

/** Test helper: back to English with nothing loaded. */
export function resetI18nForTests(): void {
  BUILT = {};
  locale = 'en';
  table = {};
  english = false;
  plural = new Intl.PluralRules('en');
  numFmt = null;
  loaded.clear();
  registry.clear();
  fallbacks.clear();
  listeners.clear();
}
