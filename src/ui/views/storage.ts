/**
 * 0.12.0: "Where is my wallet kept?" (a calm explainer, reachable from Welcome, More and This device),
 * the "Install the wallet first" card for iPhone and iPad browser tabs, and the hint in the installed
 * app that a wallet made in the browser stays there. Nothing here exports or copies keys.
 */

import { installFirst, isAppleMobile, placeText, protection, protectionText, restoreHint } from '../../lib/durability.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, h, icon, rows } from '../dom.js';
import { lazy, t } from '../../lib/i18n.js';

/** Share icon steps for Safari, in words (iOS has no install prompt a page can open). */
const IOS_STEPS = lazy(() => ([t('storage.tapTheShareButton'), t('storage.chooseAddToHome'), t('storage.openDogejsWalletFrom')]));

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
    h('h2', { id: 'if-h' }, t('storage.installTheWalletFirst')),
    h('p', {}, t('storage.onIphoneAndIpad')),
    h('ol', { class: 'if-steps' }, ...IOS_STEPS.map((tq) => h('li', {}, tq))),
    h(
      'div',
      { class: 'actions stack' },
      button(t('storage.continueInTheBrowser'), () => {
        void ctx.app.skipInstallFirst().then(onSkip);
      }, 'btn'),
    ),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish small', onclick: () => ctx.go('storage') }, t('start.whereIsMyWallet'))),
  );
}

/** In the installed app with no wallet (iPhone/iPad): a wallet made in the browser stays there. */
export function restoreHintLine(ctx: ViewCtx): HTMLElement | null {
  const w = ctx.wallet;
  if (!restoreHint(ctx.app.device(), w.hasVault || w.hasWatchOnly)) return null;
  return h('p', { class: 'help-line center restore-hint', id: 'restore-hint' }, t('storage.madeAWalletIn'));
}

/** The plain storage facts for More, This device. */
export function deviceFactsRows(ctx: ViewCtx): HTMLElement {
  const d = ctx.app.device();
  return rows([
    [t('storage.kept'), placeText(d, ctx.env.storageKind), 'wide'],
    [t('storage.protection'), h('span', { id: 'storage-protection', class: `prot ${protection(d)}` }, protectionText(d)), 'wide'],
    [t('storage.installedApp'), d.standalone ? t('storage.yes') : t('storage.noABrowserTab')],
  ]);
}

export function storageView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const d = ctx.app.device();
  const back = { label: t('ledger.back'), onClick: () => ctx.go(w.unlocked ? 'settings' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome', w.unlocked ? { section: 'device' } : {}) };
  const qa = (q: string, ...a: (string | HTMLElement)[]) => h('section', { class: 'card qa' }, h('h2', {}, q), ...a.map((tq) => (typeof tq === 'string' ? h('p', {}, tq) : tq)));
  const apple = d.apple || (ctx.env.install ? isAppleMobile(ctx.env.install.userAgent, ctx.env.install.platform, ctx.env.install.maxTouchPoints) : false);
  append(
    ctx.main,
    screenHeader(t('start.whereIsMyWallet'), undefined, back),
    h('p', { class: 'lead' }, t('storage.onThisDeviceOnly')),
    w.hasVault || w.hasWatchOnly ? h('div', { class: 'card flush' }, deviceFactsRows(ctx)) : null,
    qa(
      t('storage.whatProtectsIt'),
      t('storage.yourPinOrPassword'),
      t('storage.yourRecoveryPhraseIs'),
    ),
    qa(
      t('storage.canTheBrowserDelete'),
      t('storage.yesInSomeCases'),
      t('storage.theWalletAsksThe'),
      apple ? t('storage.safariDeletesDataWritten') : '',
    ),
    apple
      ? qa(
          t('storage.whyInstallItOn'),
          t('storage.aHomeScreenApp'),
          t('storage.installFirstThenCreate'),
        )
      : qa(t('storage.whyInstallIt'), t('storage.itOpensLikeAn')),
    qa(
      t('storage.whatIfILose'),
      t('storage.yourCoinsAreOn'),
    ),
    w.unlocked && w.canSign && w.backupPending ? h('div', { class: 'actions stack' }, button(t('storage.backUpYourRecovery'), () => ctx.go('backup'), 'btn primary big')) : null,
  );
  // An empty paragraph (non-Apple devices) is removed rather than shown as a gap.
  for (const p of ctx.main.querySelectorAll('section.qa p')) if (!p.textContent) p.remove();
}
