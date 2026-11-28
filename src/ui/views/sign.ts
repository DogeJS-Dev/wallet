/** Message signing with a clear preview of exactly what is signed. Works offline. */

import { previewMessage, MAX_MESSAGE_LENGTH } from '../../lib/message.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, clear, copyText, field, h, note, setFieldError, toast } from '../dom.js';

export function signView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const box = h('div', {});
  let state: { message: string; index: number } = { message: '', index: 0 };

  const formStep = () => {
    clear(box);
    const sel = h('select', {}) as HTMLSelectElement;
    for (const r of w.receiveList()) sel.append(h('option', { value: String(r.address.index) }, `#${r.address.index} ${r.address.address}${r.used ? '' : ' (unused)'}`));
    sel.value = String(state.index);
    const addr = field('Sign with address', sel, 'The site asking for a signature usually tells you which address to use.');
    const msg = field('Text to sign', h('textarea', { rows: 6, maxlength: MAX_MESSAGE_LENGTH, autocomplete: 'off', spellcheck: 'false' }) as HTMLTextAreaElement, 'Paste the exact text, for example a "Sign in with Doge" challenge.');
    msg.control.value = state.message;
    append(box, 
      h(
        'form',
        {
          novalidate: true,
          class: 'card',
          onsubmit: (e: Event) => {
            e.preventDefault();
            state = { message: msg.control.value, index: Number(sel.value) };
            try {
              previewMessage(state.message);
            } catch (err) {
              return setFieldError(msg, (err as Error).message);
            }
            previewStep();
          },
        },
        addr.wrap,
        msg.wrap,
        h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Preview')),
      ),
      h('p', { class: 'help-line' }, 'A signature shows that the owner of this address approved the text. Only sign text you understand and expected to sign. Signing never moves coins.'),
    );
  };

  const previewStep = () => {
    clear(box);
    const p = previewMessage(state.message);
    const address = w.account.derive(0, state.index).address;
    const ack = h('input', { type: 'checkbox', id: 'sign-ack' }) as HTMLInputElement;
    const signBtn = button('Sign', () => {
      if (!ack.checked) return;
      try {
        const r = w.signMessage(p.message, state.index);
        resultStep(r.signature, r.address);
      } catch (e) {
        toast(e instanceof Error && /watch-only/.test(e.message) ? 'This watch-only wallet cannot sign.' : 'Signing failed.', 'warn');
      }
    }, 'btn primary big');
    signBtn.disabled = true;
    ack.addEventListener('change', () => (signBtn.disabled = !ack.checked));
    append(box, 
      h('h2', {}, 'This is exactly what you sign'),
      h('div', { class: 'card' }, h('pre', { class: 'message-preview', 'aria-label': 'Message to sign' }, p.visible), h('p', { class: 'small muted' }, `${p.lines} line${p.lines === 1 ? '' : 's'}, ${p.bytes} bytes. Signed by `, h('span', { class: 'mono' }, address), '.')),
      h('p', { class: 'help-line' }, 'Check that the site name and the nonce are what you expect.'),
      ...p.warnings.map((t) => note('warn', t)),
      h('div', { class: 'check big' }, ack, h('label', { for: 'sign-ack' }, 'I read all of it and I want to sign it.')),
      h('div', { class: 'actions stack' }, signBtn, button('Edit', formStep, 'btn ghost')),
    );
    box.querySelector('h2')?.setAttribute('tabindex', '-1');
    (box.querySelector('h2') as HTMLElement | null)?.focus();
  };

  const resultStep = (signature: string, address: string) => {
    clear(box);
    const out = h('textarea', { rows: 3, readonly: true, class: 'mono', 'aria-label': 'Signature' }) as HTMLTextAreaElement;
    out.value = signature;
    append(box, 
      h('h2', {}, 'Signed'),
      h('div', { class: 'card' }, h('p', { class: 'label' }, 'Address'), h('p', { class: 'mono small' }, address), h('p', { class: 'label' }, 'Signature (base64, Dogecoin Core format)'), out),
      h('div', { class: 'actions stack' }, button('Copy signature', async () => toast((await copyText(signature)) ? 'Signature copied.' : 'Copy failed: select it and copy.'), 'btn primary'), button('Sign another', () => {
        state = { message: '', index: state.index };
        formStep();
      })),
    );
    box.querySelector('h2')?.setAttribute('tabindex', '-1');
    (box.querySelector('h2') as HTMLElement | null)?.focus();
  };

  ctx.onLeave(() => (state = { message: '', index: 0 }));
  append(ctx.main, screenHeader('Sign a message', undefined, { label: 'More', onClick: () => ctx.go('settings') }), box);
  formStep();
}
