// 0.9.1: repository conventions for this package (licence files, package metadata) and the CSS rules
// fixed in the polish round, so they do not drift back.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const pkgDir = join(here, '..');
const read = (p: string) => readFileSync(join(pkgDir, p), 'utf8');

describe('licences', () => {
  it('THIRD_PARTY_LICENSES holds the current @dogejs/core and @dogejs/node notices word for word, and qrcode-generator', () => {
    const t = read('THIRD_PARTY_LICENSES');
    expect(t).toContain(read('node_modules/@dogejs/core/THIRD_PARTY_LICENSES').trimEnd());
    expect(t).toContain(read('node_modules/@dogejs/node/THIRD_PARTY_LICENSES').trimEnd());
    const qr = JSON.parse(readFileSync(join(pkgDir, 'node_modules/qrcode-generator/package.json'), 'utf8')) as { version: string };
    expect(t).toContain(`qrcode-generator ${qr.version} (MIT)`);
    expect(t).toMatch(/coin image/);
  });

  it('LICENSE is MIT, DogeJS contributors', () => {
    const l = read('LICENSE');
    expect(l).toMatch(/^MIT License/);
    expect(l).toContain('DogeJS contributors');
  });
});

describe('package.json', () => {
  const pkg = JSON.parse(read('package.json')) as Record<string, unknown>;
  it('has the metadata every DogeJS package has', () => {
    expect(pkg.repository).toEqual({ type: 'git', url: 'git+https://github.com/DogeJS-Dev/wallet.git' });
    expect(pkg.homepage).toBe('https://dogejs.com/wallet/');
    expect((pkg.bugs as { url: string }).url).toBe('https://github.com/DogeJS-Dev/wallet/issues');
    expect(pkg.author).toMatch(/DogeJS contributors/);
    expect(pkg.license).toBe('MIT');
    expect(Array.isArray(pkg.keywords) && (pkg.keywords as string[]).includes('dogecoin')).toBe(true);
  });
  it('describes the wallet without status disclaimers', () => {
    expect(String(pkg.description)).not.toMatch(/experimental|not audited/i);
  });
});

describe('app.css polish rules', () => {
  const css = read('src/static/app.css');
  it('big amount styles never reach buttons (the "Done" button was 32px inside a done card)', () => {
    expect(css).not.toMatch(/\.done-card \.big\b/);
    expect(css).toMatch(/\.done-card p\.big/);
  });
  it('tabular figures are scoped to numbers, not the whole body', () => {
    const body = /body \{[^}]*\}/.exec(css)![0];
    expect(body).not.toMatch(/tabular-nums/);
  });
  it('the home tiles are secondary unless marked primary (one primary action per screen)', () => {
    expect(css).toMatch(/\.tile \{[^}]*background: var\(--surface\)/);
    expect(css).toMatch(/\.tile\.primary \{[^}]*background: var\(--primary-bg\)/);
  });
});
