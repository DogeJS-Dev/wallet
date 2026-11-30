/** First run: welcome, create (phrase, quiz), restore, PIN or passphrase, server setup, watch-only import. */

import { englishWordlist, generateMnemonic, validateMnemonic } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import { assessPassphrase, MIN_PASSPHRASE_LENGTH } from '../../lib/passphrase.js';
import { QUIZ_QUESTIONS, checkQuiz, pickQuizPositions, splitPhrase } from '../../lib/quiz.js';
import { checkPin } from '../../lib/pin.js';
import { communityServers, type CommunityServer } from '../../lib/community.js';
import { PUBLIC_SERVICE_NAME, PUBLIC_SERVICE_URL, pausedText, publicBackend, publicOrigins, publicServiceFor } from '../../lib/public-service.js';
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

/** 0.7.0: restoring keeps its two steps; creating is one step (choose a PIN), the backup comes later. */
const RESTORE_STEPS = ['Phrase', 'Lock'] as const;
/** The backup screens (0.7.0: reached from the "Back up your wallet" card). */
const BACKUP_STEPS = ['Phrase', 'Check'] as const;

/** File name of the "Save a copy" download on the recovery phrase screen. */
export const PHRASE_FILE_NAME = 'dogejs-recovery-phrase.txt';

/** The three instruction lines printed and saved with the recovery phrase. */
export const PHRASE_INSTRUCTIONS = [
  'Keep this paper private and offline. Anyone who has these words can take your coins.',
  'To restore the wallet, choose "Restore from recovery phrase" and type the words in this order.',
  'If you saved this as a file: print it, then delete the file and empty the trash. Never keep it in cloud storage, email, chat or photos.',
] as const;

/** "2026-11-27" in local time. */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const networkName = (n: WalletNetwork): string => (n === 'mainnet' ? 'Dogecoin mainnet' : 'Dogecoin testnet');

/** The plain text file offered by "Save a copy". Built only when the button is pressed. */
export function phraseFileText(words: readonly string[], date: string, network: WalletNetwork): string {
  return [
    'DogeJS Wallet recovery phrase',
    `Created: ${date}`,
    `Network: ${networkName(network)}`,
    '',
    ...words.map((w, i) => `${String(i + 1).padStart(2, ' ')}. ${w}`),
    '',
    ...PHRASE_INSTRUCTIONS.map((t, i) => `${i + 1}. ${t}`),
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
      screenHeader('A Dogecoin wallet that lives on your device'),
      h('p', { class: 'muted' }, 'Create a wallet in a minute. Your keys are made here, locked with your PIN or password, and stay here.'),
    ),
    h(
      'ul',
      { class: 'points card' },
      h('li', {}, h('span', { class: 'pt-ic' }, icon('key')), h('span', {}, h('strong', {}, 'Your keys, on this device'), h('span', { class: 'muted small' }, 'Locked with your PIN or password. Nothing secret is sent anywhere.'))),
      h('li', {}, h('span', { class: 'pt-ic' }, icon('server')), h('span', {}, h('strong', {}, 'Your choice of server'), h('span', { class: 'muted small' }, 'Start with a community server, or connect one you run or trust.'))),
      h('li', {}, h('span', { class: 'pt-ic' }, icon('shield')), h('span', {}, h('strong', {}, 'Checked on this device'), h('span', { class: 'muted small' }, 'Fees, coins and confirmations are checked before you rely on them.'))),
    ),
    h(
      'div',
      { class: 'actions stack' },
      // 0.7.0: create = choose a PIN. The phrase is made now and kept, encrypted, until the backup.
      // 0.11.0: first the one plain question "Use real Dogecoin or practise first?" (startView).
      button('Create a new wallet', () => (askNetwork(ctx) ? ctx.go('start', { next: 'create' }) : startCreate(ctx)), installCard ? 'btn big' : 'btn primary big'),
      button('Restore from recovery phrase', () => ctx.go(askNetwork(ctx) ? 'start' : 'restore', { next: 'restore' }), 'btn big'),
    ),
    restoreHintLine(ctx),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('watch') }, 'Set up watch-only from a file')),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'welcome-hardware', onclick: () => ctx.go('hardware') }, 'Hardware wallet (beta)')),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('about') }, 'About this wallet')),
    installCard ? null : h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'welcome-storage', onclick: () => ctx.go('storage') }, 'Where is my wallet kept?')),
  );
}

/** 0.7.0: create = choose a PIN; the phrase is made now and kept, encrypted, until the backup. */
function startCreate(ctx: ViewCtx): void {
  ctx.app.pending = { words: generateMnemonic(256).split(' '), mode: 'create' };
  ctx.go('pin');
}

/**
 * 0.11.0: the first-run question is asked when the device holds no wallet, the wallet is still on the
 * test network (someone who already switched to mainnet chose real coins), and this window is not a
 * site's sign-in or payment pop-up (the site's request names its network; the person is in the middle
 * of something else).
 */
function askNetwork(ctx: ViewCtx): boolean {
  const w = ctx.wallet;
  return !w.hasVault && !w.hasWatchOnly && w.settings.network === 'testnet' && !ctx.app.signin && !ctx.app.pay;
}

/**
 * 0.11.0: "Use real Dogecoin or practise first?" instead of "testnet/mainnet". Real Dogecoin switches
 * this (empty) wallet to mainnet and, once the wallet exists, connects the free public service by itself
 * (the screen says so). Practise keeps the test network. Allowed only before any wallet exists
 * (chooseStartNetwork); switching an existing wallet still needs the typed MAINNET confirmation.
 */
export function startView(ctx: ViewCtx): void {
  const next = ctx.params.next === 'restore' ? 'restore' : 'create';
  const status = h('p', { class: 'form-status', role: 'alert' });
  const pick = async (network: WalletNetwork) => {
    const r = chooseStartNetwork(ctx.wallet.settings, network, ctx.wallet.hasVault || ctx.wallet.hasWatchOnly);
    if (!r.ok) {
      status.textContent = r.reason;
      return;
    }
    await ctx.wallet.saveSettings(r.settings);
    ctx.app.autoFree = network === 'mainnet';
    ctx.app.refreshChrome();
    if (next === 'restore') ctx.go('restore');
    else startCreate(ctx);
  };
  const choice = (id: string, title: string, text: string, ic: string, network: WalletNetwork, primary: boolean) =>
    h('button', { type: 'button', class: `choice${primary ? ' primary' : ''}`, id, onclick: () => void pick(network) },
      h('span', { class: 'choice-ic', 'aria-hidden': 'true' }, icon(ic)),
      h('span', { class: 'choice-t' }, h('strong', {}, title), h('span', { class: 'small' }, text)),
      icon('chevron', 'ic chev'),
    );
  append(
    ctx.main,
    screenHeader('Use real Dogecoin or practise first?', undefined, { label: 'Back', onClick: () => ctx.go('welcome') }),
    h('p', { class: 'lead' }, next === 'restore' ? 'Choose where the wallet you restore keeps its coins.' : 'You can change this later in More.'),
    h(
      'div',
      { class: 'choices', role: 'group', 'aria-label': 'Choose real or practice coins' },
      choice('start-real', 'Real Dogecoin', 'Coins with real value. Connects to a free public service, no account needed.', 'coin', 'mainnet', true),
      choice('start-practice', 'Practise first', 'Free test coins with no value. Try sending and receiving, then switch to real Dogecoin.', 'flask', 'testnet', false),
    ),
    status,
    h('p', { class: 'help-line center' }, 'The free service (BlockCypher) sees your addresses, never your keys. You can use your own server instead.'),
  );
}

export function seedView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  // 0.7.0: shown only from "Back up your wallet", after the PIN or password was entered again.
  if (!pending || pending.mode !== 'backup' || !pending.secret) return ctx.go(ctx.wallet.unlocked ? 'home' : 'welcome');
  const words = pending.words;
  const network = ctx.wallet.settings.network;
  const date = localDate(new Date());
  const list = h('ol', { class: 'seed-words', 'aria-label': `Recovery phrase, ${words.length} words` }, ...words.map((w, i) => h('li', {}, h('span', { class: 'i', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 'w' }, w))));
  // Print-only layout: hidden on screen, the only thing that prints from this screen (app.css @media print).
  const sheet = h(
    'section',
    { class: 'print-sheet', 'aria-hidden': 'true' },
    h('p', { class: 'ps-title' }, 'DogeJS Wallet recovery phrase'),
    h('p', { class: 'ps-meta' }, `Created ${date} · ${networkName(network)}`),
    h('ol', { class: 'ps-words' }, ...words.map((w, i) => h('li', {}, h('span', { class: 'ps-i' }, `${i + 1}.`), h('span', { class: 'ps-w' }, w)))),
    h('ol', { class: 'ps-steps' }, ...PHRASE_INSTRUCTIONS.map((t) => h('li', {}, t))),
  );
  const check = h('input', { type: 'checkbox', id: 'wrote-it' }) as HTMLInputElement;
  const cont = button('Continue to the check', () => {
    if (!check.checked) return;
    pending.quiz = pickQuizPositions(words.length, QUIZ_QUESTIONS);
    ctx.go('quiz');
  }, 'btn primary big');
  cont.disabled = true;
  check.addEventListener('change', () => (cont.disabled = !check.checked));
  const savedBox = h('div', { class: 'saved-slot' });
  const printBtn = h('button', { type: 'button', class: 'btn', id: 'phrase-print', onclick: () => ctx.app.doc.defaultView?.print() }, icon('print'), h('span', {}, 'Print'));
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
          savedBox.append(h('p', { class: 'form-status', role: 'status' }, 'The file could not be saved. Write the words down or print them instead.'));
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
              h('p', { class: 'saved-t', id: 'saved-t' }, 'File saved. Print it, then delete the file.'),
              h('p', { class: 'small muted' }, `Look for ${PHRASE_FILE_NAME} in your downloads. After printing, delete it and empty the trash.`),
              h('div', { class: 'check' }, done, h('label', { for: 'printed-deleted' }, 'I printed it and deleted the file')),
            ),
          ),
        );
      },
    },
    icon('file'),
    h('span', {}, 'Save a copy'),
  );
  append(
    ctx.main,
    screenHeader('Write down your recovery phrase', undefined, { label: 'Cancel', onClick: () => ctx.go('home') }),
    steps(BACKUP_STEPS, 0),
    h('p', { class: 'lead' }, `These ${words.length} words are the backup of your wallet. Keep them on paper, in order.`),
    list,
    h('div', { class: 'actions two phrase-actions' }, printBtn, saveBtn),
    savedBox,
    h(
      'ul',
      { class: 'tips' },
      h('li', {}, icon('lock'), h('span', {}, 'Keep the paper private: anyone who has these words can take your coins.')),
      h('li', {}, icon('print'), h('span', {}, 'Best: write the words down or print a paper copy. If you save a file, print it, then delete the file and empty the trash.')),
      h('li', {}, icon('eye'), h('span', {}, 'Never keep the words in cloud storage, email, chat or photos.')),
      h('li', {}, icon('info'), h('span', {}, 'After the check, the app no longer keeps the words. Your paper is the only copy.')),
    ),
    h('div', { class: 'check big' }, check, h('label', { for: 'wrote-it' }, 'I have these words on paper, in order.')),
    h('div', { class: 'actions stack' }, cont),
    sheet,
  );
}

export function quizView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  if (!pending || pending.mode !== 'backup' || !pending.quiz || !pending.secret) return ctx.go(ctx.wallet.unlocked ? 'home' : 'welcome');
  const positions = pending.quiz;
  const fields = positions.map((p) => field(`Word #${p + 1}`, h('input', { type: 'text', ...secretInputAttrs(), inputmode: 'text', class: 'word-input' }) as HTMLInputElement));
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, 'Check');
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
            ? 'Type the word from your paper.'
            : !englishWordlist.includes(typed)
              ? 'That is not one of the words a recovery phrase uses. Check the spelling on your paper.'
              : `That is a real word, but not word #${positions[i]! + 1}. Check you are reading the right number.`;
          setFieldError(f, msg);
        });
        if (!r.ok) {
          status.textContent = `Not quite: ${r.wrong.length} of ${positions.length} words do not match your phrase. Look at your paper again.`;
          const firstBad = fields.find((_f, i) => r.wrong.includes(positions[i]!));
          firstBad?.control.focus();
          return;
        }
        // 0.7.0: the wallet checks the answers again against the phrase in the vault, and only then
        // rewrites the vault without the phrase (the "backed up" state).
        submit.disabled = true;
        status.textContent = 'Saving. This takes a few seconds.';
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
    h('div', { class: 'actions stack' }, submit, button('Show the words again', () => ctx.go('seed'))),
  );
  ctx.onLeave(() => fields.forEach((f) => (f.control.value = '')));
  append(
    ctx.main,
    screenHeader('Check your words', undefined, { label: 'Back', onClick: () => ctx.go('seed') }),
    steps(BACKUP_STEPS, 1),
    h('p', { class: 'lead' }, `Type ${QUIZ_QUESTIONS} of the words from your paper. This confirms the backup before any coins depend on it. Letter case does not matter.`),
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
      h('h1', { tabindex: '-1' }, 'Your wallet is backed up'),
      h('p', { class: 'muted' }, 'Keep the paper somewhere safe and private. It is the only way to restore this wallet.'),
      h('div', { class: 'actions stack' }, button('Done', () => ctx.go('home'), 'btn primary big')),
    ),
  );
  (ctx.main.querySelector('h1') as HTMLElement).focus();
  ctx.announce('Your wallet is backed up.');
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
      screenHeader('Back up your wallet', undefined, { label: 'Home', onClick: () => ctx.go('home') }),
      h('div', { class: 'card done-card' }, h('div', { class: 'done-mark', 'aria-hidden': 'true' }, icon('check', 'ic big')), h('p', {}, 'This wallet is backed up. Your recovery phrase is on your paper; the app no longer keeps it.')),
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
  const lead = h('p', { class: 'lead' }, 'Your recovery phrase is 24 words. With them you can restore this wallet on any device if this one is lost. Write them on paper.');
  const why = h('ul', { class: 'tips' },
    h('li', {}, icon('clock'), h('span', {}, 'It takes about 3 minutes: the words, then a short check.')),
    h('li', {}, icon('eye'), h('span', {}, 'Make sure nobody can see your screen.')),
    w.settings.network === 'mainnet' ? h('li', {}, icon('shield'), h('span', {}, 'On mainnet, your receive address appears once the backup is done.')) : null,
  );
  append(ctx.main, screenHeader('Back up your wallet', undefined, { label: 'Home', onClick: () => ctx.go('home') }), steps(BACKUP_STEPS, 0), lead, why);
  ctx.main.append(secretPrompt(ctx, w.lockMethod === 'pin' ? 'Enter your PIN to show the words' : 'Enter your password to show the words', 'Show the words', reveal, status));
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
    if (err instanceof LockedOutError) return `Too many wrong PINs. Try again in ${waitText(err.waitMs)}.`;
    if (err instanceof VaultError && err.code === 'UNLOCK_FAILED') {
      if (w.lockMethod !== 'pin') return 'Wrong password.';
      return wrongPinText(await w.unlockLimit());
    }
    return userMessage(err);
  };
  if (w.lockMethod === 'pin') {
    const pad = pinPad({
      label: 'PIN keypad',
      onComplete: async (pin) => {
        pad.disable('Checking...');
        try {
          await run(pin);
        } catch (err) {
          if (!alive) return;
          const t = await failText(err);
          pad.enable();
          pad.fail(t);
          return;
        }
      },
    });
    ctx.onLeave(() => pad.destroy());
    return h('div', { class: 'card pin-card secret-card' }, h('p', { class: 'pin-prompt' }, title), pad.el, status);
  }
  const pass = field('Password', h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement);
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
          status.textContent = 'Enter your password.';
          return;
        }
        submit.disabled = true;
        status.textContent = 'Checking...';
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
    'Recovery phrase',
    h('textarea', { rows: 5, ...secretInputAttrs(), class: 'phrase-input' }) as HTMLTextAreaElement,
    '12, 15, 18, 21 or 24 words, separated by spaces. Letter case does not matter.',
  );
  const form = h(
    'form',
    {
      novalidate: true,
      class: 'card',
      onsubmit: (e: Event) => {
        e.preventDefault();
        const words = splitPhrase(area.control.value);
        if (![12, 15, 18, 21, 24].includes(words.length)) return setFieldError(area, `A recovery phrase has 12, 15, 18, 21 or 24 words. This has ${words.length}.`);
        const unknown = words.map((w, i) => (englishWordlist.includes(w) ? -1 : i + 1)).filter((i) => i > 0);
        if (unknown.length) return setFieldError(area, `Word${unknown.length > 1 ? 's' : ''} #${unknown.join(', #')} ${unknown.length > 1 ? 'are' : 'is'} not in the BIP39 English word list. Check the spelling.`);
        if (!validateMnemonic(words.join(' '))) return setFieldError(area, 'The words are real, but the phrase does not check out (its built-in checksum fails). A word may be wrong or out of order.');
        setFieldError(area, undefined);
        area.control.value = '';
        ctx.app.pending = { words, mode: 'restore' };
        ctx.go('pin');
      },
    },
    area.wrap,
    h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Continue')),
  );
  ctx.onLeave(() => (area.control.value = ''));
  append(
    ctx.main,
    screenHeader('Restore a wallet', undefined, { label: 'Back', onClick: () => ctx.go(ctx.wallet.hasVault ? 'unlock' : 'welcome') }),
    steps(RESTORE_STEPS, 0),
    h('p', { class: 'lead' }, 'Type your recovery phrase on a device you trust. It rebuilds your keys here and is not stored; only an encrypted seed is kept.'),
    form,
  );
}

export function passphraseView(ctx: ViewCtx): void {
  const pending = ctx.app.pending;
  if (!pending) return ctx.go('welcome');
  const p1 = field('Password', h('input', { type: 'password', autocomplete: 'new-password', minlength: MIN_PASSPHRASE_LENGTH }) as HTMLInputElement, `At least ${MIN_PASSPHRASE_LENGTH} characters. Five or more random words work well.`);
  const p2 = field('Type it again', h('input', { type: 'password', autocomplete: 'new-password' }) as HTMLInputElement);
  const meter = h('p', { class: 'meter', 'aria-live': 'polite' });
  const status = h('p', { class: 'form-status', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, pending.mode === 'create' ? 'Create wallet' : 'Restore wallet');
  p1.control.addEventListener('input', () => {
    const a = assessPassphrase(p1.control.value);
    meter.textContent = p1.control.value ? `Strength: ${a.strength.replace('-', ' ')}. ${a.tips[0] ?? ''}` : '';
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
        setFieldError(p2, p1.control.value === p2.control.value ? undefined : 'The two passwords are different.');
        if (!a.ok) meter.textContent = '';
        if (!a.ok || p1.control.value !== p2.control.value) return;
        submit.disabled = true;
        status.textContent = 'Encrypting. This takes a moment on purpose: it makes guessing your password slow.';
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
    screenHeader('Choose a password', undefined, { label: 'Back', onClick: () => ctx.go('pin') }),
    create ? null : steps(RESTORE_STEPS, 1),
    h('p', { class: 'lead' }, 'You type this password each time you open the wallet on this device. It never leaves this device.'),
    form,
    h('p', { class: 'help-line' }, 'A password cannot be reset. If you forget it, restore the wallet with your recovery phrase.'),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('pin') }, 'Use a PIN instead')),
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
  const prompt = h('p', { class: 'pin-prompt', id: 'pin-prompt' }, 'Enter a 6-digit PIN');
  const pad = pinPad({
    label: 'PIN keypad',
    onComplete: async (pin) => {
      if (first === undefined) {
        const c = checkPin(pin);
        if (!c.ok) {
          pad.fail(c.reason);
          return;
        }
        first = pin;
        pad.reset();
        prompt.textContent = 'Enter the same PIN again';
        ctx.announce('Enter the same PIN again.');
        return;
      }
      if (pin !== first) {
        first = undefined;
        prompt.textContent = 'Enter a 6-digit PIN';
        pad.fail('The two PINs were different. Choose your PIN again.');
        return;
      }
      pad.disable('Encrypting. This takes a few seconds on purpose: it makes guessing your PIN slow.');
      try {
        await ctx.wallet.createFromPhrase(pending.words.join(' '), pin, 'pin', { backupLater: create, fresh: create });
      } catch (err) {
        first = undefined;
        prompt.textContent = 'Enter a 6-digit PIN';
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
    screenHeader('Choose a PIN', undefined, { label: 'Back', onClick: () => ctx.go(create ? 'welcome' : 'restore') }),
    create ? null : steps(RESTORE_STEPS, 1),
    h('p', { class: 'lead' }, create ? 'Your wallet is made on this device. You enter this PIN each time you open it.' : 'You enter this PIN each time you open the wallet on this device.'),
    h('div', { class: 'card pin-card' }, prompt, pad.el),
    h('p', { class: 'help-line center' }, 'A PIN keeps other people who use this device out. For stronger protection, use a password.'),
    h('p', { class: 'center' }, h('button', { type: 'button', class: 'linkish', id: 'use-password', onclick: () => ctx.go('passphrase') }, 'Use a password instead (stronger)')),
  );
}

/** How long a community-server probe result is reused (0.7.0). */
const PROBE_CACHE_MS = 5 * 60_000;

/** Probe state of one community server on the "Connect your server" screen. */
type CommunityState = { kind: 'checking' } | { kind: 'blocked' } | ProbeResult;

function communityChip(st: CommunityState): HTMLElement {
  if ('kind' in st) return st.kind === 'checking' ? chip('Checking…', 'info') : chip('Not checked', 'info');
  if (st.state === 'online') return h('span', { class: 'chip ok cs-online' }, icon('check'), ' Online');
  if (st.state === 'wrong-network') return chip(`Not usable: ${st.network && st.network !== 'unknown' ? `serves ${st.network}` : 'unknown network'}`, 'info');
  return chip('Not answering right now', 'info');
}

/**
 * The community-server card (0.5.0): every built-in server for this network is probed when the
 * screen opens (reachable, answers in time, right network). Nothing is selected: only "Use this
 * server" connects one, through the same checks as a server you type in.
 */
export function communityCard(ctx: ViewCtx, servers: CommunityServer[], use: (url: string, report: (msg: string) => void) => Promise<void>, title = 'Community servers', ...extra: (Node | null)[]): HTMLElement {
  // extra[0] (optional) goes under the title, the rest at the end.
  const operators = [...new Set(servers.map((s) => s.operator))];
  return serverListCard(ctx, servers, use, {
    title,
    primary: title !== 'Community servers',
    quiet: `Run by volunteers at ${operators.join(', ')}. A server can see your addresses; it cannot move your coins.`,
    useLabel: 'Use this server',
    none: 'No community server is answering right now. You can add your own, or set this up later.',
    top: extra[0] ?? null,
    end: extra.slice(1),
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
    budget.textContent = st.nextAt > Date.now() + 2000 ? pausedText(st.nextAt) : hour ? `${hour.remaining} of ${hour.max} free requests left this hour.` : '';
  };
  drawBudget();
  const card = serverListCard(ctx, [{ url: PUBLIC_SERVICE_URL, operator: 'BlockCypher', origins: publicOrigins() }], use, {
    title: PUBLIC_SERVICE_NAME,
    primary,
    quiet: 'Free, no account or key. Limited to about 100 requests an hour from your connection. The service sees the addresses you look up; it cannot move your coins. Confirmations cannot be checked on this device with it.',
    useLabel: 'Use this',
    none: 'The free public service is not answering right now. You can use a community server, add your own, or set this up later.',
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
  return h('p', { class: 'help-line', id: 'no-free' }, 'There is no free public service for the test network. Use a community server, add your own, or set this up later.');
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
          online ? h('p', { class: 'small muted cs-tip' }, `Latest block ${(st as { tip: number }).tip}. Checked: it serves ${ctx.wallet.settings.network}.`) : null,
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
        if (alive) ctx.announce(`${s.operator} server: ${r.state === 'online' ? 'online' : 'not answering right now'}.`);
      });
    }
    draw();
  };
  const recheck = h('button', { type: 'button', class: 'btn small ghost cs-recheck', onclick: () => probeAll(true) }, icon('refresh'), h('span', {}, 'Check'));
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
    report('Saved. The app reloads to allow the new servers, then checks them before use. Unlock again afterwards.');
    ctx.env.reload();
    return true;
  }
  report(`Checking the server${urls.length > 1 ? 's' : ''}: network, then latest block...`);
  try {
    const tip = await ctx.wallet.testEndpoints(urls, q);
    report(`Connected to ${net}. Latest block: ${tip}.`);
  } catch (err) {
    report(`${userMessage(err)} Nothing was saved.`, true);
    return false;
  }
  await ctx.wallet.saveSettings(next);
  ctx.env.narrowConnect(origins);
  ctx.announce('Servers saved.');
  ctx.go(ctx.app.waitingRequestScreen() ?? 'home');
  return true;
}

export function endpointView(ctx: ViewCtx): void {
  const s = ctx.wallet.settings;
  const net = s.network;
  const firstRun = ctx.params.firstRun === true;
  const area = field(
    `Server URLs (${net}), one per line`,
    h('textarea', { rows: 3, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', inputmode: 'url', placeholder: 'https://your-electrs-doge.example.com' }) as HTMLTextAreaElement,
    'An Esplora-style indexer such as electrs-doge. https:// only; plain http:// is allowed for localhost and 127.0.0.1 (a server on this machine).',
  );
  area.control.value = s.endpoints[net].join('\n');
  const quorumSel = h('select', {}) as HTMLSelectElement;
  const quorum = field('How many servers must agree', quorumSel, 'With 2 or more, the servers must give the same answers about your addresses, coins and history. If they do not, the wallet stops and tells you instead of guessing.');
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
  const submit = h('button', { type: 'submit', class: 'btn primary big' }, 'Check and save');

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
    screenHeader('Connect your server', undefined, firstRun ? undefined : ctx.params.from === 'home' ? { label: 'Home', onClick: () => ctx.go('home') } : ctx.params.from === 'payreq' ? { label: 'Back', onClick: () => ctx.go('payreq') } : { label: 'More', onClick: () => ctx.go('settings', { section: 'servers' }) }),
    h('p', { class: 'lead' }, `The wallet reads your addresses and coins from an indexer, and sends your signed payments through it (${net === 'mainnet' ? 'Dogecoin mainnet' : 'Dogecoin testnet'}).`),
    free,
    community,
    h('h2', { class: 'sec-t own-t' }, community ? 'Or use your own server' : 'Your server'),
    form,
    firstRun
      ? h('div', { class: 'actions stack later' }, h('button', { type: 'button', class: 'btn ghost', id: 'setup-later', onclick: () => ctx.go('home') }, 'Set up later'))
      : null,
    h(
      'details',
      { class: 'help card' },
      h('summary', {}, 'What a server can and cannot do'),
      h(
        'ul',
        { class: 'plain small' },
        h('li', {}, h('strong', {}, 'Checked first. '), `It must show it serves ${net} (its first block must match). A server on another network is refused.`),
        h('li', {}, h('strong', {}, 'Reports your balance. '), 'Use one you trust, or several run by different people. With several, they must agree.'),
        h('li', {}, h('strong', {}, 'Cannot move coins or change a fee. '), 'Payments are built, checked and signed on this device.'),
        h('li', {}, h('strong', {}, 'Sees your addresses. '), 'The server learns which addresses you ask about, and your IP address.'),
      ),
    ),
  );
}

export function watchView(ctx: ViewCtx): void {
  const fileInput = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
  const fileField = field('Watch-only file', fileInput, 'A dogejs-watch-only file, made under Settings on the device that has your keys.');
  const status = h('p', { class: 'form-status', role: 'alert' });
  const load = async (text: string) => {
    status.textContent = 'Checking the file...';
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
      status.textContent = 'That file could not be read.';
    }
  });
  append(
    ctx.main,
    screenHeader('Set up watch-only', undefined, { label: 'Back', onClick: () => ctx.go('welcome') }),
    h('p', { class: 'lead' }, 'A watch-only wallet shows the balance and addresses of an account and prepares unsigned payment files. It holds no keys.'),
    h('div', { class: 'card' }, fileField.wrap, status),
    h('p', { class: 'help-line' }, 'The file holds an extended public key: it reveals your addresses and balance, so keep it private.'),
    ctx.wallet.settings.network === 'testnet' ? h('p', { class: 'help-line' }, 'For a mainnet account, switch to mainnet first. ', h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('mainnet') }, 'Switch to mainnet')) : null,
  );
}
