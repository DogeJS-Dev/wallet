/** First run: welcome, create (phrase, quiz), restore, PIN or passphrase, server setup, watch-only import. */

import { englishWordlist, generateMnemonic, validateMnemonic } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import { assessPassphrase, MIN_PASSPHRASE_LENGTH } from '../../lib/passphrase.js';
import { QUIZ_QUESTIONS, checkQuiz, pickQuizPositions, splitPhrase } from '../../lib/quiz.js';
import { checkPin } from '../../lib/pin.js';
import { communityServers, type CommunityServer } from '../../lib/community.js';
import { publicServiceName, PUBLIC_SERVICE_URL, pausedText, publicBackend, publicOrigins, publicServiceFor } from '../../lib/public-service.js';
import { chooseStartNetwork, endpointOrigins, parseEndpointList, withEndpoints, type WalletNetwork } from '../../lib/settings.js';
import { LockedOutError, type ProbeResult } from '../../lib/wallet.js';
import { VaultError } from '../../lib/vault.js';
import { waitText } from '../../lib/limiter.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, field, h, icon, readFileText, saveSecretFile, secretInputAttrs, setFieldError, steps, usernameField } from '../dom.js';
import { pinPad } from '../keypad.js';
import { requestBanner } from './signin.js';
import { heroMark, wrongPinText } from './main.js';
import { installFirstCard, restoreHintLine } from './storage.js';
import { lazy, t } from '../../lib/i18n.js';

/** 0.7.0: restoring keeps its two steps; creating is one step (choose a PIN), the backup comes later. */
const RESTORE_STEPS = lazy(() => ([t('start.phrase'), t('app.lock')] as const));
/** The backup screens (0.7.0: reached from the "Back up your wallet" card). */
const BACKUP_STEPS = lazy(() => ([t('start.phrase'), t('home.check')] as const));

/** File name of the "Save a copy" download on the recovery phrase screen. */
export const PHRASE_FILE_NAME = 'dogejs-recovery-phrase.txt';

/** The three instruction lines printed and saved with the recovery phrase. */
export const PHRASE_INSTRUCTIONS = lazy(() => ([
  t('start.keepThisPaperPrivate'),
  t('start.toRestoreTheWallet'),
  t('start.ifYouSavedThis'),
] as const));

/** "2026-11-27" in local time. */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const networkName = (n: WalletNetwork): string => (n === 'mainnet' ? t('start.dogecoinMainnet') : t('start.dogecoinTestnet'));

/** The plain text file offered by "Save a copy". Built only when the button is pressed. */
export function phraseFileText(words: readonly string[], date: string, network: WalletNetwork): string {
  return [
    t('start.dogejsWalletRecoveryPhrase'),
    t('start.created2', { date }),
    t('start.network', { networkName: networkName(network) }),
    '',
    ...words.map((w, i) => `${String(i + 1).padStart(2, ' ')}. ${w}`),
    '',
    ...PHRASE_INSTRUCTIONS.map((tq, i) => `${i + 1}. ${tq}`),
    '',
  ].join('\n');
}

export function welcomeView(ctx: ViewCtx): void {
  // 0.12.0: in an iPhone/iPad browser tab, "Install the wallet first" leads (skippable).
  const installCard = installFirstCard(ctx, () => ctx.go('welcome'));
  append(
    ctx.main,
    requestBanner(ctx, 'create'),
    installCard,
    h(
      'div',
      { class: 'center-block welcome' },
      heroMark(),
      screenHeader(t('start.aDogecoinWalletThat')),
      h('p', { class: 'muted' }, t('start.createAWalletIn')),
    ),
    h(
      'ul',
      { class: 'points card' },
      h('li', {}, h('span', { class: 'pt-ic' }, icon('key')), h('span', {}, h('strong', {}, t('start.yourKeysOnThis')), h('span', { class: 'muted small' }, t('start.lockedWithYourPin')))),
      h('li', {}, h('span', { class: 'pt-ic' }, icon('server')), h('span', {}, h('strong', {}, t('start.yourChoiceOfServer')), h('span', { class: 'muted small' }, t('start.theFreeServiceBlockcypher')))),
      h('li', {}, h('span', { class: 'pt-ic' }, icon('shield')), h('span', {}, h('strong', {}, t('start.checkedOnThisDevice')), h('span', { class: 'muted small' }, t('start.feesCoinsAndConfirmations')))),
    ),
    h(
      'div',
      { class: 'actions stack' },
      // 0.7.0: create = choose a PIN. The phrase is made now and kept, encrypted, until the backup.
      // 0.16.0: no first-run question any more: a new wallet is on the real network (the practice network
      // is under "Advanced" below and in More, Network).
      button(t('start.createANewWallet'), () => {
        firstRunFree(ctx);
        startCreate(ctx);
      }, installCard ? 'btn big' : 'btn primary big'),
      button(t('start.restoreFromRecoveryPhrase'), () => {
        firstRunFree(ctx);
        ctx.go('restore');
      }, 'btn big'),
    ),
    restoreHintLine(ctx),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('watch') }, t('start.setUpWatchOnly2'))),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'welcome-hardware', onclick: () => ctx.go('hardware') }, t('ledger.hardwareWalletBeta'))),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, t('home.aboutThisWallet'))),
    installCard ? null : h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'welcome-storage', onclick: () => ctx.go('storage') }, t('start.whereIsMyWallet'))),
    // 0.16.0: the practice network for people who want to start there (developers, a first try).
    noWalletYet(ctx) ? h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish small', id: 'welcome-advanced', onclick: () => ctx.go('start') }, t('start.advanced'))) : null,
  );
}

/** 0.16.0: no wallet of any kind on this device yet (the first-run network choice is allowed). */
function noWalletYet(ctx: ViewCtx): boolean {
  return !ctx.wallet.hasVault && !ctx.wallet.hasWatchOnly;
}

/**
 * 0.11.0 behaviour kept for 0.16.0's default: a wallet made or restored on the real network outside a site's
 * pop-up connects the free public service once, when Home opens (the same path as its "Use this" button).
 */
function firstRunFree(ctx: ViewCtx): void {
  ctx.app.autoFree = noWalletYet(ctx) && ctx.wallet.settings.network === 'mainnet' && !ctx.app.signin && !ctx.app.pay;
}

/** 0.7.0: create = choose a PIN; the phrase is made now and kept, encrypted, until the backup. */
function startCreate(ctx: ViewCtx): void {
  ctx.app.pending = { words: generateMnemonic(256).split(' '), mode: 'create' };
  ctx.go('pin');
}

/**
 * 0.16.0: "Advanced" on the first screen: which network a new wallet uses. Real Dogecoin is the default;
 * the practice network (testnet: free test coins, no value) is the opt-in. Allowed only while the device
 * holds no wallet (chooseStartNetwork); an existing wallet switches in More, Network, and to mainnet only
 * with the typed MAINNET confirmation. Choosing returns to the first screen.
 */
export function startView(ctx: ViewCtx): void {
  if (!noWalletYet(ctx)) return ctx.go(ctx.wallet.unlocked ? 'settings' : ctx.wallet.hasVault ? 'unlock' : 'welcome');
  const status = h('p', { class: 'form-status', role: 'alert' });
  const current = ctx.wallet.settings.network;
  const pick = async (network: WalletNetwork) => {
    const r = chooseStartNetwork(ctx.wallet.settings, network, !noWalletYet(ctx));
    if (!r.ok) {
      status.textContent = r.reason;
      return;
    }
    await ctx.wallet.saveSettings(r.settings);
    // Chosen on purpose: Home will not suggest switching to real Dogecoin.
    if (network === 'testnet') await ctx.app.practiceCardDone();
    ctx.app.refreshChrome();
    ctx.go('welcome');
  };
  const choice = (id: string, title: string, text: string, ic: string, network: WalletNetwork) =>
    h('button', { type: 'button', class: `choice${network === current ? ' primary' : ''}`, id, 'aria-pressed': String(network === current), onclick: () => void pick(network) },
      h('span', { class: 'choice-ic', 'aria-hidden': 'true' }, icon(ic)),
      h('span', { class: 'choice-t' }, h('strong', {}, title), h('span', { class: 'small' }, text)),
      network === current ? icon('check', 'ic chev') : icon('chevron', 'ic chev'),
    );
  append(
    ctx.main,
    screenHeader(t('start.advanced'), undefined, { label: t('ledger.back'), onClick: () => ctx.go('welcome') }),
    h('p', { class: 'lead' }, t('start.youCanChangeThis')),
    h(
      'div',
      { class: 'choices', role: 'group', 'aria-label': t('start.chooseRealOrPractice') },
      choice('start-real', t('start.realDogecoin'), t('start.coinsWithRealValue'), 'coin', 'mainnet'),
      choice('start-practice', t('start.practiceNetwork'), t('start.freeTestCoinsWith'), 'flask', 'testnet'),
    ),
    status,
    h('p', { class: 'help-line center' }, t('start.theFreeServiceBlockcypher')),
  );
}

export function seedView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  // 0.7.0: shown only from "Back up your wallet", after the PIN or password was entered again.
  if (!pending || pending.mode !== 'backup' || !pending.secret) return ctx.go(ctx.wallet.unlocked ? 'home' : 'welcome');
  const words = pending.words;
  const network = ctx.wallet.settings.network;
  const date = localDate(new Date());
  const list = h('ol', { class: 'seed-words', 'aria-label': t('start.recoveryPhraseWords', { count: words.length }) }, ...words.map((w, i) => h('li', {}, h('span', { class: 'i', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 'w' }, w))));
  // Print-only layout: hidden on screen, the only thing that prints from this screen (app.css @media print).
  const sheet = h(
    'section',
    { class: 'print-sheet', 'aria-hidden': 'true' },
    h('p', { class: 'ps-title' }, t('start.dogejsWalletRecoveryPhrase')),
    h('p', { class: 'ps-meta' }, t('start.created', { date, networkName: networkName(network) })),
    h('ol', { class: 'ps-words' }, ...words.map((w, i) => h('li', {}, h('span', { class: 'ps-i' }, `${i + 1}.`), h('span', { class: 'ps-w' }, w)))),
    h('ol', { class: 'ps-steps' }, ...PHRASE_INSTRUCTIONS.map((tq) => h('li', {}, tq))),
  );
  const check = h('input', { type: 'checkbox', id: 'wrote-it' }) as HTMLInputElement;
  const cont = button(t('start.continueToTheCheck'), () => {
    if (!check.checked) return;
    pending.quiz = pickQuizPositions(words.length, QUIZ_QUESTIONS);
    ctx.go('quiz');
  }, 'btn primary big');
  cont.disabled = true;
  check.addEventListener('change', () => (cont.disabled = !check.checked));
  const savedBox = h('div', { class: 'saved-slot' });
  const printBtn = h('button', { type: 'button', class: 'btn', id: 'phrase-print', onclick: () => ctx.app.doc.defaultView?.print() }, icon('print'), h('span', {}, t('start.print')));
  const saveBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn',
      id: 'phrase-save',
      onclick: () => {
        const ok = saveSecretFile(PHRASE_FILE_NAME, phraseFileText(words, date, network));
        clear(savedBox);
        if (!ok) {
          savedBox.append(h('p', { class: 'form-status', role: 'status' }, t('start.theFileCouldNot')));
          return;
        }
        const done = h('input', { type: 'checkbox', id: 'printed-deleted' }) as HTMLInputElement;
        savedBox.append(
          h(
            'section',
            { class: 'saved-card', role: 'status', 'aria-labelledby': 'saved-t' },
            h('span', { class: 'saved-ic', 'aria-hidden': 'true' }, icon('file')),
            h(
              'div',
              { class: 'saved-main' },
              h('p', { class: 'saved-t', id: 'saved-t' }, t('start.fileSavedPrintIt')),
              h('p', { class: 'small muted' }, t('start.lookForInYour', { PHRASE_FILE_NAME })),
              h('div', { class: 'check' }, done, h('label', { for: 'printed-deleted' }, t('start.iPrintedItAnd'))),
            ),
          ),
        );
      },
    },
    icon('file'),
    h('span', {}, t('start.saveACopy')),
  );
  append(
    ctx.main,
    screenHeader(t('start.writeDownYourRecovery'), undefined, { label: t('start.cancel'), onClick: () => ctx.go('home') }),
    steps(BACKUP_STEPS, 0),
    h('p', { class: 'lead' }, t('start.theseWordsAreThe', { count: words.length })),
    list,
    h('div', { class: 'actions two phrase-actions' }, printBtn, saveBtn),
    savedBox,
    h(
      'ul',
      { class: 'tips' },
      h('li', {}, icon('lock'), h('span', {}, t('start.keepThePaperPrivate'))),
      h('li', {}, icon('print'), h('span', {}, t('start.bestWriteTheWords'))),
      h('li', {}, icon('eye'), h('span', {}, t('start.neverKeepTheWords'))),
      h('li', {}, icon('info'), h('span', {}, t('start.afterTheCheckThe'))),
    ),
    h('div', { class: 'check big' }, check, h('label', { for: 'wrote-it' }, t('start.iHaveTheseWords'))),
    h('div', { class: 'actions stack' }, cont),
    sheet,
  );
}

export function quizView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  if (!pending || pending.mode !== 'backup' || !pending.quiz || !pending.secret) return ctx.go(ctx.wallet.unlocked ? 'home' : 'welcome');
  const positions = pending.quiz;
  const fields = positions.map((p) => field(t('start.word', { v: p + 1 }), h('input', { type: 'text', ...secretInputAttrs(), inputmode: 'text', class: 'word-input' }) as HTMLInputElement));
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, t('home.check'));
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (submit.disabled) return;
        const answers = fields.map((f) => f.control.value);
        const r = checkQuiz(pending.words, positions, answers);
        fields.forEach((f, i) => {
          if (!r.wrong.includes(positions[i]!)) return setFieldError(f, undefined);
          const typed = f.control.value.trim().toLowerCase();
          // Helpful, without giving the word away: empty, not a list word, or a real word in the wrong place.
          const msg = typed === ''
            ? t('start.typeTheWordFrom')
            : !englishWordlist.includes(typed)
              ? t('start.thatIsNotOne')
              : t('start.thatIsAReal', { v: positions[i]! + 1 });
          setFieldError(f, msg);
        });
        if (!r.ok) {
          status.textContent = t('start.notQuiteOfWords', { count: r.wrong.length, count2: positions.length });
          const firstBad = fields.find((_f, i) => r.wrong.includes(positions[i]!));
          firstBad?.control.focus();
          return;
        }
        // 0.7.0: the wallet checks the answers again against the phrase in the vault, and only then
        // rewrites the vault without the phrase (the "backed up" state).
        submit.disabled = true;
        status.textContent = t('start.savingThisTakesA');
        try {
          await ctx.wallet.completeBackup(pending.secret!, positions, answers);
        } catch (err) {
          submit.disabled = false;
          status.textContent = userMessage(err);
          return;
        }
        for (const f of fields) f.control.value = '';
        pending.words.fill('');
        pending.secret = undefined;
        ctx.app.pending = undefined;
        backupDone(ctx);
      },
    },
    ...fields.map((f) => f.wrap),
    status,
    h('div', { class: 'actions stack' }, submit, button(t('start.showTheWordsAgain'), () => ctx.go('seed'))),
  );
  ctx.onLeave(() => fields.forEach((f) => (f.control.value = '')));
  append(
    ctx.main,
    screenHeader(t('start.checkYourWords'), undefined, { label: t('ledger.back'), onClick: () => ctx.go('seed') }),
    steps(BACKUP_STEPS, 1),
    h('p', { class: 'lead' }, t('start.typeOfTheWords', { QUIZ_QUESTIONS })),
    form,
  );
}

/** 0.7.0: the green check after the backup check passed. */
function backupDone(ctx: ViewCtx): void {
  ctx.main.replaceChildren();
  append(
    ctx.main,
    h(
      'div',
      { class: 'card done-card backup-done' },
      h('div', { class: 'done-mark', 'aria-hidden': 'true' }, icon('check', 'ic big')),
      h('h1', { tabindex: '-1' }, t('start.yourWalletIsBacked2')),
      h('p', { class: 'muted' }, t('start.keepThePaperSomewhere')),
      h('div', { class: 'actions stack' }, button(t('start.done'), () => ctx.go('home'), 'btn primary big')),
    ),
  );
  (ctx.main.querySelector('h1') as HTMLElement).focus();
  ctx.announce(t('start.yourWalletIsBacked'));
  ctx.app.refreshChrome();
}

/**
 * 0.7.0: "Back up your wallet". The recovery phrase is shown only after the PIN or password is
 * entered again (through the attempt limiter for a PIN), then the existing phrase screen (print,
 * save a copy) and the check follow.
 */
export function backupView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  if (!w.canSign) return ctx.go(w.unlocked ? 'home' : 'unlock');
  if (!w.backupPending) {
    append(
      ctx.main,
      screenHeader(t('home.backUpYourWallet'), undefined, { label: t('home.home'), onClick: () => ctx.go('home') }),
      h('div', { class: 'card done-card' }, h('div', { class: 'done-mark', 'aria-hidden': 'true' }, icon('check', 'ic big')), h('p', {}, t('start.thisWalletIsBacked'))),
    );
    return;
  }
  const status = h('p', { class: 'form-status', role: 'alert' });
  const reveal = async (secret: string): Promise<boolean> => {
    let words: string[] | undefined;
    try {
      words = await w.revealPhrase(secret);
    } catch (err) {
      status.textContent = '';
      throw err;
    }
    if (!words) {
      ctx.app.refreshChrome();
      ctx.go('backup');
      return true;
    }
    ctx.app.pending = { words, mode: 'backup', secret };
    ctx.go('seed');
    return true;
  };
  const lead = h('p', { class: 'lead' }, t('start.yourRecoveryPhraseIs'));
  const why = h('ul', { class: 'tips' },
    h('li', {}, icon('clock'), h('span', {}, t('start.itTakesAbout3'))),
    h('li', {}, icon('eye'), h('span', {}, t('start.makeSureNobodyCan'))),
    w.settings.network === 'mainnet' ? h('li', {}, icon('shield'), h('span', {}, t('start.onMainnetYourReceive'))) : null,
  );
  append(ctx.main, screenHeader(t('home.backUpYourWallet'), undefined, { label: t('home.home'), onClick: () => ctx.go('home') }), steps(BACKUP_STEPS, 0), lead, why);
  ctx.main.append(secretPrompt(ctx, w.lockMethod === 'pin' ? t('start.enterYourPinTo') : t('start.enterYourPasswordTo'), t('start.showTheWords'), reveal, status));
}

/**
 * 0.7.0: asks for the PIN (keypad, submits on the sixth digit) or the password again. `run` gets the
 * secret; a wrong one shows "Wrong PIN" (and the limiter's waits) like the unlock screen.
 */
export function secretPrompt(ctx: ViewCtx, title: string, submitLabel: string, run: (secret: string) => Promise<boolean>, status: HTMLElement): HTMLElement {
  const w = ctx.wallet;
  let alive = true;
  ctx.onLeave(() => (alive = false));
  const failText = async (err: unknown): Promise<string> => {
    if (err instanceof LockedOutError) return t('limiter.tooManyWrongPins', { waitText: waitText(err.waitMs) });
    if (err instanceof VaultError && err.code === 'UNLOCK_FAILED') {
      if (w.lockMethod !== 'pin') return t('start.wrongPassword');
      return wrongPinText(await w.unlockLimit());
    }
    return userMessage(err);
  };
  if (w.lockMethod === 'pin') {
    const pad = pinPad({
      label: t('home.pinKeypad'),
      onComplete: async (pin) => {
        pad.disable(t('lock.checking'));
        try {
          await run(pin);
        } catch (err) {
          if (!alive) return;
          const tq = await failText(err);
          pad.enable();
          pad.fail(tq);
          return;
        }
      },
    });
    ctx.onLeave(() => pad.destroy());
    return h('div', { class: 'card pin-card secret-card' }, h('p', { class: 'pin-prompt' }, title), pad.el, status);
  }
  const pass = field(t('home.password'), h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement);
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, submitLabel);
  ctx.onLeave(() => (pass.control.value = ''));
  return h(
    'form',
    {
      novalidate: true,
      class: 'card secret-card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        if (!pass.control.value) {
          status.textContent = t('home.enterYourPassword');
          return;
        }
        submit.disabled = true;
        status.textContent = t('lock.checking');
        const secret = pass.control.value;
        pass.control.value = '';
        try {
          await run(secret);
        } catch (err) {
          if (!alive) return;
          submit.disabled = false;
          status.textContent = await failText(err);
          pass.control.focus();
        }
      },
    },
    h('p', { class: 'pin-prompt' }, title),
    usernameField(),
    pass.wrap,
    status,
    h('div', { class: 'actions stack' }, submit),
  );
}

export function restoreView(ctx: ViewCtx): void {
  const area = field(
    t('start.recoveryPhrase'),
    h('textarea', { rows: 5, ...secretInputAttrs(), class: 'phrase-input' }) as HTMLTextAreaElement,
    t('start.12151821'),
  );
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: (e: Event) => {
        e.preventDefault();
        const words = splitPhrase(area.control.value);
        if (![12, 15, 18, 21, 24].includes(words.length)) return setFieldError(area, t('start.aRecoveryPhraseHas', { count: words.length }));
        const unknown = words.map((w, i) => (englishWordlist.includes(w) ? -1 : i + 1)).filter((i) => i > 0);
        if (unknown.length) return setFieldError(area, t('start.wordNotInThe', { n: unknown.length, positions: unknown.join(', #') }));
        if (!validateMnemonic(words.join(' '))) return setFieldError(area, t('start.theWordsAreReal'));
        setFieldError(area, undefined);
        area.control.value = '';
        ctx.app.pending = { words, mode: 'restore' };
        ctx.go('pin');
      },
    },
    area.wrap,
    h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('lock.continue'))),
  );
  ctx.onLeave(() => (area.control.value = ''));
  append(
    ctx.main,
    screenHeader(t('start.restoreAWallet'), undefined, { label: t('ledger.back'), onClick: () => ctx.go(ctx.wallet.hasVault ? 'unlock' : 'welcome') }),
    steps(RESTORE_STEPS, 0),
    h('p', { class: 'lead' }, t('start.typeYourRecoveryPhrase')),
    form,
  );
}

export function passphraseView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  if (!pending) return ctx.go('welcome');
  const p1 = field(t('home.password'), h('input', { type: 'password', autocomplete: 'new-password', minlength: MIN_PASSPHRASE_LENGTH }) as HTMLInputElement, t('lock.atLeastCharactersFive', { MIN_PASSPHRASE_LENGTH }));
  const p2 = field(t('lock.typeItAgain'), h('input', { type: 'password', autocomplete: 'new-password' }) as HTMLInputElement);
  const meter = h('p', { class: 'meter', 'aria-live': 'polite' });
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, pending.mode === 'create' ? t('start.createWallet') : t('start.restoreWallet'));
  p1.control.addEventListener('input', () => {
    const a = assessPassphrase(p1.control.value);
    meter.textContent = p1.control.value ? t('lock.strength', { replace: a.strength.replace('-', ' '), v: a.tips[0] ?? '' }) : '';
    meter.dataset.strength = a.strength;
  });
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const a = assessPassphrase(p1.control.value);
        setFieldError(p1, a.ok ? undefined : a.tips[0]);
        setFieldError(p2, p1.control.value === p2.control.value ? undefined : t('lock.theTwoPasswordsAre'));
        if (!a.ok) meter.textContent = '';
        if (!a.ok || p1.control.value !== p2.control.value) return;
        submit.disabled = true;
        status.textContent = t('start.encryptingThisTakesA2');
        try {
          await ctx.wallet.createFromPhrase(pending.words.join(' '), p1.control.value, 'passphrase', { backupLater: pending.mode === 'create', fresh: pending.mode === 'create' });
        } catch (err) {
          submit.disabled = false;
          status.textContent = userMessage(err);
          return;
        }
        p1.control.value = '';
        p2.control.value = '';
        pending.words.fill('');
        ctx.app.pending = undefined;
        void ctx.app.checkStorage();
        ctx.app.unlocked({ firstRun: true });
      },
    },
    usernameField(),
    p1.wrap,
    p2.wrap,
    meter,
    status,
    h('div', { class: 'actions stack' }, submit),
  );
  ctx.onLeave(() => {
    p1.control.value = '';
    p2.control.value = '';
  });
  const create = pending.mode === 'create';
  append(
    ctx.main,
    screenHeader(t('start.chooseAPassword'), undefined, { label: t('ledger.back'), onClick: () => ctx.go('pin') }),
    create ? null : steps(RESTORE_STEPS, 1),
    h('p', { class: 'lead' }, t('start.youTypeThisPassword')),
    form,
    h('p', { class: 'help-line' }, t('start.aPasswordCannotBe')),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('pin') }, t('start.useAPinInstead'))),
  );
}

/**
 * 0.5.0 default: choose a 6-digit PIN on the keypad, twice. Weak PINs are refused with a short
 * reason. "Use a password instead (stronger)" goes to the passphrase screen.
 */
export function pinView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  if (!pending) return ctx.go('welcome');
  const create = pending.mode === 'create';
  let first: string | undefined;
  const prompt = h('p', { class: 'pin-prompt', id: 'pin-prompt' }, t('start.enterA6Digit'));
  const pad = pinPad({
    label: t('home.pinKeypad'),
    onComplete: async (pin) => {
      if (first === undefined) {
        const c = checkPin(pin);
        if (!c.ok) {
          pad.fail(c.reason);
          return;
        }
        first = pin;
        pad.reset();
        prompt.textContent = t('start.enterTheSamePin2');
        ctx.announce(t('start.enterTheSamePin'));
        return;
      }
      if (pin !== first) {
        first = undefined;
        prompt.textContent = t('start.enterA6Digit');
        pad.fail(t('start.theTwoPinsWere'));
        return;
      }
      pad.disable(t('start.encryptingThisTakesA'));
      try {
        await ctx.wallet.createFromPhrase(pending.words.join(' '), pin, 'pin', { backupLater: create, fresh: create });
      } catch (err) {
        first = undefined;
        prompt.textContent = t('start.enterA6Digit');
        pad.enable();
        pad.reset();
        pad.say(userMessage(err), 'bad');
        return;
      }
      first = undefined;
      pad.ok();
      pending.words.fill('');
      ctx.app.pending = undefined;
      void ctx.app.checkStorage();
      setTimeout(() => ctx.app.unlocked({ firstRun: true }), 400);
    },
  });
  ctx.onLeave(() => {
    first = undefined;
    pad.destroy();
  });
  append(
    ctx.main,
    screenHeader(t('start.chooseAPin'), undefined, { label: t('ledger.back'), onClick: () => ctx.go(create ? 'welcome' : 'restore') }),
    create ? null : steps(RESTORE_STEPS, 1),
    h('p', { class: 'lead' }, create ? t('start.yourWalletIsMade') : t('start.youEnterThisPin')),
    h('div', { class: 'card pin-card' }, prompt, pad.el),
    h('p', { class: 'help-line center' }, t('lock.aPinKeepsOther')),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'use-password', onclick: () => ctx.go('passphrase') }, t('start.useAPasswordInstead'))),
  );
}

/** How long a community-server probe result is reused (0.7.0). */
const PROBE_CACHE_MS = 5 * 60_000;

/** Probe state of one community server on the "Connect your server" screen. */
type CommunityState = { kind: 'checking' } | { kind: 'blocked' } | ProbeResult;

function communityChip(st: CommunityState): HTMLElement {
  if ('kind' in st) return st.kind === 'checking' ? chip(t('start.checking'), 'info') : chip(t('start.notChecked'), 'info');
  if (st.state === 'online') return h('span', { class: 'chip ok cs-online' }, icon('check'), ' ', t('start.onlineChip'));
  if (st.state === 'wrong-network') return chip(t('start.notUsable', { v: st.network && st.network !== 'unknown' ? t('start.serves', { network: st.network }) : t('start.unknownNetwork') }), 'info');
  return chip(t('start.notAnsweringRightNow2'), 'info');
}

/**
 * The community-server card (0.5.0): every built-in server for this network is probed when the
 * screen opens (reachable, answers in time, right network). Nothing is selected: only "Use this
 * server" connects one, through the same checks as a server you type in.
 */
export function communityCard(ctx: ViewCtx, servers: CommunityServer[], use: (url: string, report: (msg: string) => void) => Promise<void>, title = t('start.communityServers'), ...extra: (Node | null)[]): HTMLElement {
  // extra[0] (optional) goes under the title, the rest at the end.
  const operators = [...new Set(servers.map((s) => s.operator))];
  return serverListCard(ctx, servers, use, {
    title,
    primary: title !== t('start.communityServers'),
    quiet: t('start.runByVolunteersAt', { v: operators.join(', ') }),
    useLabel: t('start.useThisServer'),
    none: t('start.noCommunityServerIs'),
    top: extra[0] ?? null,
    end: extra.slice(1),
    id: 'cs-h',
  });
}

/**
 * 0.16.0: Home of a practice (testnet) wallet without a server: the community servers, and when none answers,
 * one calm line (practice needs a community server; check again or add your own) instead of "not answering"
 * plus "no free public service": nothing is wrong with the wallet.
 */
export function practiceServerCard(ctx: ViewCtx, servers: CommunityServer[], use: (url: string, report: (msg: string) => void) => Promise<void>, lead: Node, own: Node, primary = true): HTMLElement {
  const operators = [...new Set(servers.map((s) => s.operator))];
  return serverListCard(ctx, servers, use, {
    title: t('home.connectAServer'),
    primary,
    quiet: t('start.runByVolunteersAt', { v: operators.join(', ') }),
    useLabel: t('start.useThisServer'),
    none: t('home.practiceNeedsAServer'),
    top: lead,
    end: [own],
    id: 'cs-h',
  });
}

/**
 * 0.10.0: the free public service (BlockCypher, cross-checked with Blockchair), main network only, above
 * the community servers. Probed like them (network check and latest block; no address is sent) and used
 * only after "Use this". The quiet lines say who sees what and how much of the hourly allowance is left.
 */
export function publicServiceCard(ctx: ViewCtx, use: (url: string, report: (msg: string) => void) => Promise<void>, primary = false, ...end: (Node | null)[]): HTMLElement {
  const budget = h('p', { class: 'help-line cs-quiet', id: 'free-budget' });
  const drawBudget = () => {
    const st = publicBackend().budget().blockcypher;
    const hour = st.windows.find((w) => w.label === 'hour');
    budget.textContent = st.nextAt > Date.now() + 2000 ? pausedText(st.nextAt) : hour ? t('start.ofFreeRequestsLeft', { remaining: hour.remaining, max: hour.max }) : '';
  };
  drawBudget();
  const card = serverListCard(ctx, [{ url: PUBLIC_SERVICE_URL, operator: t('start.blockcypher'), origins: publicOrigins() }], use, {
    title: publicServiceName(),
    primary,
    quiet: t('start.freeNoAccountOr'),
    useLabel: t('start.useThis'),
    none: t('start.theFreePublicService'),
    top: null,
    end: [budget, ...end],
    id: 'free-h',
    onProbe: drawBudget,
  });
  card.classList.add('free-service');
  return card;
}

/** 0.10.0: on the test network there is no free public service; said plainly. */
export function noPublicServiceLine(): HTMLElement {
  return h('p', { class: 'help-line', id: 'no-free' }, t('start.thereIsNoFree'));
}

interface ListCardOptions {
  title: string;
  primary: boolean;
  quiet: string;
  useLabel: string;
  none: string;
  top: Node | null;
  end: (Node | null)[];
  id: string;
  onProbe?: () => void;
}

type ListServer = CommunityServer & { origins?: string[] };

function serverListCard(ctx: ViewCtx, servers: ListServer[], use: (url: string, report: (msg: string) => void) => Promise<void>, o: ListCardOptions): HTMLElement {
  const title = o.title;
  const states = new Map<string, CommunityState>(servers.map((s) => [s.url, { kind: 'checking' }]));
  const list = h('ul', { class: 'cs-list' });
  const none = h('p', { class: 'cs-none', role: 'status' });
  let alive = true;
  ctx.onLeave(() => (alive = false));
  const draw = () => {
    if (!alive) return;
    clear(list);
    for (const s of servers) {
      const st = states.get(s.url)!;
      const online = !('kind' in st) && st.state === 'online';
      const report = h('p', { class: 'small cs-report', role: 'status' });
      // On Home (no server yet) "Use this server" is the screen's main action; on "Connect your
      // server" the form's "Check and save" is, so the card's buttons are secondary there.
      const useBtn = online
        ? h('button', { type: 'button', class: `btn small cs-use${o.primary ? ' primary' : ''}`, onclick: async (e: Event) => {
            const btn = e.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            await use(s.url, (m) => (report.textContent = m));
            if (alive) btn.removeAttribute('disabled');
          } }, o.useLabel)
        : null;
      list.append(
        h(
          'li',
          { class: `cs-item ${online ? 'online' : ''}` },
          h('div', { class: 'cs-top' }, h('div', { class: 'cs-name' }, h('span', { class: 'cs-op' }, `${s.operator} ${ctx.wallet.settings.network}`), h('span', { class: 'mono small cs-url' }, s.url)), communityChip(st)),
          online ? h('p', { class: 'small muted cs-tip' }, t('start.latestBlockCheckedIt', { tip: (st as { tip: number }).tip, network: ctx.wallet.settings.network })) : null,
          useBtn ? h('div', { class: 'cs-actions' }, useBtn) : null,
          report,
        ),
      );
    }
    const done = [...states.values()].every((v) => !('kind' in v && v.kind === 'checking'));
    const anyOnline = [...states.values()].some((v) => !('kind' in v) && v.state === 'online');
    none.textContent = done && !anyOnline ? o.none : '';
    recheck.disabled = !done;
  };
  const probeAll = (force = true) => {
    for (const s of servers) {
      const origins = s.origins ?? [new URL(s.url).origin];
      if (!ctx.env.canConnect(origins)) {
        states.set(s.url, { kind: 'blocked' });
        continue;
      }
      // 0.7.0: results are kept for a few minutes, so the home screen does not probe on every visit.
      const cached = ctx.app.probeCache.get(s.url);
      if (!force && cached && Date.now() - cached.at < PROBE_CACHE_MS) {
        states.set(s.url, cached.result);
        continue;
      }
      states.set(s.url, { kind: 'checking' });
      void ctx.wallet.probeServer(s.url).then((r) => {
        ctx.app.probeCache.set(s.url, { at: Date.now(), result: r });
        states.set(s.url, r);
        draw();
        o.onProbe?.();
        if (alive) ctx.announce(t('start.server', { operator: s.operator, v: r.state === 'online' ? t('start.online') : t('start.notAnsweringRightNow') }));
      });
    }
    draw();
  };
  const recheck = h('button', { type: 'button', class: 'btn small ghost cs-recheck', onclick: () => probeAll(true) }, icon('refresh'), h('span', {}, t('home.check')));
  const card = h(
    'section',
    { class: 'card community', 'aria-labelledby': o.id },
    h('div', { class: 'cs-head' }, h('h2', { id: o.id }, title), recheck),
    o.top,
    list,
    none,
    h('p', { class: 'help-line cs-quiet' }, o.quiet),
    ...o.end,
  );
  probeAll(false);
  return card;
}

/**
 * Checks and saves servers (typed in, or a community server): each must be on this network, then
 * the tip is read. If the page's connection policy does not allow them yet, they are saved and the
 * app reloads; the same check then runs before their first use. On success the wallet opens (or,
 * 0.7.0, returns to a waiting payment request).
 */
export async function connectServers(ctx: ViewCtx, urls: string[], q: number, report: (msg: string, isError?: boolean) => void): Promise<boolean> {
  const net = ctx.wallet.settings.network;
  const next = withEndpoints(ctx.wallet.settings, net, urls, q);
  const origins = endpointOrigins(next);
  if (!ctx.env.canConnect(origins)) {
    // The page's connection policy only allows the servers it started with. Save and reload;
    // the network check runs before the first use after the reload.
    await ctx.wallet.saveSettings(next);
    report(t('start.savedTheAppReloads'));
    ctx.env.reload();
    return true;
  }
  report(t('start.checkingTheServerNetwork', { v: urls.length > 1 ? 's' : '' }));
  try {
    const tip = await ctx.wallet.testEndpoints(urls, q);
    report(t('start.connectedToLatestBlock', { net, tip }));
  } catch (err) {
    report(t('start.nothingWasSaved', { reason: userMessage(err) }), true);
    return false;
  }
  await ctx.wallet.saveSettings(next);
  ctx.env.narrowConnect(origins);
  ctx.announce(t('start.serversSaved'));
  ctx.go(ctx.app.waitingRequestScreen() ?? 'home');
  return true;
}

export function endpointView(ctx: ViewCtx): void {
  const s = ctx.wallet.settings;
  const net = s.network;
  const firstRun = ctx.params.firstRun === true;
  const area = field(
    t('start.serverUrlsOnePer', { net }),
    h('textarea', { rows: 3, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', inputmode: 'url', placeholder: 'https://your-electrs-doge.example.com' }) as HTMLTextAreaElement,
    t('start.anEsploraStyleIndexer'),
  );
  area.control.value = s.endpoints[net].join('\n');
  const quorumSel = h('select', {}) as HTMLSelectElement;
  const quorum = field(t('start.howManyServersMust'), quorumSel, t('start.with2OrMore'));
  const updateQuorum = () => {
    const r = parseEndpointList(area.control.value);
    const n = r.ok ? r.urls.length : 1;
    const current = Number(quorumSel.value) || s.quorum[net];
    quorumSel.replaceChildren(...Array.from({ length: n }, (_, i) => h('option', { value: String(i + 1) }, String(i + 1))));
    quorumSel.value = String(Math.min(Math.max(1, n >= 2 && !quorumSel.dataset.touched ? 2 : current), n));
    quorum.wrap.hidden = n < 2;
  };
  quorumSel.addEventListener('change', () => (quorumSel.dataset.touched = '1'));
  area.control.addEventListener('input', () => {
    updateQuorum();
    setFieldError(area, undefined);
  });
  updateQuorum();
  quorumSel.value = String(s.quorum[net]);
  const status = h('p', { class: 'form-status', role: 'status' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, t('start.checkAndSave'));

  const connect = (urls: string[], q: number, report: (msg: string, isError?: boolean) => void): Promise<boolean> => connectServers(ctx, urls, q, report);

  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: async (e: Event) => {
        e.preventDefault();
        // The empty-field message appears only here, after the user tried to save.
        const r = parseEndpointList(area.control.value);
        if (!r.ok) return setFieldError(area, r.reason);
        setFieldError(area, undefined);
        const q = r.urls.length >= 2 ? Number(quorumSel.value) : 1;
        submit.disabled = true;
        const ok = await connect(r.urls, q, (msg, isError) => {
          if (isError) {
            status.textContent = '';
            setFieldError(area, msg);
            area.control.focus();
          } else {
            status.textContent = msg;
          }
        });
        if (!ok) submit.disabled = false;
      },
    },
    area.wrap,
    quorum.wrap,
    status,
    h('div', { class: 'actions stack' }, submit),
  );
  const servers = communityServers(net, ctx.env.communityServers);
  const community = servers.length
    ? communityCard(ctx, servers, async (url, report) => {
        await connect([url], 1, (m) => report(m));
      })
    : null;
  // 0.10.0: the free public service first on mainnet; on testnet one plain line says there is none.
  const free = publicServiceFor(net)
    ? publicServiceCard(ctx, async (url, report) => {
        await connect([url], 1, (m) => report(m));
      })
    : noPublicServiceLine();
  append(
    ctx.main,
    screenHeader(t('start.connectYourServer'), undefined, firstRun ? undefined : ctx.params.from === 'home' ? { label: t('home.home'), onClick: () => ctx.go('home') } : ctx.params.from === 'payreq' ? { label: t('ledger.back'), onClick: () => ctx.go('payreq') } : { label: t('app.more'), onClick: () => ctx.go('settings', { section: 'servers' }) }),
    h('p', { class: 'lead' }, t('start.theWalletReadsYour', { v: net === 'mainnet' ? t('start.dogecoinMainnet') : t('start.dogecoinTestnet') })),
    free,
    community,
    h('h2', { class: 'sec-t own-t' }, community ? t('start.orUseYourOwn') : t('start.yourServer')),
    form,
    firstRun
      ? h('div', { class: 'actions stack later' }, h('button', { type: 'button', class: 'btn ghost', id: 'setup-later', onclick: () => ctx.go('home') }, t('start.setUpLater')))
      : null,
    h(
      'details',
      { class: 'help card' },
      h('summary', {}, t('start.whatAServerCan')),
      h(
        'ul',
        { class: 'plain small' },
        h('li', {}, h('strong', {}, t('start.checkedFirst')), t('start.itMustShowIt', { net })),
        h('li', {}, h('strong', {}, t('start.reportsYourBalance')), t('start.useOneYouTrust')),
        h('li', {}, h('strong', {}, t('start.cannotMoveCoinsOr')), t('start.paymentsAreBuiltChecked')),
        h('li', {}, h('strong', {}, t('start.seesYourAddresses')), t('start.theServerLearnsWhich')),
      ),
    ),
  );
}

export function watchView(ctx: ViewCtx): void {
  const fileInput = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
  const fileField = field(t('start.watchOnlyFile'), fileInput, t('start.aDogejsWatchOnly'));
  const status = h('p', { class: 'form-status', role: 'alert' });
  const load = async (text: string) => {
    status.textContent = t('start.checkingTheFile');
    try {
      await ctx.wallet.setupWatchOnly(text);
    } catch (e) {
      status.textContent = userMessage(e);
      return;
    }
    status.textContent = '';
    ctx.app.unlocked({ firstRun: true });
  };
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      await load(await readFileText(f, 100_000));
    } catch {
      status.textContent = t('start.thatFileCouldNot');
    }
  });
  append(
    ctx.main,
    screenHeader(t('start.setUpWatchOnly'), undefined, { label: t('ledger.back'), onClick: () => ctx.go('welcome') }),
    h('p', { class: 'lead' }, t('start.aWatchOnlyWallet')),
    h('div', { class: 'card' }, fileField.wrap, status),
    h('p', { class: 'help-line' }, t('start.theFileHoldsAn')),
    ctx.wallet.settings.network === 'testnet' ? h('p', { class: 'help-line' }, t('start.forAMainnetAccount'), h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('mainnet') }, t('start.switchToMainnet'))) : null,
  );
}
