/** Browser entry point: storage, CSP narrowing, service worker, then the app. */

import { communityOrigins } from '../lib/community.js';
import { endpointOrigins } from '../lib/settings.js';
import { practiceFreeFor, publicOrigins, publicServiceFor } from '../lib/public-service.js';
import { followSystemTheme } from '../lib/theme.js';
import { FIAT_KEY, RATE_ORIGIN, readFiat } from '../lib/display.js';
import { openBrowserStore, requestPersistence } from '../lib/storage-browser.js';
import { Wallet } from '../lib/wallet.js';
import { WorkerVerifier, type WorkerLike } from '../lib/verify/protocol.js';
import { App, type AppEnv, type BarcodeDetectorCtor, type InstallSupport } from './app.js';
import { button, h } from './dom.js';
import { setupServiceWorker } from './sw-client.js';
import { updateWaits } from '../lib/install.js';
import { startSigninBridge, type BridgeWindow } from './signin-bridge.js';
import { getWebHid } from '@dogejs/ledger';
import { testHid } from './ledger-sim-hook.js';
import { t } from '../lib/i18n.js';

declare const __APP_VERSION__: string;
/** File name and SHA-256 of the verification worker, set by build.mjs. */
declare const __VERIFY_WORKER__: { path: string; sha256: string };

/**
 * Starts the verification worker only after checking that its file has the SHA-256 recorded in this
 * (SRI-protected) app bundle. With the service worker in control, both the check and the start are
 * served from the same pinned cache. Without it, a server could in theory swap the file between the
 * check and the start; the worker never sees secrets either way, only public chain data.
 */
async function startVerifyWorker(): Promise<WorkerLike> {
  const { path, sha256 } = __VERIFY_WORKER__;
  const res = await fetch(path, { credentials: 'omit' });
  if (!res.ok) throw new Error('the verification worker could not be loaded');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await res.arrayBuffer()));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== sha256) throw new Error('the verification worker file does not match this build');
  return new Worker(path, { name: 'dogejs-verify' }) as unknown as WorkerLike;
}

/**
 * 0.7.0: one payment request at a time across this browser's wallet windows (Web Locks). Resolves
 * to a release function, or undefined while another wallet window holds the lock. Without Web Locks
 * the window's own one-request rule still applies.
 */
function payLock(): Promise<(() => void) | undefined> {
  const locks = (navigator as Navigator & { locks?: { request: (name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void> | undefined) => Promise<unknown> } }).locks;
  if (!locks) return Promise.resolve(() => undefined);
  return new Promise((resolve) => {
    void locks
      .request('dogejs-wallet-pay-request', { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(undefined);
          return undefined;
        }
        return new Promise<void>((release) => resolve(() => release()));
      })
      .catch(() => resolve(() => undefined));
  });
}

function fatal(message: string): void {
  const main = document.getElementById('main');
  if (main) main.replaceChildren(h('div', { class: 'note danger', role: 'alert' }, message));
}

async function boot(): Promise<void> {
  // Refuse to run inside a frame (a meta CSP cannot set frame-ancestors; this stops click-jacking).
  if (window.top !== window.self) {
    fatal(t('boot.thisWalletCannotRun'));
    return;
  }
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    fatal(t('boot.thisWalletNeedsA'));
    return;
  }
  followSystemTheme(window);
  // The browser's install offer: kept for the in-app hint, never shown on its own.
  let deferred: (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | undefined;
  const availableFns: (() => void)[] = [];
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as typeof deferred;
    for (const f of availableFns) f();
  });
  window.addEventListener('appinstalled', () => (deferred = undefined));
  const nav = navigator as Navigator & { standalone?: boolean };
  const install: InstallSupport = {
    hasPrompt: () => deferred !== undefined,
    prompt: async () => {
      const d = deferred;
      deferred = undefined;
      if (!d) return false;
      await d.prompt();
      return (await d.userChoice).outcome === 'accepted';
    },
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    standalone: nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true,
    onAvailable: (fn) => availableFns.push(fn),
  };
  const { store, kind } = await openBrowserStore();
  const wallet = new Wallet({
    store,
    ...(typeof Worker === 'function' ? { verification: { verifier: new WorkerVerifier(startVerifyWorker) } } : {}),
  });
  await wallet.init();

  // 0.8.0: WebHID for "Hardware wallet (beta)" (Chrome and Edge on a computer). No CSP or
  // Permissions-Policy change: WebHID is not a fetch, and its default allowlist is the page itself.
  const hid = testHid() ?? getWebHid(navigator);
  let narrowed: string[] | undefined;
  const env: AppEnv = {
    ...(hid ? { hid } : {}),
    version: __APP_VERSION__,
    buildHash: t('boot.unknownNoServiceWorker'),
    storageKind: kind === 'indexeddb' ? t('boot.indexeddb') : t('boot.localstorageIndexeddbUnavailable'),
    persisted: requestPersistence,
    canConnect: (origins) => !narrowed || origins.every((o) => narrowed!.includes(o)),
    narrowConnect: (origins) => {
      if (narrowed || origins.length === 0) return;
      const meta = document.createElement('meta');
      meta.httpEquiv = t('boot.contentSecurityPolicy');
      meta.content = t('boot.connectSrcSelf', { v: origins.join(' ') });
      document.head.append(meta);
      narrowed = [...origins];
    },
    reload: () => location.reload(),
    closeWindow: () => window.close(),
    sendLock: (run) => {
      const locks = (navigator as Navigator & { locks?: { request: (name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<boolean>) => Promise<unknown> } }).locks;
      if (!locks) return run().then(() => true);
      return locks.request('dogejs-wallet-send', { ifAvailable: true }, async (lock) => {
        if (!lock) return false;
        await run();
        return true;
      }) as unknown as Promise<boolean>;
    },
    openerOpen: () => (window.opener ? !(window.opener as Window).closed : undefined),
    focusOpener: () => {
      try {
        (window.opener as Window | null)?.focus();
      } catch {
        /* the site's window is gone */
      }
    },
    // 0.7.0: QR scanning with the browser's own decoder only (no decoder is bundled), and the rear
    // camera. getUserMedia and a MediaStream in a <video> are not governed by this page's CSP.
    ...(typeof (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector === 'function' ? { barcodeDetector: (globalThis as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector } : {}),
    ...(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
      ? { getCamera: () => navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }) }
      : {}),
    uiStore: store,
    install,
    ...(typeof navigator.share === 'function' ? { share: (d: { title?: string; text?: string }) => navigator.share(d) } : {}),
    ...(navigator.clipboard && typeof navigator.clipboard.readText === 'function' ? { readClipboard: () => navigator.clipboard.readText() } : {}),
    // 0.11.0: the optional fiat value (no cookies, no referrer); called only while a currency is chosen.
    // 0.13.0: languages: the browser's preference (first choice only) and this site's own locale files.
    languages: navigator.languages ?? [navigator.language],
    fetchLocale: (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer' }),
    fetchRate: (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }),
    // 0.15.0: a short vibration on success (Android) and the installed app's icon badge, where the browser has them.
    ...(typeof navigator.vibrate === 'function' ? { vibrate: (p: number | number[]) => navigator.vibrate(p) } : {}),
    ...(typeof (navigator as Navigator & { setAppBadge?: unknown }).setAppBadge === 'function'
      ? {
          setBadge: (n: number) => {
            const nav = navigator as Navigator & { setAppBadge: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
            void (n > 0 ? nav.setAppBadge(n) : nav.clearAppBadge ? nav.clearAppBadge() : nav.setAppBadge(0)).catch(() => undefined);
          },
        }
      : {}),
  };
  // Second, stricter policy: the page may only connect to the endpoints you configured, plus (0.5.0)
  // the fixed built-in community servers for this network, so "Connect your server" can check them.
  // With no endpoint yet the build-time policy (https: and local http) stays, as before.
  // 0.10.0: on mainnet also the two fixed origins of the free public service (BlockCypher and Blockchair),
  // so its card can be checked after a reload, exactly like the community servers.
  const own = endpointOrigins(wallet.settings);
  // 0.11.0: the rate source for the optional fiat value, only while a currency is chosen (More, Display).
  const fiatOn = readFiat(await store.get(FIAT_KEY)) !== undefined;
  // 0.17.0: the free services are SoChain, Dogechain.com, BlockCypher and Blockchair on mainnet, SoChain on testnet.
  const extra = [...communityOrigins(wallet.settings.network), ...(publicServiceFor(wallet.settings.network) || practiceFreeFor(wallet.settings.network) ? publicOrigins(wallet.settings.network) : []), ...(fiatOn ? [RATE_ORIGIN] : [])];
  if (own.length > 0) env.narrowConnect([...own, ...extra.filter((o, i) => !own.includes(o) && extra.indexOf(o) === i)]);

  const app = new App(document, wallet, env);
  // 0.7.0: opened from a web+dogecoin: link (manifest protocol_handlers, installed app in Chrome):
  // the link is taken from the address bar, removed from it at once, and opened in Send after
  // unlock. It only fills the form; the review still needs the person's confirmation.
  const handled = new URLSearchParams(location.search).get('pay');
  if (handled !== null) {
    history.replaceState(null, '', location.pathname);
    if (handled.length <= 2000 && /^(web\+)?dogecoin:/i.test(handled) && !window.opener) app.pendingLink = handled;
  }
  // 0.15.0: a home-screen shortcut of the installed app (manifest "shortcuts": Receive, Send, Scan). Only these
  // three words are accepted; the address bar is cleaned at once; the screen opens after unlock.
  const goTo = new URLSearchParams(location.search).get('go');
  if (goTo !== null) {
    if (handled === null) history.replaceState(null, '', location.pathname);
    if ((goTo === 'receive' || goTo === 'send' || goTo === 'scan') && !window.opener) app.pendingGo = goTo;
  }
  await app.start();
  // 0.12.0: notice another wallet tab or window in this browser (sites' pop-ups do not take part).
  // BroadcastChannel is same-origin only and not governed by CSP; the messages carry no data.
  if (!window.opener && typeof BroadcastChannel === 'function') {
    const me = crypto.getRandomValues(new Uint32Array(2)).join('-');
    const others = new Set<string>();
    const ch = new BroadcastChannel('dogejs-wallet-windows');
    const update = () => {
      app.otherWindows = others.size;
      app.renderTabWarning();
    };
    ch.onmessage = (ev: MessageEvent) => {
      const d = ev.data as { t?: unknown; id?: unknown } | null;
      if (!d || typeof d.id !== 'string' || d.id === me || d.id.length > 40) return;
      if (d.t === 'hello') {
        others.add(d.id);
        ch.postMessage({ t: 'here', id: me });
      } else if (d.t === 'here') others.add(d.id);
      else if (d.t === 'bye') others.delete(d.id);
      update();
    };
    ch.postMessage({ t: 'hello', id: me });
    window.addEventListener('pagehide', () => ch.postMessage({ t: 'bye', id: me }));
    window.addEventListener('pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) ch.postMessage({ t: 'hello', id: me });
    });
  }
  // 0.6.0: when another site opened this window for a sign-in (docs/SIGNIN-REQUEST.md); 0.7.0: or
  // a payment (docs/PAY-REQUEST.md). Does nothing when there is no opener. postMessage is not
  // governed by CSP, so the policy is unchanged.
  startSigninBridge(window as unknown as BridgeWindow, {
    network: () => wallet.settings.network,
    onSession: (s) => app.onSigninRequest(s),
    onPaySession: (s) => app.onPayRequest(s),
    acquirePayLock: payLock,
  });

  const updateBox = document.getElementById('update');
  void setupServiceWorker({
    onRunning: (info) => {
      env.buildHash = info.buildHash;
    },
    onUpdate: (next, running, installUpdate) => {
      if (!updateBox) return;
      // 0.12.0: never in the middle of a payment, a site's request or the backup: the prompt waits
      // until that screen is left (the update itself still installs only when tapped).
      if (updateWaits(app.state.get().screen)) {
        const stop = app.state.subscribe((st) => {
          if (updateWaits(st.screen)) return;
          stop();
          showUpdate(next, running, installUpdate);
        });
        return;
      }
      showUpdate(next, running, installUpdate);
    },
    onError: (message) => app.announce(message),
  });
  function showUpdate(next: { appVersion: string; buildHash: string }, running: string | null, installUpdate: () => Promise<void> | void): void {
      if (!updateBox) return;
      updateBox.replaceChildren(
        h(
          'div',
          { class: 'update-in' },
          h('p', { class: 'update-t' }, t('boot.updateReadyVersion', { appVersion: next.appVersion })),
          // 0.11.0: plain words first; the build hashes for checking stay one tap away.
          h('p', { class: 'small muted' }, t('boot.itInstallsOnlyWhen')),
          h('div', { class: 'actions' }, button(t('boot.installUpdate'), () => void installUpdate(), 'btn primary small'), button(t('app.notNow'), () => (updateBox.hidden = true), 'btn small ghost')),
          h(
            'details',
            { class: 'mini update-more' },
            h('summary', {}, t('boot.checkTheBuild')),
            h('p', { class: 'small muted' }, t('boot.youRunBuildCompare', { v: running ? `${running.slice(0, 16)}…` : t('boot.unknown') })),
            h('p', { class: 'mono small hash' }, next.buildHash),
          ),
        ),
      );
      updateBox.hidden = false;
  }
}

void boot().catch(() => fatal(t('boot.theWalletFailedTo')));
