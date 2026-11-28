/** Theme (light/dark contrast from app.css, theme-color) and install-hint logic. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { installHint, isIosSafari, type InstallEnv } from '../src/lib/install.js';
import { PALETTE, THEME_COLORS, contrastRatio, systemTheme } from '../src/lib/theme.js';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/app.css'), 'utf8');

function vars(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]!] = m[2]!;
  return out;
}
const light = vars(css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {'))));
const darkStart = css.indexOf(':root {', css.indexOf('@media (prefers-color-scheme: dark)'));
const dark = vars(css.slice(darkStart, css.indexOf('}', darkStart)));

const TEXT_PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['text', 'wait-bg'],
  ['text-soft', 'bg'],
  ['text-soft', 'surface'],
  ['text-soft', 'surface-2'],
  ['primary-text', 'primary-bg'],
  ['on-accent', 'accent'],
  ['ok-text', 'ok-bg'],
  ['ok-text', 'surface'],
  ['wait-text', 'wait-bg'],
  ['bad-text', 'bad-bg'],
  ['bad-text', 'surface'],
  ['info-text', 'info-bg'],
  ['toast-text', 'toast-bg'],
  ['accent-deep', 'accent-soft'],
];

describe('themes', () => {
  it('both palettes define every colour token', () => {
    for (const t of [light, dark]) for (const [a, b] of TEXT_PAIRS) expect(t[a] && t[b], `${a}/${b}`).toBeTruthy();
    expect(Object.keys(dark).length).toBeGreaterThanOrEqual(20);
  });

  for (const [name, t] of [['light', light], ['dark', dark]] as const) {
    it(`${name}: every text/background pair meets WCAG AA (4.5:1), the focus ring 3:1`, () => {
      const bad: string[] = [];
      for (const [fg, bg] of TEXT_PAIRS) {
        const r = contrastRatio(t[fg]!, t[bg]!);
        if (r < 4.5) bad.push(`${fg} on ${bg}: ${r.toFixed(2)}`);
      }
      for (const bg of ['bg', 'surface']) {
        const r = contrastRatio(t.focus!, t[bg]!);
        if (r < 3) bad.push(`focus on ${bg}: ${r.toFixed(2)}`);
      }
      expect(bad).toEqual([]);
    });
  }

  it('uses the site palette', () => {
    expect(light.bg!.toLowerCase()).toBe(PALETTE.cream.toLowerCase());
    expect(light.text!.toLowerCase()).toBe(PALETTE.ink.toLowerCase());
    expect(light.accent!.toLowerCase()).toBe(PALETTE.yellow.toLowerCase());
    expect(dark.accent!.toLowerCase()).toBe(PALETTE.yellow.toLowerCase());
    expect(dark.text!.toLowerCase()).toBe(PALETTE.cream.toLowerCase());
  });

  it('fixed colours (QR code on its white tile, ink on the accent) meet AA too', () => {
    expect(contrastRatio('#2f220c', '#ffffff')).toBeGreaterThan(4.5);
    expect(contrastRatio('#2f220c', '#fdc606')).toBeGreaterThan(4.5);
    expect(contrastRatio('#2f220c', '#ffd43b')).toBeGreaterThan(4.5);
  });

  it('contrast maths matches WCAG reference values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });

  it('follows the system setting; light when it cannot tell', () => {
    expect(systemTheme((q) => ({ matches: q === '(prefers-color-scheme: dark)' }))).toBe('dark');
    expect(systemTheme(() => ({ matches: false }))).toBe('light');
    expect(systemTheme(undefined)).toBe('light');
    expect(systemTheme(() => {
      throw new Error('no');
    })).toBe('light');
    expect(THEME_COLORS.light).toBe('#FFFBEF');
  });

  it('honours reduced motion and has no inline-style needs (no style attributes in the CSS selectors)', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).not.toMatch(/\[style/);
  });
});

describe('install hint', () => {
  const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
  const IOS_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const IOS_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
  const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
  const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  const env = (o: Partial<InstallEnv>): InstallEnv => ({ hasPrompt: false, userAgent: FIREFOX, platform: 'Linux x86_64', maxTouchPoints: 0, standalone: false, dismissed: false, ...o });

  it('shows the prompt hint only when the browser offered installation', () => {
    expect(installHint(env({ userAgent: CHROME_ANDROID }))).toBe('none');
    expect(installHint(env({ userAgent: CHROME_ANDROID, hasPrompt: true }))).toBe('prompt');
    expect(installHint(env({}))).toBe('none');
  });

  it('shows the iOS explanation only in iOS Safari, not other iOS browsers', () => {
    expect(installHint(env({ userAgent: IOS_SAFARI, platform: 'iPhone', maxTouchPoints: 5 }))).toBe('ios');
    expect(installHint(env({ userAgent: IOS_CHROME, platform: 'iPhone', maxTouchPoints: 5 }))).toBe('none');
    expect(isIosSafari(IPAD_DESKTOP_UA, 'MacIntel', 5)).toBe(true); // iPadOS reports a Mac
    expect(isIosSafari(IPAD_DESKTOP_UA, 'MacIntel', 0)).toBe(false); // a real Mac
  });

  it('never nags: nothing once dismissed or when already installed', () => {
    expect(installHint(env({ hasPrompt: true, dismissed: true }))).toBe('none');
    expect(installHint(env({ hasPrompt: true, standalone: true }))).toBe('none');
    expect(installHint(env({ userAgent: IOS_SAFARI, platform: 'iPhone', maxTouchPoints: 5, standalone: true }))).toBe('none');
  });
});
