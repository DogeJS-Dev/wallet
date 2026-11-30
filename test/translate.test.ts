/**
 * 0.13.0: scripts/translate.mjs against a local fake of the Claude Messages API (the real API is not called by
 * tests). Covers: success, malformed JSON, a missing placeholder, 429 with retry-after, a timeout, the review
 * pass flagging a safety-critical string, incremental and resumed runs, --dry-run (no network), --check, plural
 * forms for Arabic, the Batches API, and the key rules (only from the environment, never printed).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// @ts-expect-error plain .mjs without types
import { main, keyInArgv } from '../scripts/translate.mjs';
// @ts-expect-error plain .mjs without types
import { checkEntry, loadProject } from '../scripts/i18n-check.mjs';

const KEY = 'test-key-not-a-real-one-1234';
type Req = { method: string; url: string; headers: IncomingMessage['headers']; body: any };
type Handler = (r: Req, res: ServerResponse) => boolean | void; // return true when handled
let server: Server;
let base = '';
let reqs: Req[] = [];
let queue: Handler[] = [];
let reviewVerdict: (key: string) => 'ok' | 'problem' = () => 'ok';
let dir = '';
const en = {
  'a.hello': 'Hello, welcome to your wallet.',
  'a.send': 'Send {amount} to {address} now.',
  'a.count': { one: '{n} payment is waiting for a block.', other: '{n} payments are waiting for a block.' },
  'a.switch': 'Type {word} to switch. Coins on MAINNET have real value, 6 confirmations.',
  'a.words': 'Anyone who has these words can take your coins.',
};

function ids(body: any): string[] {
  return body.output_config.format.schema.properties.translations.items.properties.id.enum;
}
/** A "good" translator: Spanish-ish marks around the English, everything kept. */
function translateAll(body: any, mangle?: (id: string, text: string) => string) {
  const out = ids(body).map((id: string) => {
    const [k, cat] = id.split('#') as [keyof typeof en, string | undefined];
    const v = en[k];
    const src = typeof v === 'string' ? v : cat === 'one' ? v.one : v.other;
    const text = `¡${src} (es)!`;
    return { id, text: mangle ? mangle(id, text) : text };
  });
  return { translations: out };
}
function message(obj: unknown, stop = 'end_turn') {
  return { type: 'message', id: 'msg_1', role: 'assistant', model: 'x', stop_reason: stop, content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }], usage: { input_tokens: 100, output_tokens: 50 } };
}
function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
function defaultHandler(r: Req, res: ServerResponse) {
  if (r.url === '/v1/messages') {
    if (String(r.body.system?.[0]?.text).includes('independent reviewer')) {
      const keys: string[] = r.body.output_config.format.schema.properties.reviews.items.properties.key.enum;
      return send(res, 200, message({ reviews: keys.map((k) => ({ key: k, back_translation: `Back: ${k}`, verdict: reviewVerdict(k), issue: reviewVerdict(k) === 'ok' ? '' : 'The warning is weaker than the English.' })) }));
    }
    return send(res, 200, message(translateAll(r.body)));
  }
  return send(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'no' } });
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => {
      const r: Req = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: data ? JSON.parse(data) : undefined };
      reqs.push(r);
      if (r.headers['x-api-key'] !== KEY || !r.headers['anthropic-version']) return send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
      const h = queue.shift();
      if (h && h(r, res)) return;
      defaultHandler(r, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const a = server.address();
  base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}`;
});
afterAll(() => server.close());

beforeEach(() => {
  reqs = [];
  queue = [];
  reviewVerdict = () => 'ok';
  dir = mkdtempSync(join(tmpdir(), 'tr-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src/en.json'), JSON.stringify(en));
  writeFileSync(join(dir, 'src/notes.json'), JSON.stringify(Object.fromEntries(Object.keys(en).map((k) => [k, `note for ${k}`]))));
  writeFileSync(join(dir, 'src/guide.json'), JSON.stringify({ product: 'A test wallet.', rules: ['Be exact.'], protected: ['MAINNET', 'DOGE'], protectedPatterns: [], glossary: { wallet: 'the app' }, safetyCritical: ['a.words'], allowIdentical: [] }));
  writeFileSync(join(dir, 'src/languages.json'), JSON.stringify([{ code: 'en', name: 'English', english: 'English' }, { code: 'es', name: 'Español', english: 'Spanish' }, { code: 'ar', name: 'العربية', english: 'Arabic', rtl: true }]));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ name: 'Test Wallet', source: 'src/en.json', notes: 'src/notes.json', guide: 'src/guide.json', languages: 'src/languages.json', out: 'locales' }));
  process.env.ANTHROPIC_API_KEY = KEY;
  process.env.DOGEJS_TRANSLATE_FAST_RETRY = '1';
});

async function run(args: string[]) {
  const lines: string[] = [];
  const code = await main([...(args.includes('--terms') ? args.filter((x) => x !== '--terms') : [...args, '--no-terms']), '--config', join(dir, 'config.json'), '--api-base', base], (s: string) => lines.push(s));
  const out = lines.join('\n');
  expect(out).not.toContain(KEY);
  return { code, out };
}
const locale = (c: string) => JSON.parse(readFileSync(join(dir, 'locales', `${c}.json`), 'utf8'));
const meta = (c: string) => JSON.parse(readFileSync(join(dir, 'locales', `${c}.meta.json`), 'utf8'));
const translateReqs = () => reqs.filter((r) => r.url === '/v1/messages' && !String(r.body.system?.[0]?.text).includes('independent reviewer'));
const reviewReqs = () => reqs.filter((r) => r.url === '/v1/messages' && String(r.body.system?.[0]?.text).includes('independent reviewer'));

describe('translate.mjs', () => {
  it('translates, checks, reviews and writes the locale and meta files; the request follows the API docs', async () => {
    const { code, out } = await run(['--lang', 'es']);
    expect(code).toBe(0);
    const t = locale('es');
    expect(Object.keys(t).sort()).toEqual(Object.keys(en).sort());
    expect(t['a.send']).toContain('{amount}');
    expect(t['a.count']).toEqual({ one: expect.stringContaining('{n}'), many: expect.any(String), other: expect.stringContaining('{n}') });
    const m = meta('es');
    expect(m.model).toBe('claude-opus-5-5');
    expect(m.keys['a.words'].reviewed).toBe(m.keys['a.words'].src);
    expect(translateReqs()).toHaveLength(1);
    expect(reviewReqs()).toHaveLength(1);
    const r = translateReqs()[0]!;
    expect(r.method).toBe('POST');
    expect(r.headers['anthropic-version']).toBe('2026-10-21');
    expect(r.headers['content-type']).toContain('application/json');
    expect(r.body.output_config.format.type).toBe('json_schema');
    expect(r.body.output_config.format.schema.additionalProperties).toBe(false);
    expect(r.body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(r.body.messages[0].content).toContain('note for a.send');
    expect(r.body.system[0].text).toContain('MAINNET');
    expect(out).toMatch(/language\s+translated\s+reused\s+failed\s+flagged/);
    expect(out).toMatch(/es\s+5\s+0\s+0\s+0/);
  });

  it('malformed JSON from the model: the keys are asked again and the run succeeds', async () => {
    queue.push((r, res) => (r.url === '/v1/messages' ? (send(res, 200, message('{"translations": [ oops')), true) : false));
    const { code } = await run(['--lang', 'es', '--no-review']);
    expect(code).toBe(0);
    expect(Object.keys(locale('es'))).toHaveLength(5);
    expect(translateReqs()).toHaveLength(2);
  });

  it('a missing placeholder fails the check; only that key is retried, with the problem explained', async () => {
    queue.push((r, res) => (send(res, 200, message(translateAll(r.body, (id, txt) => (id === 'a.send' ? txt.replace('{address}', 'la dirección') : txt)))), true));
    const { code } = await run(['--lang', 'es', '--no-review']);
    expect(code).toBe(0);
    const retry = translateReqs()[1]!;
    expect(ids(retry.body)).toEqual(['a.send']);
    expect(retry.body.messages[0].content).toContain('previous_attempt_problems');
    expect(retry.body.messages[0].content).toContain('placeholders differ');
    expect(locale('es')['a.send']).toContain('{address}');
  });

  it('protected terms, numbers, markup and bidi controls are refused by the check', () => {
    const p = loadProject(join(dir, 'config.json'));
    expect(checkEntry('es', 'a.switch', 'Escribe {word}. Las monedas en MAINNET valen, 6 confirmaciones.', p)).toEqual([]);
    expect(checkEntry('es', 'a.switch', 'Escribe {word}. Las monedas en RED PRINCIPAL valen, 6 confirmaciones.', p)).toContain('protected term "MAINNET" must appear unchanged');
    expect(checkEntry('es', 'a.switch', 'Escribe {word}. MAINNET, seis confirmaciones.', p)).toContain('the number 6 must appear unchanged');
    expect(checkEntry('es', 'a.hello', 'Hola <b>bienvenido</b> a tu cartera.', p).join()).toContain('markup');
    expect(checkEntry('es', 'a.hello', 'Hola‮bienvenido a tu cartera.', p).join()).toContain('control');
    expect(checkEntry('ar', 'a.switch', 'اكتب {word}. MAINNET ٦ تأكيدات 6', p).join()).toContain('digits other than 0-9');
    expect(checkEntry('es', 'a.words', 'Anyone who has these words can take your coins.', p)).toContain('identical to the English (not translated?)');
    expect(checkEntry('es', 'a.count', { one: '{n} pago', other: 'pagos' }, p).join()).toContain('must contain {n}');
  });

  it('Arabic asks for all six plural forms and checks them', async () => {
    const { code } = await run(['--lang', 'ar', '--no-review']);
    expect(code).toBe(0);
    expect(ids(translateReqs()[0]!.body).filter((i) => i.startsWith('a.count#')).sort()).toEqual(['a.count#few', 'a.count#many', 'a.count#one', 'a.count#other', 'a.count#two', 'a.count#zero']);
    expect(Object.keys(locale('ar')['a.count']).sort()).toEqual(['few', 'many', 'one', 'other', 'two', 'zero']);
  });

  it('429 with retry-after: waits as told, then continues', async () => {
    queue.push((_r, res) => (send(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, { 'retry-after': '1' }), true));
    queue.push((_r, res) => (send(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), true));
    const { code, out } = await run(['--lang', 'es', '--no-review']);
    expect(code).toBe(0);
    expect(out).toMatch(/HTTP 429 rate_limit_error: slow down; waiting 1\.\d s/);
    expect(out).toMatch(/HTTP 529 overloaded_error/);
    expect(Object.keys(locale('es'))).toHaveLength(5);
  });

  it('a request that times out is tried again', async () => {
    queue.push(() => true); // never answers
    const { code, out } = await run(['--lang', 'es', '--no-review', '--timeout', '300']);
    expect(code).toBe(0);
    expect(out).toMatch(/timed out after 300 ms/);
    expect(Object.keys(locale('es'))).toHaveLength(5);
  });

  it('the review disagrees on a safety-critical string: it goes to a review file, not into the app; --apply-reviews brings it in once accepted', async () => {
    reviewVerdict = (k) => (k === 'a.words' ? 'problem' : 'ok');
    const { code, out } = await run(['--lang', 'es']);
    expect(code).toBe(0);
    expect(locale('es')['a.words']).toBeUndefined();
    const rev = JSON.parse(readFileSync(join(dir, 'locales/review/es.json'), 'utf8'));
    expect(rev.items).toEqual([expect.objectContaining({ key: 'a.words', issue: 'The warning is weaker than the English.', accept: false, backTranslation: 'Back: a.words' })]);
    expect(out).toContain('locales/review/es.json');
    expect(out).toMatch(/es\s+\d+\s+\d+\s+0\s+1/);
    // A second run does not translate it again while it waits for a person.
    reqs = [];
    await run(['--lang', 'es']);
    expect(translateReqs()).toHaveLength(0);
    rev.items[0].accept = true;
    writeFileSync(join(dir, 'locales/review/es.json'), JSON.stringify(rev));
    await run(['--apply-reviews', '--lang', 'es']);
    expect(locale('es')['a.words']).toContain('Anyone');
    expect(meta('es').keys['a.words'].by).toBe('review-accepted');
  });

  it('incremental: nothing to do on a second run; a changed English string is the only one translated again', async () => {
    await run(['--lang', 'es']);
    reqs = [];
    expect((await run(['--lang', 'es'])).code).toBe(0);
    expect(reqs).toHaveLength(0);
    writeFileSync(join(dir, 'src/en.json'), JSON.stringify({ ...en, 'a.hello': 'Hello again, welcome to your wallet.' }));
    await run(['--lang', 'es']);
    expect(translateReqs().map((r) => ids(r.body))).toEqual([['a.hello']]);
  });

  it('resumable: a run stopped by an error keeps what was done; the next run asks only for the rest', async () => {
    let n = 0;
    queue.push((r, res) => (n++, send(res, 200, message(translateAll(r.body))), true));
    queue.push((_r, res) => (send(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }), true));
    const first = await run(['--lang', 'es', '--no-review', '--batch-keys', '2']);
    expect(first.code).toBe(1);
    expect(first.out).toContain('ANTHROPIC_API_KEY was refused');
    expect(first.out).toContain('run the same command again');
    expect(Object.keys(locale('es'))).toHaveLength(2);
    reqs = [];
    expect((await run(['--lang', 'es', '--no-review', '--batch-keys', '2'])).code).toBe(0);
    expect(translateReqs().flatMap((r) => ids(r.body)).filter((i) => !i.includes('#') || i.endsWith('#other')).length).toBe(3);
    expect(Object.keys(locale('es'))).toHaveLength(5);
  });

  it('--dry-run makes no network call and prints a plan with an estimate', async () => {
    const { code, out } = await run(['--dry-run', '--all']);
    expect(code).toBe(0);
    expect(reqs).toHaveLength(0);
    expect(out).toContain('Dry run (no network call)');
    expect(out).toMatch(/Estimated cost: about \$\d+\.\d\d/);
    expect(out).toMatch(/es\s+5 key\(s\)/);
  });

  it('--check validates files offline and fails on a broken one', async () => {
    await run(['--lang', 'es', '--no-review']);
    reqs = [];
    expect((await run(['--check'])).code).toBe(0);
    const t = locale('es');
    t['a.send'] = t['a.send'].replace('{amount}', '<b>amount</b>');
    writeFileSync(join(dir, 'locales/es.json'), JSON.stringify(t));
    const r = await run(['--check']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('a.send');
    expect(reqs).toHaveLength(0);
  });

  it('the key only from the environment: refuses a key on the command line, and runs nothing without one', async () => {
    expect(keyInArgv(['--lang', 'es', '--api-key', 'x'])).toBe(true);
    expect(keyInArgv(['--key=abc'])).toBe(true);
    expect(keyInArgv(['sk-ant-api03-abcdef'])).toBe(true);
    expect(keyInArgv(['--lang', 'es,fr', '--all'])).toBe(false);
    const r1 = await run(['--lang', 'es', 'sk-ant-api03-something']);
    expect(r1.code).toBe(2);
    expect(r1.out).toContain('Refusing to run');
    delete process.env.ANTHROPIC_API_KEY;
    const r2 = await run(['--lang', 'es']);
    expect(r2.code).toBe(2);
    expect(r2.out).toContain('ANTHROPIC_API_KEY is not set');
    expect(reqs).toHaveLength(0);
  });

  it('chooses fixed terms for a language first, keeps them in the meta file and gives them to every request', async () => {
    queue.push((r, res) => (send(res, 200, message({ translations: ids(r.body).map((id) => ({ id, text: id === ids(r.body)[0] ? 'billetera' : `<b>${id}</b>` })) })), true));
    const { code, out } = await run(['--lang', 'es', '--terms', '--no-review']);
    expect(code).toBe(0);
    expect(out).toContain('es: fixed terms chosen (1)');
    const terms = meta('es').terms;
    expect(Object.values(terms)).toEqual(['billetera']); // answers with markup are dropped
    expect(reqs[1]!.body.system[0].text).toContain(`= billetera`);
    expect(Object.keys(locale('es'))).toHaveLength(5);
    const again = await run(['--lang', 'es', '--terms', '--no-review']);
    expect(again.code).toBe(0);
    expect(meta('es').terms).toEqual(terms);
  });

  it('--batch: one Message Batch for the first pass, polled until it ends, results matched by custom_id', async () => {
    let created: any;
    let polls = 0;
    // the one ordinary test request made before the batch is created
    queue.push((r, res) => (send(res, 200, message(translateAll(r.body))), true));
    queue.push((r, res) => {
      created = r.body;
      send(res, 200, { id: 'msgbatch_1', type: 'message_batch', processing_status: 'in_progress' });
      return true;
    });
    queue.push((_r, res) => (polls++, send(res, 200, { id: 'msgbatch_1', processing_status: 'in_progress', request_counts: { processing: 2 } }), true));
    queue.push((_r, res) => (polls++, send(res, 200, { id: 'msgbatch_1', processing_status: 'ended', results_url: `${base}/v1/messages/batches/msgbatch_1/results` }), true));
    queue.push((_r, res) => {
      const lines = (created.requests as any[]).reverse().map((q) => JSON.stringify({ custom_id: q.custom_id, result: { type: 'succeeded', message: message(translateAll(q.params)) } }));
      res.writeHead(200, { 'content-type': 'application/x-jsonl' });
      res.end(lines.join('\n'));
      return true;
    });
    const { code } = await run(['--lang', 'es,ar', '--batch', '--poll-ms', '10', '--no-review']);
    expect(code).toBe(0);
    expect(reqs[0]!.url).toBe('/v1/messages');
    expect(reqs[0]!.body.thinking).toEqual({ type: 'adaptive' });
    expect(reqs[0]!.body.output_config.effort).toBe('low');
    expect(reqs[1]!.url).toBe('/v1/messages/batches');
    expect(created.requests.map((q: any) => q.custom_id).sort()).toEqual(['ar__0', 'es__0']);
    expect(polls).toBe(2);
    expect(Object.keys(locale('es'))).toHaveLength(5);
    expect(Object.keys(locale('ar'))).toHaveLength(5);
    expect(translateReqs()).toHaveLength(1);
    expect(existsSync(join(dir, 'locales/.translate-batch.json'))).toBe(false);
  });
});
