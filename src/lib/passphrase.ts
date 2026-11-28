/**
 * Passphrase guidance. This is a rough, honest estimate, not a guarantee: it cannot know whether a
 * passphrase is a quote, a name or reused elsewhere. The hard rules are a minimum length of 12
 * characters and not being trivially repetitive; everything else is advice.
 */

export const MIN_PASSPHRASE_LENGTH = 12;

const COMMON = new Set([
  'password', 'passw0rd', 'password1', 'password123', 'qwerty', 'qwertyuiop', 'letmein', 'welcome', 'iloveyou', 'admin',
  '123456789012', '1234567890', 'dogecoin', 'dogecoin123', 'tothemoon', 'muchwow', 'suchwow', 'correcthorsebatterystaple',
]);

export type Strength = 'too-short' | 'weak' | 'fair' | 'strong';

export interface PassphraseAssessment {
  /** True if the passphrase may be used. */
  ok: boolean;
  strength: Strength;
  /** Very rough guessing-resistance estimate in bits. */
  bits: number;
  tips: string[];
}

export function assessPassphrase(input: string): PassphraseAssessment {
  const p = (input ?? '').normalize('NFKC');
  const chars = [...p];
  const tips: string[] = [];
  if (chars.length < MIN_PASSPHRASE_LENGTH) {
    return { ok: false, strength: 'too-short', bits: 0, tips: [`Use at least ${MIN_PASSPHRASE_LENGTH} characters. Five or more random words work well.`] };
  }
  const lower = p.toLowerCase();
  const unique = new Set(chars).size;
  if (COMMON.has(lower.replace(/\s+/g, '')) || unique <= 3) {
    return { ok: false, strength: 'weak', bits: 10, tips: ['This password is too easy to guess. Pick something nobody could guess.'] };
  }
  let pool = 0;
  if (/[a-z]/.test(p)) pool += 26;
  if (/[A-Z]/.test(p)) pool += 26;
  if (/[0-9]/.test(p)) pool += 10;
  if (/[^A-Za-z0-9]/.test(p)) pool += 33;
  // Penalize repeats and simple runs: count "effective" characters.
  let effective = 0;
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!.codePointAt(0)!;
    const prev = i > 0 ? chars[i - 1]!.codePointAt(0)! : -10;
    effective += c === prev || Math.abs(c - prev) === 1 ? 0.25 : 1;
  }
  const bits = Math.round(Math.log2(Math.max(pool, 2)) * Math.min(effective, unique * 2));
  const strength: Strength = bits >= 80 ? 'strong' : bits >= 55 ? 'fair' : 'weak';
  if (strength !== 'strong') tips.push('Longer is better: add another random word or a few random characters.');
  if (/^[a-z ]+$/.test(p) && p.split(' ').filter(Boolean).length < 5) tips.push('If you use words, use five or more random ones.');
  tips.push('Do not reuse a password from another site. Anyone who gets this browser profile can try to guess it offline.');
  return { ok: strength !== 'weak', strength, bits, tips };
}
