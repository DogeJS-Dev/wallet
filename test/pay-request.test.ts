/**
 * 0.7.0: the payment request validator (src/lib/pay-request.ts, docs/PAY-REQUEST.md): good requests,
 * wrong network (refused without telling the site), bad addresses, amounts (zero, negative, huge,
 * non-integer, below the minimum, leading zero, number type), oversized fields, unknown types and
 * keys, insecure origins, labels with control or bidi characters.
 */
import { describe, expect, it } from 'vitest';
import { MAX_MONEY } from '@dogejs/core';
import { checkPayRequest, groupAddress, MSG_PAY_REQUEST, PAY_LIMITS, payRefusalText } from '../src/lib/pay-request.js';
import { externalAddress, mainnetAddress } from './helpers.js';

const ORIGIN = 'https://shop.example';
const TO = externalAddress(3);
const req = (payment: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  type: MSG_PAY_REQUEST,
  v: 1,
  id: 'p1',
  payment: { address: TO, amount: '2000000000', network: 'testnet', label: 'Order 42', ...payment },
  ...over,
});
const refusal = (data: unknown, origin = ORIGIN, net: 'testnet' | 'mainnet' = 'testnet') => {
  const r = checkPayRequest(data, origin, net);
  return r.ok ? 'ok' : r.code;
};

describe('payment request validator', () => {
  it('accepts a good request: origin from the browser, amount as bigint koinu, cleaned label', () => {
    const r = checkPayRequest(req({ label: '  Order   42 ' }), ORIGIN, 'testnet');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.request).toEqual({ id: 'p1', origin: ORIGIN, host: 'shop.example', address: TO, amount: 2_000_000_000n, network: 'testnet', label: 'Order 42' });
    expect(Object.isFrozen(r.request)).toBe(true);
    // Optional label; localhost over http is a secure origin.
    const p = req();
    delete (p.payment as Record<string, unknown>)['label'];
    const r2 = checkPayRequest(p, 'http://127.0.0.1:8907', 'testnet');
    expect(r2.ok && r2.request.label).toBe(undefined);
    expect(r2.ok && r2.request.host).toBe('127.0.0.1:8907');
    // Mainnet request to a mainnet wallet.
    expect(refusal(req({ address: mainnetAddress(), network: 'mainnet' }), ORIGIN, 'mainnet')).toBe('ok');
  });

  it('refuses a network mismatch, and does not tell the site why', () => {
    const a = checkPayRequest(req({ address: mainnetAddress(), network: 'mainnet' }), ORIGIN, 'testnet');
    expect(a.ok).toBe(false);
    if (a.ok) return;
    expect(a.code).toBe('wrong_network');
    expect(a.tellSite).toBe(false);
    expect(a.text).toMatch(/different network/);
    const b = checkPayRequest(req(), ORIGIN, 'mainnet');
    expect(!b.ok && b.code).toBe('wrong_network');
    // Every other refusal may be told to the site (it describes only the request).
    const c = checkPayRequest(req({ amount: '0' }), ORIGIN, 'testnet');
    expect(!c.ok && c.tellSite).toBe(true);
  });

  it('refuses bad addresses: checksum, another network than the request names, characters, too long', () => {
    const broken = TO.slice(0, -1) + (TO.endsWith('a') ? 'b' : 'a');
    expect(refusal(req({ address: broken }))).toBe('bad_address');
    expect(refusal(req({ address: mainnetAddress() }))).toBe('bad_address'); // request says testnet
    expect(refusal(req({ address: `${TO} ` }))).toBe('bad_address');
    expect(refusal(req({ address: 'x:' + TO.slice(2) }))).toBe('bad_address');
    expect(refusal(req({ address: 'dogecoin:' + TO }))).toBe('too_large');
    expect(refusal(req({ address: '' }))).toBe('bad_address');
    expect(refusal(req({ address: 'n'.repeat(PAY_LIMITS.address + 1) }))).toBe('too_large');
    expect(refusal(req({ address: 12345 }))).toBe('malformed');
  });

  it('refuses amounts that are zero, negative, huge, non-integer, below the minimum, or not a digit string', () => {
    for (const amount of ['0', '-1', '-2000000000', '1.5', '20000000.0', '1e9', ' 2000000000', '0x10', '02000000000', '', '+5', '１２３']) {
      expect(refusal(req({ amount })), amount).toBe('bad_amount');
    }
    expect(refusal(req({ amount: String(PAY_LIMITS.minKoinu - 1n) }))).toBe('bad_amount');
    expect(refusal(req({ amount: String(PAY_LIMITS.minKoinu) }))).toBe('ok');
    expect(refusal(req({ amount: String(MAX_MONEY) }))).toBe('ok');
    expect(refusal(req({ amount: String(MAX_MONEY + 1n) }))).toBe('bad_amount');
    expect(refusal(req({ amount: '9'.repeat(19) }))).toBe('bad_amount');
    expect(refusal(req({ amount: '9'.repeat(20) }))).toBe('bad_amount');
    expect(refusal(req({ amount: 2000000000 }))).toBe('bad_amount'); // a number could have been rounded
    expect(refusal(req({ amount: 2000000000n }))).toBe('malformed'); // not JSON-serialisable
    expect(payRefusalText('bad_amount')).toMatch(/at least 0\.01 DOGE/);
  });

  it('bounds lengths: the whole request, the label', () => {
    expect(refusal(req({ label: 'x'.repeat(PAY_LIMITS.label) }))).toBe('ok');
    expect(refusal(req({ label: 'x'.repeat(PAY_LIMITS.label + 1) }))).toBe('too_large');
    expect(refusal(req({}, { id: 'x'.repeat(65) }))).toBe('malformed');
    const big = req();
    (big as Record<string, unknown>)['pad'] = 'x'.repeat(PAY_LIMITS.request);
    expect(refusal(big)).toBe('too_large');
  });

  it('refuses labels with controls, line breaks, bidi or zero-width characters', () => {
    for (const label of ['a\nb', 'a\u0000', 'pay ‮evil', 'a​b', 'x y', '﻿label', 'soft­hyphen']) {
      expect(refusal(req({ label })), JSON.stringify(label)).toBe('malformed');
    }
    expect(refusal(req({ label: 42 }))).toBe('malformed');
    expect(refusal(req({ label: 'Café ☕ 42' }))).toBe('ok');
  });

  it('refuses unknown types, versions, keys and shapes', () => {
    expect(refusal(req({}, { type: 'dogejs-pay:sign' }))).toBe('malformed');
    expect(refusal(req({}, { type: 'dogejs-signin:request' }))).toBe('malformed');
    expect(refusal(req({}, { v: 2 }))).toBe('malformed');
    expect(refusal(req({}, { id: undefined }))).toBe('malformed');
    expect(refusal(req({}, { id: 'bad id' }))).toBe('malformed');
    expect(refusal(req({}, { extra: 1 }))).toBe('malformed');
    expect(refusal(req({ fee: '1' }))).toBe('malformed'); // no fee, no change, no raw transaction
    expect(refusal(req({ rawTx: '0100' }))).toBe('malformed');
    expect(refusal(req({ network: 'regtest' }))).toBe('malformed');
    expect(refusal({ ...req(), payment: [TO, '2000000000'] })).toBe('malformed');
    expect(refusal('dogecoin:' + TO + '?amount=20')).toBe('malformed');
    expect(refusal(null)).toBe('malformed');
    expect(refusal([req()])).toBe('malformed');
    class Fake {
      type = MSG_PAY_REQUEST;
    }
    expect(refusal(new Fake())).toBe('malformed');
  });

  it('refuses insecure and opaque origins (from the browser, never from the message)', () => {
    expect(refusal(req(), 'http://shop.example')).toBe('insecure_origin');
    expect(refusal(req(), 'null')).toBe('insecure_origin');
    expect(refusal(req(), 'https://shop.example/path')).toBe('insecure_origin');
    expect(refusal(req({}, { origin: ORIGIN }), 'http://evil.example')).toBe('malformed'); // an origin key in the message is not even allowed
    const r = checkPayRequest(req(), 'http://evil.example', 'testnet');
    expect(!r.ok && r.id).toBe('p1');
  });

  it('groups an address in fours for reading', () => {
    expect(groupAddress('nABCDEFGHIJ').join(' ')).toBe('nABC DEFG HIJ');
    expect(groupAddress(TO).join('')).toBe(TO);
  });
});
