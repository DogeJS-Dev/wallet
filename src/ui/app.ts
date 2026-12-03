/**
 * The app shell: a tiny router over view modules, the shared header (network badge, server health
 * with text, lock), banners, the status live region, focus management between screens, the install
 * hint, and auto-lock wiring. Wallet logic lives in src/lib.
 */

import { AutoLock } from '../lib/autolock.js';
import { installHint, INSTALL_DISMISSED_KEY, type InstallHint } from '../lib/install.js';
import { INSTALL_FIRST_SKIPPED_KEY, isAppleMobile, type DeviceFacts } from '../lib/durability.js';
import { communityOrigins, type CommunityServer } from '../lib/community.js';
import { endpointOrigins } from '../lib/settings.js';
import { poolSummary } from '../lib/public-service.js';
import type { KeyValueStore } from '../lib/storage.js';
import { Store } from '../lib/store.js';
import type { Snapshot, Wallet } from '../lib/wallet.js';
import type { PaySession, SigninSession } from './signin-bridge.js';
import type { ProbeResult } from '../lib/wallet.js';
import { button, clear, h, icon, toast } from './dom.js';
import { VIEWS, type Screen } from './views/index.js';
import { LedgerConnection } from './ledger.js';
import { CONTRAST_KEY, FIAT_KEY, HAPTICS_KEY, HIDE_BALANCE_KEY, PRACTICE_CARD_KEY, RATE_ORIGIN, TEXT_LARGE_KEY, readFiat, type FiatCurrency, type RateQuote } from '../lib/display.js';
import { RateFeed, type FetchFn } from '../../shared/rate.js';
import { availableLanguages, chosenLocale, dirOf, intlLocale, languageInfo, LANGUAGE_KEY, pickFromBrowser, retranslate, setLanguage, setShowEnglish, showingEnglish, t, type Fetcher } from '../lib/i18n.js';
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
   * 0.12.0: runs a signing-and-sending step while holding the browser-wide "dogejs-wallet-send" lock
   * (Web Locks), so two wallet windows never send at the same moment. Resolves false, without running,
   * when another window holds it. Without Web Locks it just runs.
   */
  sendLock?: (run: () => Promise<unknown>) => Promise<boolean>;
  /** 0.12.0: whether the page that opened this pop-up is still open (undefined: not a pop-up). */
  openerOpen?: () => boolean | undefined;
  /** 0.12.0: brings the site's window to the front after a pop-up answered (best effort). */
  focusOpener?: () => void;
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
  /**
   * 0.11.0: fetch for the optional fiat value (the same keyless CoinGecko rate as the shop). Used only
   * after the person chose a currency in More, Display. Tests pass a fake or nothing.
   */
  fetchRate?: FetchFn;
  /** 0.13.0: the browser's preferred languages (navigator.languages), for the first choice of language. */
  languages?: readonly string[];
  /** 0.13.0: fetch for this build's locale files (same origin). Tests pass a fake; default: fetch. */
  fetchLocale?: Fetcher;
  /** 0.15.0: navigator.vibrate, where the device has it (Android; not iPhone). */
  vibrate?: (pattern: number | number[]) => boolean;
  /** 0.15.0: the installed app's icon badge (navigator.setAppBadge), where the browser has it. 0 clears it. */
  setBadge?: (n: number) => void;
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
const TAB_OF: Partial<Record<Screen, string>> = { language: 'settings', storage: 'settings', home: 'home', tx: 'home', verify: 'home', receive: 'receive', send: 'send', paymany: 'send', settings: 'settings', sign: 'settings', txfile: 'settings', xpub: 'settings', about: 'settings', lock: 'settings', endpoint: 'settings', mainnet: 'settings', wipe: 'settings', backup: 'settings', hardware: 'settings', ledgercheck: 'settings' };
const TAB_SCREENS: ReadonlySet<Screen> = new Set(Object.keys(TAB_OF) as Screen[]);

/**
 * 0.13.0: screens whose words matter most for safety (the recovery phrase, payments, the network switch,
 * deleting the wallet, a site's request): with a translation in use they carry a small "Show in English".
 */
export const SAFETY_SCREENS: ReadonlySet<Screen> = new Set(['seed', 'quiz', 'backup', 'restore', 'mainnet', 'wipe', 'send', 'paymany', 'payreq', 'signin', 'sign', 'txfile']);
/** 0.13.0: screens with the small language button (someone may not read English at all). */
const LANGUAGE_BUTTON_SCREENS: ReadonlySet<Screen> = new Set(['welcome', 'unlock']);

/** Screens reachable without an open wallet. */
const OPEN_SCREENS: ReadonlySet<Screen> = new Set(['language', 'storage', 'welcome', 'start', 'restore', 'passphrase', 'pin', 'unlock', 'about', 'wipe', 'watch', 'mainnet', 'verify', 'signin', 'payreq', 'hardware', 'ledgercheck']);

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
  /** 0.15.0: a home-screen shortcut of the installed app (Receive, Send, Scan) to open after unlock. */
  pendingGo: 'receive' | 'send' | 'scan' | undefined;
  /** 0.15.0: the tab that was open when the wallet locked by itself (idle or hidden); unlocking returns to it. */
  #resumeTab: Screen | undefined;
  /** 0.15.0: a short vibration on success (where the device has one); More, Display can turn it off. */
  haptics = true;
  /** The page title as index.html has it (a waiting payment puts a count in front of it). */
  #title = '';
  /**
   * 0.17.0: this page may connect the free public services by itself when the wallet has no server (on by
   * default; the wallet's own setting "Use your own server only" turns it off for good). 0.11.0 set it only
   * after "Real Dogecoin" on the first-run question.
   */
  autoFree = true;
  /** 0.11.0: amounts on Home shown as dots ("Hide balance", remembered on this device). */
  hideBalance = false;
  /** 0.11.0: the fiat currency chosen in More, Display; undefined = off (no rate is ever asked for). */
  fiat: FiatCurrency | undefined;
  /** 0.12.0: what the browser said about keeping this site's storage (undefined: not asked or unknown). */
  storagePersisted: boolean | undefined;
  /** 0.12.0: "Continue in the browser" was chosen on the install-first card (remembered on this device). */
  installFirstSkipped = false;
  /** 0.16.0: the "practice network" card on Home was dismissed, or practice was chosen on purpose. */
  practiceCardOff = false;
  #rates: RateFeed | undefined;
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
        const tab = TAB_OF[this.state.get().screen];
        this.#resumeTab = tab === 'home' || tab === 'receive' || tab === 'send' || tab === 'settings' ? tab : undefined;
        this.lastLockReason = reason === 'idle' ? t('app.lockedAfterMinuteS', { autoLockMinutes: this.wallet.settings.autoLockMinutes }) : t('app.lockedBecauseTheApp');
        this.wallet.lock();
      },
    });
    wallet.onLock(() => this.#onLocked());
    wallet.subscribe((snap) => {
      this.#renderHealth(snap);
      this.#renderBadge(snap);
    });
    this.#title = doc.title;
    for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) doc.addEventListener(ev, () => this.#autolock.activity(), { passive: true });
    doc.addEventListener('visibilitychange', () => this.#autolock.visibility(doc.visibilityState === 'hidden'));
    // 0.12.0: while typing on a touch screen the on-screen keyboard is up: the bottom tabs step aside so
    // they never cover the field or the button under it (CSS: body.typing).
    const typing = (e: Event) => {
      const tq = e.target as HTMLElement | null;
      const on = e.type === 'focusin' && !!tq && ((tq.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'file'].includes((tq as HTMLInputElement).type)) || tq.tagName === 'TEXTAREA');
      doc.body.classList.toggle('typing', on);
    };
    doc.addEventListener('focusin', typing);
    doc.addEventListener('focusout', typing);
    // 0.14.0: when the on-screen keyboard opens (the visible area shrinks), the field being typed in is brought
    // into view, so the person sees what they type and its error line (iPhone shrinks only the visual viewport).
    // Touch screens only, and only when the visible area got clearly shorter (a window resized on a computer, or a
    // full-page screenshot, never scrolls anything).
    const vv = doc.defaultView?.visualViewport;
    let vvHeight = vv?.height ?? 0;
    vv?.addEventListener('resize', () => {
      const shorter = vv.height < vvHeight - 120;
      vvHeight = vv.height;
      const touch = doc.defaultView?.matchMedia?.('(pointer: coarse)').matches === true;
      const a = doc.activeElement as HTMLElement | null;
      if (!shorter || !touch || !a || !doc.body.classList.contains('typing') || !this.#main.contains(a)) return;
      const r = a.getBoundingClientRect();
      if (r.top < 0 || r.bottom > vv.height) a.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    });
    doc.getElementById('lock-btn')?.addEventListener('click', () => {
      this.lastLockReason = undefined;
      this.#resumeTab = undefined;
      this.wallet.lock();
    });
    for (const tab of doc.querySelectorAll<HTMLButtonElement>('#tabbar [data-go]')) {
      tab.addEventListener('click', () => this.go(tab.dataset.go as Screen));
    }
    doc.getElementById('health')?.addEventListener('click', () => this.go('settings', { section: 'servers' }));
    env.install?.onAvailable(() => this.renderInstallHint());
  }

  async start(): Promise<void> {
    await this.initLanguage();
    this.#installDismissed = (await this.env.uiStore?.get(INSTALL_DISMISSED_KEY)) === '1';
    this.hideBalance = (await this.env.uiStore?.get(HIDE_BALANCE_KEY)) === '1';
    this.fiat = readFiat(await this.env.uiStore?.get(FIAT_KEY));
    this.installFirstSkipped = (await this.env.uiStore?.get(INSTALL_FIRST_SKIPPED_KEY)) === '1';
    this.textLarge = (await this.env.uiStore?.get(TEXT_LARGE_KEY)) === '1';
    this.contrastMore = (await this.env.uiStore?.get(CONTRAST_KEY)) === '1';
    this.haptics = (await this.env.uiStore?.get(HAPTICS_KEY)) !== '0';
    this.practiceCardOff = (await this.env.uiStore?.get(PRACTICE_CARD_KEY)) === '0';
    this.applyDisplay();
    // 0.12.0: with a wallet on this device, ask the browser again to keep its storage (Chrome and Safari
    // decide silently and may say yes later, e.g. once installed). Waits at most half a second.
    if (this.wallet.hasVault || this.wallet.hasWatchOnly) await this.checkStorage(500);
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
    // 0.15.0: a home-screen shortcut (Receive, Send, Scan) opens its screen.
    if (this.pendingGo && this.wallet.unlocked) {
      const go = this.pendingGo;
      this.pendingGo = undefined;
      this.#resumeTab = undefined;
      return go === 'scan' ? this.go('send', { scan: true }) : this.go(go);
    }
    // 0.7.0: no blocking server step after creation; the home screen offers the community servers.
    void opts;
    // 0.15.0: after the wallet locked by itself, unlocking returns to the tab that was open.
    const back = this.#resumeTab;
    this.#resumeTab = undefined;
    this.go(back && this.wallet.unlocked ? back : 'home');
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

  /** 0.12.0: the payment request being shown on Receive (memory only), for "Check if paid". */
  request: { address: string; since: number } | undefined;

  /** 0.12.0: see AppEnv.sendLock. Never throws; resolves whether `run` ran. */
  async sendExclusive(run: () => Promise<unknown>): Promise<boolean> {
    const lock = this.env.sendLock;
    const safe = () => run().catch(() => undefined);
    if (!lock) {
      await safe();
      return true;
    }
    try {
      return await lock(safe);
    } catch {
      return false;
    }
  }

  /** 0.12.0: confirm a payment under the send lock; when another window is sending, says so and calls onBusy. */
  confirmSend(confirm: () => Promise<unknown>, onBusy?: () => void): void {
    void this.sendExclusive(confirm).then((ran) => {
      if (ran) return;
      toast(t('app.anotherWalletWindowIs'), 'warn');
      onBusy?.();
    });
  }

  /** 0.12.0: another window of this wallet (not a site's pop-up) is open in this browser. */
  otherWindows = 0;

  renderTabWarning(): void {
    const el = this.doc.getElementById('tabwarn');
    if (!el) return;
    const show = this.otherWindows > 0 && !this.signin && !this.pay;
    el.hidden = !show;
    el.textContent = show ? t('app.theWalletIsAlso') : '';
  }

  /**
   * 0.13.0: the language at start: the one chosen in More, Language, else the first of the browser's languages
   * this build has a translation for, else English. Nothing is stored until someone chooses.
   */
  async initLanguage(): Promise<void> {
    const saved = await this.env.uiStore?.get(LANGUAGE_KEY);
    const have = availableLanguages().map((l) => l.code);
    const code = saved && have.includes(saved) ? saved : pickFromBrowser(this.env.languages);
    if (code !== 'en') await setLanguage(code, this.env.fetchLocale);
    this.applyLanguage();
  }

  /** 0.13.0: lang and dir on the page, the shell's own words. */
  applyLanguage(): void {
    const root = this.doc.documentElement;
    const code = chosenLocale();
    root.lang = code === 'en' ? 'en' : intlLocale(code).replace(/-u-nu-latn$/, '');
    root.dir = dirOf(code);
    root.classList.toggle('tall-script', languageInfo(code)?.tall === true);
    this.#renderShellTexts();
  }

  /**
   * 0.13.0: More, Language (and the small button on the first and lock screens). Loads the language, keeps the
   * choice, and re-draws in place: every text on screen is rewritten without rebuilding anything, so a payment
   * being typed, reviewed or sent is never interrupted or reset. Resolves false when it could not be loaded.
   */
  async chooseLanguage(code: string): Promise<boolean> {
    if (!(await setLanguage(code, this.env.fetchLocale))) return false;
    await this.env.uiStore?.set(LANGUAGE_KEY, code);
    this.applyLanguage();
    retranslate(this.doc.body);
    this.#renderChrome();
    return true;
  }

  /** 0.13.0: the words of index.html's shell (tabs, skip link, labels), in the current language. */
  #renderShellTexts(): void {
    const d = this.doc;
    const set = (sel: string, text: string) => {
      const el = d.querySelector(sel);
      if (el) el.textContent = text;
    };
    set('a.skip', t('shell.skip'));
    set('#tab-home > span', t('home.home'));
    set('#tab-receive > span', t('home.receive'));
    set('#tab-send > span', t('home.send'));
    set('#tab-more > span:not(.tab-dot)', t('app.more'));
    set('#lock-btn .sr-only', t('app.lock'));
    set('#watch-badge', t('shell.watchOnly'));
    d.getElementById('tabbar')?.setAttribute('aria-label', t('shell.nav'));
    d.getElementById('update')?.setAttribute('aria-label', t('shell.update'));
  }

  /** 0.13.0: the small language button for the first and lock screens. */
  languageButton(): HTMLElement | null {
    if (availableLanguages().length < 2) return null;
    const info = languageInfo(chosenLocale());
    const name = info?.name ?? 'English'; // i18n-ignore (a language's own name)
    return h(
      'div',
      { class: 'lang-bar' },
      h(
        'button',
        { type: 'button', class: 'lang-btn', id: 'lang-btn', 'aria-label': t('lang.button', { name }), onclick: () => this.go('language', { from: this.state.get().screen }) },
        icon('globe'),
        h('span', { lang: info?.code ?? 'en', dir: info?.rtl ? 'rtl' : 'ltr' }, name),
      ),
    );
  }

  /** 0.13.0: "Show in English" / "Show in <language>" on the safety screens (only while a translation is in use). */
  englishToggle(): HTMLElement | null {
    const info = languageInfo(chosenLocale());
    if (!info || info.code === 'en') return null;
    const btn = h('button', { type: 'button', class: 'linkish small lang-en', id: 'lang-en', 'aria-pressed': 'false' });
    const label = () => {
      const on = showingEnglish();
      btn.replaceChildren(icon('globe'), h('span', on ? { lang: info.code, dir: info.rtl ? 'rtl' : 'ltr' } : { lang: 'en', dir: 'ltr' }, on ? info.name : 'English')); // i18n-ignore (a language's own name)
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', on ? t('lang.showIn', { name: info.name }) : t('lang.showEnglish'));
    };
    btn.addEventListener('click', () => {
      setShowEnglish(!showingEnglish());
      const root = this.doc.documentElement;
      root.lang = showingEnglish() ? 'en' : intlLocale(info.code).replace(/-u-nu-latn$/, '');
      root.dir = showingEnglish() ? 'ltr' : dirOf(info.code);
      retranslate(this.doc.body);
      label();
    });
    label();
    return h('p', { class: 'lang-en-wrap' }, btn);
  }

  /** 0.15.0: a short vibration: 'tick' (pull armed, address copied) or 'ok' (unlocked, payment sent, refreshed). */
  haptic(kind: 'tick' | 'ok'): void {
    if (!this.haptics || !this.env.vibrate) return;
    try {
      this.env.vibrate(kind === 'tick' ? 8 : [14, 60, 20]);
    } catch {
      /* not allowed here (no tap yet, or a frame): nothing to do */
    }
  }

  async setHaptics(on: boolean): Promise<void> {
    this.haptics = on;
    if (on) await this.env.uiStore?.delete(HAPTICS_KEY);
    else await this.env.uiStore?.set(HAPTICS_KEY, '0');
  }

  /**
   * 0.15.0: payments on their way (sent and not yet in a block, or seen arriving and not yet in a block): the
   * count on the installed app's icon and in front of the page title, so a waiting payment shows from the
   * home screen or another tab. Nothing while locked or while the balance is hidden.
   */
  #renderBadge(snap: Snapshot): void {
    const open = this.wallet.unlocked && !this.hideBalance;
    const n = open ? waitingPayments(snap) : 0;
    if (n === this.#badge) return;
    this.#badge = n;
    this.doc.title = n > 0 ? `(${n}) ${this.#title}` : this.#title;
    try {
      this.env.setBadge?.(n);
    } catch {
      /* no badge here */
    }
  }

  #badge = 0;

  /** 0.12.0: Display options (More, Display): larger text, stronger contrast. */
  textLarge = false;
  contrastMore = false;

  applyDisplay(): void {
    const root = this.doc.documentElement;
    root.classList.toggle('text-large', this.textLarge);
    root.classList.toggle('contrast-more', this.contrastMore);
  }

  async setDisplayOptions(o: { textLarge: boolean; contrastMore: boolean }): Promise<void> {
    this.textLarge = o.textLarge;
    this.contrastMore = o.contrastMore;
    for (const [k, on] of [[TEXT_LARGE_KEY, o.textLarge], [CONTRAST_KEY, o.contrastMore]] as const) {
      if (on) await this.env.uiStore?.set(k, '1');
      else await this.env.uiStore?.delete(k);
    }
    this.applyDisplay();
  }

  /** 0.12.0: asks for persistent storage and records the answer. Resolves within `waitMs` either way. */
  async checkStorage(waitMs = 3000): Promise<boolean | undefined> {
    const ask = this.env.persisted().then((p) => (this.storagePersisted = p)).catch(() => undefined);
    await Promise.race([ask, new Promise((r) => setTimeout(r, waitMs))]);
    return this.storagePersisted;
  }

  /** 0.12.0: the facts the storage advice rests on (lib/durability.ts). */
  device(): DeviceFacts {
    const i = this.env.install;
    return { apple: i ? isAppleMobile(i.userAgent, i.platform, i.maxTouchPoints) : false, standalone: i?.standalone ?? false, persisted: this.storagePersisted };
  }

  /** 0.16.0: no "practice network" card on Home any more (dismissed, or practice chosen on purpose). */
  async practiceCardDone(): Promise<void> {
    this.practiceCardOff = true;
    await this.env.uiStore?.set(PRACTICE_CARD_KEY, '0');
  }

  async skipInstallFirst(): Promise<void> {
    this.installFirstSkipped = true;
    await this.env.uiStore?.set(INSTALL_FIRST_SKIPPED_KEY, '1');
  }

  /** 0.11.0: "Hide balance" on Home, remembered on this device. */
  async setHideBalance(on: boolean): Promise<void> {
    this.hideBalance = on;
    this.#renderBadge(this.wallet.snapshot);
    if (on) await this.env.uiStore?.set(HIDE_BALANCE_KEY, '1');
    else await this.env.uiStore?.delete(HIDE_BALANCE_KEY);
  }

  /** 0.11.0: the fiat currency for the value line, or undefined to turn it off. */
  async setFiat(cur: FiatCurrency | undefined): Promise<void> {
    this.fiat = cur;
    if (cur) await this.env.uiStore?.set(FIAT_KEY, cur);
    else await this.env.uiStore?.delete(FIAT_KEY);
  }

  /** 0.11.0: the current quote for the chosen currency (undefined while off or not loaded). */
  fiatQuote(): RateQuote | undefined {
    return this.fiat ? this.#rates?.get(this.fiat) : undefined;
  }

  /**
   * 0.11.0: asks the rate source at most once a minute, only while a currency is chosen. Resolves to
   * whether a quote is held. Never throws.
   */
  async refreshRate(): Promise<boolean> {
    if (!this.fiat || !this.env.fetchRate) return false;
    this.#rates ??= new RateFeed(this.env.fetchRate);
    try {
      await this.#rates.refresh();
    } catch {
      /* the value line just stays away */
    }
    return this.fiatQuote() !== undefined;
  }

  reconfigureAutoLock(): void {
    const s = this.wallet.settings;
    this.#autolock.configure(s.autoLockMinutes * 60_000, s.lockOnHide);
  }

  #onLocked(): void {
    this.#autolock.stop();
    this.#renderBadge(this.wallet.snapshot);
    this.request = undefined;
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
      badge.textContent = s.network === 'mainnet' ? t('app.mainnet') : t('app.testnet');
      badge.className = `net ${s.network}`;
      badge.setAttribute('aria-label', s.network === 'mainnet' ? t('app.networkDogecoinMainnet') : t('app.networkDogecoinTestnet'));
      // 0.16.0: the real network is the normal case: the badge shows only on the practice (test) network,
      // where it says "Testnet" on every screen, the first ones included.
      badge.hidden = s.network === 'mainnet';
    }
    const watch = this.doc.getElementById('watch-badge');
    if (watch) watch.hidden = !this.wallet.watchOnly;
    const lock = this.doc.getElementById('lock-btn');
    if (lock) {
      lock.hidden = !this.wallet.canSign || !this.wallet.unlocked;
      lock.title = t('app.lock');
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
      if (label) label.textContent = t('app.more');
      let mark = more.querySelector('.tab-dot');
      if (dot && !mark) {
        mark = this.doc.createElement('span');
        mark.className = 'tab-dot';
        mark.setAttribute('aria-hidden', 'true');
        more.append(mark);
      } else if (!dot && mark) mark.remove();
      if (dot) more.setAttribute('aria-label', t('app.moreBackUpYour'));
      else more.removeAttribute('aria-label');
    }
  }

  /**
   * 0.17.0: makes the free public services the wallet's server for this network when it has none and they may
   * be used (mainnet, or the practice network's fallback). The connection policy is narrowed as at start-up.
   */
  async connectFreeServices(): Promise<boolean> {
    if (!this.autoFree || !this.wallet.freeServicesAvailable) return false;
    if (!(await this.wallet.useFreeServices())) return false;
    const s = this.wallet.settings;
    const own = endpointOrigins(s);
    if (!this.env.canConnect(own)) {
      // The page's policy only allows what it started with: the next load uses the saved setting.
      this.env.reload();
      return true;
    }
    const all = [...own, ...communityOrigins(s.network, this.env.communityServers), ...(this.fiat ? [RATE_ORIGIN] : [])];
    this.env.narrowConnect(all.filter((o, i) => all.indexOf(o) === i));
    return true;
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
      if (text) text.textContent = t('app.noServer');
      el.title = t('app.noServerConnected');
      el.setAttribute('aria-label', t('app.noServerConnectedOpen'));
      return;
    }
    let kind = 'unknown';
    let label = t('app.serversNotCheckedYet');
    let short = t('app.checking');
    const eps = snap.endpoints;
    const failing = eps.filter((e) => e.state === 'error').length;
    if (snap.problem?.kind === 'disagree') {
      kind = 'bad';
      label = t('app.serversDisagree');
      short = t('app.disagree');
    } else if (snap.problem?.kind === 'wrong-network' || eps.some((e) => e.state === 'wrong-network')) {
      kind = 'bad';
      label = t('app.aServerIsOn');
      short = t('app.wrongNetwork');
    } else if (failing > 0 && failing === eps.length) {
      kind = 'warn';
      label = n === 1 ? t('app.serverUnreachable') : t('app.serversUnreachable');
      short = t('app.offline');
    } else if (failing > 0) {
      kind = 'warn';
      label = t('app.ofServersFailing', { failing, count: eps.length });
      short = t('app.failing', { failing });
    } else if (eps.length > 0 && eps.every((e) => e.state === 'ok')) {
      kind = 'ok';
      label = n === 1 ? t('app.serverOk') : t('app.serversOk');
      short = label;
    }
    // 0.17.0: the free public services: which ones answer and whether sending works, from the pool itself.
    const pool = this.wallet.freeService ? this.wallet.publicStatus() : undefined;
    if (pool && kind !== 'bad') {
      label = poolSummary(pool);
      const answering = pool.services.some((x) => x.state === 'ok' && (x.roles.includes('reads') || x.roles.includes('send')));
      if (!answering && pool.services.every((x) => x.state === 'paused' || x.state === 'down')) {
        kind = 'warn';
        short = t('app.offline');
      } else if (pool.network === 'mainnet' && !pool.sending.available && answering) {
        kind = 'warn';
        short = t('free.badgeSendingPaused');
      }
    }
    el.className = `health ${kind}`;
    if (text) text.textContent = short;
    el.title = label;
    el.setAttribute('aria-label', t('app.openServerSettings', { label }));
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
    const dismiss = button(t('app.notNow'), () => void this.dismissInstallHint(), 'btn small ghost');
    if (kind === 'prompt') {
      box.append(
        h(
          'section',
          { class: 'install card', 'aria-label': t('app.installTheApp') },
          h('p', { class: 'install-t' }, t('app.installTheApp')),
          h('p', { class: 'muted small' }, t('app.itOpensFromYour')),
          h('div', { class: 'actions' }, button(t('app.install'), async () => {
            await this.env.install!.prompt();
            await this.dismissInstallHint();
          }, 'btn primary small'), dismiss),
        ),
      );
    } else {
      box.append(
        h(
          'section',
          { class: 'install card', 'aria-label': t('app.addToHomeScreen') },
          h('p', { class: 'install-t' }, t('app.addItToYour')),
          h('p', { class: 'muted small' }, t('app.inSafariTapThe')),
          h('div', { class: 'actions' }, button(t('app.gotIt'), () => void this.dismissInstallHint(), 'btn small')),
        ),
      );
    }
  }

  go(screen: Screen, params: Record<string, unknown> = {}): void {
    // 0.13.0: "Show in English" lasts only while its screen is open.
    if (showingEnglish()) {
      setShowEnglish(false);
      this.applyLanguage();
      retranslate(this.doc.body);
    }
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
      announce: (tq) => this.announce(tq),
      onLeave: (fn) => this.#leave.push(fn),
    };
    VIEWS[screen](ctx);
    // 0.13.0: the language button (first and lock screens) and "Show in English" (safety screens).
    if (LANGUAGE_BUTTON_SCREENS.has(screen)) {
      const b = this.languageButton();
      if (b) this.#main.prepend(b);
    }
    if (SAFETY_SCREENS.has(screen)) {
      const tg = this.englishToggle();
      const head = this.#main.querySelector('.screen-head');
      if (tg) {
        if (head) head.after(tg);
        else this.#main.prepend(tg);
      }
    }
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

/** 0.15.0: payments not in a block yet: unconfirmed history entries, plus sent payments the server does not list yet. */
export function waitingPayments(s: Pick<Snapshot, 'history' | 'outbox'>): number {
  const pending = s.history.filter((e) => !e.confirmed && e.flag !== 'dropped').length;
  const notListed = s.outbox.filter((o) => (o.state === 'sent' || o.state === 'signed' || o.state === 'unknown') && !s.history.some((e) => e.txid === o.txid)).length;
  return pending + notListed;
}
