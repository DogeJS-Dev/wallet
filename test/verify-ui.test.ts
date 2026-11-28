// @vitest-environment jsdom
/**
 * 0.3.0 UI: badges on history rows, the FAILED card and held-back balance, the transaction screen's
 * "what was checked / not checked" list, the explainer screen and the settings toggle, in jsdom with
 * the real views.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv } from '../src/ui/app.js';
import { PASS } from './helpers.js';
import { setup } from './verify-setup.js';

const main = () => document.getElementById('main')!;
const text = () => main().textContent ?? '';
const screen = () => main().dataset.screen ?? '';
const btn = (t: string | RegExp) => {
  const b = [...document.querySelectorAll('button')].find((x) => (typeof t === 'string' ? x.textContent?.trim() === t : t.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(t)} on ${screen()}`);
  return b as HTMLButtonElement;
};
const until = (cond: () => boolean, what: string) =>
  vi.waitFor(
    () => {
      if (!cond()) throw new Error(`waiting for ${what}: ${text().slice(0, 300)}`);
    },
    { timeout: 15_000, interval: 20 },
  );

describe('verification UI', () => {
  beforeAll(() => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
    document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
    window.scrollTo = () => undefined;
  });

  it('shows badges, the FAILED warning, the detail list, the explainer and the toggle', async () => {
    const { wallet, a, b } = await setup({ lieFor: ['b'] });
    wallet.lock();
    const env: AppEnv = { version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false, canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined };
    const app = new App(document, wallet, env);
    await app.start();
    await wallet.unlock(PASS);
    app.unlocked();
    await until(() => screen() === 'home' && wallet.snapshot.status === 'ready', 'home loaded');
    await wallet.verificationIdle();
    await until(() => document.querySelectorAll('.vchip.verified').length === 1 && document.querySelectorAll('.vchip.failed').length === 1, 'badges');
    const rows = [...document.querySelectorAll('.tx-row')];
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining([expect.stringMatching(/Verified by this device \(6 blocks\)/), expect.stringMatching(/Check failed/)]),
    );
    expect(document.querySelector('.tx-row.vfailed')).not.toBeNull();
    expect(text()).toMatch(/1 payment failed the confirmation check/);
    expect(text()).toMatch(/30\.00 DOGE not counted: failed confirmation check, cannot be spent/);
    expect(document.querySelector('.balance .big')?.textContent).toBe('50.00 DOGE');
    expect(document.querySelectorAll('.verify-help').length).toBeGreaterThanOrEqual(1);

    // Detail of the verified payment: exactly what was checked, and what was not.
    app.go('tx', { txid: a });
    expect(text()).toMatch(/Confirmation check/);
    expect(text()).toMatch(/Verified by this device \(6 blocks\)/);
    expect(text()).toMatch(/Merkle proof.*ok \(merkle block proof\)/);
    expect(text()).toMatch(/Block header.*the block your server listed/);
    expect(text()).toMatch(/6 of 6 linked by hash/);
    expect(text()).toMatch(/Proof of work.*6 headers/);
    expect(text()).toMatch(/Not checked/);
    expect(text()).toMatch(/chain with the most work/);
    expect(text()).toMatch(/TEST BUILD|regtest/); // these tests run with regtest rules

    // Detail of the failed one.
    app.go('tx', { txid: b });
    expect(text()).toMatch(/Your server sent proof that does not hold up/);
    expect(text()).toMatch(/cannot be spent/);
    expect(document.querySelector('.verify-card.failed')).not.toBeNull();

    // Explainer from the link.
    btn('What does this mean?').click();
    expect(screen()).toBe('verify');
    expect(text()).toMatch(/Verified confirmations/);
    expect(text()).toMatch(/can no longer invent a confirmation without doing real mining work/);
    expect(text()).toMatch(/What it does not prove/);
    expect(text()).toMatch(/at most 12 headers/);
    expect(document.querySelectorAll('.badge-legend .vchip')).toHaveLength(5);
    (document.querySelector('button.back') as HTMLButtonElement).click();
    expect(screen()).toBe('tx');

    // Settings: the toggle, on by default; turning it off brings back the server-reported view.
    app.go('settings', { section: 'verify' });
    const box = document.getElementById('verify-on') as HTMLInputElement;
    expect(box.checked).toBe(true);
    box.checked = false;
    [...document.querySelectorAll('#sec-verify button')].find((x) => x.textContent === 'Save')!.dispatchEvent(new Event('click'));
    await until(() => wallet.settings.verifyConfirmations === false, 'saved');
    app.go('home');
    await until(() => document.querySelectorAll('.vchip.reported').length === 2, 'reported badges');
    expect(text()).not.toMatch(/failed the confirmation check/);
    expect(document.querySelector('.balance .big')?.textContent).toBe('80.00 DOGE');
    // No inline styles anywhere (CSP: style-src 'self').
    expect(document.querySelectorAll('[style]')).toHaveLength(0);
  });
});
