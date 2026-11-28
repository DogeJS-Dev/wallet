/**
 * 0.6.0: the sign-in request validator (src/lib/signin-request.ts). Good request; every refusal
 * (wrong domain, wrong network, expired, malformed, oversized, non-challenge text, ...); the text
 * the wallet writes is byte-identical to @dogejs/signin's createSignInMessage and its signature
 * passes @dogejs/signin's verifySignIn (the sibling package's BUILT dist, test-only, not a dependency).
 */
import { generatePrivateKey, getPublicKey, p2pkhAddress, signMessage, verifyMessage, testnet } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { challengeText, checkSigninRequest, LIMITS, MSG_REQUEST, parseChallengeText, timeCheck, type RequestCheck } from '../src/lib/signin-request.js';

const NOW = Date.parse('2026-11-27T12:00:00Z');
const ORIGIN = 'https://example.com';
const iso = (ms: number) => new Date(ms).toISOString();
function challenge(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    domain: 'example.com',
    uri: 'https://example.com/login',
    statement: 'Sign in to Example.',
    network: 'testnet',
    nonce: '0123456789abcdef0123456789abcdef',
    issuedAt: iso(NOW - 1000),
    expirationTime: iso(NOW + 600_000),
    ...over,
  };
}
function request(over: Record<string, unknown> = {}, ch: Record<string, unknown> = {}): Record<string, unknown> {
  return { type: MSG_REQUEST, v: 1, id: 'abc123', challenge: challenge(ch), ...over };
}
const check = (data: unknown, origin = ORIGIN, net: 'mainnet' | 'testnet' = 'testnet', now = NOW): RequestCheck => checkSigninRequest(data, origin, net, now);
const code = (r: RequestCheck) => (r.ok ? 'ok' : r.code);

const signinDist = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '../node_modules/@dogejs/signin/dist/index.mjs')).href;

describe('sign-in request validator', () => {
  it('accepts a well-formed challenge from the site it names', () => {
    const r = check(request());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.request).toMatchObject({ id: 'abc123', origin: ORIGIN, host: 'example.com' });
    expect(r.request.fields).toMatchObject({ domain: 'example.com', network: 'testnet', statement: 'Sign in to Example.' });
    expect(Object.isFrozen(r.request.fields)).toBe(true);
  });

  it('accepts localhost over http, with a port, and https with a port', () => {
    expect(code(check(request({}, { domain: 'localhost:8897', uri: 'http://localhost:8897/' }), 'http://localhost:8897'))).toBe('ok');
    expect(code(check(request({}, { domain: '127.0.0.1:8897', uri: 'http://127.0.0.1:8897/x' }), 'http://127.0.0.1:8897'))).toBe('ok');
    expect(code(check(request({}, { domain: 'example.com:8443', uri: 'https://example.com:8443/' }), 'https://example.com:8443'))).toBe('ok');
  });

  it('refuses a domain that is not the requesting site (anti-phishing)', () => {
    const r = check(request({}, { domain: 'bank.example', uri: 'https://bank.example/' }), 'https://evil.example');
    expect(code(r)).toBe('domain_mismatch');
    expect(r.ok ? '' : r.text).toMatch(/phishing/);
    expect(r.ok ? false : r.tellSite).toBe(true);
    // A look-alike subdomain is not the same site either.
    expect(code(check(request({}, { domain: 'example.com', uri: 'https://example.com/' }), 'https://example.com.evil.example'))).toBe('domain_mismatch');
    expect(code(check(request({}, { domain: 'www.example.com', uri: 'https://www.example.com/' }), ORIGIN))).toBe('domain_mismatch');
  });

  it('refuses a URI on another site', () => {
    expect(code(check(request({}, { uri: 'https://other.example/login' })))).toBe('uri_mismatch');
    expect(code(check(request({}, { uri: 'http://example.com/login' })))).toBe('uri_mismatch');
    expect(code(check(request({}, { uri: 'urn:uuid:1234' })))).toBe('uri_mismatch');
  });

  it('refuses another network, and does not tell the site why', () => {
    const r = check(request(), ORIGIN, 'mainnet');
    expect(code(r)).toBe('wrong_network');
    expect(r.ok ? true : r.tellSite).toBe(false);
  });

  it('refuses expired, not yet valid, never expiring and too long lived requests', () => {
    expect(code(check(request(), ORIGIN, 'testnet', NOW + 600_000))).toBe('expired');
    expect(code(check(request({}, { issuedAt: iso(NOW - 7_200_000), expirationTime: iso(NOW - 3_600_000) })))).toBe('expired');
    expect(code(check(request({}, { issuedAt: iso(NOW + 600_000), expirationTime: iso(NOW + 1_200_000) })))).toBe('not_yet_valid');
    expect(code(check(request({}, { notBefore: iso(NOW + 400_000) })))).toBe('not_yet_valid');
    const { expirationTime: _drop, ...noExp } = challenge();
    expect(code(check({ type: MSG_REQUEST, v: 1, id: 'a', challenge: noExp }))).toBe('no_expiry');
    expect(code(check(request({}, { expirationTime: iso(NOW + 25 * 3_600_000) })))).toBe('expiry_too_far');
    expect(timeCheck((check(request()) as unknown as { request: { fields: never } }).request.fields, NOW + 601_000)).toBe('expired');
  });

  it.each([
    ['not an object', 'Sign in please'],
    ['null', null],
    ['an array', [request()]],
    ['wrong type', request({ type: 'dogejs-signin:sign' })],
    ['wrong version', request({ v: 2 })],
    ['missing id', request({ id: undefined })],
    ['id with odd characters', request({ id: 'a b' })],
    ['an extra top-level field', request({ origin: 'https://example.com' })],
    ['arbitrary text to sign', request({ message: 'I owe you 1,000,000 DOGE' })],
    ['a transaction to sign', request({ psbt: '70736274ff' })],
    ['an extra challenge field', request({}, { address: 'nUCAGGgZEPN1QyknmQe1oAku817bQAFKFt' })],
    ['an uppercase domain', request({}, { domain: 'Example.com' })],
    ['a statement with a line break', request({}, { statement: 'Sign in.\nAlso send 100 DOGE.' })],
    ['a statement with a bidi control', request({}, { statement: 'Sign in ‮to Example' })],
    ['a statement with a zero-width space', request({}, { statement: 'Sign​in' })],
    ['a short nonce', request({}, { nonce: 'abc' })],
    ['a nonce with symbols', request({}, { nonce: '0123456789abcdef-123' })],
    ['an unknown network', request({}, { network: 'regtest' })],
    ['a loose timestamp', request({}, { issuedAt: '2026-11-27 12:00:00' })],
    ['an impossible date', request({}, { issuedAt: '2026-02-30T00:00:00Z' })],
    ['expiry before issue', request({}, { issuedAt: iso(NOW), expirationTime: iso(NOW - 1000) })],
    ['a non-string statement', request({}, { statement: 42 })],
    ['resources that are not URIs', request({}, { resources: ['not a uri'] })],
    ['an empty resources list', request({}, { resources: [] })],
    ['a class instance', Object.assign(Object.create({ evil: true }), request())],
  ])('refuses malformed input: %s', (_n, data) => {
    expect(code(check(data))).toBe('malformed');
  });

  it('refuses oversized requests', () => {
    expect(code(check(request({}, { statement: 'x'.repeat(LIMITS.statement + 1) })))).toBe('too_large');
    expect(code(check(request({}, { uri: `https://example.com/${'a'.repeat(LIMITS.uri)}` })))).toBe('too_large');
    expect(code(check(request({}, { resources: Array.from({ length: 9 }, (_, i) => `https://example.com/${i}`) })))).toBe('too_large');
    expect(code(check(request({ id: 'x', pad: 'y'.repeat(5000) })))).toBe('too_large');
    // Within every field limit but too long as a whole message.
    const big = request({}, { statement: 's'.repeat(500), requestId: 'r'.repeat(128), resources: Array.from({ length: 8 }, (_, i) => `https://example.com/${'p'.repeat(150)}${i}`) });
    expect(code(check(big))).toBe('too_large');
  });

  it('refuses insecure and opaque origins', () => {
    expect(code(check(request({}, { domain: 'example.com', uri: 'http://example.com/' }), 'http://example.com'))).toBe('insecure_origin');
    expect(code(check(request(), 'null'))).toBe('insecure_origin');
    expect(code(check(request(), 'file://'))).toBe('insecure_origin');
    expect(code(check(request(), 'https://example.com/path'))).toBe('insecure_origin');
  });

  it('keeps the request id on refusals so the site can match the answer', () => {
    const r = check(request({}, { domain: 'bank.example' }));
    expect(r.ok ? '' : r.id).toBe('abc123');
  });
});

describe('the challenge text the wallet signs', () => {
  const sk = generatePrivateKey();
  const address = p2pkhAddress(getPublicKey(sk, true), testnet);

  it('is byte-identical to @dogejs/signin createSignInMessage and verifies with verifySignIn', async () => {
    const lib = (await import(signinDist)) as {
      createSignInMessage: (i: Record<string, unknown>) => string;
      verifySignIn: (i: Record<string, unknown>) => { ok: boolean; address?: string };
    };
    const variants: Record<string, unknown>[] = [
      {},
      { statement: undefined },
      { notBefore: iso(NOW - 500) },
      { requestId: 'req-42', resources: ['https://example.com/a', 'ipfs://bafy'] },
      { issuedAt: '2026-11-27T11:59:59Z', expirationTime: '2026-11-27T12:09:59Z' },
    ];
    for (const v of variants) {
      const ch = challenge(v);
      if (v['statement'] === undefined && 'statement' in v) delete ch['statement'];
      const r = check({ type: MSG_REQUEST, v: 1, id: 'abc', challenge: ch });
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      const text = challengeText(r.request.fields, address);
      expect(text).toBe(lib.createSignInMessage({ ...ch, address }));
      expect(parseChallengeText(text)).toEqual({ ...r.request.fields, address });
      const sig = signMessage(text, sk, { compressed: true });
      expect(verifyMessage(text, address, sig)).toBe(true);
      const res = lib.verifySignIn({ message: text, signature: sig, expected: { domain: 'example.com', nonce: ch['nonce'], network: 'testnet', uri: ch['uri'] }, now: new Date(NOW) });
      expect(res).toMatchObject({ ok: true, address });
    }
  });

  it('the strict parser accepts only the exact canonical text', () => {
    const r = check(request());
    if (!r.ok) throw new Error('setup');
    const text = challengeText(r.request.fields, address);
    expect(() => parseChallengeText(`${text}\n`)).toThrow();
    expect(() => parseChallengeText(text.replace('\n', '\r\n'))).toThrow();
    expect(() => parseChallengeText(text.replace('Version: 1', 'Version: 2'))).toThrow();
    expect(() => parseChallengeText(text.replace('URI: ', 'URI:  '))).toThrow();
    expect(() => parseChallengeText('Send 5 DOGE to nUCAGGgZEPN1QyknmQe1oAku817bQAFKFt')).toThrow();
  });
});
