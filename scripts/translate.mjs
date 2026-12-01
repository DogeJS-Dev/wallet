#!/usr/bin/env node
// Translates the wallet's English string table into other languages with the Claude API (Anthropic Messages
// API), checks every string, has the safety-critical ones reviewed by a second, independent request, and writes
// locales/<code>.json + locales/<code>.meta.json. Node 20+, no dependencies (plain fetch).
//
// The key comes ONLY from the ANTHROPIC_API_KEY environment variable. It is never printed, logged or written to a
// file, and the script refuses to run if anything that looks like a key is on the command line.
//
// Quick start (docs/TRANSLATING.md has the full guide):
//   node scripts/translate.mjs --dry-run --all        plan, request count and cost estimate; no network call
//   node scripts/translate.mjs --lang es,fr           translate two languages
//   node scripts/translate.mjs --all                  all languages of src/strings/languages.json
//   node scripts/translate.mjs --check                check the existing locale files (offline)
//
// Options:
//   --lang a,b | --all     languages (codes from the language list); default: none (prints help)
//   --model ID             model (default below, from the current Claude API docs; checked 2026-11-30)
//   --concurrency N        languages translated at the same time (default 4)
//   --batch-keys N         keys per request (default 40)
//   --batch                first pass through the Message Batches API (half price, results within 24 hours,
//                          usually within an hour); re-run the same command to collect the results
//   --no-review            skip the review of the safety-critical strings (not recommended)
//   --retries N            retries for keys that fail the checks (default 2)
//   --timeout MS           per request (default 180000)
//   --check                check locale files only (offline; exit 1 on any problem)
//   --dry-run              print the plan and an estimate; no network call
//   --apply-reviews        move review entries marked "accept": true into the locale files (offline)
//   --config PATH          project config (default: translate.config.json next to this folder)
//   --api-base URL         API address (default https://api.anthropic.com; tests use a local fake)
//
// Endpoint, headers, model IDs, structured outputs, batches and errors follow the Claude API documentation at
// docs.claude.com / platform.claude.com, read on 2026-11-30: POST /v1/messages with x-api-key, anthropic-version
// 2026-10-21 and content-type headers; JSON output through output_config.format {type: "json_schema"};
// POST /v1/messages/batches with requests [{custom_id, params}], polled until processing_status "ended", then
// results_url (JSONL); errors {type: "error", error: {type, message}}, 429 rate_limit_error and 529
// overloaded_error retried after retry-after or with backoff, x-should-retry respected.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEntry, checkLocale, loadProject, placeholders, pluralCategories, protectedIn, sourceHash, targetCodes } from './i18n-check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MODEL = 'claude-opus-5-5'; // "If you're unsure which model to use, start with Claude Opus 5.5" (models overview, 2026-11-30)
export const API_VERSION = '2026-10-21';
/** USD per million tokens (pricing page, 2026-11-30); used only for the estimate. */
const PRICES = {
  'claude-opus-5-5': { in: 4, out: 20 },
  'claude-sonnet-5-5': { in: 2, out: 10 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5 },
  'claude-fable-5-2': { in: 8, out: 40 },
};

/** Script and variety for languages where that is a real choice (passed to the model). */
const HINTS = {
  zh: 'Simplified Chinese characters (mainland China usage).',
  'zh-Hant': 'Traditional Chinese characters (Taiwan usage).',
  pt: 'Neutral Portuguese; where Brazil and Portugal differ, use Brazilian usage.',
  es: 'Neutral international Spanish (no regional slang; "usted" or "tú" consistently, as consumer apps do).',
  ar: 'Modern Standard Arabic.',
  sr: 'Serbian in Cyrillic script.',
  bs: 'Bosnian in Latin script.',
  mn: 'Mongolian in Cyrillic script.',
  kk: 'Kazakh in Cyrillic script.',
  ky: 'Kyrgyz in Cyrillic script.',
  tg: 'Tajik in Cyrillic script.',
  uz: 'Uzbek in Latin script.',
  az: 'Azerbaijani in Latin script.',
  ku: 'Northern Kurdish (Kurmanji) in Latin script.',
  sd: 'Sindhi in Perso-Arabic script.',
  pa: 'Punjabi in Gurmukhi script.',
  nb: 'Norwegian Bokmål.',
  tl: 'Tagalog / Filipino as used in apps in the Philippines.',
  ms: 'Standard Malay (Malaysia).',
  ha: 'Hausa in Latin (Boko) script.',
  om: 'Afaan Oromoo in Latin (Qubee) script.',
  so: 'Somali in Latin script.',
  ht: 'Haitian Creole.',
  ny: 'Chichewa (Nyanja).',
};

/* ------------------------------------------------------------------ small helpers */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
function writeJsonAtomic(p, v) {
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v, null, 1) + '\n');
  renameSync(tmp, p);
}
const sortObj = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
const today = () => new Date().toISOString().slice(0, 10);

/** Anything on the command line that looks like an API key: the script refuses to run (keys go in the environment). */
export function keyInArgv(argv) {
  return argv.some((a) => /^--?(api-?key|key|token|x-api-key)(=|$)/i.test(a) || /sk-ant-/i.test(a) || /^[A-Za-z0-9_-]{60,}$/.test(a));
}

export function parseArgs(argv) {
  const o = { terms: true, lang: [], all: false, model: DEFAULT_MODEL, concurrency: 4, batchKeys: 40, batch: false, review: true, retries: 2, timeout: 180_000, check: false, dryRun: false, applyReviews: false, config: join(here, '../translate.config.json'), apiBase: 'https://api.anthropic.com', help: false, pollMs: 30_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--lang') o.lang = val().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--all') o.all = true;
    else if (a === '--model') o.model = val();
    else if (a === '--concurrency') o.concurrency = Math.max(1, Math.min(16, Number(val()) || 4));
    else if (a === '--batch-keys') o.batchKeys = Math.max(1, Math.min(200, Number(val()) || 40));
    else if (a === '--batch') o.batch = true;
    else if (a === '--no-terms') o.terms = false;
    else if (a === '--no-review') o.review = false;
    else if (a === '--retries') o.retries = Math.max(0, Math.min(5, Number(val()) || 0));
    else if (a === '--timeout') o.timeout = Math.max(100, Number(val()) || 180_000);
    else if (a === '--poll-ms') o.pollMs = Math.max(10, Number(val()) || 30_000);
    else if (a === '--check') o.check = true;
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--apply-reviews') o.applyReviews = true;
    else if (a === '--accept-flagged') (o.applyReviews = true), (o.acceptFlagged = true); // put every flagged string in as translated; the reviewer's note is kept in the meta file for people to check later
    else if (a === '--config') o.config = resolve(val());
    else if (a === '--api-base') o.apiBase = val().replace(/\/+$/, '');
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown option ${a} (see --help)`);
  }
  const u = new URL(o.apiBase);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname))) throw new Error('--api-base must be https (or http on localhost for tests)');
  return o;
}

/* ------------------------------------------------------------------ files of one language */

function paths(project, code) {
  return {
    locale: join(project.outDir, `${code}.json`),
    meta: join(project.outDir, `${code}.meta.json`),
    review: join(project.outDir, 'review', `${code}.json`),
  };
}
function loadLang(project, code) {
  const p = paths(project, code);
  const table = readJson(p.locale, {});
  const meta = readJson(p.meta, { language: code, keys: {} });
  meta.keys ??= {};
  const review = readJson(p.review, { language: code, note: 'Safety-critical strings whose review found a problem. They are NOT in the locale file (the app shows English for them). Fix "proposed" if needed, set "accept": true, then run: node scripts/translate.mjs --apply-reviews', items: [] });
  return { p, table, meta, review };
}
function saveLang(state) {
  writeJsonAtomic(state.p.locale, sortObj(state.table));
  state.meta.keys = sortObj(state.meta.keys);
  writeJsonAtomic(state.p.meta, state.meta);
  if (state.review.items.length) writeJsonAtomic(state.p.review, state.review);
}

/** Keys that need a (new) translation: missing, English changed since, or no longer passing the checks. */
export function keysToTranslate(project, code, state) {
  const out = [];
  for (const [k, v] of Object.entries(project.en)) {
    const h = sourceHash(v);
    const pending = state.review.items.find((it) => it.key === k && it.src === h && !it.accept);
    if (pending) continue; // waits for a person (review file)
    const have = state.table[k];
    if (have === undefined || state.meta.keys[k]?.src !== h || checkEntry(code, k, have, project).length) out.push(k);
  }
  return out;
}

/** Splits keys into requests of at most `n` keys and about 6,000 English characters. */
export function chunk(project, keys, n) {
  const out = [];
  let cur = [];
  let size = 0;
  for (const k of keys) {
    const len = JSON.stringify(project.en[k]).length + (project.notes[k]?.length ?? 0);
    if (cur.length && (cur.length >= n || size + len > 9000)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(k);
    size += len;
  }
  if (cur.length) out.push(cur);
  return out;
}

/* ------------------------------------------------------------------ prompts */

function langLine(project, code) {
  const l = project.languages.find((x) => x.code === code);
  return `${l?.english ?? code} (${l?.name ?? code}, code ${code})${HINTS[code] ? `. ${HINTS[code]}` : ''}${l?.rtl ? ' This language is written right to left; write normally, the app handles direction.' : ''}`;
}

export function systemPrompt(project, code) {
  const g = project.guide;
  const cats = pluralCategories(code);
  return [
    `You translate the user interface of ${project.name} from English into ${langLine(project, code)}`,
    '',
    `About the product: ${g.product}`,
    '',
    'Rules:',
    ...g.rules.map((r) => `- ${r}`),
    `- Plural forms used by this language (CLDR): ${cats.join(', ')}. For a plural item you get one item per form, with ids like "key#few"; translate each as a complete text for that form.`,
    '',
    `Protected terms (copy exactly, never translate, transliterate or inflect): ${g.protected.join(', ')}.`,
    '',
    'Glossary (use one consistent term for each in your language):',
    ...Object.entries(g.glossary).map(([k, v]) => `- ${k}: ${v}`),
    ...termLines(project, code),
    '',
    'Answer only with the JSON object the schema asks for: one entry per id you were given, the text alone (no notes, no quotes around it).',
  ].join('\n');
}

/** The fixed words of a language (chosen once, kept in its meta file), so every request uses the same term for "wallet", "network fee"... */
function termLines(project, code) {
  const terms = readJson(paths(project, code).meta, {}).terms;
  if (!terms || !Object.keys(terms).length) return [];
  return ['', 'Fixed terms for this language. Use exactly these words for these ideas in every text (inflect them as grammar requires; never switch to a synonym):', ...Object.entries(terms).map(([k, v]) => `- ${k} = ${v}`)];
}

function termsRequest(project, code, model) {
  const ADDRESS = 'form of address';
  const names = [...Object.keys(project.guide.glossary), ADDRESS];
  const meaning = (n) => (n === ADDRESS ? 'how every text speaks to the person using the app: say in a few words which pronoun/verb form to use throughout (for example informal singular "tu" or formal "vous"); choose what friendly consumer apps in this language normally use; if the language has no such distinction answer "-"' : project.guide.glossary[n]);
  // Stay consistent with what is already translated (a sample of the existing locale file, if any).
  const existing = Object.entries(readJson(paths(project, code).locale, {})).filter(([, v]) => typeof v === 'string' && v.length > 40).slice(0, 400).filter((_, i) => i % 8 === 0).map(([k, v]) => ({ english: project.en[k], translation: v }));
  return {
    model,
    max_tokens: 8_000,
    thinking: { type: 'adaptive' },
    system: [{ type: 'text', text: systemPrompt(project, code) }],
    messages: [{ role: 'user', content: `Before translating the interface, choose the one word or short phrase you will use for each glossary term in ${langLine(project, code)} Pick the term that people who use crypto wallets in this language know best; where a term is normally left in English or as an abbreviation (such as PIN), keep it. Give only the term itself, in its dictionary form.\n\n${JSON.stringify(names.map((n) => ({ id: n, meaning: meaning(n) })), null, 1)}${existing.length ? `\n\nPart of the app is already translated. Choose the terms and the form of address that MOST of these existing texts use, so the rest matches them:\n${JSON.stringify(existing, null, 1)}` : ''}` }],
    output_config: {
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object', properties: { translations: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', enum: names }, text: { type: 'string' } }, required: ['id', 'text'], additionalProperties: false } } }, required: ['translations'], additionalProperties: false } },
    },
  };
}

/** Makes sure each language has its fixed terms before anything is translated. A failure is not fatal. */
async function ensureTerms(project, codes, opts, log) {
  const todo = codes.filter((c) => !readJson(paths(project, c).meta, {}).terms);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const code = todo[next++];
      if (!code) return;
      try {
        const { data } = parseMessage((await callRetrying(opts, 'POST', '/v1/messages', termsRequest(project, code, opts.model), log)).text);
        const terms = {};
        for (const t of data.translations ?? []) {
          const text = String(t.text ?? '').trim();
          if (text && text !== '-' && text.length <= 120 && !/[<>{}\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(text)) terms[t.id] = text;
        }
        const p = paths(project, code).meta;
        const meta = readJson(p, { language: code, keys: {} });
        meta.terms = terms;
        writeJsonAtomic(p, meta);
        log(`${code}: fixed terms chosen (${Object.keys(terms).length})`);
      } catch (e) {
        log(`${code}: could not choose fixed terms (${e.message}); translating without them`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, todo.length)) }, worker));
}

/** The ids of a request: a key, or key#category for each plural form of the language. */
export function idsFor(project, code, keys) {
  const ids = [];
  for (const k of keys) {
    const v = project.en[k];
    if (typeof v === 'string') ids.push(k);
    else for (const c of pluralCategories(code)) ids.push(`${k}#${c}`);
  }
  return ids;
}

function itemsFor(project, code, keys, problems = {}) {
  return keys.map((k) => {
    const v = project.en[k];
    const item = { id: k, english: v, note: project.notes[k] ?? '' };
    if (typeof v !== 'string') {
      item.id = undefined;
      item.ids = pluralCategories(code).map((c) => `${k}#${c}`);
      item.forms_needed = pluralCategories(code);
    }
    const ph = [...new Set((typeof v === 'string' ? [v] : Object.values(v)).flatMap(placeholders))];
    if (ph.length) item.placeholders = ph.map((p) => `{${p}}`);
    const prot = protectedIn(typeof v === 'string' ? v : Object.values(v).join('\n'), project.guide);
    if (prot.length) item.keep_exactly = prot;
    if (problems[k]) item.previous_attempt_problems = problems[k];
    return item;
  });
}

function translateRequest(project, code, keys, model, problems) {
  const ids = idsFor(project, code, keys);
  return {
    model,
    max_tokens: Math.min(32_000, 8_000 + Math.round(keys.reduce((n, k) => n + JSON.stringify(project.en[k]).length, 0) * 3)),
    thinking: { type: 'adaptive' }, // current models refuse "disabled"; effort "low" (below) keeps thinking short
    system: [{ type: 'text', text: systemPrompt(project, code), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: `Translate these ${ids.length} items into ${langLine(project, code)}\n\n${JSON.stringify(itemsFor(project, code, keys, problems), null, 1)}` }],
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { translations: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', enum: ids }, text: { type: 'string' } }, required: ['id', 'text'], additionalProperties: false } } },
          required: ['translations'],
          additionalProperties: false,
        },
      },
    },
  };
}

function reviewRequest(project, code, entries, model) {
  const items = entries.map(([k, v]) => ({ key: k, english: project.en[k], translation: v, note: project.notes[k] ?? '' }));
  return {
    model,
    max_tokens: Math.min(32_000, 8_000 + JSON.stringify(items).length * 2),
    thinking: { type: 'adaptive' }, // current models refuse "disabled"; effort "low" (below) keeps thinking short
    system: [
      {
        type: 'text',
        text: [
          `You are an independent reviewer of a translation into ${langLine(project, code)} for ${project.name}, a Dogecoin wallet.`,
          'These are safety-critical texts: recovery phrase warnings (anyone with the words can take the coins), payments that cannot be undone, network fees, switching to the network with real coins, deleting the wallet, phishing.',
          'For each item: translate the translation back into English as literally as you can, without looking at the English original first; then compare it with the English original.',
          'Verdict "ok" only if a reader of the translation would understand exactly the same thing, with the same strength of warning, the same amounts/roles, and nothing added or missing. Otherwise "problem", with a one-sentence issue in English.',
          'Answer only with the JSON object the schema asks for.',
        ].join('\n'),
      },
    ],
    messages: [{ role: 'user', content: JSON.stringify(items, null, 1) }],
    output_config: {
      effort: 'low',
      format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: { reviews: { type: 'array', items: { type: 'object', properties: { key: { type: 'string', enum: entries.map(([k]) => k) }, back_translation: { type: 'string' }, verdict: { type: 'string', enum: ['ok', 'problem'] }, issue: { type: 'string' } }, required: ['key', 'back_translation', 'verdict', 'issue'], additionalProperties: false } } },
          required: ['reviews'],
          additionalProperties: false,
        },
      },
    },
  };
}

/* ------------------------------------------------------------------ the API */

export class ApiError extends Error {
  constructor(message, { status, fatal = false, retryAfterMs } = {}) {
    super(message);
    this.status = status;
    this.fatal = fatal;
    this.retryAfterMs = retryAfterMs;
  }
}

/** One HTTP call to the API with the key from the environment. Never puts the key in an error or log line. */
async function call(opts, method, path, body) {
  const key = process.env.ANTHROPIC_API_KEY;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeout);
  let res;
  try {
    res = await fetch(`${opts.apiBase}${path}`, {
      method,
      headers: { 'x-api-key': key, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new ApiError(ctl.signal.aborted ? `timed out after ${opts.timeout} ms` : `network error (${e?.cause?.code ?? e?.name ?? 'fetch failed'})`);
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => '');
  if (res.ok) return { text, res };
  let type = '';
  let message = '';
  try {
    const j = JSON.parse(text);
    type = j?.error?.type ?? '';
    message = String(j?.error?.message ?? '').slice(0, 300);
  } catch {
    message = text.slice(0, 200);
  }
  const ra = Number(res.headers.get('retry-after'));
  const should = res.headers.get('x-should-retry');
  const retryable = should === 'false' ? false : should === 'true' || [408, 409, 429, 500, 502, 503, 504, 529].includes(res.status) || res.status >= 500;
  const hint = res.status === 401 ? ' (ANTHROPIC_API_KEY was refused: check that it is set correctly in this terminal)' : res.status === 403 ? ' (this key may not use this model)' : '';
  throw new ApiError(`HTTP ${res.status} ${type}: ${message}${hint}`, { status: res.status, fatal: !retryable, retryAfterMs: Number.isFinite(ra) && ra >= 0 ? ra * 1000 : undefined });
}

/** call() with polite retries: retry-after when given, else exponential backoff (1 s, 2 s, 4 s ... 60 s), bounded. */
async function callRetrying(opts, method, path, body, log) {
  const max = 6;
  for (let attempt = 1; ; attempt++) {
    try {
      return await call(opts, method, path, body);
    } catch (e) {
      if (!(e instanceof ApiError) || e.fatal || attempt >= max) throw e;
      const wait = Math.min(60_000, e.retryAfterMs ?? 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      log(`  ${e.message}; waiting ${(wait / 1000).toFixed(1)} s (attempt ${attempt} of ${max})`);
      await sleep(opts.fastRetry ? 5 : wait);
    }
  }
}

/** The JSON object from a Messages API response body (the text block). Throws on refusal, truncation or bad JSON. */
export function parseMessage(text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    throw new Error('the API answer was not JSON');
  }
  if (msg.stop_reason === 'refusal') throw new Error('the model declined this request');
  if (msg.stop_reason === 'max_tokens') throw new Error('the answer was cut off (max_tokens)');
  const block = (msg.content ?? []).find((b) => b.type === 'text');
  if (!block) throw new Error('the answer has no text');
  try {
    return { data: JSON.parse(block.text), usage: msg.usage ?? {} };
  } catch {
    throw new Error('the model did not return valid JSON');
  }
}

/** Turns returned {id, text} items into entries for `keys`; returns [entries, problems]. */
export function collect(project, code, keys, data) {
  const got = new Map();
  for (const it of Array.isArray(data?.translations) ? data.translations : []) if (it && typeof it.id === 'string' && typeof it.text === 'string') got.set(it.id, it.text.trim());
  const entries = {};
  const problems = {};
  for (const k of keys) {
    const v = project.en[k];
    let value;
    if (typeof v === 'string') {
      value = got.get(k);
      // a text that begins or ends with a space in English (it is joined to its neighbour) keeps that space
      if (value !== undefined) value = (/^\s+/.exec(v)?.[0] ?? '') + value + (/\s+$/.exec(v)?.[0] ?? '');
    }
    else {
      value = {};
      for (const c of pluralCategories(code)) if (got.has(`${k}#${c}`)) value[c] = got.get(`${k}#${c}`);
    }
    if (value === undefined) {
      problems[k] = ['missing from the answer'];
      continue;
    }
    const pr = checkEntry(code, k, value, project);
    if (pr.length) problems[k] = pr;
    else entries[k] = value;
  }
  return [entries, problems];
}

/* ------------------------------------------------------------------ one language */

async function translateLanguage(project, code, opts, log, stats, firstPass) {
  const state = loadLang(project, code);
  const st = (stats[code] = { translated: 0, reused: 0, failed: 0, flagged: 0, requests: 0, inTok: 0, outTok: 0 });
  const todo = keysToTranslate(project, code, state);
  st.reused = Object.keys(project.en).length - todo.length - state.review.items.filter((i) => !i.accept).length;
  const accept = (entries) => {
    for (const [k, v] of Object.entries(entries)) {
      state.table[k] = v;
      state.meta.keys[k] = { src: sourceHash(project.en[k]), by: opts.model, at: today() };
      st.translated++;
    }
  };
  state.meta.model = opts.model;
  state.meta.updated = today();
  state.meta.created ??= today();
  state.meta.note ??= 'Written by scripts/translate.mjs (machine translation, checked; safety-critical strings reviewed by a second request). English is the original.';
  let failed = {};
  // First pass (requests prepared by the caller in --batch mode, else made here).
  const batches = chunk(project, todo, opts.batchKeys);
  for (const [i, keys] of batches.entries()) {
    let parsed;
    try {
      if (firstPass) parsed = firstPass(code, i, keys);
      else {
        const { text } = await callRetrying(opts, 'POST', '/v1/messages', translateRequest(project, code, keys, opts.model), log);
        st.requests++;
        parsed = parseMessage(text);
      }
      if (parsed instanceof Error) throw parsed;
      st.inTok += parsed.usage.input_tokens ?? 0;
      st.outTok += parsed.usage.output_tokens ?? 0;
      const [entries, problems] = collect(project, code, keys, parsed.data);
      accept(entries);
      Object.assign(failed, problems);
    } catch (e) {
      if (e instanceof ApiError && e.fatal) throw e;
      log(`  ${code}: request ${i + 1}/${batches.length} failed: ${e.message}`);
      for (const k of keys) failed[k] = [String(e.message)];
    }
    saveLang(state); // resumable: everything accepted so far is on disk
  }
  // Retries: only the keys that failed, smaller requests, with the problems explained.
  for (let r = 1; r <= opts.retries && Object.keys(failed).length; r++) {
    const keysLeft = Object.keys(failed);
    log(`  ${code}: retry ${r}: ${keysLeft.length} key(s)`);
    const next = {};
    for (const keys of chunk(project, keysLeft, Math.max(1, Math.ceil(opts.batchKeys / 2)))) {
      try {
        const { text } = await callRetrying(opts, 'POST', '/v1/messages', translateRequest(project, code, keys, opts.model, failed), log);
        st.requests++;
        const parsed = parseMessage(text);
        st.inTok += parsed.usage.input_tokens ?? 0;
        st.outTok += parsed.usage.output_tokens ?? 0;
        const [entries, problems] = collect(project, code, keys, parsed.data);
        accept(entries);
        Object.assign(next, problems);
      } catch (e) {
        if (e instanceof ApiError && e.fatal) throw e;
        for (const k of keys) next[k] = [String(e.message)];
      }
      saveLang(state);
    }
    failed = next;
  }
  st.failed = Object.keys(failed).length;
  for (const [k, pr] of Object.entries(failed)) log(`  ${code}: ${k} not translated: ${pr.join('; ')}`);
  // Review of the safety-critical strings that are new or changed since their last review.
  if (opts.review) {
    const safety = (project.guide.safetyCritical ?? []).filter((k) => state.table[k] !== undefined && state.meta.keys[k]?.reviewed !== state.meta.keys[k]?.src);
    if (safety.length) {
      try {
        const { text } = await callRetrying(opts, 'POST', '/v1/messages', reviewRequest(project, code, safety.map((k) => [k, state.table[k]]), opts.model), log);
        st.requests++;
        const parsed = parseMessage(text);
        st.inTok += parsed.usage.input_tokens ?? 0;
        st.outTok += parsed.usage.output_tokens ?? 0;
        const reviews = new Map((parsed.data?.reviews ?? []).map((r) => [r.key, r]));
        for (const k of safety) {
          const r = reviews.get(k);
          const src = state.meta.keys[k].src;
          if (r && r.verdict === 'ok') {
            state.meta.keys[k].reviewed = src;
            state.meta.keys[k].backTranslation = String(r.back_translation ?? '').slice(0, 1000);
            continue;
          }
          // Disagreement (or no answer): out of the locale file, into the review file for a person.
          state.review.items = state.review.items.filter((it) => it.key !== k);
          state.review.items.push({ key: k, src, english: project.en[k], proposed: state.table[k], backTranslation: r?.back_translation ?? '', issue: r ? r.issue : 'the review did not answer for this key', accept: false });
          delete state.table[k];
          delete state.meta.keys[k];
          st.flagged++;
          st.translated = Math.max(0, st.translated - 1);
        }
      } catch (e) {
        if (e instanceof ApiError && e.fatal) throw e;
        log(`  ${code}: review failed (${e.message}); the safety-critical strings will be reviewed on the next run`);
      }
      saveLang(state);
    }
  }
  st.flagged = state.review.items.filter((i) => !i.accept).length;
  saveLang(state);
}

/* ------------------------------------------------------------------ batch mode (first pass only) */

async function runBatchFirstPass(project, codes, opts, log) {
  const file = join(project.outDir, '.translate-batch.json');
  let job = readJson(file, null);
  if (job && job.v !== 2) {
    // A batch made by an earlier version of this script (its requests were refused by the API): stop it and start again.
    log(`batch ${job.id} was made by an older version of this script: cancelling it and starting a new one`);
    try { await callRetrying(opts, 'POST', `/v1/messages/batches/${encodeURIComponent(job.id)}/cancel`, undefined, log); } catch { /* already ended */ }
    renameSync(file, file.replace(/\.json$/, `.stale-${Date.now()}.json`));
    job = null;
  }
  if (!job) {
    const requests = [];
    const plan = {};
    for (const code of codes) {
      const state = loadLang(project, code);
      chunk(project, keysToTranslate(project, code, state), opts.batchKeys).forEach((keys, i) => {
        const id = `${code}__${i}`.replace(/[^a-zA-Z0-9_-]/g, '_');
        plan[id] = { code, i, keys };
        requests.push({ custom_id: id, params: translateRequest(project, code, keys, opts.model) });
      });
    }
    if (!requests.length) return null;
    // One ordinary request first: if the API refuses the request shape, stop here and not after thousands were queued.
    parseMessage((await callRetrying(opts, 'POST', '/v1/messages', requests[0].params, log)).text);
    log('test request accepted; creating the batch');
    const { text } = await callRetrying(opts, 'POST', '/v1/messages/batches', { requests }, log);
    const b = JSON.parse(text);
    job = { v: 2, id: b.id, created: new Date().toISOString(), model: opts.model, plan };
    writeJsonAtomic(file, job);
    log(`batch ${b.id} created with ${requests.length} request(s). Results usually arrive within an hour (at most 24 hours). This command waits; if you stop it, run it again to collect them.`);
  } else log(`collecting batch ${job.id} (created ${job.created})`);
  let status;
  for (;;) {
    status = JSON.parse((await callRetrying(opts, 'GET', `/v1/messages/batches/${encodeURIComponent(job.id)}`, undefined, log)).text);
    if (status.processing_status === 'ended') break;
    log(`  batch ${status.processing_status}${status.request_counts ? `: ${JSON.stringify(status.request_counts)}` : ''}`);
    await sleep(opts.pollMs);
  }
  const results = new Map();
  const url = new URL(status.results_url, opts.apiBase);
  if (url.origin !== new URL(opts.apiBase).origin) throw new Error('the batch results address is not on the API host');
  const { text } = await callRetrying(opts, 'GET', url.pathname + url.search, undefined, log);
  for (const line of text.split('\n').filter(Boolean)) {
    try {
      const r = JSON.parse(line);
      const p = job.plan[r.custom_id];
      if (!p) continue;
      if (r.result?.type === 'succeeded') {
        try {
          results.set(r.custom_id, parseMessage(JSON.stringify(r.result.message)));
        } catch (e) {
          results.set(r.custom_id, e);
        }
      } else results.set(r.custom_id, new Error(`batch request ${r.result?.type ?? 'failed'}`));
    } catch {
      /* a broken line: its keys are retried */
    }
  }
  return { job, file, results };
}

/* ------------------------------------------------------------------ estimate */

/** Output tokens per English character for a language's script (rough; the new tokenizer, docs 2026-11-30). */
function outFactor(code) {
  if (/^(zh|ja|ko)/.test(code)) return 0.55;
  if (/^(hi|mr|ne|bn|as|or|pa|gu|te|kn|ml|ta|si|th|lo|my|km|am|ti|ka|hy)$/.test(code)) return 1.1;
  if (/^(ar|fa|ur|ps|sd|he)$/.test(code)) return 0.6;
  if (/^(ru|uk|be|bg|sr|mk|kk|ky|tg|mn|el)$/.test(code)) return 0.55;
  return 0.42;
}
export function estimate(project, codes, opts) {
  const sys = (c) => systemPrompt(project, c).length;
  let requests = 0;
  let inChars = 0;
  let outTok = 0;
  const rows = [];
  for (const code of codes) {
    const state = loadLang(project, code);
    const todo = keysToTranslate(project, code, state);
    const batches = chunk(project, todo, opts.batchKeys);
    let r = batches.length;
    let ic = 0;
    for (const keys of batches) ic += sys(code) + JSON.stringify(itemsFor(project, code, keys)).length + 200;
    const enChars = todo.reduce((n, k) => n + JSON.stringify(project.en[k]).length * (typeof project.en[k] === 'string' ? 1 : pluralCategories(code).length / 2), 0);
    let ot = Math.round(enChars * outFactor(code) + todo.length * 12);
    const safety = opts.review ? (project.guide.safetyCritical ?? []).filter((k) => todo.includes(k) || state.meta.keys[k]?.reviewed !== state.meta.keys[k]?.src) : [];
    if (safety.length) {
      r += 1;
      const sc = safety.reduce((n, k) => n + JSON.stringify(project.en[k]).length, 0);
      ic += 1500 + sc * 2.2;
      ot += Math.round(sc * 0.4 + safety.length * 30);
    }
    // Retries: assume one in ten keys needs one more request.
    const retry = todo.length ? Math.max(1, Math.round(batches.length * 0.1)) : 0;
    r += retry;
    ic *= 1 + (retry ? 0.1 : 0);
    requests += r;
    inChars += ic;
    outTok += ot;
    rows.push({ code, keys: todo.length, requests: r });
  }
  // About 3 characters per token for prompts (JSON, notes; the new tokenizer makes ~30% more tokens).
  const inTok = Math.round(inChars / 3);
  const price = PRICES[opts.model];
  const cost = price ? (inTok * price.in + outTok * price.out) / 1e6 : undefined;
  return { rows, requests, inTok, outTok, cost, batchCost: cost === undefined ? undefined : cost / 2, englishChars: Object.values(project.en).reduce((n, v) => n + JSON.stringify(v).length, 0), keys: Object.keys(project.en).length };
}

/* ------------------------------------------------------------------ commands */

function checkAll(project, codes, log) {
  let bad = 0;
  for (const code of codes) {
    const p = paths(project, code);
    if (!existsSync(p.locale)) continue;
    let table;
    try {
      table = JSON.parse(readFileSync(p.locale, 'utf8'));
    } catch {
      log(`${code}: not valid JSON`);
      bad++;
      continue;
    }
    const r = checkLocale(code, table, project);
    log(`${code}: ${r.problems.length ? `${r.problems.length} problem(s)` : 'ok'}, ${(r.coverage * 100).toFixed(1)}% of keys${r.missing.length ? ` (${r.missing.length} missing: English is shown for them)` : ''}`);
    for (const pr of r.problems.slice(0, 50)) log(`  ${pr.key}: ${pr.issue}`);
    if (r.problems.length) bad++;
  }
  return bad;
}

function applyReviews(project, codes, log, acceptFlagged = false) {
  let n = 0;
  for (const code of codes) {
    const state = loadLang(project, code);
    if (!state.review.items.length) continue; // nothing to apply: never write empty files for languages not translated yet
    const keep = [];
    for (const it of state.review.items) {
      if (it.accept !== true && !acceptFlagged) {
        keep.push(it);
        continue;
      }
      if (it.src !== sourceHash(project.en[it.key])) {
        log(`${code}: ${it.key}: the English changed since this review; it will be translated again`);
        continue;
      }
      const pr = checkEntry(code, it.key, it.proposed, project);
      if (pr.length) {
        log(`${code}: ${it.key}: not applied: ${pr.join('; ')}`);
        keep.push(it);
        continue;
      }
      state.table[it.key] = it.proposed;
      state.meta.keys[it.key] = it.accept === true ? { src: it.src, by: 'review-accepted', at: today(), reviewed: it.src } : { src: it.src, by: 'machine, flagged by the review, not yet checked by a person', at: today(), flag: String(it.issue ?? '').slice(0, 400) };
      n++;
    }
    state.review.items = keep;
    saveLang(state);
    if (!keep.length && existsSync(state.p.review)) writeJsonAtomic(state.p.review, state.review);
  }
  log(`${n} reviewed string(s) applied`);
}

function table(rows) {
  const head = ['language', 'translated', 'reused', 'failed', 'flagged', 'requests'];
  const lines = [head, ...rows.map((r) => [r.code, r.translated, r.reused, r.failed, r.flagged, r.requests].map(String))];
  const w = head.map((_, i) => Math.max(...lines.map((l) => l[i].length)));
  return lines.map((l) => l.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  ')).join('\n');
}

export async function main(argv, log = (s) => console.log(s)) {
  if (keyInArgv(argv)) {
    log('Refusing to run: something on the command line looks like an API key. Keys go only in the ANTHROPIC_API_KEY environment variable (see docs/TRANSLATING.md). Clear your shell history if you typed one.');
    return 2;
  }
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    log(String(e.message));
    return 2;
  }
  opts.fastRetry = process.env.DOGEJS_TRANSLATE_FAST_RETRY === '1'; // tests only
  const project = loadProject(opts.config);
  const all = targetCodes(project);
  const codes = opts.all ? all : opts.lang;
  const unknown = codes.filter((c) => !all.includes(c));
  if (unknown.length) {
    log(`Unknown language code(s): ${unknown.join(', ')}. Known: ${all.join(', ')}`);
    return 2;
  }
  if (opts.help || (!codes.length && !opts.check && !opts.applyReviews)) {
    log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).slice(0, 40).map((l) => l.slice(3)).join('\n'));
    return opts.help ? 0 : 2;
  }
  if (opts.check) return checkAll(project, codes.length ? codes : all, log) ? 1 : 0;
  if (opts.applyReviews) {
    applyReviews(project, codes.length ? codes : all, log, opts.acceptFlagged === true);
    return 0;
  }
  if (opts.dryRun) {
    const e = estimate(project, codes, opts);
    log(`Dry run (no network call). ${e.keys} keys, ${e.englishChars} characters of English. Model ${opts.model}.`);
    for (const r of e.rows) log(`  ${r.code.padEnd(8)} ${String(r.keys).padStart(5)} key(s) to translate, about ${r.requests} request(s)`);
    log(`Total: about ${e.requests} requests, ${e.inTok.toLocaleString('en-US')} input tokens, ${e.outTok.toLocaleString('en-US')} output tokens.`);
    if (e.cost !== undefined) log(`Estimated cost: about $${e.cost.toFixed(2)} (with --batch about $${e.batchCost.toFixed(2)}); prompt caching of the instructions usually lowers it further. This is an estimate from the string sizes, not a quote.`);
    else log('No price known for this model; see the pricing page.');
    return 0;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    log('ANTHROPIC_API_KEY is not set in this terminal. See docs/TRANSLATING.md ("Set the key for one session").');
    return 2;
  }
  mkdirSync(project.outDir, { recursive: true });
  const stats = {};
  let firstPass;
  let batchJob;
  try {
    if (opts.terms) await ensureTerms(project, codes, opts, log);
    if (opts.batch) {
      const got = await runBatchFirstPass(project, codes, opts, log);
      if (got) {
        batchJob = got;
        const byCode = {};
        for (const [id, p] of Object.entries(got.job.plan)) (byCode[p.code] ??= {})[p.i] = { id, keys: p.keys };
        firstPass = (code, i, keys) => {
          const p = byCode[code]?.[i];
          if (!p || p.keys.join() !== keys.join()) return new Error('the batch did not cover these keys (the English changed?)');
          return got.results.get(p.id) ?? new Error('no batch result');
        };
      }
    }
    let next = 0;
    const worker = async () => {
      while (next < codes.length) {
        const code = codes[next++];
        log(`${code}: translating`);
        await translateLanguage(project, code, opts, log, stats, firstPass);
        const s = stats[code];
        log(`${code}: done (${s.translated} translated, ${s.failed} failed, ${s.flagged} flagged for review)`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(opts.concurrency, codes.length) }, worker));
    // The batch's results are used: the next run starts fresh (a record of the batch is kept).
    if (batchJob) renameSync(batchJob.file, batchJob.file.replace(/\.json$/, `.done-${Date.now()}.json`));
  } catch (e) {
    log(`Stopped: ${e.message}`);
    log('Everything translated so far is saved; run the same command again to continue.');
    return 1;
  }
  const rows = codes.map((code) => ({ code, ...(stats[code] ?? { translated: 0, reused: 0, failed: 0, flagged: 0, requests: 0 }) }));
  log('');
  log(table(rows));
  const tin = rows.reduce((n, r) => n + (r.inTok ?? 0), 0);
  const tout = rows.reduce((n, r) => n + (r.outTok ?? 0), 0);
  const price = PRICES[opts.model];
  log(`\nTokens used: ${tin.toLocaleString('en-US')} in, ${tout.toLocaleString('en-US')} out${price ? ` (about $${((tin * price.in + tout * price.out) / 1e6 / (opts.batch ? 2 : 1)).toFixed(2)})` : ''}.`);
  const flagged = rows.filter((r) => r.flagged);
  if (flagged.length) log(`Review files to look at: ${flagged.map((r) => `locales/review/${r.code}.json`).join(', ')}`);
  log('Next: node scripts/translate.mjs --check, then npm run build.');
  return rows.some((r) => r.failed) ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(`Error: ${e?.message ?? e}`);
    process.exit(1);
  });
}

