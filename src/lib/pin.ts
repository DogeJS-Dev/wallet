/**
 * 6-digit PIN rules (0.5.0). A PIN has only 1,000,000 values, so the few that people pick most
 * often are refused outright: one digit repeated, runs up or down, repeated pairs or triples,
 * doubled or tripled digits, mirrored halves, and a short list of other very common PINs. The
 * check is about guessing by a person at the keypad; it does not make a PIN strong against
 * someone who copies the browser's storage (see vault.ts and the README).
 */

export const PIN_LENGTH = 6;

/** Very common 6-digit PINs that the pattern rules below do not already catch. */
const COMMON_PINS = new Set([
  '696969', '159753', '147258', '258369', '789456', '456123', '147852', '159357', '357159', '951753',
  '102030', '112211', '520520', '131313', '199119', '200000', '100000', '111000', '000111', '123654',
  '321654', '741852', '852963', '963852', '258456', '142536', '135790', '246810', '010203', '098765',
]);

export type PinCheck = { ok: true } | { ok: false; reason: string };

/** True for a string of exactly six ASCII digits. */
export function isPinShape(pin: string): boolean {
  return typeof pin === 'string' && /^[0-9]{6}$/.test(pin);
}

/** Every step from one digit to the next is +1 (or -1), wrapping 9 -> 0, like 123456 or 890123. */
function isRun(d: number[]): boolean {
  const up = d.every((x, i) => i === 0 || x === (d[i - 1]! + 1) % 10);
  const down = d.every((x, i) => i === 0 || x === (d[i - 1]! + 9) % 10);
  return up || down;
}

/** Checks a PIN being chosen. The reason is a friendly sentence for the setup screen. */
export function checkPin(pin: string): PinCheck {
  if (!isPinShape(pin)) return { ok: false, reason: `Use exactly ${PIN_LENGTH} digits.` };
  const d = [...pin].map(Number);
  const easy = { ok: false as const, reason: 'That PIN is easy to guess. Try six digits without a pattern.' };
  if (new Set(d).size === 1) return easy; // 000000, 777777
  if (isRun(d)) return easy; // 123456, 654321, 890123
  if (pin.slice(0, 2).repeat(3) === pin) return easy; // 121212, 101010
  if (pin.slice(0, 3).repeat(2) === pin) return easy; // 123123, 456456
  if (d[0] === d[1] && d[2] === d[3] && d[4] === d[5]) return easy; // 112233, 998877, 001122
  if (d[0] === d[1] && d[1] === d[2] && d[3] === d[4] && d[4] === d[5]) return easy; // 111222
  if (pin === [...pin].reverse().join('') && isRun(d.slice(0, 3))) return easy; // 123321, 987789
  if (new Set(d).size === 2 && (d.filter((x) => x === d[0]).length >= 5 || d.filter((x) => x === d[0]).length <= 1)) return easy; // 111112, 900000
  if (COMMON_PINS.has(pin)) return easy;
  return { ok: true };
}
