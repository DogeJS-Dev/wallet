/**
 * Wallet settings and their validation. No secrets live here.
 *
 * Safety defaults:
 * - 0.16.0: a device that holds no wallet starts on mainnet (newDeviceSettings): there is no account,
 *   coin or history a network choice could hide or mix up. The test network is an opt-in (first-run
 *   "Advanced", More > Network).
 * - Settings that cannot be read while a wallet exists fall back to "testnet" (defaultSettings), as
 *   every version before 0.16.0 did, so a wallet never moves to mainnet by itself.
 * - Once a wallet exists, mainnet needs `mainnetEnabled`, which is only set after the user types
 *   MAINNET_CONFIRM_PHRASE on the mainnet screen.
 * - no endpoint. The user must enter at least one Esplora-style indexer URL they trust.
 * - https only, except plain http to localhost / 127.0.0.1 (your own indexer on this machine).
 */

export type WalletNetwork = 'testnet' | 'mainnet';

export const MAINNET_CONFIRM_PHRASE = 'MAINNET'; // i18n-ignore
export const MAX_ENDPOINTS = 5;
export const AUTO_LOCK_CHOICES = [1, 2, 5, 10, 15, 30, 60] as const;
export const DEFAULT_AUTO_LOCK_MINUTES = 5;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export interface Settings {
  version: 1;
  network: WalletNetwork;
  mainnetEnabled: boolean;
  endpoints: Record<WalletNetwork, string[]>;
  /** How many endpoints must agree on balances/UTXOs (1 = no cross-check). */
  quorum: Record<WalletNetwork, number>;
  autoLockMinutes: number;
  lockOnHide: boolean;
  /**
   * 0.3.0: check reported confirmations on this device (merkle proof, headers, proof of work).
   * On by default. Settings saved by 0.1/0.2 do not have it and read as on.
   */
  verifyConfirmations: boolean;
  /**
   * 0.8.0: "Hardware wallet (beta)": shows Connect Ledger and the device check. Off by default.
   * Settings saved by earlier versions do not have it and read as off.
   */
  hardwareWallet: boolean;
  /**
   * 0.17.0: the wallet may use the free public services by itself when no server is set (mainnet; on the
   * practice network as a fallback when no community server answers). On by default; settings saved by
   * earlier versions do not have it and read as on. "Use your own server only" turns it off.
   */
  freeServices: boolean;
}

export function defaultSettings(): Settings {
  return {
    version: 1,
    network: 'testnet',
    mainnetEnabled: false,
    endpoints: { testnet: [], mainnet: [] },
    quorum: { testnet: 1, mainnet: 1 },
    autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
    lockOnHide: true,
    verifyConfirmations: true,
    hardwareWallet: false,
    freeServices: true,
  };
}

/**
 * 0.16.0: the settings of a device with no wallet (and after "Remove this wallet"): the real Dogecoin
 * network. Same rule as chooseStartNetwork(…, 'mainnet', false): allowed only while no wallet exists.
 */
export function newDeviceSettings(): Settings {
  return { ...defaultSettings(), network: 'mainnet', mainnetEnabled: true };
}

import { isPublicUrl, publicOrigins } from './public-service.js';
import { t } from './i18n.js';

export type UrlCheck = { ok: true; url: string; origin: string } | { ok: false; reason: string };

/** Validates and normalizes one endpoint base URL. */
export function validateEndpointUrl(input: string): UrlCheck {
  if (typeof input !== 'string') return { ok: false, reason: t('settings.enterAUrl') };
  const text = input.trim();
  if (text.length === 0) return { ok: false, reason: t('settings.enterAUrl') };
  if (text.length > 2048) return { ok: false, reason: t('settings.thatUrlIsToo') };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: t('settings.thatIsNotA') };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: t('settings.onlyHttpsUrlsAre') };
  if (u.protocol === 'http:' && !LOCAL_HOSTS.has(u.hostname)) {
    return { ok: false, reason: t('settings.plainHttpIsOnly') };
  }
  if (u.username || u.password) return { ok: false, reason: t('settings.doNotPutA') };
  if (u.search || u.hash || text.includes('?') || text.includes('#')) return { ok: false, reason: t('settings.theUrlMustNot') };
  if (!u.hostname) return { ok: false, reason: t('settings.theUrlHasNo') };
  const url = u.href.replace(/\/+$/, '');
  return { ok: true, url, origin: u.origin };
}

export type SettingsCheck = { ok: true; settings: Settings } | { ok: false; reason: string };

/** Validates a full settings object (for example one read back from storage). */
export function validateSettings(input: unknown): SettingsCheck {
  if (!input || typeof input !== 'object') return { ok: false, reason: t('settings.settingsAreMissing') };
  const s = input as Partial<Settings>;
  if (s.version !== 1) return { ok: false, reason: t('settings.unknownSettingsVersion') };
  if (s.network !== 'testnet' && s.network !== 'mainnet') return { ok: false, reason: t('settings.unknownNetwork') };
  if (typeof s.mainnetEnabled !== 'boolean') return { ok: false, reason: t('settings.invalidMainnetFlag') };
  if (s.network === 'mainnet' && !s.mainnetEnabled) return { ok: false, reason: t('settings.mainnetIsSelectedBut') };
  const endpoints = { testnet: [] as string[], mainnet: [] as string[] };
  const quorum = { testnet: 1, mainnet: 1 };
  for (const net of ['testnet', 'mainnet'] as const) {
    const list = s.endpoints?.[net];
    if (!Array.isArray(list) || list.length > MAX_ENDPOINTS) return { ok: false, reason: t('settings.invalidEndpointList', { net }) };
    for (const e of list) {
      const c = validateEndpointUrl(e);
      if (!c.ok) return { ok: false, reason: t('settings.invalidEndpoint', { net, reason: c.reason }) };
      if (!endpoints[net].includes(c.url)) endpoints[net].push(c.url);
    }
    const q = s.quorum?.[net];
    if (!Number.isInteger(q) || (q as number) < 1 || (q as number) > Math.max(1, endpoints[net].length)) {
      return { ok: false, reason: t('settings.invalidAgreementCount', { net }) };
    }
    quorum[net] = q as number;
  }
  if (!AUTO_LOCK_CHOICES.includes(s.autoLockMinutes as (typeof AUTO_LOCK_CHOICES)[number])) return { ok: false, reason: t('settings.invalidAutoLockTime') };
  if (typeof s.lockOnHide !== 'boolean') return { ok: false, reason: t('settings.invalidLockOnHide') };
  if (s.verifyConfirmations !== undefined && typeof s.verifyConfirmations !== 'boolean') return { ok: false, reason: t('settings.invalidVerificationFlag') };
  if (s.hardwareWallet !== undefined && typeof s.hardwareWallet !== 'boolean') return { ok: false, reason: t('settings.invalidHardwareWalletFlag') };
  // 0.17.0: an unreadable value reads as off (the stricter choice); a missing one as on (the default).
  const freeServices = s.freeServices === undefined ? true : s.freeServices === true;
  return {
    ok: true,
    settings: {
      version: 1,
      network: s.network,
      mainnetEnabled: s.mainnetEnabled,
      endpoints,
      quorum,
      autoLockMinutes: s.autoLockMinutes!,
      lockOnHide: s.lockOnHide,
      verifyConfirmations: s.verifyConfirmations ?? true,
      hardwareWallet: s.hardwareWallet ?? false,
      freeServices,
    },
  };
}

/** Parses an endpoint list typed by the user (one URL per line). Returns normalized, de-duplicated URLs or the first problem. */
export function parseEndpointList(text: string): { ok: true; urls: string[] } | { ok: false; reason: string } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  if (lines.length === 0) return { ok: false, reason: t('settings.enterAtLeastOne') };
  if (lines.length > MAX_ENDPOINTS) return { ok: false, reason: t('settings.useAtMostEndpoints', { MAX_ENDPOINTS }) };
  const urls: string[] = [];
  for (const [i, line] of lines.entries()) {
    const c = validateEndpointUrl(line);
    if (!c.ok) return { ok: false, reason: t('settings.line', { v: i + 1, reason: c.reason }) };
    if (!urls.includes(c.url)) urls.push(c.url);
  }
  return { ok: true, urls };
}

/** Sets endpoints for a network, keeping the agreement count valid (2 by default when there are 2 or more). */
export function withEndpoints(s: Settings, network: WalletNetwork, urls: string[], quorum?: number): Settings {
  const q = quorum ?? (urls.length >= 2 ? 2 : 1);
  if (!Number.isInteger(q) || q < 1 || q > Math.max(1, urls.length)) throw new RangeError('quorum must be between 1 and the number of endpoints');
  return { ...s, endpoints: { ...s.endpoints, [network]: [...urls] }, quorum: { ...s.quorum, [network]: q } };
}

/** True if the typed text is the mainnet confirmation word (exact word; surrounding spaces and letter case are ignored). */
export function checkMainnetPhrase(typed: string): boolean {
  if (typeof typed !== 'string') return false;
  const norm = (tq: string) => tq.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return norm(typed) === norm(MAINNET_CONFIRM_PHRASE);
}

/** Enables mainnet (and switches to it) only with the exact phrase. */
export function enableMainnet(s: Settings, typed: string): { ok: true; settings: Settings } | { ok: false; reason: string } {
  if (!checkMainnetPhrase(typed)) return { ok: false, reason: t('settings.typeExactly', { MAINNET_CONFIRM_PHRASE }) };
  return { ok: true, settings: { ...s, mainnetEnabled: true, network: 'mainnet' } };
}

/**
 * 0.11.0: the first-run question "Use real Dogecoin or practise first?". Allowed only while this
 * device holds no wallet of any kind (no vault, no watch-only file, no Ledger account): there is then
 * no account, no coin and no history that a network switch could hide or mix up, and the person
 * makes an explicit choice on a screen that says "coins have real value". Once a wallet exists,
 * switching to mainnet needs the typed MAINNET confirmation as before (enableMainnet).
 */
export function chooseStartNetwork(s: Settings, network: WalletNetwork, hasWallet: boolean): { ok: true; settings: Settings } | { ok: false; reason: string } {
  if (hasWallet) return { ok: false, reason: t('settings.aWalletAlreadyExists') };
  if (network === 'mainnet') return { ok: true, settings: { ...s, mainnetEnabled: true, network: 'mainnet' } };
  if (network === 'testnet') return { ok: true, settings: useTestnet(s) };
  return { ok: false, reason: t('settings.unknownNetwork') };
}

/** Switching back to testnet is always allowed; it also turns the mainnet unlock off again. */
export function useTestnet(s: Settings): Settings {
  return { ...s, network: 'testnet', mainnetEnabled: false };
}

/** Origins the page must be allowed to connect to for the current network (for the runtime CSP). */
export function endpointOrigins(s: Settings): string[] {
  const out: string[] = [];
  for (const e of s.endpoints[s.network]) {
    const c = validateEndpointUrl(e);
    if (c.ok && !out.includes(c.origin)) out.push(c.origin);
    // 0.10.0: the free public service also reads from Blockchair (tip cross-check, previous transactions);
    // 0.17.0: and from SoChain and Dogechain.com.
    if (c.ok && isPublicUrl(c.url)) for (const o of publicOrigins(s.network)) if (!out.includes(o)) out.push(o);
  }
  return out;
}
