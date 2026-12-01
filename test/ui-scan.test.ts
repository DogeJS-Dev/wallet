// @vitest-environment jsdom
/**
 * 0.7.0: scan to pay. readPaymentCode (schemes, networks, BIP21 fields) and the Send screen with a
 * FAKE BarcodeDetector and a FAKE camera: the camera view (rear camera asked for, framing guide,
 * torch only when the camera has one, Cancel, Escape), a payment link with an amount goes straight
 * to the review, a plain address to the amount step, other schemes and wrong-network addresses are
 * refused without filling anything, and the camera stops on every way out. Without BarcodeDetector:
 * the "Paste the payment link" field. Camera refused: "Choose a photo of the code" (decoded with
 * BarcodeDetector) and the paste field.
 */
import { formatDoge, parseDoge, testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { App, type AppEnv, type BarcodeDetectorCtor } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';
import { readPaymentCode } from '../src/ui/views/send.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, externalAddress, mainnetAddress } from './helpers.js';

const PIN = '382915';
const TO = externalAddress(6);

describe('readPaymentCode', () => {
  it('reads dogecoin: links (address, amount, label, message) and plain addresses', () => {
    expect(readPaymentCode(`dogecoin:${TO}?amount=12.5&label=Coffee%20shop&message=Order%2042`, testnet)).toEqual({ ok: true, address: TO, amount: parseDoge('12.5'), label: 'Coffee shop', message: 'Order 42' });
    expect(readPaymentCode(`DOGECOIN:${TO}`, testnet)).toEqual({ ok: true, address: TO });
    expect(readPaymentCode(`  ${TO}\n`, testnet)).toEqual({ ok: true, address: TO });
    expect(readPaymentCode(`web+dogecoin:${TO}?amount=1`, testnet)).toEqual({ ok: true, address: TO, amount: parseDoge('1') });
  });
  it('refuses other schemes, wrong-network and broken addresses, bad amounts, unknown req- parameters', () => {
    for (const t of [`bitcoin:${TO}?amount=1`, `https://evil.example/?a=${TO}`, `litecoin:${TO}`, 'javascript:alert(1)']) {
      const r = readPaymentCode(t, testnet);
      expect(r.ok, t).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(/not a Dogecoin payment code/);
    }
    const wrong = readPaymentCode(`dogecoin:${mainnetAddress()}?amount=5`, testnet);
    expect(!wrong.ok && wrong.reason).toMatch(/mainnet address, but this wallet is on testnet/);
    expect(readPaymentCode(`dogecoin:${TO.slice(0, -2)}xx`, testnet).ok).toBe(false);
    expect(readPaymentCode(`dogecoin:${TO}?amount=-1`, testnet).ok).toBe(false);
    expect(readPaymentCode(`dogecoin:${TO}?amount=1.123456789`, testnet).ok).toBe(false);
    expect(readPaymentCode(`dogecoin:${TO}?req-escrow=1`, testnet).ok).toBe(false);
    // Labels cannot reorder what is shown (bidi characters are dropped).
    const l = readPaymentCode(`dogecoin:${TO}?label=pay%E2%80%AEme`, testnet);
    expect(l.ok && l.label).toBe('pay me');
  });
});

/* ------------------------------------------------------------------ UI */

const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
const main = () => document.getElementById('main')!;
const screen = () => main().dataset.screen ?? '';
const text = () => main().textContent ?? '';
async function until(cond: () => boolean, what: string, timeout = 10_000): Promise<void> {
  await vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${text().slice(0, 300)} | ${document.querySelector('.scan-view')?.textContent ?? ''}`);
  }, { timeout, interval: 10 });
}

beforeAll(() => {
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', { configurable: true, get: () => 4 });
  HTMLMediaElement.prototype.play = async () => undefined;
});

interface Cam {
  track: { stop: ReturnType<typeof vi.fn>; getCapabilities: () => { torch?: boolean }; applyConstraints: ReturnType<typeof vi.fn>; stopped: boolean };
  asked: number;
}

function fakeDetector(queue: string[]): BarcodeDetectorCtor & { sources: unknown[] } {
  const sources: unknown[] = [];
  class D {
    constructor(o: { formats: string[] }) {
      if (!o.formats.includes('qr_code')) throw new Error('qr only');
    }
    async detect(src: unknown) {
      sources.push(src);
      const v = queue.shift();
      return v === undefined ? [] : [{ rawValue: v }];
    }
  }
  return Object.assign(D as unknown as BarcodeDetectorCtor, { sources });
}

async function boot(opts: { detector?: BarcodeDetectorCtor; camera?: 'ok' | 'denied' | 'none'; torch?: boolean } = {}) {
  document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
  window.scrollTo = () => undefined;
  const chain = new FakeChain(testnet);
  const store = new MemoryStore();
  const wallet = new Wallet({ store, vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 }, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
  await wallet.init();
  await wallet.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example'], 1));
  await wallet.createFromPhrase(PHRASE, PIN, 'pin');
  chain.fund(wallet.account.derive(0, 0).address, parseDoge('100'));
  const cam: Cam = { asked: 0, track: { stopped: false, stop: vi.fn(() => void (cam.track.stopped = true)), getCapabilities: () => (opts.torch ? { torch: true } : {}), applyConstraints: vi.fn(async () => undefined) } };
  const stream = { getTracks: () => [cam.track], getVideoTracks: () => [cam.track] } as unknown as MediaStream;
  const env: AppEnv = {
    version: 'test', buildHash: 'test', storageKind: 'memory', persisted: async () => false,
    canConnect: () => true, narrowConnect: () => undefined, reload: () => undefined,
    communityServers: { testnet: [], mainnet: [] },
    ...(opts.detector ? { barcodeDetector: opts.detector } : {}),
    ...(opts.camera === 'none' ? {} : {
      getCamera: async () => {
        cam.asked++;
        if (opts.camera === 'denied') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        return stream;
      },
    }),
  };
  const app = new App(document, wallet, env);
  await app.start();
  app.unlocked();
  await wallet.refresh();
  app.go('send');
  return { app, wallet, chain, cam };
}

const scanBtn = () => document.getElementById('scan-qr') as HTMLButtonElement;

describe('scan to pay', () => {
  it('a payment link with an amount: camera view -> read -> straight to the review; the camera stops', async () => {
    const det = fakeDetector(['', `dogecoin:${TO}?amount=12.5&label=Coffee`]);
    const { cam } = await boot({ detector: det, torch: true });
    expect(scanBtn().textContent).toBe('Scan QR code');
    scanBtn().click();
    const view = document.querySelector('.scan-view')!;
    expect(view.getAttribute('role')).toBe('dialog');
    expect(view.querySelector('.scan-frame')).not.toBeNull();
    expect(document.activeElement?.textContent).toBe('Cancel');
    await until(() => cam.asked === 1, 'camera asked');
    await until(() => !(view.querySelector('.scan-torch') as HTMLButtonElement).hidden, 'torch shown');
    (view.querySelector('.scan-torch') as HTMLButtonElement).click();
    await until(() => cam.track.applyConstraints.mock.calls.length === 1, 'torch on');
    expect(cam.track.applyConstraints.mock.calls[0]![0]).toEqual({ advanced: [{ torch: true }] });
    await until(() => document.querySelector('.review') !== null, 'review', 15_000);
    expect(document.querySelector('.scan-view')).toBeNull();
    expect(cam.track.stopped).toBe(true);
    expect(text()).toContain(TO);
    expect(text()).toMatch(/12\.50 DOGE/);
    expect(text()).toMatch(/LabelCoffee/);
    // The review still needs the tick and "Confirm and send".
    expect(([...document.querySelectorAll('button')].find((b) => b.textContent === 'Confirm and send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('0.14.0: a refresh finishing while the camera is open does not close it; the form is redrawn when it closes', async () => {
    const det = fakeDetector([]);
    const { wallet, cam } = await boot({ detector: det });
    scanBtn().click();
    await until(() => cam.asked === 1, 'camera asked');
    const view = document.querySelector('.scan-view')!;
    // The balance changes status while the person points the camera (the refresh Send starts, or any other).
    await wallet.refresh();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('.scan-view')).toBe(view);
    expect(cam.track.stopped).toBe(false);
    (view.querySelector('.scan-actions button:last-child') as HTMLButtonElement).click();
    await until(() => document.querySelector('.scan-view') === null, 'camera closed');
    expect(cam.track.stopped).toBe(true);
    expect(scanBtn()).not.toBeNull();
    expect(document.activeElement).toBe(scanBtn());
  });

  it('a plain address goes to the amount step; other schemes and wrong-network addresses are refused and scanning goes on', async () => {
    const det = fakeDetector([`bitcoin:${TO}?amount=1`, `dogecoin:${mainnetAddress()}`, TO]);
    const { cam } = await boot({ detector: det });
    scanBtn().click();
    await until(() => /not a Dogecoin payment code/.test(document.querySelector('.scan-status')?.textContent ?? ''), 'scheme refused');
    await until(() => /mainnet address/.test(document.querySelector('.scan-status')?.textContent ?? ''), 'network refused');
    await until(() => document.querySelector('.scan-view') === null, 'closed after the address');
    expect(cam.track.stopped).toBe(true);
    expect(text()).toMatch(/How much\?/);
    expect(text()).toContain(TO);
    expect(formatDoge(parseDoge('1'))).toBe('1');
  });

  it('Cancel, Escape, leaving the screen and hiding the page all stop the camera', async () => {
    for (const how of ['cancel', 'escape', 'leave', 'hidden'] as const) {
      const det = fakeDetector([]);
      const { cam, app } = await boot({ detector: det });
      scanBtn().click();
      await until(() => cam.asked === 1, 'camera');
      await new Promise((r) => setTimeout(r, 30));
      if (how === 'cancel') (document.querySelector('.scan-cancel') as HTMLButtonElement).click();
      if (how === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      if (how === 'leave') app.go('home');
      if (how === 'hidden') {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      }
      expect(document.querySelector('.scan-view'), how).toBeNull();
      expect(cam.track.stopped, how).toBe(true);
      expect(document.body.classList.contains('scanning')).toBe(false);
    }
  });

  it('no torch on the camera: no torch button', async () => {
    const { cam } = await boot({ detector: fakeDetector([]) });
    scanBtn().click();
    await until(() => cam.asked === 1, 'camera');
    await new Promise((r) => setTimeout(r, 20));
    expect((document.querySelector('.scan-torch') as HTMLButtonElement).hidden).toBe(true);
    (document.querySelector('.scan-cancel') as HTMLButtonElement).click();
  });

  it('camera refused: "Choose a photo of the code" (BarcodeDetector on the image) and the paste field', async () => {
    const det = fakeDetector([`dogecoin:${TO}?amount=3`]);
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = async () => ({ close: () => undefined, photo: true });
    await boot({ detector: det, camera: 'denied' });
    scanBtn().click();
    await until(() => /Camera access was not allowed/.test(document.querySelector('.scan-status')?.textContent ?? ''), 'denied');
    expect(document.querySelector('.scan-photo')?.textContent).toBe('Choose a photo of the code');
    expect(document.querySelector('#scan-link')).not.toBeNull();
    const file = document.getElementById('scan-photo') as HTMLInputElement;
    Object.defineProperty(file, 'files', { configurable: true, get: () => [new File(['x'], 'qr.png', { type: 'image/png' })] });
    file.dispatchEvent(new Event('change'));
    await until(() => document.querySelector('.review') !== null, 'review from photo');
    expect((det.sources[0] as { photo?: boolean }).photo).toBe(true);
  });

  it('no BarcodeDetector: a clear "Paste the payment link" field that fills the payment', async () => {
    const { cam } = await boot({});
    expect(scanBtn()).toBeNull();
    const input = document.getElementById('paste-link') as HTMLInputElement;
    expect(document.querySelector('label[for="paste-link"]')!.textContent).toBe('Paste the payment link');
    input.value = `bitcoin:${TO}?amount=2`;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(text()).toMatch(/not a Dogecoin payment code/);
    input.value = `dogecoin:${TO}?amount=2`;
    input.dispatchEvent(new Event('input'));
    await until(() => document.querySelector('.review') !== null, 'review');
    expect(cam.asked).toBe(0);
  });

  it('a web+dogecoin: link handed over after unlock opens in Send', async () => {
    const { app } = await boot({});
    app.go('home');
    app.pendingLink = `web+dogecoin:${TO}?amount=4`;
    app.unlocked();
    expect(screen()).toBe('send');
    await until(() => document.querySelector('.review') !== null, 'review');
    expect(text()).toMatch(/4\.00 DOGE/);
    expect(app.pendingLink).toBeUndefined();
  });
});
