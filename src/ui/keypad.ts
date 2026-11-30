/**
 * The 6-digit PIN keypad (0.5.0): six dots that fill, large round keys 1-9, 0 and delete, and the
 * hardware keyboard (digits, Backspace, Delete). The digits live only in this closure; they are
 * never written to an input element, the DOM, a URL or storage. The pad calls `onComplete` on the
 * sixth digit (no submit button) and clears itself.
 */
import { h, icon } from './dom.js';
import { t } from '../lib/i18n.js';

export interface PinPad {
  el: HTMLElement;
  /** Shake, show the message, clear the dots. */
  fail: (message: string) => void;
  /** Green check in place of the dots. */
  ok: () => void;
  /** Shows a calm line under the dots (prompt or error), without shaking. */
  say: (message: string, kind?: 'info' | 'bad') => void;
  /** Keys off (with an optional line), for a running check or a wait. */
  disable: (message?: string) => void;
  enable: () => void;
  /** Clears the dots (and the typed digits). */
  reset: () => void;
  /** Removes the keyboard listener and forgets the digits. Call when leaving the screen. */
  destroy: () => void;
}

export const PIN_DIGITS = 6;

export function pinPad(opts: { label: string; onComplete: (pin: string) => void; doc?: Document }): PinPad {
  const doc = opts.doc ?? document;
  let digits: string[] = [];
  let disabled = false;
  const dots = Array.from({ length: PIN_DIGITS }, () => h('span', { class: 'pin-dot' }));
  const dotRow = h('div', { class: 'pin-dots', 'aria-hidden': 'true' }, ...dots);
  const okMark = h('span', { class: 'pin-ok', 'aria-hidden': 'true', hidden: true }, icon('check'));
  const count = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const msg = h('p', { class: 'pin-msg', role: 'status', 'aria-live': 'polite' });
  const keys: HTMLButtonElement[] = [];
  const key = (d: string) => {
    const b = h('button', { type: 'button', class: 'pin-key', 'data-digit': d, onclick: () => press(d) }, d) as HTMLButtonElement;
    keys.push(b);
    return b;
  };
  const del = h('button', { type: 'button', class: 'pin-key del', 'aria-label': t('keypad.deleteLastDigit'), onclick: () => back() }, icon('backspace')) as HTMLButtonElement;
  keys.push(del);
  const grid = h('div', { class: 'pin-keys' }, ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(key), h('span', { class: 'pin-gap', 'aria-hidden': 'true' }), key('0'), del);
  const el = h('div', { class: 'pinpad', role: 'group', 'aria-label': opts.label }, h('div', { class: 'pin-top' }, dotRow, okMark), msg, count, grid);

  const draw = () => {
    dots.forEach((d, i) => d.classList.toggle('on', i < digits.length));
    count.textContent = digits.length ? t('keypad.ofDigitsEntered', { count: digits.length, PIN_DIGITS }) : '';
  };
  const press = (d: string) => {
    if (disabled || digits.length >= PIN_DIGITS) return;
    if (msg.dataset.kind === 'bad') say('');
    digits.push(d);
    draw();
    if (digits.length === PIN_DIGITS) {
      const pin = digits.join('');
      digits = [];
      // Dots stay full while the caller checks the PIN.
      opts.onComplete(pin);
    }
  };
  const back = () => {
    if (disabled || digits.length === 0) return;
    digits.pop();
    draw();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const tq = e.target as HTMLElement | null;
    if (tq && (tq.tagName === 'INPUT' || tq.tagName === 'TEXTAREA' || tq.tagName === 'SELECT')) return;
    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      press(e.key);
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      back();
    }
  };
  doc.addEventListener('keydown', onKey);
  const say = (text: string, kind: 'info' | 'bad' = 'info') => {
    msg.textContent = text;
    msg.dataset.kind = kind;
  };
  const setKeys = (off: boolean) => {
    disabled = off;
    for (const k of keys) k.disabled = off;
    el.classList.toggle('off', off);
  };
  const pad: PinPad = {
    el,
    fail: (text) => {
      digits = [];
      dotRow.classList.remove('shake');
      // Restart the animation (reflow), then clear the dots once it has played.
      void dotRow.offsetWidth;
      dotRow.classList.add('shake');
      setTimeout(() => {
        dotRow.classList.remove('shake');
        draw();
      }, 450);
      say(text, 'bad');
    },
    ok: () => {
      digits = [];
      dotRow.hidden = true;
      okMark.hidden = false;
      setKeys(true);
      say('');
    },
    say,
    disable: (text) => {
      setKeys(true);
      if (text !== undefined) say(text, 'info');
    },
    enable: () => setKeys(false),
    reset: () => {
      digits = [];
      dotRow.hidden = false;
      okMark.hidden = true;
      draw();
    },
    destroy: () => {
      digits = [];
      doc.removeEventListener('keydown', onKey);
    },
  };
  draw();
  return pad;
}
