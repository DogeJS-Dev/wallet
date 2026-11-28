/**
 * 0.6.0: the one request another site may send this wallet: "sign me in" with a DogeJS sign-in
 * challenge. Pure and DOM-free. The protocol and the reasons for every rule are in
 * docs/SIGNIN-REQUEST.md.
 *
 * The site sends the challenge fields without the address line; the wallet picks the address and
 * writes the standard challenge text ("<domain> wants you to sign in with your Dogecoin address:"
 * ..., the format of @dogejs/signin, version 1). Before anything is shown, the request must pass
 * every check below; the origin always comes from the browser (MessageEvent.origin), never from the
 * message. The wallet never signs any other text and never signs transactions for another site.
 */

export const MSG_READY = 'dogejs-wallet:ready';
export const MSG_REQUEST = 'dogejs-signin:request';
export const MSG_RESULT = 'dogejs-signin:result';
export const PROTOCOL_VERSION = 1;

/** Limits, all stricter than (or equal to) the challenge format's own. */
export const LIMITS = {
  /** JSON size of the whole request object. */
  request: 4096,
  /** The challenge text the person signs (with the address in it). */
  message: 2048,
  statement: 512,
  uri: 512,
  nonceMin: 16,
  nonceMax: 128,
  requestId: 128,
  resources: 8,
  id: 64,
  /** A request may stay valid for at most this long from now. */
  maxLifetimeMs: 24 * 60 * 60 * 1000,
  /** Allowed clock difference for "issued in the future" and "not before". */
  skewMs: 5 * 60 * 1000,
} as const;

export type SigninNetwork = 'mainnet' | 'testnet';

/** Why a request was refused. Codes are sent to the site only when they reveal nothing about the wallet. */
export type RefusalCode =
  | 'malformed'
  | 'too_large'
  | 'insecure_origin'
  | 'domain_mismatch'
  | 'uri_mismatch'
  | 'wrong_network'
  | 'expired'
  | 'not_yet_valid'
  | 'no_expiry'
  | 'expiry_too_far';

/** The validated challenge: every field of the sign-in message except the address. */
export interface ChallengeFields {
  readonly domain: string;
  readonly uri: string;
  readonly statement?: string;
  readonly network: SigninNetwork;
  readonly nonce: string;
  readonly issuedAt: string;
  readonly expirationTime: string;
  readonly notBefore?: string;
  readonly requestId?: string;
  readonly resources?: readonly string[];
}

export interface SigninRequest {
  readonly id: string;
  /** The requesting origin as the browser reported it, e.g. "https://example.com". */
  readonly origin: string;
  /** Its host[:port], e.g. "example.com" (what the person sees, large). */
  readonly host: string;
  readonly fields: ChallengeFields;
}

export type RequestCheck =
  | { ok: true; request: SigninRequest }
  | { ok: false; code: RefusalCode; text: string; id?: string; host?: string; origin: string; tellSite: boolean };

const TEXT: Record<RefusalCode, string> = {
  malformed: 'This is not a valid sign-in request. The wallet only signs DogeJS sign-in challenges.',
  too_large: 'This request is too long.',
  insecure_origin: 'The site is not served over a secure connection (https).',
  domain_mismatch: 'The request names a different site than the one that sent it. It may be a phishing attempt.',
  uri_mismatch: 'The request points to a page on a different site than the one that sent it.',
  wrong_network: 'The request is for a different network than this wallet uses.',
  expired: 'This request has expired. Go back to the site and try again.',
  not_yet_valid: 'This request is not valid yet. Check the date and time on this device.',
  no_expiry: 'This request never expires. The wallet only signs requests that expire.',
  expiry_too_far: 'This request stays valid for too long (more than a day).',
};

export function refusalText(code: RefusalCode): string {
  return TEXT[code];
}

// ------------------------------------------------------------------ character helpers (no regex backtracking)

const isDigit = (c: number): boolean => c >= 48 && c <= 57;
const isLower = (c: number): boolean => c >= 97 && c <= 122;
const isUpper = (c: number): boolean => c >= 65 && c <= 90;
const isAlnum = (c: number): boolean => isDigit(c) || isLower(c) || isUpper(c);
function all(s: string, pred: (c: number) => boolean): boolean {
  for (let i = 0; i < s.length; i++) if (!pred(s.charCodeAt(i))) return false;
  return true;
}
/** Controls, line/paragraph separators, bidi controls, zero-width characters, lone surrogates, BOM. */
function forbidden(cp: number): boolean {
  return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0xd800 && cp <= 0xdfff) || (cp >= 0x200b && cp <= 0x200f) || cp === 0x2028 || cp === 0x2029 ||
    (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2060 && cp <= 0x2064) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff || cp === 0xfffe || cp === 0xffff || cp === 0xad;
}

class Refuse extends Error {
  constructor(readonly code: RefusalCode) {
    super(code);
  }
}
const bad = (code: RefusalCode = 'malformed'): never => {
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

function domainOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > 261) return false;
  let host = v;
  const colon = v.lastIndexOf(':');
  if (colon !== -1) {
    host = v.slice(0, colon);
    const port = v.slice(colon + 1);
    if (port.length < 1 || port.length > 5 || !all(port, isDigit) || port.charCodeAt(0) === 48 || Number(port) > 65535) return false;
  }
  if (host.length === 0 || host.length > 253) return false;
  let len = 0;
  let prev = 0;
  for (let i = 0; i <= host.length; i++) {
    const c = i < host.length ? host.charCodeAt(i) : 46;
    if (c === 46) {
      if (len === 0 || len > 63 || prev === 45) return false;
      len = 0;
      prev = 0;
      continue;
    }
    if (!(isLower(c) || isDigit(c) || c === 45)) return false;
    if (c === 45 && len === 0) return false;
    len++;
    prev = c;
  }
  return true;
}

function uriOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > LIMITS.uri) return false;
  if (!all(v, (c) => c >= 0x21 && c <= 0x7e)) return false;
  const colon = v.indexOf(':');
  if (colon < 1 || colon === v.length - 1) return false;
  if (!isUpper(v.charCodeAt(0)) && !isLower(v.charCodeAt(0))) return false;
  for (let i = 1; i < colon; i++) {
    const c = v.charCodeAt(i);
    if (!(isAlnum(c) || c === 43 || c === 45 || c === 46)) return false;
  }
  return true;
}

function statementOk(v: unknown): v is string {
  if (typeof v !== 'string' || v.length === 0 || v.length > LIMITS.statement) return false;
  if (v.startsWith(' ') || v.endsWith(' ')) return false;
  for (const ch of v) if (forbidden(ch.codePointAt(0) as number)) return false;
  return true;
}

function two(s: string, at: number): number {
  const a = s.charCodeAt(at);
  const b = s.charCodeAt(at + 1);
  return isDigit(a) && isDigit(b) ? (a - 48) * 10 + (b - 48) : -1;
}

/** The challenge format's strict UTC profile: YYYY-MM-DDTHH:MM:SSZ or YYYY-MM-DDTHH:MM:SS.mmmZ. NaN otherwise. */
export function parseTime(s: unknown): number {
  if (typeof s !== 'string' || (s.length !== 20 && s.length !== 24)) return NaN;
  if (!(s[4] === '-' && s[7] === '-' && s[10] === 'T' && s[13] === ':' && s[16] === ':' && s[s.length - 1] === 'Z' && (s.length === 20 || s[19] === '.'))) return NaN;
  const y = two(s, 0) * 100 + two(s, 2);
  const mo = two(s, 5);
  const d = two(s, 8);
  const h = two(s, 11);
  const mi = two(s, 14);
  const se = two(s, 17);
  let ms = 0;
  if (s.length === 24) {
    if (!all(s.slice(20, 23), isDigit)) return NaN;
    ms = Number(s.slice(20, 23));
  }
  if (two(s, 0) < 0 || two(s, 2) < 0 || mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || se < 0 || se > 59 || y < 1970) return NaN;
  const t = Date.UTC(y, mo - 1, d, h, mi, se, ms);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return NaN;
  return t;
}

/** Reads the requesting origin. Only https, or plain http on this computer (localhost), is accepted. */
export function originHost(origin: string): { host: string } | undefined {
  if (typeof origin !== 'string' || origin === 'null' || origin.length > 300) return undefined;
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    return undefined;
  }
  if (u.origin !== origin) return undefined;
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) return { host: u.host };
  return undefined;
}

const REQUEST_KEYS = ['type', 'v', 'id', 'challenge'] as const;
const CHALLENGE_KEYS = ['domain', 'uri', 'statement', 'network', 'nonce', 'issuedAt', 'expirationTime', 'notBefore', 'requestId', 'resources'] as const;
/** A placeholder of the longest P2PKH address length, for the length check before an address is chosen. */
const LONGEST_ADDRESS = 'n'.repeat(35);

/**
 * Checks a request that arrived from `origin` (MessageEvent.origin). `walletNetwork` is the
 * network the wallet uses now; `now` is epoch ms. Refuses unless every rule holds.
 */
export function checkSigninRequest(data: unknown, origin: string, walletNetwork: SigninNetwork, now: number): RequestCheck {
  let id: string | undefined;
  const o = originHost(origin);
  const refuse = (code: RefusalCode): RequestCheck => ({
    ok: false,
    code,
    text: TEXT[code],
    origin,
    ...(o ? { host: o.host } : {}),
    ...(id !== undefined ? { id } : {}),
    // Telling the site the wallet's network would reveal something about the wallet before approval.
    tellSite: code !== 'wrong_network',
  });
  try {
    if (!plainObject(data)) bad();
    const d = data as Record<string, unknown>;
    if (typeof d['id'] === 'string' && d['id'].length >= 1 && d['id'].length <= LIMITS.id && all(d['id'], (c) => isAlnum(c) || c === 45 || c === 95)) id = d['id'];
    let size = 0;
    try {
      size = JSON.stringify(d).length;
    } catch {
      bad();
    }
    if (size > LIMITS.request) bad('too_large');
    if (d['type'] !== MSG_REQUEST || d['v'] !== PROTOCOL_VERSION || id === undefined) bad();
    onlyKeys(d, REQUEST_KEYS);
    const c = d['challenge'];
    if (!plainObject(c)) bad();
    const ch = c as Record<string, unknown>;
    onlyKeys(ch, CHALLENGE_KEYS);
    if (!o) bad('insecure_origin');
    const host = (o as { host: string }).host;

    if (!domainOk(ch['domain'])) bad();
    if (typeof ch['uri'] === 'string' && ch['uri'].length > LIMITS.uri) bad('too_large');
    if (!uriOk(ch['uri'])) bad();
    if (ch['statement'] !== undefined) {
      if (typeof ch['statement'] === 'string' && ch['statement'].length > LIMITS.statement) bad('too_large');
      if (!statementOk(ch['statement'])) bad();
    }
    if (ch['network'] !== 'mainnet' && ch['network'] !== 'testnet') bad();
    const nonce = ch['nonce'];
    if (typeof nonce !== 'string' || nonce.length < LIMITS.nonceMin || nonce.length > LIMITS.nonceMax || !all(nonce, isAlnum)) bad();
    const issued = parseTime(ch['issuedAt']);
    if (Number.isNaN(issued)) bad();
    if (ch['expirationTime'] === undefined) bad('no_expiry');
    const exp = parseTime(ch['expirationTime']);
    if (Number.isNaN(exp) || exp <= issued) bad();
    let nbf = NaN;
    if (ch['notBefore'] !== undefined) {
      nbf = parseTime(ch['notBefore']);
      if (Number.isNaN(nbf) || nbf >= exp) bad();
    }
    if (ch['requestId'] !== undefined) {
      const r = ch['requestId'];
      if (typeof r !== 'string' || r.length < 1 || r.length > LIMITS.requestId || !all(r, (x) => x >= 0x21 && x <= 0x7e)) bad();
    }
    if (ch['resources'] !== undefined) {
      const r = ch['resources'];
      if (!Array.isArray(r) || r.length < 1) bad();
      if ((r as unknown[]).length > LIMITS.resources) bad('too_large');
      for (const x of r as unknown[]) if (!uriOk(x)) bad();
    }

    // Anti-phishing: the challenge must name the site that actually asked, and point to it.
    if (ch['domain'] !== host) bad('domain_mismatch');
    let uriOrigin = '';
    try {
      uriOrigin = new URL(ch['uri'] as string).origin;
    } catch {
      bad('uri_mismatch');
    }
    if (uriOrigin !== origin) bad('uri_mismatch');
    if (ch['network'] !== walletNetwork) bad('wrong_network');

    const fields: ChallengeFields = Object.freeze({
      domain: ch['domain'] as string,
      uri: ch['uri'] as string,
      network: ch['network'] as SigninNetwork,
      nonce,
      issuedAt: ch['issuedAt'] as string,
      expirationTime: ch['expirationTime'] as string,
      ...(ch['statement'] !== undefined ? { statement: ch['statement'] as string } : {}),
      ...(ch['notBefore'] !== undefined ? { notBefore: ch['notBefore'] as string } : {}),
      ...(ch['requestId'] !== undefined ? { requestId: ch['requestId'] as string } : {}),
      ...(ch['resources'] !== undefined ? { resources: Object.freeze([...(ch['resources'] as string[])]) } : {}),
    }) as ChallengeFields;
    const timing = timeCheck(fields, now);
    if (timing) bad(timing);
    // The text the person would sign must stay within the limit with any address, and must parse back.
    const sample = challengeText(fields, LONGEST_ADDRESS);
    if (sample.length > LIMITS.message) bad('too_large');
    parseChallengeText(sample);
    return { ok: true, request: Object.freeze({ id: id as string, origin, host, fields }) };
  } catch (e) {
    if (e instanceof Refuse) return refuse(e.code);
    return refuse('malformed');
  }
}

/** The time rules alone (run again when the person presses "Sign in"). */
export function timeCheck(f: ChallengeFields, now: number): RefusalCode | undefined {
  const issued = parseTime(f.issuedAt);
  const exp = parseTime(f.expirationTime);
  if (now >= exp) return 'expired';
  if (issued > now + LIMITS.skewMs) return 'not_yet_valid';
  if (f.notBefore !== undefined && parseTime(f.notBefore) > now + LIMITS.skewMs) return 'not_yet_valid';
  if (exp - now > LIMITS.maxLifetimeMs) return 'expiry_too_far';
  return undefined;
}

const HEADER_SUFFIX = ' wants you to sign in with your Dogecoin address:';

/** The standard challenge text (format version 1 of @dogejs/signin) for `address`. */
export function challengeText(f: ChallengeFields, address: string): string {
  const lines: string[] = [`${f.domain}${HEADER_SUFFIX}`, address, ''];
  if (f.statement !== undefined) lines.push(f.statement, '');
  else lines.push('');
  lines.push(`URI: ${f.uri}`, 'Version: 1', `Network: ${f.network}`, `Nonce: ${f.nonce}`, `Issued At: ${f.issuedAt}`, `Expiration Time: ${f.expirationTime}`);
  if (f.notBefore !== undefined) lines.push(`Not Before: ${f.notBefore}`);
  if (f.requestId !== undefined) lines.push(`Request ID: ${f.requestId}`);
  if (f.resources !== undefined) lines.push('Resources:', ...f.resources.map((r) => `- ${r}`));
  return lines.join('\n');
}

/**
 * Strict parser for the texts this wallet writes: reads the fields back and accepts the text only
 * if writing those fields again gives exactly the same text. Throws on anything else.
 */
export function parseChallengeText(text: string): ChallengeFields & { address: string } {
  if (typeof text !== 'string' || text.length === 0 || text.length > LIMITS.message || text.includes('\r')) throw new Error('not a challenge');
  const lines = text.split('\n');
  const head = lines[0] ?? '';
  if (!head.endsWith(HEADER_SUFFIX)) throw new Error('not a challenge');
  const address = lines[1] ?? '';
  let i = lines[3] === '' ? 4 : 5;
  const statement = i === 5 ? lines[3] : undefined;
  const take = (key: string, optional = false): string | undefined => {
    const l = lines[i];
    if (l !== undefined && l.startsWith(`${key}: `)) {
      i++;
      return l.slice(key.length + 2);
    }
    if (optional) return undefined;
    throw new Error(`missing ${key}`);
  };
  const uri = take('URI') as string;
  if (take('Version') !== '1') throw new Error('version');
  const network = take('Network') as SigninNetwork;
  const nonce = take('Nonce') as string;
  const issuedAt = take('Issued At') as string;
  const expirationTime = take('Expiration Time') as string;
  const notBefore = take('Not Before', true);
  const requestId = take('Request ID', true);
  let resources: string[] | undefined;
  if (lines[i] === 'Resources:') {
    i++;
    resources = [];
    while (i < lines.length && (lines[i] as string).startsWith('- ')) resources.push((lines[i++] as string).slice(2));
  }
  const f: ChallengeFields = {
    domain: head.slice(0, head.length - HEADER_SUFFIX.length), uri, network, nonce, issuedAt, expirationTime,
    ...(statement !== undefined ? { statement } : {}),
    ...(notBefore !== undefined ? { notBefore } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
    ...(resources !== undefined ? { resources } : {}),
  };
  if (!domainOk(f.domain) || !uriOk(f.uri) || (f.statement !== undefined && !statementOk(f.statement)) || (network !== 'mainnet' && network !== 'testnet')) throw new Error('bad field');
  if (Number.isNaN(parseTime(issuedAt)) || Number.isNaN(parseTime(expirationTime))) throw new Error('bad time');
  if (challengeText(f, address) !== text) throw new Error('not canonical');
  return { ...f, address };
}

/** The answer to the site, addressed with postMessage(answer, request origin). */
export type SigninAnswer =
  | { type: typeof MSG_RESULT; v: 1; id: string; ok: true; address: string; signature: string }
  | { type: typeof MSG_RESULT; v: 1; id: string; ok: false; error: 'rejected' | 'refused' | 'busy'; reason?: RefusalCode };
