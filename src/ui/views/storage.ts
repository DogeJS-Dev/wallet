/**
 * 0.12.0: "Where is my wallet kept?" (a calm explainer, reachable from Welcome, More and This device),
 * the "Install the wallet first" card for iPhone and iPad browser tabs, and the hint in the installed
 * app that a wallet made in the browser stays there. Nothing here exports or copies keys.
 */

import { installFirst, isAppleMobile, placeText, protection, protectionText, restoreHint } from '../../lib/durability.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, h, icon, rows } from '../dom.js';

/** Share icon steps for Safari, in words (iOS has no install prompt a page can open). */
const IOS_STEPS = ['Tap the Share button in the browser bar.', 'Choose "Add to Home Screen", then "Add".', 'Open DogeJS Wallet from your Home Screen and create your wallet there.'];

/**
 * The first thing on Welcome in an iPhone/iPad browser tab with no wallet. Skippable ("Continue in the
 * browser"), remembered on this device. Returns null when it does not apply.
 */
export function installFirstCard(ctx: ViewCtx, onSkip: () => void): HTMLElement | null {
  const d = ctx.app.device();
  const w = ctx.wallet;
  if (!installFirst(d, { hasWallet: w.hasVault || w.hasWatchOnly, popup: !!(ctx.app.signin || ctx.app.pay), skipped: ctx.app.installFirstSkipped })) return null;
  return h(
    'section',
    { class: 'card install-first', id: 'install-first', 'aria-labelledby': 'if-h' },
    h('span', { class: 'if-ic', 'aria-hidden': 'true' }, icon('phone')),
    h('h2', { id: 'if-h' }, 'Install the wallet first'),
    h('p', {}, 'On iPhone and iPad, the Home Screen app keeps its own storage. A wallet made in this browser tab does not appear in it.'),
    h('ol', { class: 'if-steps' }, ...IOS_STEPS.map((t) => h('li', {}, t))),
    h(
      'div',
      { class: 'actions stack' },
      button('Continue in the browser', () => {
        void ctx.app.skipInstallFirst().then(onSkip);
      }, 'btn'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish small', onclick: () => ctx.go('storage') }, 'Where is my wallet kept?')),
  );
}

/** In the installed app with no wallet (iPhone/iPad): a wallet made in the browser stays there. */
export function restoreHintLine(ctx: ViewCtx): HTMLElement | null {
  const w = ctx.wallet;
  if (!restoreHint(ctx.app.device(), w.hasVault || w.hasWatchOnly)) return null;
  return h('p', { class: 'help-line center restore-hint', id: 'restore-hint' }, 'Made a wallet in Safari before? It stays in Safari. Restore it here with your recovery phrase.');
}

/** The plain storage facts for More, This device. */
export function deviceFactsRows(ctx: ViewCtx): HTMLElement {
  const d = ctx.app.device();
  return rows([
    ['Kept', placeText(d, ctx.env.storageKind), 'wide'],
    ['Protection', h('span', { id: 'storage-protection', class: `prot ${protection(d)}` }, protectionText(d)), 'wide'],
    ['Installed app', d.standalone ? 'Yes' : 'No, a browser tab'],
  ]);
}

export function storageView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const d = ctx.app.device();
  const back = { label: 'Back', onClick: () => ctx.go(w.unlocked ? 'settings' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome', w.unlocked ? { section: 'device' } : {}) };
  const qa = (q: string, ...a: (string | HTMLElement)[]) => h('section', { class: 'card qa' }, h('h2', {}, q), ...a.map((t) => (typeof t === 'string' ? h('p', {}, t) : t)));
  const apple = d.apple || (ctx.env.install ? isAppleMobile(ctx.env.install.userAgent, ctx.env.install.platform, ctx.env.install.maxTouchPoints) : false);
  append(
    ctx.main,
    screenHeader('Where is my wallet kept?', undefined, back),
    h('p', { class: 'lead' }, 'On this device only, encrypted with your PIN or password. There is no account and no copy on a server.'),
    w.hasVault || w.hasWatchOnly ? h('div', { class: 'card flush' }, deviceFactsRows(ctx)) : null,
    qa(
      'What protects it?',
      'Your PIN or password encrypts the wallet before it is saved. Without it, the saved data cannot spend your coins.',
      'Your recovery phrase is the real backup. With the words on paper you can rebuild the wallet on any device, even if this one is lost, reset or cleared.',
    ),
    qa(
      'Can the browser delete it?',
      'Yes, in some cases. Browsers keep site data "best effort": they may clear it when the device runs low on space, and anyone can clear it in the browser\'s settings ("Clear history and website data" or "Clear site data" removes the wallet from this device).',
      'The wallet asks the browser to keep its data. When the browser agrees, More, This device says "Protected".',
      apple ? 'Safari deletes data written by a site after seven days of using Safari without opening that site. An app on the Home Screen counts its own days, so open it from there.' : '',
    ),
    apple
      ? qa(
          'Why install it on iPhone and iPad?',
          'A Home Screen app keeps its own storage, separate from Safari. A wallet made in a Safari tab stays in Safari and does not appear in the app.',
          'Install first, then create the wallet in the app. If you already made one in Safari, restore it in the app with your recovery phrase.',
        )
      : qa('Why install it?', 'It opens like an app, works offline for unlocking and receiving, and browsers are more willing to keep an installed app\'s data.'),
    qa(
      'What if I lose my phone?',
      'Your coins are on the Dogecoin network, not in the phone. Get a new device, open the wallet, choose "Restore from recovery phrase" and type your words. Someone who finds the phone still needs your PIN or password.',
    ),
    w.unlocked && w.canSign && w.backupPending ? h('div', { class: 'actions stack' }, button('Back up your recovery phrase now', () => ctx.go('backup'), 'btn primary big')) : null,
  );
  // An empty paragraph (non-Apple devices) is removed rather than shown as a gap.
  for (const p of ctx.main.querySelectorAll('section.qa p')) if (!p.textContent) p.remove();
}
