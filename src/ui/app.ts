/**
 * The app shell: a tiny router over view modules, the shared header (network badge, server health
 * with text, lock), banners, the status live region, focus management between screens, the install
 * hint, and auto-lock wiring. Wallet logic lives in src/lib.
 */

import { AutoLock } from '../lib/autolock.js';
import { installHint, INSTALL_DISMISSED_KEY, type InstallHint } from '../lib/install.js';
import type { CommunityServer } from '../lib/community.js';
import type { KeyValueStore } from '../lib/storage.js';
import { Store } from '../lib/store.js';
import type { Snapshot, Wallet } from '../lib/wallet.js';
import type { PaySession, SigninSession } from './signin-bridge.js';
import type { ProbeResult } from '../lib/wallet.js';
import { button, clear, h, icon } from './dom.js';
import { VIEWS, type Screen } from './views/index.js';
import { LedgerConnection } from './ledger.js';
import type { HidLike } from '@dogejs/ledger';

export interface InstallSupport {
  /** A deferred beforeinstallprompt event is available. */
  hasPrompt: () => boolean;
  /** Shows the browser's own install dialog. Resolves to whether the user accepted. */
  prompt: () => Promise<boolean>;
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  standalone: boolean;
  /** Called when the browser starts offering installation after start-up. */
  onAvailable: (fn: () => void) => void;
}

export interface AppEnv {
  version: string;
  buildHash: string;
  storageKind: string;
  /** Asks for persistent storage; resolves to whether storage is persistent. */
  persisted: () => Promise<boolean>;
  /** True if the page's connection policy currently allows these origins. */
  canConnect: (origins: string[]) => boolean;
  /**
   * Tightens connect-src to these origins (adds a second CSP meta; policies can only get stricter,
   * so a later change of endpoints needs a reload).
   */
  narrowConnect: (origins: string[]) => void;
  reload: () => void;
  /** Store for small UI choices (install hint dismissed). Optional in tests. */
  uiStore?: KeyValueStore;
  install?: InstallSupport;
  /** navigator.share, when the browser has it. */
  share?: (data: { title?: string; text?: string }) => Promise<void>;
  /** Reads text from the clipboard (paste button), when allowed. */
  readClipboard?: () => Promise<string>;
  /** Community-server list to offer (tests). Default: the built-in list (lib/community-servers.ts). */
  communityServers?: { testnet: CommunityServer[]; mainnet: CommunityServer[] };
  /** 0.6.0: closes this window (a sign-in popup, after it answered). */
  closeWindow?: () => void;
  /**
   * 0.7.0: QR scanning. The browser's BarcodeDetector class (undefined where the browser has none;
   * the app adds no QR decoder of its own) and camera access. Tests pass fakes.
   */
  barcodeDetector?: BarcodeDetectorCtor;
  getCamera?: () => Promise<MediaStream>;
  /**
   * 0.8.0: the browser's WebHID (navigator.hid) for "Hardware wallet (beta)"; undefined where the
   * browser has none (only Chrome and Edge on a computer have it). Tests pass a fake.
   */
  hid?: HidLike;
}

/** The parts of the browser's BarcodeDetector the app uses. */
export interface BarcodeDetectorCtor {
  new (opts: { formats: string[] }): { detect(source: CanvasImageSource | ImageBitmap | HTMLVideoElement): Promise<{ rawValue: string }[]> };
  getSupportedFormats?: () => Promise<string[]>;
}

export interface UiState {
  screen: Screen;
  locked: boolean;
}

export interface ViewCtx {
  app: App;
  wallet: Wallet;
  env: AppEnv;
  main: HTMLElement;
  params: Record<string, unknown>;
  go: (screen: Screen, params?: Record<string, unknown>) => void;
  announce: (text: string) => void;
  /** Registers a function run when the view is left (timers, watchers, wiping inputs). */
  onLeave: (fn: () => void) => void;
}

export type View = (ctx: ViewCtx) => void;

/** Screens that may show or ask for recovery-phrase words. Everything else must never contain them. */
export const SEED_SCREENS: ReadonlySet<Screen> = new Set(['seed', 'quiz', 'restore']);

/** Screens that show the bottom navigation, and the tab each one belongs to. */
const TAB_OF: Partial<Record<Screen, string>> = { home: 'home', tx: 'home', verify: 'home', receive: 'receive', send: 'send', paymany: 'send', settings: 'settings', sign: 'settings', txfile: 'settings', xpub: 'settings', about: 'settings', lock: 'settings', endpoint: 'settings', mainnet: 'settings', wipe: 'settings', backup: 'settings', hardware: 'settings', ledgercheck: 'settings' };
const TAB_SCREENS: ReadonlySet<Screen> = new Set(Object.keys(TAB_OF) as Screen[]);

/** Screens reachable without an open wallet. */
const OPEN_SCREENS: ReadonlySet<Screen> = new Set(['welcome', 'restore', 'passphrase', 'pin', 'unlock', 'about', 'wipe', 'watch', 'mainnet', 'verify', 'signin', 'payreq', 'hardware', 'ledgercheck']);

export class App {
  readonly wallet: Wallet;
  readonly env: AppEnv;
  readonly state: Store<UiState>;
  readonly doc: Document;
  /**
   * Words of a phrase being created or restored (held only until the vault is written), or, 0.7.0,
   * shown for the backup (mode 'backup', with the PIN or password just entered, held only while the
   * phrase and check screens are open: the check needs it to rewrite the vault without the phrase).
   */
  pending: { words: string[]; mode: 'create' | 'restore' | 'backup'; quiz?: number[]; secret?: string } | undefined;
  /** 0.7.0: community-server probe results, reused for a few minutes. */
  readonly probeCache = new Map<string, { at: number; result: ProbeResult }>();
  /** 0.7.0: a payment link to open after unlock (from a web+dogecoin: link, see main.ts). */
  pendingLink: string | undefined;
  #main: HTMLElement;
  #status: HTMLElement;
  #leave: (() => void)[] = [];
  #autolock: AutoLock;
  #installDismissed = false;
  lastLockReason: string | undefined;
  /** 0.6.0: the sign-in request this window was opened for (popup only). */
  signin: SigninSession | undefined;
  /** 0.7.0: the payment request this window was opened for (popup only). */
  pay: PaySession | undefined;
  /** 0.8.0: the WebHID connection to a Ledger (beta). */
  readonly ledger: LedgerConnection;

  constructor(doc: Document, wallet: Wallet, env: AppEnv) {
    this.doc = doc;
    this.wallet = wallet;
    this.env = env;
    this.state = new Store<UiState>({ screen: 'welcome', locked: true });
    this.ledger = new LedgerConnection(env.hid);
    this.#main = doc.getElementById('main') as HTMLElement;
    this.#status = doc.getElementById('status') as HTMLElement;
    const s = wallet.settings;
    this.#autolock = new AutoLock({
      timeoutMs: s.autoLockMinutes * 60_000,
      lockOnHide: s.lockOnHide,
      onLock: (reason) => {
        this.lastLockReason = reason === 'idle' ? `Locked after ${this.wallet.settings.autoLockMinutes} minute(s) without activity.` : 'Locked because the app was hidden.';
        this.wallet.lock();
      },
    });
    wallet.onLock(() => this.#onLocked());
    wallet.subscribe((snap) => this.#renderHealth(snap));
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) doc.addEventListener(ev, () => this.#autolock.activity(), { passive: true });
    doc.addEventListener('visibilitychange', () => this.#autolock.visibility(doc.visibilityState === 'hidden'));
    doc.getElementById('lock-btn')?.addEventListener('click', () => {
      this.lastLockReason = undefined;
      this.wallet.lock();
    });
    for (const tab of doc.querySelectorAll<HTMLButtonElement>('#tabbar [data-go]')) {
      tab.addEventListener('click', () => this.go(tab.dataset.go as Screen));
    }
    doc.getElementById('health')?.addEventListener('click', () => this.go('settings', { section: 'servers' }));
    env.install?.onAvailable(() => this.renderInstallHint());
  }

  async start(): Promise<void> {
    this.#installDismissed = (await this.env.uiStore?.get(INSTALL_DISMISSED_KEY)) === '1';
    this.#renderChrome();
    if (this.wallet.hasWatchOnly && !this.wallet.hasVault) {
      try {
        await this.wallet.openWatchOnly();
        this.unlocked();
        return;
      } catch {
        /* fall through to the welcome screen (network switched, for example) */
      }
    }
    this.go(this.wallet.hasVault ? 'unlock' : 'welcome');
  }

  /**
   * Call after a successful unlock, creation or watch-only open. `firstRun` (creation, restore,
   * watch-only setup) continues to "Connect your server" when none is set; a normal unlock opens
   * the wallet, which shows a calm "No server connected" state if the server was set up later.
   */
  unlocked(opts: { firstRun?: boolean } = {}): void {
    const s = this.wallet.settings;
    if (this.wallet.canSign) {
      this.#autolock.configure(s.autoLockMinutes * 60_000, s.lockOnHide);
      this.#autolock.start();
    }
    this.state.set({ locked: false });
    this.#renderChrome();
    // 0.6.0: a waiting sign-in request comes first (it needs no server); 0.7.0: or a payment request.
    const waiting = this.waitingRequestScreen();
    if (waiting) return this.go(waiting);
    // 0.7.0: a payment link opened with the wallet (web+dogecoin:) goes to Send.
    if (this.pendingLink && this.wallet.unlocked) {
      const link = this.pendingLink;
      this.pendingLink = undefined;
      return this.go('send', { link });
    }
    // 0.7.0: no blocking server step after creation; the home screen offers the community servers.
    void opts;
    this.go('home');
  }

  /** 0.7.0: the screen of a sign-in or payment request that still waits for an answer. */
  waitingRequestScreen(): 'signin' | 'payreq' | undefined {
    if (this.signin?.request && !this.signin.answered) return 'signin';
    if (this.pay && !this.pay.answered && (this.pay.request || this.pay.refusal)) return 'payreq';
    return undefined;
  }

  /**
   * 0.7.0: a site sent a payment request. Refusals (and an open wallet) go straight to the request
   * screen; a locked wallet shows a banner on the unlock screen; with no wallet the request screen
   * says so. Someone creating a wallet is not interrupted.
   */
  onPayRequest(s: PaySession): void {
    this.pay = s;
    const screen = this.state.get().screen;
    if (s.refusal || s.busyElsewhere || this.wallet.unlocked) return this.go('payreq');
    if (!this.wallet.hasVault && !this.wallet.hasWatchOnly) {
      if (screen === 'welcome') this.go('payreq');
      return;
    }
    if (screen === 'unlock') this.go('unlock');
  }

  /** Redraws the header, tabs and health indicator (0.7.0: after the backup state changed). */
  refreshChrome(): void {
    this.#renderChrome();
  }

  /**
   * 0.6.0: a site sent a sign-in request (signin-bridge.ts). Refusals and open wallets go straight
   * to the request screen; a locked wallet shows a banner on the unlock screen; with no wallet yet
   * the request screen offers to create one. A person in the middle of creating a wallet is not
   * interrupted: they reach the request when the wallet opens.
   */
  onSigninRequest(s: SigninSession): void {
    this.signin = s;
    const screen = this.state.get().screen;
    if (s.refusal || this.wallet.unlocked) return this.go('signin');
    if (!this.wallet.hasVault && !this.wallet.hasWatchOnly) {
      if (screen === 'welcome') this.go('signin');
      return;
    }
    if (screen === 'unlock') this.go('unlock');
  }

  reconfigureAutoLock(): void {
    const s = this.wallet.settings;
    this.#autolock.configure(s.autoLockMinutes * 60_000, s.lockOnHide);
  }

  #onLocked(): void {
    this.#autolock.stop();
    void this.ledger.close();
    this.state.set({ locked: true });
    this.#renderChrome();
    if (this.wallet.hasVault) this.go('unlock');
    else if (this.wallet.hasWatchOnly) this.go('unlock');
  }

  #renderChrome(): void {
    const s = this.wallet.settings;
    const badge = this.doc.getElementById('net-badge');
    if (badge) {
      badge.textContent = s.network === 'mainnet' ? 'Mainnet' : 'Testnet';
      badge.className = `net ${s.network}`;
      badge.setAttribute('aria-label', s.network === 'mainnet' ? 'Network: Dogecoin mainnet' : 'Network: Dogecoin testnet');
    }
    const watch = this.doc.getElementById('watch-badge');
    if (watch) watch.hidden = !this.wallet.watchOnly;
    const lock = this.doc.getElementById('lock-btn');
    if (lock) {
      lock.hidden = !this.wallet.canSign || !this.wallet.unlocked;
      lock.title = 'Lock';
    }
    this.#renderTabs();
    this.#renderHealth(this.wallet.snapshot);
  }

  /** Bottom navigation: shown only inside an open wallet, on its main screens. */
  #renderTabs(): void {
    const bar = this.doc.getElementById('tabbar');
    if (!bar) return;
    const screen = this.state.get().screen;
    const show = this.wallet.unlocked && TAB_SCREENS.has(screen);
    bar.hidden = !show;
    this.doc.body.classList.toggle('has-tabs', show);
    const current = TAB_OF[screen];
    for (const tab of bar.querySelectorAll<HTMLButtonElement>('[data-go]')) {
      if (tab.dataset.go === current) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    // 0.7.0: a dot on More while the backup is not done.
    const more = this.doc.getElementById('tab-more');
    if (more) {
      const dot = this.wallet.canSign && this.wallet.backupPending;
      more.classList.toggle('has-dot', dot);
      const label = more.querySelector('span:not(.tab-dot)');
      if (label) label.textContent = 'More';
      let mark = more.querySelector('.tab-dot');
      if (dot && !mark) {
        mark = this.doc.createElement('span');
        mark.className = 'tab-dot';
        mark.setAttribute('aria-hidden', 'true');
        more.append(mark);
      } else if (!dot && mark) mark.remove();
      if (dot) more.setAttribute('aria-label', 'More: back up your wallet');
      else more.removeAttribute('aria-label');
    }
  }

  /** Header indicator: a dot AND text, so it never depends on colour alone. */
  #renderHealth(snap: Snapshot): void {
    const el = this.doc.getElementById('health');
    if (!el) return;
    const text = el.querySelector('.health-text');
    const s = this.wallet.settings;
    const n = s.endpoints[s.network].length;
    if (!this.wallet.unlocked) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    if (n === 0) {
      el.className = 'health none';
      if (text) text.textContent = 'No server';
      el.title = 'No server connected';
      el.setAttribute('aria-label', 'No server connected. Open server settings.');
      return;
    }
    let kind = 'unknown';
    let label = 'Servers not checked yet';
    let short = 'Checking';
    const eps = snap.endpoints;
    const failing = eps.filter((e) => e.state === 'error').length;
    if (snap.problem?.kind === 'disagree') {
      kind = 'bad';
      label = 'Servers disagree';
      short = 'Disagree';
    } else if (snap.problem?.kind === 'wrong-network' || eps.some((e) => e.state === 'wrong-network')) {
      kind = 'bad';
      label = 'A server is on the wrong network';
      short = 'Wrong network';
    } else if (failing > 0 && failing === eps.length) {
      kind = 'warn';
      label = n === 1 ? 'Server unreachable' : 'Servers unreachable';
      short = 'Offline';
    } else if (failing > 0) {
      kind = 'warn';
      label = `${failing} of ${eps.length} servers failing`;
      short = `${failing} failing`;
    } else if (eps.length > 0 && eps.every((e) => e.state === 'ok')) {
      kind = 'ok';
      label = n === 1 ? 'Server OK' : 'Servers OK';
      short = label;
    }
    el.className = `health ${kind}`;
    if (text) text.textContent = short;
    el.title = label;
    el.setAttribute('aria-label', `${label}. Open server settings.`);
  }

  announce(text: string): void {
    // Clearing first makes screen readers repeat identical messages.
    this.#status.textContent = '';
    this.#status.textContent = text;
  }

  /** The install hint, shown on the home screen only (never on the phrase screens), never after a dismissal. */
  installHintKind(): InstallHint {
    const i = this.env.install;
    if (!i) return 'none';
    return installHint({ hasPrompt: i.hasPrompt(), userAgent: i.userAgent, platform: i.platform, maxTouchPoints: i.maxTouchPoints, standalone: i.standalone, dismissed: this.#installDismissed });
  }

  async dismissInstallHint(): Promise<void> {
    this.#installDismissed = true;
    await this.env.uiStore?.set(INSTALL_DISMISSED_KEY, '1');
    this.renderInstallHint();
  }

  renderInstallHint(): void {
    const box = this.doc.getElementById('install-slot');
    if (!box) return;
    clear(box);
    const kind = this.state.get().screen === 'home' ? this.installHintKind() : 'none';
    if (kind === 'none') return;
    const dismiss = button('Not now', () => void this.dismissInstallHint(), 'btn small ghost');
    if (kind === 'prompt') {
      box.append(
        h(
          'section',
          { class: 'install card', 'aria-label': 'Install the app' },
          h('p', { class: 'install-t' }, 'Install the app'),
          h('p', { class: 'muted small' }, 'It opens from your home screen and works offline for unlocking, receiving and signing messages.'),
          h('div', { class: 'actions' }, button('Install', async () => {
            await this.env.install!.prompt();
            await this.dismissInstallHint();
          }, 'btn primary small'), dismiss),
        ),
      );
    } else {
      box.append(
        h(
          'section',
          { class: 'install card', 'aria-label': 'Add to Home Screen' },
          h('p', { class: 'install-t' }, 'Add it to your Home Screen'),
          h('p', { class: 'muted small' }, 'In Safari, tap the Share button, then "Add to Home Screen".'),
          h('div', { class: 'actions' }, button('Got it', () => void this.dismissInstallHint(), 'btn small')),
        ),
      );
    }
  }

  go(screen: Screen, params: Record<string, unknown> = {}): void {
    for (const fn of this.#leave.splice(0)) {
      try {
        fn();
      } catch {
        /* a failing cleanup must not block navigation */
      }
    }
    if (!OPEN_SCREENS.has(screen) && !this.wallet.unlocked) screen = this.wallet.hasVault || this.wallet.hasWatchOnly ? 'unlock' : 'welcome';
    // 0.7.0: the phrase screens are open only during a backup (after the PIN or password again).
    if ((screen === 'seed' || screen === 'quiz') && !(this.pending?.mode === 'backup' && this.wallet.canSign)) screen = this.wallet.unlocked ? 'home' : this.wallet.hasVault ? 'unlock' : 'welcome';
    if (!SEED_SCREENS.has(screen) && screen !== 'passphrase' && screen !== 'pin') {
      if (this.pending?.mode === 'backup') this.pending.words.fill('');
      this.pending = undefined;
    }
    clear(this.#main);
    this.#main.dataset.screen = screen;
    this.state.set({ screen });
    const ctx: ViewCtx = {
      app: this,
      wallet: this.wallet,
      env: this.env,
      main: this.#main,
      params,
      go: (s, p) => this.go(s, p),
      announce: (t) => this.announce(t),
      onLeave: (fn) => this.#leave.push(fn),
    };
    VIEWS[screen](ctx);
    this.#renderChrome();
    this.renderInstallHint();
    const h1 = this.#main.querySelector('h1');
    if (h1) {
      h1.setAttribute('tabindex', '-1');
      h1.focus();
      this.announce(h1.textContent ?? '');
    }
    this.doc.defaultView?.scrollTo?.(0, 0);
  }
}

/** Shared page header for views: an optional back button, an optional small caption, the title. */
export function screenHeader(title: string, eyebrow?: string, back?: { label: string; onClick: () => void }): HTMLElement {
  return h(
    'div',
    { class: 'screen-head' },
    back ? h('button', { type: 'button', class: 'back', onclick: back.onClick }, icon('back'), h('span', {}, back.label)) : null,
    eyebrow ? h('p', { class: 'eyebrow' }, eyebrow) : null,
    h('h1', {}, title),
  );
}
