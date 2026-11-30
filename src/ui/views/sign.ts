/** Message signing with a clear preview of exactly what is signed. Works offline. */

import { previewMessage, MAX_MESSAGE_LENGTH } from '../../lib/message.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, clear, copyText, field, h, note, setFieldError, toast } from '../dom.js';
import { t } from '../../lib/i18n.js';

export function signView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const box = h('div', {});
  let state: { message: string; index: number } = { message: '', index: 0 };

  const formStep = () => {
    clear(box);
    const sel = h('select', {}) as HTMLSelectElement;
    for (const r of w.receiveList()) sel.append(h('option', { value: String(r.address.index) }, `#${r.address.index} ${r.address.address}${r.used ? '' : ' (unused)'}`));
    sel.value = String(state.index);
    const addr = field(t('sign.signWithAddress'), sel, t('sign.theSiteAskingFor'));
    const msg = field(t('sign.textToSign'), h('textarea', { rows: 6, maxlength: MAX_MESSAGE_LENGTH, autocomplete: 'off', spellcheck: 'false' }) as HTMLTextAreaElement, t('sign.pasteTheExactText'));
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
        h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('sign.preview'))),
      ),
      h('p', { class: 'help-line' }, t('sign.aSignatureShowsThat')),
    );
  };

  const previewStep = () => {
    clear(box);
    const p = previewMessage(state.message);
    const address = w.account.derive(0, state.index).address;
    const ack = h('input', { type: 'checkbox', id: 'sign-ack' }) as HTMLInputElement;
    const signBtn = button(t('sign.sign'), () => {
      if (!ack.checked) return;
      try {
        const r = w.signMessage(p.message, state.index);
        resultStep(r.signature, r.address);
      } catch (e) {
        toast(e instanceof Error && /watch-only/.test(e.message) ? t('sign.thisWatchOnlyWallet') : t('sign.signingFailed'), 'warn');
      }
    }, 'btn primary big');
    signBtn.disabled = true;
    ack.addEventListener('change', () => (signBtn.disabled = !ack.checked));
    append(box, 
      h('h2', {}, t('sign.thisIsExactlyWhat')),
      h('div', { class: 'card' }, h('pre', { class: 'message-preview', 'aria-label': t('sign.messageToSign') }, p.visible), h('p', { class: 'small muted' }, t('sign.linesBytesSignedBy', { n: p.lines, bytes: p.bytes }), h('span', { class: 'mono' }, address), '.')),
      h('p', { class: 'help-line' }, t('sign.checkThatTheSite')),
      ...p.warnings.map((tq) => note('warn', tq)),
      h('div', { class: 'check big' }, ack, h('label', { for: 'sign-ack' }, t('sign.iReadAllOf'))),
      h('div', { class: 'actions stack' }, signBtn, button(t('sign.edit'), formStep, 'btn ghost')),
    );
    box.querySelector('h2')?.setAttribute('tabindex', '-1');
    (box.querySelector('h2') as HTMLElement | null)?.focus();
  };

  const resultStep = (signature: string, address: string) => {
    clear(box);
    const out = h('textarea', { rows: 3, readonly: true, class: 'mono', 'aria-label': t('sign.signature') }) as HTMLTextAreaElement;
    out.value = signature;
    append(box, 
      h('h2', {}, t('sign.signed')),
      h('div', { class: 'card' }, h('p', { class: 'label' }, t('paymany.address')), h('p', { class: 'mono small' }, address), h('p', { class: 'label' }, t('sign.signatureBase64DogecoinCore')), out),
      h('div', { class: 'actions stack' }, button(t('sign.copySignature'), async () => toast((await copyText(signature)) ? t('sign.signatureCopied') : t('home.copyFailedSelectIt')), 'btn primary'), button(t('sign.signAnother'), () => {
        state = { message: '', index: state.index };
        formStep();
      })),
    );
    box.querySelector('h2')?.setAttribute('tabindex', '-1');
    (box.querySelector('h2') as HTMLElement | null)?.focus();
  };

  ctx.onLeave(() => (state = { message: '', index: 0 }));
  append(ctx.main, screenHeader(t('more.signAMessage'), undefined, { label: t('app.more'), onClick: () => ctx.go('settings') }), box);
  formStep();
}
