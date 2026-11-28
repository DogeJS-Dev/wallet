/**
 * 0.7.0: the second (and last) request another site may send this wallet: "pay this amount to this
 * address". Pure and DOM-free. The protocol and the reason for every rule are in
 * docs/PAY-REQUEST.md; the sign-in request (signin-request.ts) is the first.
 *
 * The request names an address, an amount in koinu (a decimal string, so no float can round it), the
 * network and an optional label. The origin always comes from the browser (MessageEvent.origin),
 * never from the message. The wallet never pays without the person approving the exact amount on
 * its own approval sheet, and the payment goes through the normal send path with every guard.
 */

import { MAX_MONEY, decodeAddress, formatDoge, mainnet, testnet } from '@dogejs/core';
import { originHost, PROTOCOL_VERSION } from './signin-request.js';
import { MIN_SEND } from './send.js';

export { PROTOCOL_VERSION };
export const MSG_PAY_REQUEST = 'dogejs-pay:request';
export const MSG_PAY_RESULT = 'dogejs-pay:result';

export const PAY_LIMITS = {
  /** JSON size of the whole request object. */
  request: 1024,
  id: 64,
  /** P2PKH/P2SH addresses are 26 to 35 characters; a little room, no more. */
  address: 40,
  /** Digits of a koinu amount (MAX_MONEY has 19). */
  amountDigits: 19,
  label: 100,
  /** Smallest payment: the wallet's own minimum (0.01 DOGE, Core's dust threshold). */
  minKoinu: MIN_SEND,
  /** Largest amount a request may name: MAX_MONEY (10 billion DOGE), as in Dogecoin Core. */
  maxKoinu: MAX_MONEY,
} as const;

export type PayNetwork = 'mainnet' | 'testnet';

export type PayRefusalCode = 'malformed' | 'too_large' | 'insecure_origin' | 'bad_address' | 'bad_amount' | 'wrong_network';

export interface PayRequest {
  readonly id: string;
  /** The requesting origin as the browser reported it. */
  readonly origin: string;
  /** Its host[:port] (shown large). */
  readonly host: string;
  readonly address: string;
  readonly amount: bigint;
  readonly network: PayNetwork;
  /** Cleaned label: plain text, shown as text only. */
  readonly label?: string;
}

export type PayCheck =
  | { ok: true; request: PayRequest }
  | { ok: false; code: PayRefusalCode; text: string; id?: string; host?: string; origin: string; tellSite: boolean };

const TEXT: Record<PayRefusalCode, string> = {
  malformed: 'This is not a valid payment request.',
  too_large: 'This request is too long.',
  insecure_origin: 'The site is not served over a secure connection (https).',
  bad_address: 'The request names an address that is not a valid Dogecoin address.',
  bad_amount: `The amount is not valid. A payment request must ask for at least ${formatDoge(PAY_LIMITS.minKoinu)} DOGE, in whole koinu.`,
  wrong_network: 'This payment is for a different network than this wallet uses. Coins sent across networks are lost, so it was refused.',
};

export function payRefusalText(code: PayRefusalCode): string {
  return TEXT[code];
}

class Refuse extends Error {
  constructor(readonly code: PayRefusalCode) {
    super(code);
  }
}
const bad = (code: PayRefusalCode = 'malformed'): never => {
  throw new Refuse(code);
};

function plainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

function onlyKeys(o: Record<string, unknown>, allowed: readonly string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) bad();
}

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isAlnum = (c: number): boolean => isDigit(c) || (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
function all(s: string, pred: (c: number) => boolean): boolean {
  for (let i = 0; i < s.length; i++) if (!pred(s.charCodeAt(i))) return false;
  return true;
}
/** Controls, bidi controls, zero-width characters, separators, lone surrogates, BOM, soft hyphen. */
function forbidden(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff) || (cp >= 0x200b && cp <= 0x200f) || cp === 0x2028 || cp === 0x2029 ||
    (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x2064) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff || cp === 0xfffe || cp === 0xffff || cp === 0xad;
}

const REQUEST_KEYS = ['type', 'v', 'id', 'payment'] as const;
const PAYMENT_KEYS = ['address', 'amount', 'network', 'label'] as const;

/**
 * Checks a payment request that arrived from `origin` (MessageEvent.origin). `walletNetwork` is the
 * network the wallet uses now. Refuses unless every rule holds. A wrong-network refusal is not told
 * to the site (it would reveal the wallet's network before approval).
 */
export function checkPayRequest(data: unknown, origin: string, walletNetwork: PayNetwork): PayCheck {
  let id: string | undefined;
  const o = originHost(origin);
  const refuse = (code: PayRefusalCode): PayCheck => ({
    ok: false,
    code,
    text: TEXT[code],
    origin,
    ...(o ? { host: o.host } : {}),
    ...(id !== undefined ? { id } : {}),
    tellSite: code !== 'wrong_network',
  });
  try {
    if (!plainObject(data)) bad();
    const d = data as Record<string, unknown>;
    if (typeof d['id'] === 'string' && d['id'].length >= 1 && d['id'].length <= PAY_LIMITS.id && all(d['id'], (c) => isAlnum(c) || c === 45 || c === 95)) id = d['id'];
    let size = 0;
    try {
      size = JSON.stringify(d).length;
    } catch {
      bad();
    }
    if (size > PAY_LIMITS.request) bad('too_large');
    if (d['type'] !== MSG_PAY_REQUEST || d['v'] !== PROTOCOL_VERSION || id === undefined) bad();
    onlyKeys(d, REQUEST_KEYS);
    const p = d['payment'];
    if (!plainObject(p)) bad();
    const pay = p as Record<string, unknown>;
    onlyKeys(pay, PAYMENT_KEYS);
    if (!o) bad('insecure_origin');
    const host = (o as { host: string }).host;

    const network = pay['network'];
    if (network !== 'mainnet' && network !== 'testnet') bad();

    const address = pay['address'];
    if (typeof address !== 'string') bad();
    if ((address as string).length > PAY_LIMITS.address) bad('too_large');
    if (!all(address as string, isAlnum)) bad('bad_address');
    try {
      decodeAddress(address as string, network === 'mainnet' ? mainnet : testnet);
    } catch {
      bad('bad_address');
    }

    const amount = pay['amount'];
    if (typeof amount !== 'string' || amount.length === 0 || amount.length > PAY_LIMITS.amountDigits || !all(amount, isDigit) || amount.charCodeAt(0) === 48) bad('bad_amount');
    const koinu = BigInt(amount as string);
    if (koinu < PAY_LIMITS.minKoinu || koinu > PAY_LIMITS.maxKoinu) bad('bad_amount');

    let label: string | undefined;
    if (pay['label'] !== undefined) {
      const l = pay['label'];
      if (typeof l !== 'string') bad();
      if ((l as string).length > PAY_LIMITS.label) bad('too_large');
      for (const ch of l as string) if (forbidden(ch.codePointAt(0)!)) bad();
      const t = (l as string).replace(/\s+/g, ' ').trim();
      if (t) label = t;
    }

    // Last: a request for the other network is refused without telling the site why.
    if (network !== walletNetwork) bad('wrong_network');

    return {
      ok: true,
      request: Object.freeze({ id: id as string, origin, host, address: address as string, amount: koinu, network: network as PayNetwork, ...(label ? { label } : {}) }),
    };
  } catch (e) {
    if (e instanceof Refuse) return refuse(e.code);
    return refuse('malformed');
  }
}

/** Why a payment request ended without a payment, as told to the site. */
export type PayError = 'rejected' | 'refused' | 'busy' | 'failed' | 'unclear';

/** The answer to the site, addressed with postMessage(answer, request origin). */
export type PayAnswer =
  | { type: typeof MSG_PAY_RESULT; v: 1; id: string; ok: true; txid: string }
  | { type: typeof MSG_PAY_RESULT; v: 1; id: string; ok: false; error: PayError; reason?: PayRefusalCode };

/** "D8vF 2kq1 ..." groups of four for reading an address aloud or comparing it. */
export function groupAddress(address: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < address.length; i += 4) out.push(address.slice(i, i + 4));
  return out;
}
