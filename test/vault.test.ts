import { describe, expect, it } from 'vitest';
import { fromBase64, toBase64 } from '../src/lib/bytes.js';
import {
  KDF_ITERATIONS,
  VaultError,
  decryptSeed,
  describeEnvelope,
  encryptSeed,
  parseEnvelope,
  type VaultEnvelopeV1,
} from '../src/lib/vault.js';

const FAST = { iterations: 1000, minIterations: 1000 };
const seed = () => Uint8Array.from({ length: 64 }, (_, i) => (i * 7 + 3) & 255);
const PASS = 'correct horse battery staple wow';

async function expectCode(p: Promise<unknown>, code: string): Promise<VaultError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    expect((e as VaultError).code).toBe(code);
    return e as VaultError;
  }
  throw new Error('expected a VaultError');
}

function mutate(env: string, f: (o: VaultEnvelopeV1) => void): string {
  const o = JSON.parse(env) as VaultEnvelopeV1;
  f(o);
  return JSON.stringify(o);
}

describe('vault envelope', () => {
  it('round-trips the seed with the default 600,000 iterations', async () => {
    const t0 = Date.now();
    const env = await encryptSeed(seed(), PASS);
    const parsed = JSON.parse(env) as VaultEnvelopeV1;
    expect(parsed.kdf.iterations).toBe(KDF_ITERATIONS);
    expect(KDF_ITERATIONS).toBe(600_000);
    const back = await decryptSeed(env, PASS);
    expect([...back]).toEqual([...seed()]);
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it('has the documented shape and random salt and nonce each time', async () => {
    const a = JSON.parse(await encryptSeed(seed(), PASS, FAST)) as VaultEnvelopeV1;
    const b = JSON.parse(await encryptSeed(seed(), PASS, FAST)) as VaultEnvelopeV1;
    expect(a.format).toBe('dogejs-wallet-vault');
    expect(a.v).toBe(1);
    expect(a.kdf).toMatchObject({ name: 'PBKDF2', hash: 'SHA-256', iterations: 1000 });
    expect(a.cipher.name).toBe('AES-GCM');
    expect(fromBase64(a.kdf.salt)).toHaveLength(16);
    expect(fromBase64(a.cipher.iv)).toHaveLength(12);
    expect(fromBase64(a.ct)).toHaveLength(65 + 16);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.ct).not.toBe(b.ct);
    expect(describeEnvelope(JSON.stringify(a))).toEqual({ version: 1, kdf: 'PBKDF2-HMAC-SHA-256', iterations: 1000, cipher: 'AES-256-GCM', method: 'passphrase' });
  });

  it('never contains the seed or passphrase in clear', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    expect(env).not.toContain(PASS);
    expect(env).not.toContain(toBase64(seed()));
    expect(env).not.toContain(Buffer.from(seed()).toString('hex'));
  });

  it('rejects a wrong passphrase with UNLOCK_FAILED', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    const e = await expectCode(decryptSeed(env, 'wrong passphrase here', FAST), 'UNLOCK_FAILED');
    expect(e.message).toMatch(/password is wrong, or the stored wallet data is damaged/);
    expect(e.message).not.toContain('wrong passphrase here');
    await expectCode(decryptSeed(env, '', FAST), 'UNLOCK_FAILED');
  });

  it('normalizes the passphrase (NFKC)', async () => {
    const env = await encryptSeed(seed(), 'Ｃａｆｅ passphrase 123', FAST);
    const back = await decryptSeed(env, 'Cafe passphrase 123', FAST);
    expect(back).toHaveLength(64);
  });

  it('reports tampering exactly like a wrong passphrase (same code, same message)', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    const wrong = await expectCode(decryptSeed(env, 'nope nope nope', FAST), 'UNLOCK_FAILED');
    const flips: ((o: VaultEnvelopeV1) => void)[] = [
      (o) => {
        const ct = fromBase64(o.ct);
        ct[0] = ct[0]! ^ 1;
        o.ct = toBase64(ct);
      },
      (o) => {
        const ct = fromBase64(o.ct);
        ct[ct.length - 1] = ct[ct.length - 1]! ^ 0x80; // tag
        o.ct = toBase64(ct);
      },
      (o) => {
        const iv = fromBase64(o.cipher.iv);
        iv[3] = iv[3]! ^ 1;
        o.cipher.iv = toBase64(iv);
      },
      (o) => {
        const s = fromBase64(o.kdf.salt);
        s[0] = s[0]! ^ 1;
        o.kdf.salt = toBase64(s);
      },
      (o) => {
        o.kdf.iterations = 1001; // parameter change (also bound by the associated data)
      },
    ];
    for (const f of flips) {
      const e = await expectCode(decryptSeed(mutate(env, f), PASS, FAST), 'UNLOCK_FAILED');
      expect(e.message).toBe(wrong.message);
    }
  });

  it('refuses structurally broken envelopes before doing any KDF work', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    await expectCode(decryptSeed('not json', PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed('{}', PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => ((o as { format: string }).format = 'x')), PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => (o.ct = o.ct.slice(4))), PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => (o.ct = '!!!!')), PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => ((o.kdf as { hash: string }).hash = 'SHA-1')), PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => ((o.cipher as { name: string }).name = 'AES-CBC')), PASS, FAST), 'MALFORMED');
  });

  it('handles versions: newer is UNSUPPORTED_VERSION, older/garbage is MALFORMED', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    await expectCode(decryptSeed(mutate(env, (o) => ((o as { v: number }).v = 2)), PASS, FAST), 'UNSUPPORTED_VERSION');
    await expectCode(decryptSeed(mutate(env, (o) => ((o as { v: number }).v = 0)), PASS, FAST), 'MALFORMED');
    await expectCode(decryptSeed(mutate(env, (o) => ((o as { v: unknown }).v = '1')), PASS, FAST), 'MALFORMED');
  });

  it('enforces iteration bounds on read (downgrade protection)', async () => {
    const env = await encryptSeed(seed(), PASS, FAST);
    // Default minimum is 100,000: an envelope claiming 1,000 iterations is refused.
    await expectCode(decryptSeed(env, PASS), 'MALFORMED');
    expect(() => parseEnvelope(mutate(env, (o) => (o.kdf.iterations = 50_000_000)), 1000)).toThrow(VaultError);
    expect(() => parseEnvelope(mutate(env, (o) => (o.kdf.iterations = 1.5)), 1)).toThrow(VaultError);
  });

  it('validates its inputs', async () => {
    await expect(encryptSeed(new Uint8Array(32), PASS, FAST)).rejects.toThrow(TypeError);
    await expect(encryptSeed(seed(), '', FAST)).rejects.toThrow(TypeError);
    await expect(encryptSeed(seed(), PASS, { iterations: 10 })).rejects.toThrow(VaultError);
  });
});
