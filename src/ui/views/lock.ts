/**
 * 0.5.0: change how the wallet is locked (More > PIN and password): change the PIN, switch to a
 * password, switch to a PIN, or change the password. The current PIN or password is checked first
 * (a PIN through the attempt limiter), then the new one is chosen; the seed is encrypted again with
 * it and replaces the stored vault. The keys stay unlocked in memory throughout.
 */
import { userMessage } from '../../lib/errors.js';
import { assessPassphrase, MIN_PASSPHRASE_LENGTH } from '../../lib/passphrase.js';
import { checkPin } from '../../lib/pin.js';
import type { VaultMethod } from '../../lib/vault.js';
import { LockedOutError } from '../../lib/wallet.js';
import { waitText } from '../../lib/limiter.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, clear, field, h, setFieldError, toast, usernameField } from '../dom.js';
import { pinPad, type PinPad } from '../keypad.js';
import { wrongPinText } from './main.js';
import { lazy, t } from '../../lib/i18n.js';

export type LockAction = 'change-pin' | 'to-password' | 'to-pin' | 'change-password';

const TITLES: Record<LockAction, string> = lazy(() => ({
  'change-pin': t('lock.changePin'),
  'to-password': t('lock.switchToAPassword'),
  'to-pin': t('lock.switchToAPin'),
  'change-password': t('lock.changePassword'),
}));

export function lockView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const current: VaultMethod = w.lockMethod ?? 'passphrase';
  const raw = ctx.params.action;
  const action: LockAction = raw === 'change-pin' || raw === 'to-password' || raw === 'to-pin' || raw === 'change-password' ? raw : current === 'pin' ? 'change-pin' : 'to-pin';
  const target: VaultMethod = action === 'change-pin' || action === 'to-pin' ? 'pin' : 'passphrase';
  const back = () => ctx.go('settings', { section: 'lock' });
  const box = h('div', {});
  const pads: PinPad[] = [];
  const fields: HTMLInputElement[] = [];
  let oldSecret: string | undefined;
  ctx.onLeave(() => {
    oldSecret = undefined;
    for (const p of pads.splice(0)) p.destroy();
    for (const f of fields) f.value = '';
  });
  const dropPads = () => {
    for (const p of pads.splice(0)) p.destroy();
  };

  const finish = async (next: string, report: (m: string) => void): Promise<boolean> => {
    report(target === 'pin' ? t('lock.encryptingWithTheNew2') : t('lock.encryptingWithTheNew'));
    try {
      await w.changeLock(oldSecret ?? '', next, target);
    } catch (e) {
      report(userMessage(e));
      return false;
    }
    oldSecret = undefined;
    toast(target === 'pin' ? (action === 'change-pin' ? t('lock.pinChanged') : t('lock.theWalletNowOpens2')) : action === 'change-password' ? t('lock.passwordChanged') : t('lock.theWalletNowOpens'));
    back();
    return true;
  };

  /** Step 2: choose the new secret. */
  const stepNew = () => {
    dropPads();
    clear(box);
    if (target === 'pin') {
      let first: string | undefined;
      const prompt = h('p', { class: 'pin-prompt' }, t('lock.enterANew6'));
      const pad = pinPad({
        label: t('lock.newPinKeypad'),
        onComplete: async (pin) => {
          if (first === undefined) {
            const c = checkPin(pin);
            if (!c.ok) return pad.fail(c.reason);
            first = pin;
            pad.reset();
            prompt.textContent = t('lock.enterTheNewPin2');
            ctx.announce(t('lock.enterTheNewPin'));
            return;
          }
          if (pin !== first) {
            first = undefined;
            prompt.textContent = t('lock.enterANew6');
            return pad.fail(t('lock.theTwoPinsWere'));
          }
          pad.disable();
          const ok = await finish(pin, (m) => pad.say(m));
          if (!ok) {
            first = undefined;
            prompt.textContent = t('lock.enterANew6');
            pad.enable();
            pad.reset();
          }
        },
      });
      pads.push(pad);
      append(box, h('div', { class: 'card pin-card' }, prompt, pad.el), h('p', { class: 'help-line center' }, t('lock.aPinKeepsOther')));
      return;
    }
    const p1 = field(t('lock.newPassword'), h('input', { type: 'password', autocomplete: 'new-password', minlength: MIN_PASSPHRASE_LENGTH }) as HTMLInputElement, t('lock.atLeastCharactersFive', { MIN_PASSPHRASE_LENGTH }));
    const p2 = field(t('lock.typeItAgain'), h('input', { type: 'password', autocomplete: 'new-password' }) as HTMLInputElement);
    fields.push(p1.control, p2.control);
    const meter = h('p', { class: 'meter', 'aria-live': 'polite' });
    const status = h('p', { class: 'form-status', role: 'alert' });
    p1.control.addEventListener('input', () => {
      const a = assessPassphrase(p1.control.value);
      meter.textContent = p1.control.value ? t('lock.strength', { replace: a.strength.replace('-', ' '), v: a.tips[0] ?? '' }) : '';
    });
    const submit = h('button', { type: 'submit', class: 'btn primary big' }, t('lock.savePassword'));
    append(
      box,
      h(
        'form',
        {
          novalidate: true,
          class: 'card',
          onsubmit: async (e: Event) => {
            e.preventDefault();
            const a = assessPassphrase(p1.control.value);
            setFieldError(p1, a.ok ? undefined : a.tips[0]);
            setFieldError(p2, p1.control.value === p2.control.value ? undefined : t('lock.theTwoPasswordsAre'));
            if (!a.ok || p1.control.value !== p2.control.value) return;
            submit.disabled = true;
            const ok = await finish(p1.control.value, (m) => (status.textContent = m));
            if (!ok) submit.disabled = false;
          },
        },
        usernameField(),
        p1.wrap,
        p2.wrap,
        meter,
        status,
        h('div', { class: 'actions stack' }, submit),
      ),
    );
    p1.control.focus();
  };

  /** Step 1: prove the current secret. */
  const stepCurrent = () => {
    clear(box);
    if (current === 'pin') {
      const pad = pinPad({
        label: t('lock.currentPinKeypad'),
        onComplete: async (pin) => {
          pad.disable(t('lock.checking'));
          try {
            await w.verifyLock(pin);
          } catch (e) {
            pad.enable();
            if (e instanceof LockedOutError) {
              pad.reset();
              pad.disable(t('limiter.tooManyWrongPins', { waitText: waitText(e.waitMs) }));
              return;
            }
            return pad.fail(wrongPinText(await w.unlockLimit()));
          }
          oldSecret = pin;
          pad.ok();
          setTimeout(stepNew, 300);
        },
      });
      pads.push(pad);
      append(box, h('div', { class: 'card pin-card' }, h('p', { class: 'pin-prompt' }, t('lock.enterYourCurrentPin')), pad.el));
      return;
    }
    const pass = field(t('lock.currentPassword'), h('input', { type: 'password', autocomplete: 'current-password' }) as HTMLInputElement);
    fields.push(pass.control);
    const status = h('p', { class: 'form-status', role: 'alert' });
    const submit = h('button', { type: 'submit', class: 'btn primary big' }, t('lock.continue'));
    append(
      box,
      h(
        'form',
        {
          novalidate: true,
          class: 'card',
          onsubmit: async (e: Event) => {
            e.preventDefault();
            if (!pass.control.value) return void (status.textContent = t('lock.enterYourCurrentPassword'));
            submit.disabled = true;
            status.textContent = t('lock.checking');
            try {
              await w.verifyLock(pass.control.value);
            } catch (err) {
              submit.disabled = false;
              pass.control.value = '';
              status.textContent = userMessage(err);
              return;
            }
            oldSecret = pass.control.value;
            pass.control.value = '';
            stepNew();
          },
        },
        usernameField(),
        pass.wrap,
        status,
        h('div', { class: 'actions stack' }, submit),
      ),
    );
    pass.control.focus();
  };

  append(
    ctx.main,
    screenHeader(TITLES[action], undefined, { label: t('ledger.back'), onClick: back }),
    h('p', { class: 'lead' }, target === 'pin' ? t('lock.afterThisYouOpen2') : t('lock.afterThisYouOpen')),
    box,
  );
  stepCurrent();
}
