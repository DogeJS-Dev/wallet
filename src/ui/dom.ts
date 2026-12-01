import { isEnglishFallback, t } from '../lib/i18n.js';
/**
 * DOM helpers. Text is always set with text nodes (never innerHTML), so nothing from a server or
 * from user input can become markup or script. Event handlers are attached with addEventListener
 * (the CSP forbids inline handlers).
 */

type Child = Node | string | number | null | undefined | false;
type AttrValue = string | number | boolean | undefined | null | ((e: Event) => void);

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, AttrValue> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (k === 'text') {
      el.textContent = String(v);
    } else if (k === 'value' && 'value' in el) {
      (el as HTMLInputElement).value = String(v);
    } else if (typeof v === 'function') {
      throw new TypeError(`Unexpected function for attribute ${k}`);
    } else {
      el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, ...children);
  return el;
}

export function append(el: Element, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (typeof c === 'string' && isEnglishFallback(c)) {
      // 0.14.0: a string the chosen language does not have yet (held back for review) is shown in English,
      // marked as English (screen readers, hyphenation, fonts) and kept left to right inside a right-to-left page.
      el.append(enFallback(c));
      continue;
    }
    el.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

/** 0.14.0: English text inside a translated page. retranslate() keeps the marks right after a language switch. */
export function enFallback(text: string): HTMLElement {
  const s = document.createElement('span');
  s.className = 'en-fallback';
  s.lang = 'en';
  s.dir = 'ltr';
  s.append(document.createTextNode(text));
  return s;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attrs: Record<string, string | number> = {}, ...children: Element[]): SVGElement {
  const el = document.createElementNS(SVG_NS, tag) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(c);
  return el;
}

/** Removes all children (and so all text they held) from an element. */
export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

let uid = 0;
export function nextId(prefix: string): string {
  uid += 1;
  return `${prefix}-${uid}`;
}

/** A labelled form field. Returns the wrapper and the control. */
export function field<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(label: string, control: T, hint?: string): { wrap: HTMLElement; control: T; error: HTMLElement } {
  const id = control.id || nextId('f');
  control.id = id;
  const error = h('p', { class: 'field-error', id: `${id}-err`, hidden: true });
  const hintEl = hint ? h('p', { class: 'hint', id: `${id}-hint` }, hint) : null;
  const describedBy = [hint ? `${id}-hint` : '', `${id}-err`].filter(Boolean).join(' ');
  control.setAttribute('aria-describedby', describedBy);
  const wrap = h('div', { class: 'field' }, h('label', { for: id }, label), hintEl, control, error);
  return { wrap, control, error };
}

export function setFieldError(f: { control: HTMLElement; error: HTMLElement }, message: string | undefined): void {
  if (message) {
    f.error.textContent = message;
    f.error.hidden = false;
    f.control.setAttribute('aria-invalid', 'true');
  } else {
    f.error.textContent = '';
    f.error.hidden = true;
    f.control.removeAttribute('aria-invalid');
  }
}

/** Inputs that may hold secrets: no autocomplete, no spellcheck/autocorrect (which can send text to a cloud service). */
export function secretInputAttrs(): Record<string, string> {
  return { autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', 'data-lpignore': 'true', 'data-1p-ignore': 'true' };
}

export function button(text: string, onClick: (e: Event) => void, cls = 'btn'): HTMLButtonElement {
  return h('button', { type: 'button', class: cls, onclick: onClick }, text);
}

export function note(kind: 'info' | 'warn' | 'danger', ...children: Child[]): HTMLElement {
  return h(
    'div',
    { class: `note ${kind}`, ...(kind === 'danger' ? { role: 'note' } : {}) },
    icon(kind === 'info' ? 'info' : 'warn', 'ic note-ic'),
    h('div', { class: 'note-body' }, ...children),
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Hidden user name field for password forms (lets password managers file the passphrase under a name; Chrome asks for it). */
export function usernameField(): HTMLInputElement {
  return h('input', { type: 'text', name: 'username', autocomplete: 'username', value: 'DogeJS Wallet', hidden: true, 'aria-hidden': 'true', tabindex: '-1', readonly: true }) as HTMLInputElement;
}

/* ---------------------------------------------------------------- 0.2.0 helpers */

/** Short-lived message ("Address copied"). Announced politely by the #toasts live region. */
export function toast(text: string, kind: 'ok' | 'warn' = 'ok'): void {
  const box = document.getElementById('toasts');
  if (!box) return;
  const tq = h('div', { class: `toast ${kind}` }, text);
  box.append(tq);
  setTimeout(() => tq.classList.add('out'), 3200);
  setTimeout(() => tq.remove(), 3800);
}

/** Offers `text` as a file download (a Blob URL, revoked right after). Never used for secrets. */
export function saveFile(name: string, text: string, type = 'application/json'): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = h('a', { href: url, download: name, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return true;
  } catch {
    return false;
  }
}

/**
 * 0.5.0: the ONE download that may hold a secret: the recovery phrase file the user asked for with
 * "Save a copy". The Blob exists only in memory for this call; its URL is revoked right after the
 * click (the download has started by then), and nothing is kept, stored or sent. Callers: the
 * recovery phrase screen only (test/ui-secrets.test.ts checks this).
 */
export function saveSecretFile(name: string, text: string): boolean {
  let url: string | undefined;
  try {
    url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = h('a', { href: url, download: name, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    return true;
  } catch {
    return false;
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}

/** Reads a chosen file as text, refusing large ones. */
export async function readFileText(file: File, maxBytes = 16_000_000): Promise<string> {
  if (file.size > maxBytes) throw new Error('That file is too large.');
  return file.text();
}

/** Moves focus to the first h2 of a step (and announces it), so a screen reader follows a multi-step flow. */
export function focusStep(box: HTMLElement, announce: (text: string) => void): void {
  const h2 = box.querySelector('h2');
  if (!h2) return;
  h2.setAttribute('tabindex', '-1');
  (h2 as HTMLElement).focus();
  announce(h2.textContent ?? '');
}

/** Progress steps for multi-step flows: a caption ("Step 2 of 4 · Amount") over a thin segmented bar. */
export function steps(labels: readonly string[], current: number): HTMLElement {
  return h(
    'div',
    { class: 'stepper' },
    h('p', { class: 'steps-cap', 'aria-hidden': 'true' }, t('ui.stepOf', { v: current + 1, count: labels.length }), h('span', { class: 'steps-now' }, labels[current] ?? '')),
    h(
      'ol',
      { class: 'steps', 'aria-label': t('ui.stepOf', { v: current + 1, count: labels.length }) },
      ...labels.map((l, i) =>
        h('li', { class: i < current ? 'done' : i === current ? 'now' : '', ...(i === current ? { 'aria-current': 'step' } : {}) }, h('span', { class: 'n', 'aria-hidden': 'true' }, String(i + 1)), h('span', { class: 't' }, l)),
      ),
    ),
  );
}

const ICONS: Record<string, string> = {
  in: 'M12 4v12m0 0-5-5m5 5 5-5M5 20h14',
  out: 'M12 20V8m0 0-5 5m5-5 5 5M5 4h14',
  self: 'M4 12h16m-4-4 4 4-4 4M8 8 4 12l4 4',
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  warn: 'M12 9v4m0 4h.01M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  check: 'm5 12 4.5 4.5L19 7',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  share: 'M12 3v12m0-12-4 4m4-4 4 4M5 13v6h14v-6',
  file: 'M7 3h7l5 5v13H7zM14 3v5h5',
  key: 'M14 10a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm0 0h7m-3 0v3m-3-3v2',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-2-1.2L14.5 3h-5l-.4 2.6a7.6 7.6 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 2 1.2l.4 2.6h5l.4-2.6a7.6 7.6 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z',
  sign: 'M4 20h4L19 9l-4-4L4 16v4Zm9-13 4 4',
  scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  back: 'm14.5 6-6 6 6 6',
  chevron: 'm9.5 6 6 6-6 6',
  info: 'M12 11v5m0-8h.01M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  shield: 'M12 3 5 6v5c0 4.4 3 8.3 7 10 4-1.7 7-5.6 7-10V6l-7-3Z',
  server: 'M4 5h16v6H4zM4 13h16v6H4zM8 8h.01M8 16h.01',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-9-9h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3Z',
  phone: 'M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm3 15h2',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Zm9.5 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  plus: 'M12 5v14M5 12h14',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.3a3.5 3.5 0 0 1 0 6.4M21 20c0-2.6-1.6-4.8-4-5.6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-14v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  usb: 'M9 3h6v5H9zM7 8h10v6a5 5 0 0 1-10 0V8Zm5 11v2',
  badge: 'm8.5 12 2.5 2.5 4.5-5M12 3l2.3 1.7 2.8-.1.9 2.7 2.3 1.6-.9 2.7.9 2.7-2.3 1.6-.9 2.7-2.8-.1L12 21l-2.3-1.7-2.8.1-.9-2.7-2.3-1.6.9-2.7-.9-2.7 2.3-1.6.9-2.7 2.8.1L12 3Z',
  backspace: 'M9 5h11v14H9l-6-7 6-7Zm3 4 5 6m0-6-5 6',
  coin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-2-13h3a3 3 0 0 1 0 6h-3V8Zm0 0v8h3m-4.5-4h4',
  flask: 'M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3M7.5 15h9',
  eyeoff: 'M3 3l18 18M10.6 5.6A10 10 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-3 3.7M6.6 6.6A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5a9.6 9.6 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Zm5-2 4.5 4.5',
  download: 'M12 4v11m0 0-4-4m4 4 4-4M5 20h14',
  expand: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  print: 'M7 9V3h10v6M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2M7 14h10v7H7z',
};

/** A small line icon (decorative: aria-hidden). */
export function icon(name: keyof typeof ICONS | string, cls = 'ic'): SVGElement {
  return svg(
    'svg',
    { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    svg('path', { d: ICONS[name] ?? '' }),
  );
}

/** A labelled value chip ("Pending", "Confirmed"). The text carries the meaning; colour only helps. */
export function chip(text: string, kind: 'ok' | 'wait' | 'bad' | 'info' = 'info'): HTMLElement {
  return h('span', { class: `chip ${kind}` }, text);
}

/** A "key: value" row list. */
export function rows(pairs: readonly (readonly [string, string | Node, string?] | null | false)[]): HTMLElement {
  const dl = h('dl', { class: 'rows' });
  for (const p of pairs) {
    if (!p) continue;
    // 0.14.0: a plain-text value is a <bdi>, so "50.00 DOGE" reads the same in a right-to-left row.
    dl.append(h('div', { class: `row ${p[2] ?? ''}` }, h('dt', {}, p[0]), h('dd', {}, typeof p[1] === 'string' ? h('bdi', {}, p[1]) : p[1])));
  }
  return dl;
}

/** An empty / loading / offline / error state box. */
export function stateBox(kind: 'empty' | 'loading' | 'offline' | 'error', title: string, ...body: Child[]): HTMLElement {
  return h('div', { class: `state-box ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, kind === 'loading' ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : null, h('p', { class: 'state-title' }, title), ...body);
}

/** A tappable row in a grouped list: icon, label, optional value on the right, chevron. */
export function listRow(label: string, onClick: () => void, opts: { icon?: string; value?: string | Node; danger?: boolean; id?: string } = {}): HTMLElement {
  return h(
    'li',
    {},
    h(
      'button',
      { type: 'button', class: `list-row${opts.danger ? ' danger' : ''}`, onclick: onClick, ...(opts.id ? { id: opts.id } : {}) },
      opts.icon ? h('span', { class: 'list-ic' }, icon(opts.icon)) : null,
      // 0.14.0: label and value share one line when they fit; a long translated pair puts the value on its own
      // line (end-aligned) instead of squeezing both into narrow hyphenated columns.
      h(
        'span',
        { class: 'list-tv' },
        h('span', { class: 'list-t' }, label),
        opts.value !== undefined ? h('span', { class: 'list-v' }, typeof opts.value === 'string' ? h('bdi', {}, opts.value) : opts.value) : null,
      ),
      icon('chevron', 'ic chev'),
    ),
  );
}

/** A titled group of list rows (settings style). */
export function listGroup(title: string | null, ...items: (HTMLElement | null | false)[]): HTMLElement {
  return h('section', { class: 'group' }, title ? h('h2', { class: 'group-t' }, title) : null, h('ul', { class: 'list' }, ...items));
}

/** A calm inline state card: an icon, a title, one sentence, and up to two actions. */
export function stateCard(kind: 'bad' | 'warn' | 'info', title: string, text: Child, ...actions: Child[]): HTMLElement {
  return h(
    'section',
    { class: `state-card ${kind}`, role: kind === 'bad' ? 'alert' : 'status' },
    h('span', { class: 'state-ic' }, icon(kind === 'info' ? 'info' : 'warn')),
    h('div', { class: 'state-main' }, h('h2', { class: 'state-t' }, title), typeof text === 'string' ? h('p', {}, text) : text, actions.some(Boolean) ? h('div', { class: 'state-actions' }, ...actions) : null),
  );
}
