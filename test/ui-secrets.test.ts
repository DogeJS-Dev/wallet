// @vitest-environment jsdom
/**
 * Drives the real UI (src/ui) in jsdom through create (with "Print" and "Save a copy") -> quiz -> PIN
 * on the keypad -> endpoint -> receive -> send -> sign -> lock -> PIN unlock -> switch to a password
 * -> passphrase unlock -> lock, and fails if recovery-phrase words or private key material ever
 * appear in the DOM outside the dedicated seed screens, in any input value outside them, or in any
 * console output.
 *
 * 0.5.0: the phrase may reach exactly two sinks, both on the seed screen and only on request: the
 * one Blob download named dogejs-recovery-phrase.txt (its URL revoked at once) and the print view
 * (window.print). Everything else stays forbidden and is checked: storage (every stored value), the
 * network (every call to the server, with its arguments), console, clipboard, other files, the URL.
 */
import { HDNode, mnemonicToSeedSync, parseDoge, testnet, verifyMessage } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { App, SEED_SCREENS, type AppEnv } from '../src/ui/app.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { externalAddress, testnetStore } from './helpers.js';

const PASS = 'violet tractor puzzle ember lagoon';

interface Snap {
  screen: string;
  text: string;
  html: string;
  values: string[];
  where: string;
}

const snaps: Snap[] = [];
const consoleOut: string[] = [];
const clipboardWrites: string[] = [];
const savedBlobs: Blob[] = [];
const savedTexts: string[] = [];
/** Per created Blob URL: the download name used, the screen it was made on, and whether it was revoked (and when). */
const blobInfo: { url: string; name?: string; screen: string; revokedAt?: number; clickedAt?: number }[] = [];
let clock = 0;
const prints: { screen: string; sheet: string; seedScreen: boolean }[] = [];
const networkCalls: string[] = [];
const urls: string[] = [];
let storeRef: MemoryStore | undefined;
const storeSnaps: string[] = [];
let mutationTexts: { screen: string; text: string }[] = [];
let observer: MutationObserver;

/** All text nodes joined with spaces (like rendered text: list items do not run together). */
function textOf(n: Node): string {
  const out: string[] = [];
  const walk = (x: Node) => {
    if (x.nodeType === 3) out.push((x as Text).data);
    for (const c of x.childNodes) walk(c);
  };
  walk(n);
  return out.join(' ').replace(/\s+/g, ' ');
}

function main(): HTMLElement {
  return document.getElementById('main')!;
}
function screen(): string {
  return main().dataset.screen ?? '';
}
function record(records: MutationRecord[]): void {
  for (const r of records) {
    for (const n of r.addedNodes) mutationTexts.push({ screen: screen(), text: textOf(n) });
    if (r.type === 'attributes' && r.target instanceof Element) mutationTexts.push({ screen: screen(), text: r.target.getAttribute(r.attributeName!) ?? '' });
    if (r.type === 'characterData') mutationTexts.push({ screen: screen(), text: r.target.textContent ?? '' });
  }
}

function snap(where: string): void {
  // Label pending mutations with the screen that is showing right now (synchronously).
  record(observer.takeRecords());
  const values = [...document.querySelectorAll('input, textarea, select')].map((e) => (e as HTMLInputElement).value);
  snaps.push({ screen: screen(), text: textOf(document.body), html: document.documentElement.outerHTML, values, where });
  urls.push(location.href);
  if (storeRef) storeSnaps.push([...storeRef.data.entries()].map(([k, v]) => `${k}=${v}`).join('\n'));
}
function buttonByText(text: string | RegExp): HTMLButtonElement {
  const all = [...document.querySelectorAll('button')] as HTMLButtonElement[];
  const b = all.find((x) => (typeof text === 'string' ? x.textContent?.trim() === text : text.test(x.textContent ?? '')));
  if (!b) throw new Error(`no button ${String(text)} on screen ${screen()}: ${all.map((x) => x.textContent).join(' | ')}`);
  return b;
}
function click(text: string | RegExp): void {
  buttonByText(text).click();
  snap(`after click ${String(text)}`);
}
function control(label: string | RegExp): HTMLInputElement {
  const l = [...document.querySelectorAll('label')].find((x) => (typeof label === 'string' ? x.textContent === label : label.test(x.textContent ?? '')));
  if (!l) throw new Error(`no label ${String(label)} on ${screen()}`);
  return document.getElementById(l.htmlFor) as HTMLInputElement;
}
function type(label: string | RegExp, value: string): void {
  const c = control(label);
  c.value = value;
  c.dispatchEvent(new Event('input', { bubbles: true }));
}
function check(label: string | RegExp): void {
  const c = control(label);
  c.checked = true;
  c.dispatchEvent(new Event('change', { bubbles: true }));
}
async function until(cond: () => boolean, what: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!cond()) throw new Error(`waiting for ${what} (screen ${screen()}): ${main().textContent?.slice(0, 300)}`);
    },
    { timeout: 15_000, interval: 20 },
  );
  snap(`reached ${what}`);
}

/** 0.11.0: the first-run question "Use real Dogecoin or practise first?": practise (test network). */
async function practise(next: string): Promise<void> {
  if ((document.getElementById('main') as HTMLElement).dataset.screen !== 'start') return; // 0.16.0: no question (testnet store)
  (document.getElementById('start-practice') as HTMLButtonElement).click();
  await until(() => (document.getElementById('main') as HTMLElement).dataset.screen === next, 'practise first');
}

describe('UI never leaks the recovery phrase or keys', () => {
  const chain = new FakeChain(testnet);
  let words: string[] = [];
  const origConsole: Partial<Record<keyof Console, unknown>> = {};

  beforeAll(() => {
    const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/static/index.html'), 'utf8');
    document.body.innerHTML = html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>'));
    window.scrollTo = () => undefined;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => void clipboardWrites.push(t), readText: async () => '' } });
    (URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b: Blob) => {
      savedBlobs.push(b);
      const url = `blob:test/${savedBlobs.length}`;
      blobInfo.push({ url, screen: screen() });
      return url;
    };
    (URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = (u: string) => {
      const b = blobInfo.find((x) => x.url === u);
      if (b) b.revokedAt = ++clock;
    };
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      /* downloads are captured above; remember the file name given to each Blob URL */
      const b = blobInfo.find((x) => x.url === this.href);
      if (b) {
        b.name = this.download;
        b.clickedAt = ++clock;
      }
    };
    window.print = () => {
      const sheet = document.querySelector('.print-sheet');
      prints.push({ screen: screen(), sheet: sheet ? textOf(sheet) : '', seedScreen: SEED_SCREENS.has(screen() as never) });
    };
    for (const m of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
      origConsole[m] = console[m];
      console[m] = (...args: unknown[]) => {
        consoleOut.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'object' ? safeJson(a) : String(a))).join(' '));
      };
    }
    observer = new MutationObserver(record);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  });

  afterAll(() => {
    observer?.disconnect();
    for (const [m, f] of Object.entries(origConsole)) (console as unknown as Record<string, unknown>)[m] = f;
  });

  it('runs the full flow', async () => {
    const store = testnetStore();
    storeRef = store;
    // Every call to the server, with its arguments, is recorded and scanned.
    const recorded = new Proxy(chain, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (typeof v !== 'function') return v;
        return (...args: unknown[]) => {
          networkCalls.push(`${String(prop)} ${safeJson(args.filter((a) => !(a && typeof a === 'object' && 'signal' in (a as object))))}`);
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const wallet = new Wallet({
      store,
      vault: { subtle: webcrypto.subtle as unknown as SubtleCrypto, iterations: 1000, pinIterations: 1000, minIterations: 1000 },
      sleep: async () => undefined,
      backendFactory: () => recorded,
      healthPollSeconds: 0,
      trackPollSeconds: 0,
    });
    await wallet.init();
    const narrowed: string[][] = [];
    const env: AppEnv = {
      version: 'test',
      buildHash: 'test',
      storageKind: 'memory',
      persisted: async () => false,
      canConnect: () => true,
      narrowConnect: (o) => narrowed.push(o),
      uiStore: store, reload: () => undefined,
      communityServers: { testnet: [{ url: 'https://community.example', operator: 'Volunteers' }], mainnet: [] },
    };
    const app = new App(document, wallet, env);
    await app.start();
    snap('start');
    expect(screen()).toBe('welcome');
    expect(document.activeElement?.tagName).toBe('H1'); // focus moved to the new screen

    // 0.7.0: create = choose a PIN. The phrase is not shown now; it waits, encrypted, for the backup.
    click('Create a new wallet');
    await practise('pin');
    expect(screen()).toBe('pin');
    // PIN on the keypad: a weak one is refused, a mismatch starts over, then the same PIN twice.
    expect(main().textContent).toMatch(/A PIN keeps other people who use this device out\. For stronger protection, use a password\./);
    expect(buttonByText('Use a password instead (stronger)')).toBeTruthy();
    expect(document.querySelectorAll('.pin-key')).toHaveLength(11);
    expect(document.querySelectorAll('input')).toHaveLength(0); // the digits never sit in an input
    keypad('123456');
    expect(main().textContent).toMatch(/That PIN is easy to guess/);
    keys(PIN); // hardware keyboard
    expect(main().textContent).toMatch(/Enter the same PIN again/);
    keypad('507146');
    expect(main().textContent).toMatch(/The two PINs were different/);
    keypad(PIN);
    keys(PIN.slice(0, 4) + '9');
    expect(document.querySelectorAll('.pin-dot.on')).toHaveLength(5);
    press('Backspace');
    expect(document.querySelectorAll('.pin-dot.on')).toHaveLength(4);
    keys(PIN.slice(4));
    await until(() => screen() === 'home', 'home');
    expect(wallet.unlocked).toBe(true);
    expect(wallet.lockMethod).toBe('pin');
    expect(JSON.parse((await store.get('vault'))!).method).toBe('pin');
    // Not backed up yet: the card on Home, a dot on More; the vault holds seed + entropy (0x02 payload).
    expect(wallet.backupPending).toBe(true);
    expect(Buffer.from(JSON.parse((await store.get('vault'))!).ct, 'base64').length).toBe(1 + 64 + 32 + 16);
    expect(document.querySelector('.backup-card h2')!.textContent).toBe('Back up your wallet');
    expect(document.querySelector('#tab-more .tab-dot')).not.toBeNull();
    // The phrase is shown only after the PIN again (a wrong PIN shows nothing).
    click('Back up now');
    expect(screen()).toBe('backup');
    expect(main().querySelector('.seed-words')).toBeNull();
    keypad('000001');
    await until(() => /Wrong PIN/.test(main().textContent ?? ''), 'wrong PIN on backup');
    expect(screen()).toBe('backup');
    keypad(PIN);
    await until(() => screen() === 'seed', 'seed screen');
    words = [...document.querySelectorAll('.seed-words .w')].map((e) => e.textContent!);
    expect(words).toHaveLength(24);
    expect(document.querySelectorAll('.seed-words li .i')).toHaveLength(24); // numbered grid
    expect(document.querySelector('.steps [aria-current="step"]')?.textContent).toContain('Phrase');
    expect(buttonByText('Continue to the check').disabled).toBe(true);
    // Guidance: paper first; a saved file is printed, then deleted; never cloud, email, chat or photos.
    expect(main().textContent).toMatch(/print a paper copy\. If you save a file, print it, then delete the file and empty the trash/);
    expect(main().textContent).toMatch(/Never keep the words in cloud storage, email, chat or photos/);
    expect(main().textContent).not.toMatch(/no photo, screenshot, file, email or chat/);
    // Print: the print-only sheet (title, date, network, 24 numbered words, 3 instruction lines).
    click('Print');
    expect(prints).toHaveLength(1);
    expect(prints[0]!.seedScreen).toBe(true);
    expect(prints[0]!.sheet).toMatch(/^DogeJS Wallet recovery phrase Created \d{4}-\d\d-\d\d · Dogecoin testnet /);
    expect(prints[0]!.sheet).toContain(words.map((w, i) => `${i + 1}. ${w}`).join(' '));
    expect(document.querySelectorAll('.print-sheet .ps-steps li')).toHaveLength(3);
    expect(document.querySelector('.print-sheet')!.getAttribute('aria-hidden')).toBe('true');
    // Save a copy: one in-memory Blob, its URL revoked straight after the click; a calm follow-up card.
    expect(document.getElementById('printed-deleted')).toBeNull();
    click('Save a copy');
    expect(main().textContent).toMatch(/File saved\. Print it, then delete the file\./);
    const followUp = control('I printed it and deleted the file');
    expect(followUp.checked).toBe(false); // optional, shown
    expect(buttonByText('Continue to the check').disabled).toBe(true);
    check(/I have these words on paper/);
    click('Continue to the check');
    expect(screen()).toBe('quiz');

    // Wrong answers first: refused with helpful feedback, words not echoed.
    const labels = [...document.querySelectorAll('label')].filter((l) => /^Word #\d+$/.test(l.textContent!));
    expect(labels).toHaveLength(4);
    for (const l of labels) type(l.textContent!, 'wrong');
    type(labels[0]!.textContent!, 'notaword');
    type(labels[1]!.textContent!, '');
    click('Check');
    expect(screen()).toBe('quiz');
    expect(main().textContent).toMatch(/do not match/);
    expect(main().textContent).toMatch(/not one of the words/);
    expect(main().textContent).toMatch(/Type the word from your paper/);
    for (const l of labels) type(l.textContent!, words[Number(l.textContent!.slice(6)) - 1]!.toUpperCase());
    click('Check');
    await until(() => /Your wallet is backed up/.test(main().textContent ?? ''), 'backup done');
    expect(wallet.backupPending).toBe(false);
    expect(document.querySelector('.done-mark')).not.toBeNull();
    // The vault no longer holds the phrase: payload 0x01 (seed only), the 0.6.0 size.
    expect(Buffer.from(JSON.parse((await store.get('vault'))!).ct, 'base64').length).toBe(1 + 64 + 16);
    click('Done');
    expect(screen()).toBe('home');
    expect(document.querySelector('.backup-card')).toBeNull();
    expect(document.querySelector('#tab-more .tab-dot')).toBeNull();


    // Community servers on the home screen; nothing is chosen until "Use this server".
    await until(() => /Online/.test(document.querySelector('.community')?.textContent ?? ''), 'community server online');
    expect(main().textContent).toMatch(/Run by volunteers at Volunteers\. A server can see your addresses; it cannot move your coins\./);
    expect(buttonByText('Use this server')).toBeTruthy();
    expect(wallet.settings.endpoints.testnet).toEqual([]);
    click('Use your own server');
    expect(screen()).toBe('endpoint');
    // The empty-field message is not shown before the user tries to save.
    expect(main().textContent).not.toMatch(/Enter at least one/);
    click('Check and save');
    expect(main().textContent).toMatch(/Enter at least one/);

    type(/Server URLs/, 'http://evil.example.com');
    click('Check and save');
    expect(main().textContent).toMatch(/only allowed for localhost/);
    type(/Server URLs/, 'https://indexer.example.org');
    // fund the first receive address before the first refresh
    chain.fund(wallet.account.derive(0, 0).address, parseDoge('100'));
    click('Check and save');
    await until(() => screen() === 'home', 'home');
    expect(narrowed).toEqual([['https://indexer.example.org']]);
    await until(() => /100\.00 DOGE/.test(main().textContent ?? ''), 'balance shown');
    await until(() => /Server OK/.test(document.getElementById('health')!.textContent ?? ''), 'health shown');

    click('Receive');
    expect(screen()).toBe('receive');
    expect(document.getElementById('recv-address')!.textContent).toBe(wallet.account.derive(0, 1).address);
    expect(document.querySelector('svg.qr path')!.getAttribute('d')!.length).toBeGreaterThan(100);
    type(/Amount to request/, '12.5');
    expect(main().textContent).toContain(`dogecoin:${wallet.account.derive(0, 1).address}?amount=12.5`);
    click(/Copy address/);
    await until(() => clipboardWrites.length === 1, 'address copied');
    expect(clipboardWrites[0]).toBe(wallet.account.derive(0, 1).address);
    click('Home');

    // Send: recipient (a pasted payment link) -> amount -> review -> sending -> done
    click('Send');
    type('Recipient address', `dogecoin:${externalAddress()}?amount=10&label=Test%20shop`);
    expect(main().textContent).toContain('Test shop');
    click('Next: amount');
    expect(main().textContent).toMatch(/How much\?/);
    expect((control('Amount (DOGE)') as HTMLInputElement).value).toBe('10');
    click('Review payment');
    await until(() => /Check every line/.test(main().textContent ?? ''), 'review');
    expect(main().textContent).toContain('10.00 DOGE');
    expect(main().textContent).toContain('0.00226 DOGE');
    expect(main().textContent).toContain('10.00226 DOGE');
    expect(main().textContent).toMatch(/Second fee check passed/);
    expect(buttonByText('Confirm and send').disabled).toBe(true);
    check(/cannot be undone/);
    click('Confirm and send');
    click('Confirm and send'); // double click: still one broadcast
    await until(() => main().querySelector('.done-card h2')?.textContent === 'Sent', 'sent');
    expect(chain.broadcasts).toHaveLength(1);
    const sentTxid = main().querySelector('.txid')!.textContent!;
    click('View details');
    expect(screen()).toBe('tx');
    click('Home');

    // Send max with the fee taken out (sweep), reviewed, not sent
    chain.mine();
    await wallet.refresh();
    click('Send');
    type('Recipient address', externalAddress(1));
    click('Next: amount');
    click('Send all');
    expect(main().textContent).toMatch(/Sends everything you can spend/);
    click('Review payment');
    await until(() => /Check every line/.test(main().textContent ?? ''), 'sweep review');
    expect(main().textContent).toMatch(/Send max: every confirmed coin, no change/);
    click('Home');

    // History and tx detail
    await wallet.refresh();
    await until(() => document.querySelectorAll('.tx-row').length >= 1, 'activity rows');
    (document.querySelector('.tx-row') as HTMLButtonElement).click();
    snap('tx detail');
    expect(screen()).toBe('tx');
    expect(main().textContent).toMatch(/Transaction id/);
    click('Home');
    expect(sentTxid.length).toBe(64);

    click('More');
    click('Sign a message');
    type('Text to sign', 'Sign in with Doge\nDomain: example.com\nNonce: 42');
    click('Preview');
    expect(main().textContent).toMatch(/This is exactly what you sign/);
    check(/I read all of it/);
    click('Sign');
    const sig = (document.querySelector('textarea[aria-label="Signature"]') as HTMLTextAreaElement).value;
    expect(verifyMessage('Sign in with Doge\nDomain: example.com\nNonce: 42', wallet.account.derive(0, 0).address, sig)).toBe(true);
    click('More');
    expect(screen()).toBe('settings');
    expect(main().textContent).toMatch(/Servers/);
    click('Watch-only export');
    expect(main().textContent).toContain(wallet.xpub());
    click(/Save watch-only file/);
    expect(savedBlobs.length).toBe(2); // the recovery phrase copy, then this
    click('More');

    // Transaction file: a watch-only prepared file, pasted, reviewed, signed, saved
    click('Transaction file');
    expect(screen()).toBe('txfile');
    {
      const { Wallet: W } = await import('../src/lib/wallet.js');
      const { MemoryStore: M } = await import('../src/lib/storage.js');
      const { defaultSettings, withEndpoints } = await import('../src/lib/settings.js');
      const watch = new W({ store: new M(), healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
      await watch.init();
      await watch.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://indexer.example.org']));
      await watch.setupWatchOnly(wallet.exportWatchOnly());
      await watch.refresh();
      const f = watch.newSendFlow();
      await f.prepare({ recipient: externalAddress(2), amount: '1' });
      if (f.state.step !== 'review') throw new Error(`watch review failed: ${JSON.stringify(f.state.step)}`);
      type(/paste the file/, watch.unsignedFileFor(f.state.review).text);
      watch.lock();
    }
    click('Check pasted text');
    await until(() => /Check every line/.test(main().textContent ?? ''), 'file review');
    expect(main().textContent).toMatch(/Yours: (receive|change)/);
    expect(main().textContent).toMatch(/Fee check passed/);
    check(/I checked the outputs/);
    click(/Sign 1 input/);
    expect(main().textContent).toMatch(/Signed\. Save the file/);
    click(/Save signed file/);
    expect(savedBlobs.length).toBe(3);
    click('Back to wallet');

    // lock -> PIN unlock (wrong, then right)
    (document.getElementById('lock-btn') as HTMLButtonElement).click();
    snap('locked');
    expect(screen()).toBe('unlock');
    expect(wallet.unlocked).toBe(false);
    keypad('000001');
    await until(() => /Wrong PIN/.test(main().textContent ?? ''), 'wrong PIN');
    keypad(PIN);
    await until(() => document.querySelector('.pin-ok:not([hidden])') !== null, 'green check');
    await until(() => screen() === 'home', 'home after PIN unlock');

    // Settings: switch to a password (current PIN first), then lock and unlock with it.
    click('More');
    click(/^PIN and password/);
    expect(main().textContent).toMatch(/opens with a 6-digit PIN/);
    click('Switch to a password');
    expect(screen()).toBe('lock');
    keypad(PIN);
    await until(() => document.querySelector('label') !== null && /New password/.test(main().textContent ?? ''), 'new password step');
    type('New password', PASS);
    type('Type it again', PASS);
    click('Save password');
    await until(() => screen() === 'settings', 'back in settings');
    expect(wallet.lockMethod).toBe('passphrase');

    // lock -> passphrase unlock (wrong, then right) -> lock
    (document.getElementById('lock-btn') as HTMLButtonElement).click();
    expect(screen()).toBe('unlock');
    type('Password', 'not my passphrase');
    click('Unlock');
    await until(() => /password is wrong/.test(main().textContent ?? ''), 'unlock failure');
    expect((control('Password') as HTMLInputElement).value).toBe('');
    type('Password', PASS);
    click('Unlock');
    await until(() => screen() === 'home', 'home after unlock');
    (document.getElementById('lock-btn') as HTMLButtonElement).click();
    snap('locked again');
    expect(screen()).toBe('unlock');
    for (const b of savedBlobs) {
      savedTexts.push(
        await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = () => reject(r.error);
          r.readAsText(b);
        }),
      );
    }
  });

  it('found no phrase words or key material outside the seed screens, nor in console output', () => {
    expect(words).toHaveLength(24);
    const phrase = words.join(' ');
    const seed = mnemonicToSeedSync(phrase);
    const root = HDNode.fromSeed(seed, testnet);
    const secrets: string[] = [Buffer.from(seed).toString('hex'), root.toExtendedPrivateKey(), root.derive("m/44'/1'/0'").toExtendedPrivateKey()];
    for (const c of [0, 1]) {
      for (let i = 0; i < 6; i++) {
        const n = root.derive(`m/44'/1'/0'/${c}/${i}`);
        secrets.push(n.toWif(), Buffer.from(n.privateKey!).toString('hex'));
      }
    }
    const pairs = words.slice(1).map((w, i) => `${words[i]} ${w}`);
    const wordSet = new Set(words);

    // The one allowed file sink: the recovery phrase download, made on the seed screen.
    const phraseFiles = blobInfo.map((b, i) => ({ ...b, text: savedTexts[i]! })).filter((b) => b.name === 'dogejs-recovery-phrase.txt');
    const otherFilesDefault = blobInfo.map((b, i) => ({ ...b, text: savedTexts[i]! })).filter((b) => b.name !== 'dogejs-recovery-phrase.txt').map((b) => b.text);
    const findLeaks = (snapList: Snap[], muts: typeof mutationTexts, consoleLines: string[], extra: { otherFiles?: string[]; storeTexts?: string[]; netTexts?: string[]; urlTexts?: string[] } = {}): string[] => {
      const otherFiles = extra.otherFiles ?? otherFilesDefault;
      const storeTexts = extra.storeTexts ?? storeSnaps;
      const netTexts = extra.netTexts ?? networkCalls;
      const urlTexts = extra.urlTexts ?? urls;
      const leaks: string[] = [];
      const scan = (text: string, where: string, seedAllowed: boolean) => {
        for (const s of secrets) if (text.includes(s)) leaks.push(`${where}: key material`);
        if (!seedAllowed) {
          // Also with numbers and markup stripped, so a numbered word grid ("1 word 2 word") is caught too.
          const bare = text.replace(/<[^>]*>/g, ' ').replace(/\b\d+\b/g, ' ').replace(/\s+/g, ' ');
          // 0.5.0: and with every non-letter removed, so a list like "1. word\n 2. word" is caught too.
          const letters = text.replace(/<[^>]*>/g, ' ').replace(/[^A-Za-z]+/g, ' ').toLowerCase();
          for (const t of [text, bare, letters]) {
            if (t.includes(phrase)) leaks.push(`${where}: whole phrase`);
            for (const p of pairs) if (t.includes(p)) leaks.push(`${where}: phrase words "${p}"`);
          }
        }
      };
      for (const s of snapList) {
        const seedAllowed = SEED_SCREENS.has(s.screen as never);
        scan(s.text, `DOM text @${s.where} [${s.screen}]`, seedAllowed);
        scan(s.html, `DOM html @${s.where} [${s.screen}]`, seedAllowed);
        if (!seedAllowed) {
          for (const v of s.values) for (const t of v.toLowerCase().split(/\s+/)) if (wordSet.has(t) && t.length > 0) leaks.push(`input value @${s.where} [${s.screen}] holds a phrase word`);
        }
      }
      for (const m of muts) scan(m.text, `mutation [${m.screen}]`, SEED_SCREENS.has(m.screen as never));
      for (const t of [...clipboardWrites, ...otherFiles]) scan(t, 'clipboard or saved file', false);
      for (const t of storeTexts) scan(t, 'storage', false);
      for (const t of netTexts) scan(t, 'network request', false);
      for (const t of urlTexts) scan(decodeURIComponent(t), 'URL', false);
      for (const line of consoleLines) {
        scan(line, 'console', false);
        for (const w of words) if (new RegExp(`\\b${w}\\b`).test(line)) leaks.push(`console mentions phrase word`);
      }
      // The final DOM (locked) has no trace of the seed screens at all.
      const finalText = document.documentElement.outerHTML;
      for (const p of pairs) if (finalText.includes(p)) leaks.push('final DOM holds phrase words');
  return leaks;
    };
    expect(snaps.length).toBeGreaterThan(30);
    expect(savedTexts).toHaveLength(3);
    // Exactly one recovery-phrase file: made on the seed screen, holding the words, the date, the
    // network and the three instructions; its Blob URL revoked right after the click.
    expect(phraseFiles).toHaveLength(1);
    const pf = phraseFiles[0]!;
    expect(pf.screen).toBe('seed');
    expect(pf.revokedAt).toBe(pf.clickedAt! + 1);
    expect(pf.text).toMatch(/^DogeJS Wallet recovery phrase\nCreated: \d{4}-\d\d-\d\d\nNetwork: Dogecoin testnet\n\n/);
    expect(pf.text).toContain(words.map((w, i) => `${String(i + 1).padStart(2, ' ')}. ${w}`).join('\n'));
    expect(pf.text).toMatch(/1\. Keep this paper private[\s\S]*2\. To restore the wallet[\s\S]*3\. If you saved this as a file: print it, then delete the file and empty the trash\. Never keep it in cloud storage, email, chat or photos\./);
    // The one print: on the seed screen.
    expect(prints).toHaveLength(1);
    expect(prints.every((p) => p.screen === 'seed')).toBe(true);
    expect(otherFilesDefault).toHaveLength(2);
    expect(otherFilesDefault[0]).toMatch(/dogejs-watch-only/);
    expect(otherFilesDefault[1]).toMatch(/"state": "signed"/);
    for (const t of [...clipboardWrites, ...otherFilesDefault]) expect(t).not.toMatch(/[xt]prv/);
    // The scans below are not vacuous: storage, network and URL were recorded.
    expect(storeSnaps.some((t) => t.includes('dogejs-wallet-vault'))).toBe(true);
    expect(networkCalls.some((t) => t.startsWith('getAddressTransactions'))).toBe(true);
    expect(urls.length).toBe(snaps.length);
    const leaks = findLeaks(snaps, mutationTexts, consoleOut);
    expect(leaks).toEqual([]);
    // The seed screen really showed the words (the scan is not vacuous).
    expect(snaps.some((s) => s.screen === 'seed' && s.text.includes(`1 ${words[0]} 2 ${words[1]}`))).toBe(true);
    // A planted numbered grid outside the seed screens is caught.
    expect(findLeaks([{ screen: 'home', text: `1 ${words[0]} 2 ${words[1]} 3 ${words[2]}`, html: '', values: [], where: 'planted grid' }], [], []).length).toBeGreaterThan(0);
    // Negative controls: the detector does catch planted leaks.
    const fake = (text: string, values: string[] = []): Snap => ({ screen: 'home', text, html: '', values, where: 'planted' });
    expect(findLeaks([fake(`hello ${pairs[5]} there`)], [], []).length).toBeGreaterThan(0);
    expect(findLeaks([fake('x', [words[7]!])], [], []).length).toBeGreaterThan(0);
    expect(findLeaks([fake(secrets[3]!)], [], []).length).toBeGreaterThan(0);
    expect(findLeaks([], [], [`debug ${words[2]}`]).length).toBeGreaterThan(0);
    expect(findLeaks([], [{ screen: 'receive', text: pairs[9]! }], []).length).toBeGreaterThan(0);
    // The phrase file is the only allowed file: the same text as any other file would be caught.
    expect(findLeaks([], [], [], { otherFiles: [pf.text] }).length).toBeGreaterThan(0);
    expect(findLeaks([], [], [], { storeTexts: [`vault=${phrase}`] }).length).toBeGreaterThan(0);
    expect(findLeaks([], [], [], { netTexts: [`getAddressUtxos ["${words[3]} ${words[4]}"]`] }).length).toBeGreaterThan(0);
    expect(findLeaks([], [], [], { urlTexts: [`https://x.example/#${encodeURIComponent(pairs[2]!)}`] }).length).toBeGreaterThan(0);
    // A print outside the seed screens would be a leak: there was none.
    expect(prints.filter((p) => !p.seedScreen)).toEqual([]);
    mutationTexts = [];
  });
});

const PIN = '382915';
/** Taps digits on the on-screen keypad. */
function keypad(digits: string): void {
  for (const d of digits) {
    const b = document.querySelector(`.pin-key[data-digit="${d}"]`) as HTMLButtonElement | null;
    if (!b) throw new Error(`no keypad on ${screen()}`);
    b.click();
  }
  snap(`keypad ${digits.length} digits`);
}
/** Types digits on the hardware keyboard. */
function keys(digits: string): void {
  for (const d of digits) press(d);
  snap(`keys ${digits.length} digits`);
}
function press(key: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function safeJson(a: unknown): string {
  try {
    return JSON.stringify(a, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  } catch {
    return String(a);
  }
}
