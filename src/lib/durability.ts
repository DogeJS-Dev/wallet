/**
 * 0.12.0: where the wallet's data lives on this device, and how safe it is from being cleared. Pure
 * rules, no browser calls (the UI passes what the browser reports).
 *
 * Facts the wording rests on (sources in the README, "Where is my wallet kept?"):
 * - The wallet is kept in this browser's storage for this site (IndexedDB, else localStorage), encrypted.
 * - By default that storage is "best effort": a browser may clear it when the device runs low on space,
 *   and the person can clear it in the browser's settings. `navigator.storage.persist()` asks the browser
 *   to keep it unless the person deletes it. Chrome and Safari decide by themselves (no prompt); Firefox asks.
 * - Safari (and other iOS browsers) delete script-written storage of a site after seven days of browser
 *   use without a visit when tracking prevention is on. A Home Screen web app has its own day counter.
 * - On iPhone and iPad, a web app added to the Home Screen does not share storage with the browser: a
 *   wallet made in a Safari tab is not in the installed app (and the other way round).
 */

/** iPhone, iPod or iPad (iPadOS reports a Mac user agent with touch points), any browser. */
export function isAppleMobile(ua: string, platform: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
}

export interface DeviceFacts {
  /** isAppleMobile(). */
  apple: boolean;
  /** Running as an installed app (display-mode: standalone, or navigator.standalone). */
  standalone: boolean;
  /** The browser said the storage is persistent; undefined while unknown or unsupported. */
  persisted: boolean | undefined;
}

/** "Install the wallet first" leads the first run in an iOS/iPadOS browser tab (not in a site's pop-up). */
export function installFirst(d: DeviceFacts, opts: { hasWallet: boolean; popup: boolean; skipped: boolean }): boolean {
  return d.apple && !d.standalone && !opts.hasWallet && !opts.popup && !opts.skipped;
}

/** In the installed app on iPhone/iPad with no wallet yet: say that a wallet made in the browser stays there. */
export function restoreHint(d: DeviceFacts, hasWallet: boolean): boolean {
  return d.apple && d.standalone && !hasWallet;
}

export type Protection = 'protected' | 'not-protected' | 'unknown';

export function protection(d: DeviceFacts): Protection {
  return d.persisted === true ? 'protected' : d.persisted === false ? 'not-protected' : 'unknown';
}

/**
 * The backup reminder is urgent (cannot be missed) on mainnet while the backup is not done and the
 * storage is not known to be protected, or the wallet runs in an iOS browser tab (seven-day rule).
 */
export function backupUrgent(d: DeviceFacts, opts: { mainnet: boolean; backupPending: boolean }): boolean {
  if (!opts.mainnet || !opts.backupPending) return false;
  return protection(d) !== 'protected' || (d.apple && !d.standalone);
}

/** One plain line for More, This device. */
export function protectionText(d: DeviceFacts): string {
  const p = protection(d);
  if (p === 'protected') return 'Protected: the browser keeps this data until you remove it yourself.';
  if (d.apple && !d.standalone) return 'Not protected: Safari can delete it after seven days without a visit, or when space runs low. Install the app and keep your recovery phrase safe.';
  if (p === 'not-protected') return 'Not protected: the browser may clear it when the device runs low on space. Your recovery phrase restores the wallet.';
  return 'This browser does not say whether it keeps this data. Your recovery phrase restores the wallet.';
}

/** Where the data is, in words. */
export function placeText(d: DeviceFacts, storageKind: string): string {
  const where = d.standalone ? 'the installed app\'s own storage on this device' : 'this browser\'s storage for this site';
  return `Encrypted, in ${where} (${storageKind}).`;
}

/** ui: key for "Continue in the browser" on the install-first card (no personal data). */
export const INSTALL_FIRST_SKIPPED_KEY = 'ui:install-first-skipped';
