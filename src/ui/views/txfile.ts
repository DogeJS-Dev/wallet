/**
 * Transaction file: open (file or pasted text) -> review (problems, warnings, inputs marked "yours",
 * outputs, fee check) -> sign this wallet's inputs -> save the signed or partially signed file.
 * The file's note is shown as plain text only. Nothing is broadcast from here.
 */

import { formatDoge } from '@dogejs/core';
import { userMessage } from '../../lib/errors.js';
import { txFileName, type TxFileReview } from '../../lib/txfile.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, field, h, icon, note, readFileText, rows, saveFile, stateBox, steps, toast } from '../dom.js';
import { doge } from './main.js';
import { fmtDateTime, lazy, t } from '../../lib/i18n.js';

const STEPS = lazy(() => ([t('home.open'), t('paymany.review'), t('sign.sign'), t('more.save')] as const));

export function txFileView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const box = h('div', {});
  const focus = () => {
    const h2 = box.querySelector('h2') as HTMLElement | null;
    if (h2) {
      h2.setAttribute('tabindex', '-1');
      h2.focus();
      ctx.announce(h2.textContent ?? '');
    }
  };

  const openStep = (error?: string) => {
    clear(box);
    const fileInput = h('input', { type: 'file', accept: '.json,application/json' }) as HTMLInputElement;
    const ff = field(t('more.transactionFile'), fileInput, t('txfile.aDogejsTxFile'));
    const area = field(t('txfile.orPasteTheFile'), h('textarea', { rows: 4, autocomplete: 'off', spellcheck: 'false', class: 'mono small' }) as HTMLTextAreaElement);
    const status = h('p', { class: 'form-status', role: 'alert' }, error ?? '');
    const load = async (text: string) => {
      clear(box);
      append(box, steps(STEPS, 1), h('h2', { class: 'sr-only' }, t('txfile.checkingTheFile')), stateBox('loading', t('txfile.checkingTheFileAgainst')));
      focus();
      try {
        reviewStep(await w.reviewTxFile(text));
      } catch (e) {
        openStep(userMessage(e));
      }
    };
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try {
        await load(await readFileText(f));
      } catch {
        status.textContent = t('start.thatFileCouldNot');
      }
    });
    append(
      box,
      steps(STEPS, 0),
      h('h2', { class: 'sr-only' }, t('txfile.openATransactionFile')),
      h('p', { class: 'lead' }, w.watchOnly ? t('txfile.thisWatchOnlyWallet') : t('txfile.signThePartOf')),
      h(
        'form',
        {
          novalidate: true,
          class: 'card',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!area.control.value.trim()) {
              status.textContent = t('txfile.chooseAFileOr');
              return;
            }
            void load(area.control.value);
          },
        },
        ff.wrap,
        area.wrap,
        status,
        h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('txfile.checkPastedText'))),
      ),
    );
    focus();
  };

  const reviewStep = (r: TxFileReview) => {
    clear(box);
    const canSign = w.canSign && r.blockers.length === 0 && r.toSign.length > 0;
    const ack = h('input', { type: 'checkbox', id: 'file-ack' }) as HTMLInputElement;
    const signBtn = button(t('txfile.signInputsWithThis', { n: r.toSign.length }), () => {
      if (!ack.checked) return;
      try {
        const out = w.signTxFile(r);
        doneStep(out.text, out.state, out.txid, out.signedInputs.length);
      } catch (e) {
        toast(userMessage(e), 'warn');
      }
    }, 'btn primary big');
    signBtn.disabled = true;
    ack.addEventListener('change', () => (signBtn.disabled = !ack.checked));
    append(
      box,
      steps(STEPS, 1),
      h('h2', {}, r.blockers.length ? t('txfile.thisFileCannotBe') : t('send.checkEveryLine')),
      ...r.blockers.map((b) => note('danger', b)),
      ...r.warnings.map((tq) => note('warn', tq)),
      h(
        'div',
        { class: 'card flush' },
        rows([
          [t('txfile.file'), t('txfile.text', { sourceLabel: r.sourceLabel, v: r.checksummed ? t('txfile.checksumOk') : t('txfile.noChecksum') })],
          [t('txfile.state'), r.state],
          [t('ledger.network2'), r.network.name],
          [t('paymany.leavesYourWallet'), r.leavesWallet >= 0n ? doge(r.leavesWallet) : t('txfile.nothingYouReceive', { amount: doge(-r.leavesWallet) }), 'strong'],
          [t('txfile.paidToOthers'), doge(r.toOthers)],
          [t('home.networkFee'), doge(r.fee)],
          r.created ? [t('txfile.created'), fmtDateTime(Date.parse(r.created), {})] : null,
        ]),
        r.note ? h('div', { class: 'file-note' }, h('p', { class: 'label' }, t('txfile.noteInTheFile')), h('pre', { class: 'note-text' }, r.note)) : null,
      ),
      r.feeCheck
        ? h(
            'div',
            { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
            icon(r.feeCheck.ok ? 'check' : 'warn'),
            h('p', {}, h('strong', {}, r.feeCheck.ok ? t('txfile.feeCheckPassed') : t('paymany.feeCheckFailed')), t('txfile.recomputedFromTheTransaction', { amount: doge(r.feeCheck.fee), amount2: formatDoge(r.feeCheck.feeRate) })),
          )
        : null,
      h('h3', {}, t('txfile.inputsCoinsSpent')),
      h(
        'ul',
        { class: 'io-list' },
        ...r.inputs.map((i) =>
          h(
            'li',
            {},
            h('div', { class: 'io-top' }, h('span', {}, `#${i.index + 1} `, i.ours ? chip((i.ours.chain === 0 ? t('txfile.yoursReceive', { index: i.ours.index }) : t('txfile.yoursChange', { index: i.ours.index })), 'ok') : chip(t('txfile.notYours'), 'info')), h('span', { class: 'strong' }, doge(i.value))),
            h('p', { class: 'mono small' }, i.address ?? t('txfile.script')),
            h('p', { class: 'small muted' }, t('txfile.inputLine', { state: i.complete ? t('txfile.signed') : t('txfile.ofSignatures', { n: i.required, signatures: i.signatures }), prev: i.prevTx === 'file' ? t('txfile.inTheFileChecked') : i.prevTx === 'server' ? t('txfile.fromYourServerChecked') : t('txfile.missing') })),
          ),
        ),
      ),
      h('h3', {}, t('txfile.outputsWhoGetsWhat')),
      h(
        'ul',
        { class: 'io-list' },
        ...r.outputs.map((o) =>
          h(
            'li',
            {},
            h('div', { class: 'io-top' }, h('span', {}, `#${o.index + 1} `, o.ours ? chip(t('txfile.backToThisWallet'), 'ok') : chip(t('txfile.toSomeoneElse'), 'wait'), o.statedChange && !o.ours ? chip(t('txfile.fileCallsItChange'), 'bad') : null), h('span', { class: 'strong' }, doge(o.value))),
            h('p', { class: 'mono small' }, o.address ?? t('txfile.noAddressDataOr')),
          ),
        ),
      ),
      canSign ? h('div', { class: 'check big' }, ack, h('label', { for: 'file-ack' }, t('txfile.iCheckedTheOutputs'))) : null,
      h('div', { class: 'actions stack' }, canSign ? signBtn : null, button(t('txfile.openAnotherFile'), () => openStep(), canSign ? 'btn ghost' : 'btn')),
      !w.canSign && r.toSign.length > 0 ? h('p', { class: 'help-line' }, t('txfile.thisIsAWatch')) : null,
    );
    focus();
  };

  const doneStep = (text: string, state: string, txid: string | undefined, count: number) => {
    clear(box);
    const name = txFileName(state as 'signed', txid ?? `partial-${Date.now().toString(16)}`);
    append(
      box,
      steps(STEPS, 3),
      h('h2', {}, state === 'signed' ? t('txfile.signedSaveTheFile') : t('txfile.partlySignedSaveThe')),
      note('info', t('txfile.inputsSignedByThis', { n: count, v: state === 'signed' ? t('txfile.everyInputIsNow') : t('txfile.otherSignaturesAreStill') })),
      txid ? h('p', { class: 'mono small' }, t('paymany.txid', { txid })) : null,
      h('div', { class: 'actions stack' }, h('button', { type: 'button', class: 'btn primary big', onclick: () => toast(saveFile(name, text) ? t('home.saved', { name }) : t('home.theFileCouldNot')) }, icon('file'), t('txfile.saveFile', { v: state === 'signed' ? t('txfile.signed') : t('txfile.partlySigned') })), button(t('paymany.backToWallet'), () => ctx.go('home'), 'btn ghost')),
    );
    focus();
  };

  append(ctx.main, screenHeader(t('more.transactionFile'), undefined, { label: t('app.more'), onClick: () => ctx.go('settings') }), box);
  openStep();
}
