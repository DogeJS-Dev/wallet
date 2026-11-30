/**
 * Install hint ("add this app to your home screen"). Rules:
 * - shown only when the browser itself offers installation (a `beforeinstallprompt` event arrived),
 *   or on iOS Safari, which has no prompt, as a short "Add to Home Screen" explanation;
 * - never when the app already runs installed (standalone);
 * - never again once dismissed or used (remembered on this device): no nagging;
 * - never on the recovery-phrase screens or before the wallet exists (it would distract).
 */

export interface InstallEnv {
  /** A deferred beforeinstallprompt event is available. */
  hasPrompt: boolean;
  /** navigator.userAgent */
  userAgent: string;
  /** navigator.maxTouchPoints (iPadOS reports a Mac user agent). */
  maxTouchPoints: number;
  /** navigator.platform */
  platform: string;
  /** display-mode: standalone, or navigator.standalone on iOS. */
  standalone: boolean;
  /** The user dismissed or used the hint before. */
  dismissed: boolean;
}

export type InstallHint = 'none' | 'prompt' | 'ios';

export function isIosSafari(ua: string, platform: string, maxTouchPoints: number): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && maxTouchPoints > 1);
  if (!ios) return false;
  // Other iOS browsers (Chrome, Firefox, Edge, Opera, in-app web views) cannot add to the home screen the same way.
  return /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|FBAN|FBAV|Instagram/.test(ua);
}

export function installHint(env: InstallEnv): InstallHint {
  if (env.standalone || env.dismissed) return 'none';
  if (env.hasPrompt) return 'prompt';
  if (isIosSafari(env.userAgent, env.platform, env.maxTouchPoints)) return 'ios';
  return 'none';
}

export const INSTALL_DISMISSED_KEY = 'ui:install-hint-dismissed';

/** 0.12.0: screens during which the update prompt waits (payments, a site's request, the backup, PIN changes). */
export function updateWaits(screen: string): boolean {
  return ['send', 'paymany', 'payreq', 'signin', 'seed', 'quiz', 'backup', 'restore', 'pin', 'passphrase', 'lock'].includes(screen);
}
