/**
 * Encryption at rest for the wallet seed.
 *
 * Design (version 1):
 * - KDF: PBKDF2-HMAC-SHA-256 via WebCrypto, 600,000 iterations (OWASP Password Storage Cheat Sheet,
 *   2023 recommendation for PBKDF2-HMAC-SHA256), 16-byte random salt. A memory-hard KDF (scrypt,
 *   Argon2id) would resist GPU guessing better, but WebCrypto offers none and this package adds no
 *   dependencies; the envelope is versioned so a later version can switch. The iteration count is
 *   stored in the envelope, authenticated, and bounded on read (100,000 to 10,000,000).
 * - Cipher: AES-256-GCM via WebCrypto, 12-byte random nonce (fresh for every encryption, and each
 *   encryption also uses a fresh salt and therefore a fresh key), 128-bit tag.
 * - Associated data: the canonical JSON of the header (format, version, KDF parameters, nonce), so
 *   changing any parameter (for example lowering the iteration count) makes decryption fail.
 * - Plaintext: 1 byte payload version (0x01) followed by the 64-byte BIP39 seed. The recovery phrase
 *   itself is NOT stored: it is shown once at creation and lives only on the user's paper.
 * - Errors: a wrong passphrase and a tampered ciphertext/tag/header both fail the same GCM check and
 *   produce the same VaultError("UNLOCK_FAILED") with the same message, after the same amount of KDF
 *   work. Structural problems that do not depend on the passphrase (not JSON, unknown version) are
 *   reported separately; telling them apart gives an attacker nothing they cannot see in the stored
 *   text anyway.
 * - The derived key is a non-extractable CryptoKey. The passphrase bytes are wiped after import
 *   (best effort; the passphrase string itself is immutable and cannot be wiped in JavaScript).
 *
 * 0.5.0: unlock method. An envelope may carry `"method":"pin"` (a 6-digit PIN instead of a
 * passphrase). A missing field means a passphrase, so every 0.1-0.4 envelope reads exactly as
 * before (same fields, same associated data). When present, `method` is part of the associated
 * data, so adding, removing or changing it makes decryption fail like a wrong secret. PIN vaults
 * use a much higher iteration count (PIN_KDF_ITERATIONS, stored and authenticated per vault):
 * a PIN has only 1,000,000 possible values, so each guess must be as slow as the unlock screen
 * can bear. It cannot make offline guessing of a copied vault impossible, only slower.
 *
 * 0.7.0: backup later. A wallet created with "back up later" keeps its recovery phrase until the
 * backup is done, so the phrase can be shown again after the PIN or password is entered. The
 * 64-byte seed cannot give the phrase back (BIP39 seeds are a one-way hash of the phrase), so such a
 * vault also holds the phrase's entropy (16 to 32 bytes) INSIDE the same AES-GCM ciphertext:
 * payload version 0x02 = 0x02 || seed(64) || entropy. Nothing is added to the header and nothing is
 * stored in the clear. When the backup check passes, the vault is rewritten as payload 0x01 (seed
 * only, exactly the 0.1-0.6 payload) by `resealVault`, which reuses the vault's key (same salt and
 * iterations, a fresh random nonce). Anyone who can decrypt a 0x02 vault learns the phrase; anyone
 * who can decrypt a 0x01 vault learns the seed, which controls the same coins.
 */

import { fromBase64, toBase64, wipe } from './bytes.js';

export const VAULT_FORMAT = 'dogejs-wallet-vault' as const;
export const VAULT_VERSION = 1;
export const KDF_ITERATIONS = 600_000;
export const MIN_KDF_ITERATIONS = 100_000;
export const MAX_KDF_ITERATIONS = 10_000_000;
/**
 * PIN vaults (0.5.0): measured in headless Chrome on the build machine (2-core Xeon 2.1 GHz),
 * PBKDF2-SHA-256 runs about 5.6 million iterations per second: 11,000,000 iterations take about
 * 1.9-2.0 s, and a whole unlock (key derivation, decryption, account) about 2.3 s there; 12,000,000
 * went past 2.5 s. Phones are slower. Stored per vault, so it can be raised later.
 */
export const PIN_KDF_ITERATIONS = 11_000_000;
/** Upper bound accepted on read for PIN vaults (a damaged or hostile count cannot freeze the page for long). */
export const MAX_PIN_KDF_ITERATIONS = 40_000_000;
export const SALT_BYTES = 16;
export const NONCE_BYTES = 12;
export const SEED_BYTES = 64;
const PAYLOAD_VERSION = 0x01;
/** 0.7.0: seed followed by the recovery phrase entropy (wallets whose backup is not done yet). */
const PAYLOAD_WITH_PHRASE = 0x02;
/** BIP39 entropy sizes: 12, 15, 18, 21, 24 words. */
export const ENTROPY_SIZES: readonly number[] = [16, 20, 24, 28, 32];
/** TypeScript's DOM types want ArrayBuffer-backed views; ours always are. */
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

/** How the vault is unlocked. Envelopes without a `method` field are passphrase vaults. */
export type VaultMethod = 'passphrase' | 'pin';

export interface VaultEnvelopeV1 {
  format: typeof VAULT_FORMAT;
  v: 1;
  /** 0.5.0: present only for PIN vaults. Authenticated (part of the associated data) when present. */
  method?: 'pin';
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  cipher: { name: 'AES-GCM'; iv: string };
  /** Ciphertext with the 16-byte GCM tag appended (WebCrypto layout), base64. */
  ct: string;
}

export type VaultErrorCode = 'UNLOCK_FAILED' | 'MALFORMED' | 'UNSUPPORTED_VERSION' | 'UNAVAILABLE';

const MESSAGES: Record<VaultErrorCode, string> = {
  UNLOCK_FAILED:
    'Could not unlock. The password is wrong, or the stored wallet data is damaged. Check Caps Lock and try again. If you are sure the password is right, restore the wallet from your recovery phrase.',
  MALFORMED: 'The stored wallet data is not readable. Restore the wallet from your recovery phrase.',
  UNSUPPORTED_VERSION: 'The stored wallet was made by a newer version of this app. Update the app, or restore from your recovery phrase.',
  UNAVAILABLE: 'This browser does not offer the WebCrypto functions the wallet needs (a secure https or localhost page is required).',
};

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode) {
    super(MESSAGES[code]);
    this.name = 'VaultError';
    this.code = code;
  }
}

export interface VaultCryptoOptions {
  /** Defaults to globalThis.crypto.subtle. */
  subtle?: SubtleCrypto;
  /** Defaults to globalThis.crypto.getRandomValues. */
  getRandomValues?: <T extends Uint8Array>(a: T) => T;
  /** For encryption of a passphrase vault: iteration count (default KDF_ITERATIONS). Must be within the bounds below. */
  iterations?: number;
  /** For encryption of a PIN vault: iteration count (default PIN_KDF_ITERATIONS). Lowered only in tests. */
  pinIterations?: number;
  /** For decryption: lowest accepted iteration count (default MIN_KDF_ITERATIONS). Lowered only in tests. */
  minIterations?: number;
}

function subtleOf(o: VaultCryptoOptions): SubtleCrypto {
  const s = o.subtle ?? globalThis.crypto?.subtle;
  if (!s) throw new VaultError('UNAVAILABLE');
  return s;
}

function randomBytes(n: number, o: VaultCryptoOptions): Uint8Array {
  const out = new Uint8Array(n);
  if (o.getRandomValues) o.getRandomValues(out);
  else globalThis.crypto.getRandomValues(out);
  return out;
}

/** Passphrases are normalized to Unicode NFKC so the same text typed on different keyboards gives the same key. */
export function normalizePassphrase(passphrase: string): string {
  return passphrase.normalize('NFKC');
}

function header(env: Pick<VaultEnvelopeV1, 'format' | 'v' | 'kdf' | 'cipher' | 'method'>): Uint8Array {
  // Fixed key order: this exact text is the GCM associated data. Passphrase vaults (no `method`)
  // give exactly the 0.1-0.4 text.
  const canonical = JSON.stringify({
    format: env.format,
    v: env.v,
    ...(env.method === 'pin' ? { method: 'pin' } : {}),
    kdf: { name: env.kdf.name, hash: env.kdf.hash, iterations: env.kdf.iterations, salt: env.kdf.salt },
    cipher: { name: env.cipher.name, iv: env.cipher.iv },
  });
  return new TextEncoder().encode(canonical);
}

async function deriveKey(subtle: SubtleCrypto, passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const pw = new TextEncoder().encode(normalizePassphrase(passphrase));
  try {
    const base = await subtle.importKey('raw', bs(pw), 'PBKDF2', false, ['deriveKey']);
    return await subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: bs(salt), iterations },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    );
  } finally {
    wipe(pw);
  }
}

function checkIterations(n: unknown, min: number, max = MAX_KDF_ITERATIONS): number {
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) throw new VaultError('MALFORMED');
  return n;
}

/** A 6-digit PIN, exactly. Weak-PIN rules live in pin.ts; this is only the shape. */
const PIN_SHAPE = /^[0-9]{6}$/;

/**
 * Encrypts a 64-byte BIP39 seed. Returns the envelope as a JSON string. The caller keeps ownership of `seed`.
 * `method` 'pin' (0.5.0) writes a PIN vault: the secret must be exactly 6 digits, and the PIN
 * iteration count is used.
 */
export async function encryptSeed(seed: Uint8Array, passphrase: string, options: VaultCryptoOptions = {}, method: VaultMethod = 'passphrase', entropy?: Uint8Array): Promise<string> {
  if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) throw new TypeError('seed must be 64 bytes');
  if (entropy !== undefined && (!(entropy instanceof Uint8Array) || !ENTROPY_SIZES.includes(entropy.length))) throw new TypeError('entropy must be 16, 20, 24, 28 or 32 bytes');
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw new TypeError('passphrase must be a non-empty string');
  if (method !== 'passphrase' && method !== 'pin') throw new TypeError('unknown vault method');
  if (method === 'pin' && !PIN_SHAPE.test(passphrase)) throw new TypeError('a PIN must be exactly 6 digits');
  const subtle = subtleOf(options);
  const pin = method === 'pin';
  const iterations = checkIterations(
    pin ? (options.pinIterations ?? PIN_KDF_ITERATIONS) : (options.iterations ?? KDF_ITERATIONS),
    Math.min(options.minIterations ?? MIN_KDF_ITERATIONS, MIN_KDF_ITERATIONS),
    pin ? MAX_PIN_KDF_ITERATIONS : MAX_KDF_ITERATIONS,
  );
  const salt = randomBytes(SALT_BYTES, options);
  const iv = randomBytes(NONCE_BYTES, options);
  const head = {
    format: VAULT_FORMAT as typeof VAULT_FORMAT,
    v: VAULT_VERSION as 1,
    ...(pin ? { method: 'pin' as const } : {}),
    kdf: { name: 'PBKDF2' as const, hash: 'SHA-256' as const, iterations, salt: toBase64(salt) },
    cipher: { name: 'AES-GCM' as const, iv: toBase64(iv) },
  };
  const key = await deriveKey(subtle, passphrase, salt, iterations);
  const plain = payloadBytes(seed, entropy);
  try {
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(header(head)), tagLength: 128 }, key, bs(plain)));
    const env: VaultEnvelopeV1 = { ...head, ct: toBase64(ct) };
    return JSON.stringify(env);
  } finally {
    wipe(plain);
  }
}

/** 0x01 || seed, or (0.7.0) 0x02 || seed || entropy. The caller wipes the result. */
function payloadBytes(seed: Uint8Array, entropy: Uint8Array | undefined): Uint8Array {
  const plain = new Uint8Array(1 + SEED_BYTES + (entropy?.length ?? 0));
  plain[0] = entropy ? PAYLOAD_WITH_PHRASE : PAYLOAD_VERSION;
  plain.set(seed, 1);
  if (entropy) plain.set(entropy, 1 + SEED_BYTES);
  return plain;
}

/** What a vault holds once decrypted. The caller must wipe both arrays. */
export interface VaultContents {
  seed: Uint8Array;
  /** 0.7.0: the recovery phrase entropy, only in vaults whose backup is not done yet. */
  entropy?: Uint8Array;
}

function readPayload(plain: Uint8Array): VaultContents {
  if (plain[0] === PAYLOAD_VERSION && plain.length === 1 + SEED_BYTES) return { seed: plain.slice(1) };
  if (plain[0] === PAYLOAD_WITH_PHRASE && ENTROPY_SIZES.includes(plain.length - 1 - SEED_BYTES)) {
    return { seed: plain.slice(1, 1 + SEED_BYTES), entropy: plain.slice(1 + SEED_BYTES) };
  }
  throw new VaultError('MALFORMED');
}

/** Parses and structurally validates an envelope (no passphrase needed). Throws VaultError MALFORMED / UNSUPPORTED_VERSION. */
export function parseEnvelope(text: string, minIterations = MIN_KDF_ITERATIONS): VaultEnvelopeV1 {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new VaultError('MALFORMED');
  }
  if (!raw || typeof raw !== 'object') throw new VaultError('MALFORMED');
  const o = raw as Record<string, unknown>;
  if (o.format !== VAULT_FORMAT) throw new VaultError('MALFORMED');
  if (typeof o.v !== 'number') throw new VaultError('MALFORMED');
  if (o.v !== VAULT_VERSION) throw new VaultError(o.v > VAULT_VERSION ? 'UNSUPPORTED_VERSION' : 'MALFORMED');
  const kdf = o.kdf as Record<string, unknown> | undefined;
  const cipher = o.cipher as Record<string, unknown> | undefined;
  if (!kdf || typeof kdf !== 'object' || kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256') throw new VaultError('MALFORMED');
  if (!cipher || typeof cipher !== 'object' || cipher.name !== 'AES-GCM') throw new VaultError('MALFORMED');
  // 0.5.0: absent = passphrase (every older envelope); "pin" = PIN vault; anything else is refused.
  if (o.method !== undefined && o.method !== 'pin') throw new VaultError('MALFORMED');
  const pin = o.method === 'pin';
  const iterations = checkIterations(kdf.iterations, minIterations, pin ? MAX_PIN_KDF_ITERATIONS : MAX_KDF_ITERATIONS);
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ct: Uint8Array;
  try {
    salt = fromBase64(kdf.salt as string);
    iv = fromBase64(cipher.iv as string);
    ct = fromBase64(o.ct as string);
  } catch {
    throw new VaultError('MALFORMED');
  }
  // 0x01 payload (seed), or 0.7.0's 0x02 payload (seed and phrase entropy).
  const extra = ct.length - (1 + SEED_BYTES + 16);
  if (salt.length !== SALT_BYTES || iv.length !== NONCE_BYTES || (extra !== 0 && !ENTROPY_SIZES.includes(extra))) throw new VaultError('MALFORMED');
  return {
    format: VAULT_FORMAT as typeof VAULT_FORMAT,
    v: 1,
    ...(pin ? { method: 'pin' as const } : {}),
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: kdf.salt as string },
    cipher: { name: 'AES-GCM', iv: cipher.iv as string },
    ct: o.ct as string,
  };
}

/**
 * Decrypts the envelope and returns the 64-byte seed. The caller must wipe it when done.
 * Wrong passphrase and tampering are indistinguishable: both throw VaultError("UNLOCK_FAILED").
 */
export async function decryptSeed(text: string, passphrase: string, options: VaultCryptoOptions = {}): Promise<Uint8Array> {
  const c = await decryptVault(text, passphrase, options);
  if (c.entropy) wipe(c.entropy);
  return c.seed;
}

async function openWithKey(text: string, passphrase: string, options: VaultCryptoOptions): Promise<{ env: VaultEnvelopeV1; key: CryptoKey; subtle: SubtleCrypto; plain: Uint8Array }> {
  const subtle = subtleOf(options);
  const env = parseEnvelope(text, options.minIterations ?? MIN_KDF_ITERATIONS);
  const salt = fromBase64(env.kdf.salt);
  const iv = fromBase64(env.cipher.iv);
  const ct = fromBase64(env.ct);
  const key = await deriveKey(subtle, typeof passphrase === 'string' ? passphrase : '', salt, env.kdf.iterations);
  try {
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(header(env)), tagLength: 128 }, key, bs(ct)));
    return { env, key, subtle, plain };
  } catch {
    throw new VaultError('UNLOCK_FAILED');
  }
}

/**
 * 0.7.0: decrypts the envelope and returns the seed and, for a vault whose backup is not done yet,
 * the recovery phrase entropy. Same errors as decryptSeed. The caller must wipe both.
 */
export async function decryptVault(text: string, passphrase: string, options: VaultCryptoOptions = {}): Promise<VaultContents> {
  const { plain } = await openWithKey(text, passphrase, options);
  try {
    return readPayload(plain);
  } finally {
    wipe(plain);
  }
}

/**
 * 0.7.0: rewrites a vault without the recovery phrase entropy (after the backup check passed).
 * The key is derived once from the secret (same salt and iterations, so no second slow KDF run);
 * the new ciphertext uses a fresh random nonce and is decrypted again before it is returned.
 * Returns the new envelope text, or the same text if the vault holds no entropy.
 */
export async function resealWithoutPhrase(text: string, passphrase: string, options: VaultCryptoOptions = {}): Promise<string> {
  const { env, key, subtle, plain } = await openWithKey(text, passphrase, options);
  let contents: VaultContents | undefined;
  let next: Uint8Array | undefined;
  try {
    contents = readPayload(plain);
    if (!contents.entropy) return text;
    next = payloadBytes(contents.seed, undefined);
    const iv = randomBytes(NONCE_BYTES, options);
    const head = { format: env.format, v: env.v, ...(env.method === 'pin' ? { method: 'pin' as const } : {}), kdf: env.kdf, cipher: { name: 'AES-GCM' as const, iv: toBase64(iv) } };
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(header(head)), tagLength: 128 }, key, bs(next)));
    const out = JSON.stringify({ ...head, ct: toBase64(ct) } satisfies VaultEnvelopeV1);
    // Self-check with the same key before the caller replaces the stored vault.
    const back = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: bs(iv), additionalData: bs(header(head)), tagLength: 128 }, key, bs(ct)));
    const same = back.length === next.length && back.every((b, i) => b === next![i]);
    wipe(back);
    if (!same) throw new VaultError('MALFORMED');
    return out;
  } finally {
    wipe(plain);
    if (next) wipe(next);
    if (contents) {
      wipe(contents.seed);
      if (contents.entropy) wipe(contents.entropy);
    }
  }
}

/** 0.7.0: whether a stored vault could hold phrase entropy (from its size alone; no secret needed). */
export function vaultMayHoldPhrase(text: string): boolean {
  return fromBase64(parseEnvelope(text, 1).ct).length > 1 + SEED_BYTES + 16;
}

/** Public, non-secret facts about an envelope, for the About screen. */
export function describeEnvelope(text: string): { version: number; kdf: string; iterations: number; cipher: string; method: VaultMethod } {
  const env = parseEnvelope(text, 1);
  return { version: env.v, kdf: `PBKDF2-HMAC-${env.kdf.hash}`, iterations: env.kdf.iterations, cipher: 'AES-256-GCM', method: env.method === 'pin' ? 'pin' : 'passphrase' };
}

/** The unlock method of a stored envelope, without decrypting it. Missing field = passphrase. */
export function envelopeMethod(text: string): VaultMethod {
  return parseEnvelope(text, 1).method === 'pin' ? 'pin' : 'passphrase';
}
