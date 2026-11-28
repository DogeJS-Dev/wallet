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

const STEPS = ['Open', 'Review', 'Sign', 'Save'] as const;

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
    const ff = field('Transaction file', fileInput, 'A dogejs-tx file (version 2, or the older command-line and browser-tool formats).');
    const area = field('Or paste the file\'s text', h('textarea', { rows: 4, autocomplete: 'off', spellcheck: 'false', class: 'mono small' }) as HTMLTextAreaElement);
    const status = h('p', { class: 'form-status', role: 'alert' }, error ?? '');
    const load = async (text: string) => {
      clear(box);
      append(box, steps(STEPS, 1), h('h2', { class: 'sr-only' }, 'Checking the file'), stateBox('loading', 'Checking the file against its transaction...'));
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
        status.textContent = 'That file could not be read.';
      }
    });
    append(
      box,
      steps(STEPS, 0),
      h('h2', { class: 'sr-only' }, 'Open a transaction file'),
      h('p', { class: 'lead' }, w.watchOnly ? 'This watch-only wallet can check a file, but it has no keys to sign it.' : 'Sign the part of a transaction that spends this wallet\'s coins, for example one prepared by a watch-only copy or the DogeJS command-line tool.'),
      h(
        'form',
        {
          novalidate: true,
          class: 'card',
          onsubmit: (e: Event) => {
            e.preventDefault();
            if (!area.control.value.trim()) {
              status.textContent = 'Choose a file or paste its text.';
              return;
            }
            void load(area.control.value);
          },
        },
        ff.wrap,
        area.wrap,
        status,
        h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Check pasted text')),
      ),
    );
    focus();
  };

  const reviewStep = (r: TxFileReview) => {
    clear(box);
    const canSign = w.canSign && r.blockers.length === 0 && r.toSign.length > 0;
    const ack = h('input', { type: 'checkbox', id: 'file-ack' }) as HTMLInputElement;
    const signBtn = button(`Sign ${r.toSign.length} input${r.toSign.length === 1 ? '' : 's'} with this wallet`, () => {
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
      h('h2', {}, r.blockers.length ? 'This file cannot be signed' : 'Check every line'),
      ...r.blockers.map((b) => note('danger', b)),
      ...r.warnings.map((t) => note('warn', t)),
      h(
        'div',
        { class: 'card flush' },
        rows([
          ['File', `${r.sourceLabel}${r.checksummed ? ', checksum OK' : ', no checksum'}`],
          ['State', r.state],
          ['Network', r.network.name],
          ['Leaves your wallet', r.leavesWallet >= 0n ? doge(r.leavesWallet) : `nothing (you receive ${doge(-r.leavesWallet)})`, 'strong'],
          ['Paid to others', doge(r.toOthers)],
          ['Network fee', doge(r.fee)],
          r.created ? ['Created', new Date(r.created).toLocaleString()] : null,
        ]),
        r.note ? h('div', { class: 'file-note' }, h('p', { class: 'label' }, 'Note in the file (written by whoever made it)'), h('pre', { class: 'note-text' }, r.note)) : null,
      ),
      r.feeCheck
        ? h(
            'div',
            { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
            icon(r.feeCheck.ok ? 'check' : 'warn'),
            h('p', {}, h('strong', {}, r.feeCheck.ok ? 'Fee check passed. ' : 'Fee check failed. '), `Recomputed from the transaction and the previous transactions: fee ${doge(r.feeCheck.fee)}, about ${formatDoge(r.feeCheck.feeRate)} DOGE per 1000 bytes. Checked against this wallet's rate, not the rate the file states.`),
          )
        : null,
      h('h3', {}, 'Inputs (coins spent)'),
      h(
        'ul',
        { class: 'io-list' },
        ...r.inputs.map((i) =>
          h(
            'li',
            {},
            h('div', { class: 'io-top' }, h('span', {}, `#${i.index + 1} `, i.ours ? chip(`Yours: ${i.ours.chain === 0 ? 'receive' : 'change'} #${i.ours.index}`, 'ok') : chip('Not yours', 'info')), h('span', { class: 'strong' }, doge(i.value))),
            h('p', { class: 'mono small' }, i.address ?? '(script)'),
            h('p', { class: 'small muted' }, `${i.complete ? 'signed' : `${i.signatures} of ${i.required} signature${i.required === 1 ? '' : 's'}`}; previous transaction ${i.prevTx === 'file' ? 'in the file, checked' : i.prevTx === 'server' ? 'from your server, checked' : 'missing'}`),
          ),
        ),
      ),
      h('h3', {}, 'Outputs (who gets what)'),
      h(
        'ul',
        { class: 'io-list' },
        ...r.outputs.map((o) =>
          h(
            'li',
            {},
            h('div', { class: 'io-top' }, h('span', {}, `#${o.index + 1} `, o.ours ? chip('Back to this wallet', 'ok') : chip('To someone else', 'wait'), o.statedChange && !o.ours ? chip('File calls it change: it is NOT yours', 'bad') : null), h('span', { class: 'strong' }, doge(o.value))),
            h('p', { class: 'mono small' }, o.address ?? '(no address: data or non-standard output)'),
          ),
        ),
      ),
      canSign ? h('div', { class: 'check big' }, ack, h('label', { for: 'file-ack' }, 'I checked the outputs and the fee. Sign this wallet\'s inputs.')) : null,
      h('div', { class: 'actions stack' }, canSign ? signBtn : null, button('Open another file', () => openStep(), canSign ? 'btn ghost' : 'btn')),
      !w.canSign && r.toSign.length > 0 ? h('p', { class: 'help-line' }, 'This is a watch-only wallet: open the file in the wallet that has the keys to sign it.') : null,
    );
    focus();
  };

  const doneStep = (text: string, state: string, txid: string | undefined, count: number) => {
    clear(box);
    const name = txFileName(state as 'signed', txid ?? `partial-${Date.now().toString(16)}`);
    append(
      box,
      steps(STEPS, 3),
      h('h2', {}, state === 'signed' ? 'Signed. Save the file.' : 'Partly signed. Save the file.'),
      note('info', `${count} input${count === 1 ? '' : 's'} signed by this wallet. ${state === 'signed' ? 'Every input is now signed: the file can be broadcast by a DogeJS tool.' : 'Other signatures are still needed.'} The file holds signatures and public keys only, no private key.`),
      txid ? h('p', { class: 'mono small' }, `txid ${txid}`) : null,
      h('div', { class: 'actions stack' }, h('button', { type: 'button', class: 'btn primary big', onclick: () => toast(saveFile(name, text) ? `Saved ${name}.` : 'The file could not be saved.') }, icon('file'), ` Save ${state === 'signed' ? 'signed' : 'partly signed'} file`), button('Back to wallet', () => ctx.go('home'), 'btn ghost')),
    );
    focus();
  };

  append(ctx.main, screenHeader('Transaction file', undefined, { label: 'More', onClick: () => ctx.go('settings') }), box);
  openStep();
}
