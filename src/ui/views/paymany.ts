/**
 * 0.9.0: "Pay many" (batch payouts): pay staff, tips or refunds to many people in ONE transaction.
 *
 * Payments -> Review -> Sending -> Done.
 * - Payments: paste rows (address, amount, note; commas or tabs), open a CSV file (the CLI's
 *   format), or type rows in the table. Every row is checked as it is typed (address for this
 *   network with a green check, amount, note); the list is checked as a whole (at most
 *   PAYOUT_MAX_ROWS, total within the balance, repeated addresses need a tick, own addresses
 *   flagged). Nothing goes on while a row is invalid; "Remove invalid rows" takes them out.
 * - Review: every payment exactly as it is paid, the totals, the fee and fee rate, one sentence on
 *   privacy, a required tick, and on mainnet the PIN or password again. Then "Pay N people".
 * - The payment goes through the normal send flow (lib/send.ts): the same builder, both fee checks,
 *   requirePrevTx, the network checks and the outbox; after signing, the transaction is decoded
 *   again and must pay exactly the reviewed list plus change to this wallet, with the reviewed fee.
 * - Done: the txid, "Download receipt" and "Save this list as a template" (a file on your device;
 *   the wallet itself keeps no list, see README "Pay many").
 * Not available with a Ledger account or a watch-only wallet (plain message).
 */

import { formatDoge } from '@dogejs/core';
import { feeHint } from '../../lib/fees.js';
import {
  PAYOUT_MAX_ROWS,
  checkPayout,
  estimatePayoutFee,
  listTemplateCsv,
  newRowId,
  parsePayoutFile,
  parsePayoutPaste,
  receiptCsv,
  templateCsv,
  type LineProblem,
  type PayoutCheck,
  type PayoutRow,
} from '../../lib/payout.js';
import { MIN_SEND, type Review, type SendFlow, type SendState } from '../../lib/send.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { focusStep as focusFirstStep, append, button, chip, clear, copyText, field, h, icon, note, readFileText, rows as kvRows, saveFile, stateBox, stateCard, steps, toast } from '../dom.js';
import { bigAmount, doge, timeText } from './main.js';
import { secretPrompt } from './onboarding.js';

const STEPS = ['Payments', 'Review', 'Sending', 'Done'] as const;
export const PRIVACY_SENTENCE = 'All payments go in one transaction, so every recipient can see the other addresses and amounts on the blockchain.';

/** One payment as reviewed: what is paid (koinu) and the note that goes on the receipt. */
interface Reviewed {
  address: string;
  amount: bigint;
  note: string;
}

export function payManyView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const fromSend = ctx.params.from === 'send';
  const back = fromSend ? { label: 'Send', onClick: () => ctx.go('send') } : { label: 'More', onClick: () => ctx.go('settings') };
  const box = h('div', { class: 'paymany' });
  append(ctx.main, screenHeader('Pay many', undefined, back), box);

  if (w.hardware || w.watchOnly) {
    append(
      box,
      stateCard(
        'info',
        'Pay many is not available here',
        w.hardware
          ? 'Pay many is not available with a Ledger yet: your Ledger would have to show and approve every payment one by one, and that has not been tried on a real device. Send the payments one at a time.'
          : 'This is a watch-only wallet: it has no keys and cannot pay. Use the wallet that has your keys.',
        button('Send one payment', () => ctx.go('send'), 'btn small'),
        button('Back to wallet', () => ctx.go('home'), 'btn small ghost'),
      ),
    );
    return;
  }

  let list: PayoutRow[] = [{ id: newRowId(), address: '', amount: '', note: '' }];
  const touched = new Set<number>();
  let dupTick = false;
  let importProblems: LineProblem[] | undefined;
  let importNote: string | undefined;
  /** Text in the paste box, kept when the step is redrawn (the balance arriving redraws it). */
  let pasteDraft = '';
  /** The payments sent to the review (with their notes), kept for the receipt. */
  let reviewed: Reviewed[] | undefined;
  const flow: SendFlow = w.newSendFlow((s) => render(s));

  const spendableTotal = (): bigint | undefined => (w.snapshot.updatedAt === undefined ? undefined : w.spendable().reduce((s, u) => s + u.value, 0n));
  const check = (): PayoutCheck => checkPayout(list, { network: w.network, spendable: spendableTotal(), isOwnAddress: (a) => w.isOwnAddress(a), duplicatesConfirmed: dupTick });

  const focusStep = () => focusFirstStep(box, ctx.announce);

  const render = (s: SendState): void => {
    clear(box);
    const blocked = w.sendBlocker();
    if ((s.step === 'idle' || s.step === 'error') && blocked && blocked.code !== 'NOT_LOADED') {
      const card = stateCard(
        blocked.code === 'NO_ENDPOINT' ? 'info' : 'bad',
        blocked.code === 'DISAGREEMENT' ? 'Your servers disagree' : blocked.code === 'NO_ENDPOINT' ? 'Connect a server first' : 'Sending is blocked',
        blocked.message,
        blocked.code === 'NO_ENDPOINT' ? button('Add a server', () => ctx.go('endpoint'), 'btn small primary') : button('Check again', () => void w.refresh(), 'btn small'),
        button('Back to wallet', () => ctx.go('home'), 'btn small ghost'),
      );
      card.classList.add('problem');
      append(box, card);
      focusStep();
      return;
    }
    switch (s.step) {
      case 'idle':
      case 'error':
        append(box, editStep(s.step === 'error' ? s : undefined));
        break;
      case 'preparing':
        append(box, steps(STEPS, 1), h('h2', { class: 'sr-only' }, 'Building the payment'), stateBox('loading', 'Checking your coins against their transactions and building one transaction for everyone...'));
        break;
      case 'review':
        append(box, reviewStep(s.review));
        break;
      case 'device':
        // Never reached: prepare refuses a batch with a hardware wallet.
        append(box, stateBox('error', 'Pay many is not available with a Ledger.'));
        break;
      case 'broadcasting':
        append(box, steps(STEPS, 2), h('h2', {}, 'Sending...'), stateBox('loading', 'Signed and checked against your list. Handing it to your server...'));
        break;
      case 'sent':
        append(box, doneStep(s.txid, s.review, s.alreadyKnown));
        break;
      case 'unknown':
        append(
          box,
          steps(STEPS, 2),
          h('h2', {}, 'Not sure it was sent'),
          note('warn', s.message),
          h('p', { class: 'mono small' }, `txid ${s.txid}`),
          h('div', { class: 'actions stack' }, button('Try again (same transaction)', () => void flow.retry(), 'btn primary big'), button('Back to wallet', () => ctx.go('home'))),
        );
        break;
      case 'rejected':
        append(
          box,
          steps(STEPS, 2),
          h('h2', {}, 'Refused by the network'),
          note('danger', s.message, ' Nobody was paid. The coins are free to use again.'),
          h('div', { class: 'actions stack' }, button('Back to the list', () => {
            reviewed = undefined;
            render({ step: 'idle' });
          }, 'btn primary big'), button('Back to wallet', () => ctx.go('home'), 'btn ghost')),
        );
        break;
    }
    focusStep();
  };

  /* ---------------------------------------------------------------- step 1: the payments */
  const editStep = (err?: { message: string; code: string }): HTMLElement => {
    // Rows are drawn once; typing updates the row's own status and the summary (focus stays put).
    const rowsBox = h('div', { class: 'pm-rows', id: 'pm-rows' });
    const summary = h('div', { class: 'pm-summary', id: 'pm-summary' });
    const importBox = h('div', { class: 'pm-import-msg', role: 'status' });
    const reviewBtn = h('button', { type: 'submit', class: 'btn primary big', id: 'pm-review' }, 'Review payments') as HTMLButtonElement;
    const addBtn = button('Add a row', () => {
      if (list.length >= PAYOUT_MAX_ROWS) return;
      const r: PayoutRow = { id: newRowId(), address: '', amount: '', note: '' };
      list.push(r);
      drawRows();
      (rowsBox.querySelector(`[data-row="${r.id}"] .pm-addr`) as HTMLInputElement | null)?.focus();
    }, 'btn small');
    addBtn.id = 'pm-add';
    addBtn.prepend(icon('plus'));
    const rowEls = new Map<number, { el: HTMLElement; addr: HTMLInputElement; amt: HTMLInputElement; note: HTMLInputElement; ok: HTMLElement; err: HTMLElement; num: HTMLElement; del: HTMLButtonElement }>();

    const drawRows = () => {
      clear(rowsBox);
      rowEls.clear();
      if (list.length === 0) rowsBox.append(h('p', { class: 'pm-empty small muted' }, 'No payments yet. Paste rows, open a file or add a row.'));
      list.forEach((r, i) => rowsBox.append(rowEl(r, i + 1)));
      addBtn.disabled = list.length >= PAYOUT_MAX_ROWS;
      update();
    };

    const rowEl = (r: PayoutRow, n: number): HTMLElement => {
      const errId = `pm-err-${r.id}`;
      const addr = h('input', { type: 'text', class: 'mono pm-addr', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: 'Address', 'aria-label': `Address, payment ${n}`, 'aria-describedby': errId }) as HTMLInputElement;
      const amt = h('input', { type: 'text', class: 'pm-amt', inputmode: 'decimal', autocomplete: 'off', placeholder: 'DOGE', 'aria-label': `Amount in DOGE, payment ${n}`, 'aria-describedby': errId }) as HTMLInputElement;
      const noteIn = h('input', { type: 'text', class: 'pm-note', autocomplete: 'off', maxlength: 200, placeholder: 'Note (optional)', 'aria-label': `Note, payment ${n}`, 'aria-describedby': errId }) as HTMLInputElement;
      addr.value = r.address;
      amt.value = r.amount;
      noteIn.value = r.note;
      const ok = h('span', { class: 'pm-ok', hidden: true, title: 'Valid address' }, icon('check'), h('span', { class: 'sr-only' }, 'Valid address'));
      const del = h('button', { type: 'button', class: 'icon-btn pm-del', 'aria-label': `Remove payment ${n}` }, icon('trash')) as HTMLButtonElement;
      del.addEventListener('click', () => {
        const at = list.findIndex((x) => x.id === r.id);
        list = list.filter((x) => x.id !== r.id);
        touched.delete(r.id);
        drawRows();
        const next = list[Math.min(at, list.length - 1)];
        ((next && rowsBox.querySelector(`[data-row="${next.id}"] .pm-addr`)) as HTMLInputElement | null ?? addBtn).focus();
        ctx.announce(`Payment ${n} removed.`);
      });
      const err = h('p', { class: 'pm-err', id: errId });
      const num = h('span', { class: 'pm-n', 'aria-hidden': 'true' }, String(n));
      const el = h('div', { class: 'pm-row', 'data-row': String(r.id), role: 'group', 'aria-label': `Payment ${n}` }, num, h('div', { class: 'pm-addr-wrap' }, addr, ok), del, h('div', { class: 'pm-line2' }, amt, noteIn), err);
      const onInput = () => {
        r.address = addr.value;
        r.amount = amt.value;
        r.note = noteIn.value;
        update();
      };
      for (const x of [addr, amt, noteIn]) {
        x.addEventListener('input', onInput);
        // Errors of a row show once you leave one of its fields with something typed in the row.
        x.addEventListener('blur', () => {
          if (addr.value.trim() || amt.value.trim() || noteIn.value.trim()) touched.add(r.id);
          update();
        });
      }
      rowEls.set(r.id, { el, addr, amt, note: noteIn, ok, err, num, del });
      return el;
    };

    const update = () => {
      const c = check();
      for (const cr of c.rows) {
        const e = rowEls.get(cr.row.id);
        if (!e) continue;
        e.ok.hidden = !cr.addressOk;
        const show = touched.has(cr.row.id);
        const msgs = [...(show ? cr.errors : []), ...(cr.addressOk && cr.duplicate ? ['This address is in the list more than once.'] : []), ...(cr.own ? ['This is one of your own addresses.'] : [])];
        e.err.textContent = msgs.join(' ');
        e.err.className = `pm-err${show && cr.errors.length ? ' bad' : msgs.length ? ' warn' : ''}`;
        e.el.classList.toggle('invalid', show && cr.errors.length > 0);
        e.addr.setAttribute('aria-invalid', String(show && !cr.addressOk));
        e.amt.setAttribute('aria-invalid', String(show && cr.amountKoinu === undefined));
      }
      drawSummary(c);
    };

    const drawSummary = (c: PayoutCheck) => {
      clear(summary);
      const shownInvalid = c.rows.filter((r) => r.errors.length && touched.has(r.row.id));
      if (shownInvalid.length) {
        summary.append(
          h(
            'div',
            { class: 'card pm-errors', id: 'pm-errors', role: 'alert' },
            h('p', { class: 'strong' }, `${shownInvalid.length} ${shownInvalid.length === 1 ? 'row needs' : 'rows need'} fixing`),
            h('ul', { class: 'plain small' }, ...shownInvalid.slice(0, 50).map((r) => h('li', {}, h('button', { type: 'button', class: 'linkish pm-goto', onclick: () => rowEls.get(r.row.id)?.addr.focus() }, `Payment ${r.n}`), `: ${r.errors.join(' ')}`))),
            shownInvalid.length > 50 ? h('p', { class: 'small muted' }, `...and ${shownInvalid.length - 50} more.`) : null,
            h('div', { class: 'actions' }, button(`Remove ${shownInvalid.length === 1 ? 'the invalid row' : `${shownInvalid.length} invalid rows`}`, () => {
              const bad = new Set(shownInvalid.map((r) => r.row.id));
              list = list.filter((r) => !bad.has(r.id));
              drawRows();
              ctx.announce(`${bad.size} invalid ${bad.size === 1 ? 'row' : 'rows'} removed.`);
              reviewBtn.focus();
            }, 'btn small danger')),
          ),
        );
      }
      if (c.duplicates.length) {
        const tick = h('input', { type: 'checkbox', id: 'pm-dup' }) as HTMLInputElement;
        tick.checked = dupTick;
        tick.addEventListener('change', () => {
          dupTick = tick.checked;
          drawSummary(check());
          (summary.querySelector('#pm-dup') as HTMLInputElement | null)?.focus();
        });
        const which = c.duplicates.map((a) => c.rows.filter((r) => r.row.address.trim() === a).map((r) => r.n).join(', '));
        summary.append(
          h(
            'div',
            { class: 'card pm-dups', id: 'pm-dups' },
            h('p', {}, h('strong', {}, c.duplicates.length === 1 ? 'One address is in the list more than once' : `${c.duplicates.length} addresses are in the list more than once`), ` (payments ${which.join('; ')}). Each row is paid.`),
            h('div', { class: 'check' }, tick, h('label', { for: 'pm-dup' }, 'These repeated payments are intended')),
          ),
        );
      }
      // Totals, in integer koinu. The fee is an estimate here; the review shows the exact one.
      const valid = c.rows.filter((r) => r.errors.length === 0 && r.amountKoinu !== undefined);
      const spend = spendableTotal();
      const fee = valid.length ? estimatePayoutFee(w.network, w.spendable().map((u) => u.value), valid.map((r) => ({ address: r.row.address, amount: r.amountKoinu! }))) : undefined;
      const leaves = fee !== undefined ? c.total + fee : undefined;
      summary.append(
        h(
          'div',
          { class: 'card pm-totals', id: 'pm-totals' },
          kvRows([
            ['Recipients', String(valid.length)],
            ['Total to pay', doge(c.total)],
            ['Network fee', fee !== undefined ? `about ${doge(fee)}` : '—'],
            ['Leaves your wallet', leaves !== undefined ? `about ${doge(leaves)}` : doge(c.total), 'strong total'],
            ['Balance after', spend === undefined ? 'not loaded' : leaves !== undefined && spend >= leaves ? `about ${doge(spend - leaves)}` : spend >= c.total ? '—' : 'not enough'],
          ]),
          c.problems.length && list.length ? h('div', { class: 'pm-problems', role: 'status' }, ...c.problems.map((p) => h('p', { class: 'small pm-problem' }, icon('warn'), h('span', {}, p)))) : null,
          c.ownCount ? h('p', { class: 'small muted' }, `${c.ownCount === 1 ? 'One payment goes' : `${c.ownCount} payments go`} to an address of this wallet. That is allowed: you only pay the fee for those.`) : null,
        ),
      );
      reviewBtn.textContent = valid.length && c.invalid === 0 ? `Review ${valid.length} ${valid.length === 1 ? 'payment' : 'payments'}` : 'Review payments';
      reviewBtn.disabled = !c.ready;
      reviewBtn.setAttribute('aria-disabled', String(!c.ready));
    };

    /* the three ways in */
    const paste = h('textarea', { class: 'mono pm-paste', id: 'pm-paste', rows: 4, spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', placeholder: 'address, amount, note' }) as HTMLTextAreaElement;
    paste.value = pasteDraft;
    paste.addEventListener('input', () => (pasteDraft = paste.value));
    const pasteField = field('Paste rows', paste, 'One payment per line: address, amount, note. Commas or tabs, so cells copied from a spreadsheet work.');
    const addImported = (rowsIn: PayoutRow[], from: string) => {
      // Untouched empty rows (the starting row) make way for the imported ones.
      const kept = list.filter((r) => r.address.trim() || r.amount.trim() || r.note.trim());
      if (kept.length + rowsIn.length > PAYOUT_MAX_ROWS) {
        importProblems = [{ line: 0, message: `That would make ${kept.length + rowsIn.length} payments. Pay at most ${PAYOUT_MAX_ROWS} at a time. Nothing was added.` }];
        importNote = undefined;
        drawImport();
        return false;
      }
      list = [...kept, ...rowsIn];
      for (const r of rowsIn) touched.add(r.id);
      importProblems = undefined;
      importNote = `Added ${rowsIn.length} ${rowsIn.length === 1 ? 'payment' : 'payments'} from ${from}.`;
      drawRows();
      drawImport();
      ctx.announce(importNote);
      return true;
    };
    const drawImport = () => {
      clear(importBox);
      if (importProblems?.length) {
        importBox.append(
          note('danger', h('p', {}, h('strong', {}, 'Nothing was added. '), importProblems.length === 1 ? 'Fix this and try again:' : `Fix these ${importProblems.length} lines and try again:`), h('ul', { class: 'plain small' }, ...importProblems.slice(0, 20).map((p) => h('li', {}, p.line > 0 && !p.message.startsWith('Line ') ? `Line ${p.line}: ${p.message}` : p.message))), importProblems.length > 20 ? h('p', { class: 'small' }, `...and ${importProblems.length - 20} more.`) : null),
        );
      } else if (importNote) {
        importBox.append(h('p', { class: 'small pm-added' }, icon('check'), h('span', {}, importNote)));
      }
    };
    const addPasted = button('Add these rows', () => {
      if (!paste.value.trim()) return paste.focus();
      const p = parsePayoutPaste(paste.value);
      if (p.problems.length) {
        importProblems = p.problems;
        importNote = undefined;
        drawImport();
        return;
      }
      if (addImported(p.rows, 'the pasted text')) paste.value = pasteDraft = '';
    }, 'btn small');
    addPasted.id = 'pm-paste-add';
    const fileIn = h('input', { type: 'file', id: 'pm-file', accept: '.csv,text/csv,text/plain', class: 'sr-only' }) as HTMLInputElement;
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      let text: string;
      try {
        text = await readFileText(f, 1_000_000);
      } catch {
        importProblems = [{ line: 0, message: 'That file is too large. Pay at most 500 people at a time.' }];
        importNote = undefined;
        return drawImport();
      }
      const p = parsePayoutFile(text);
      if (p.problems.length) {
        importProblems = [...p.problems, { line: 0, message: 'Tip: you can also copy the cells from your spreadsheet and paste them above.' }];
        importNote = undefined;
        return drawImport();
      }
      addImported(p.rows, f.name.slice(0, 60));
    });
    const tools = h(
      'div',
      { class: 'pm-tools' },
      addPasted,
      h('label', { for: 'pm-file', class: 'btn small', id: 'pm-open' }, icon('file'), h('span', {}, 'Open a CSV file')),
      fileIn,
      h('button', { type: 'button', class: 'linkish', id: 'pm-template', onclick: () => toast(saveFile('dogejs-pay-many-template.csv', templateCsv(), 'text/csv') ? 'Template saved: dogejs-pay-many-template.csv' : 'The file could not be saved.') }, 'Download a template'),
    );

    const form = h(
      'form',
      {
        novalidate: true,
        onsubmit: (e: Event) => {
          e.preventDefault();
          for (const r of list) touched.add(r.id);
          update();
          const c = check();
          if (!c.ready) {
            const first = c.rows.find((r) => r.errors.length);
            if (first) rowEls.get(first.row.id)?.addr.focus();
            else (summary.querySelector('#pm-dup') as HTMLElement | null)?.focus();
            return;
          }
          reviewed = c.rows.map((r) => ({ address: r.row.address.trim(), amount: r.amountKoinu!, note: r.row.note }));
          if (flow.state.step === 'error') flow.cancel();
          void flow.prepare({ recipient: '', payments: reviewed.map((r) => ({ address: r.address, amount: r.amount })), duplicatesConfirmed: dupTick });
        },
      },
      steps(STEPS, 0),
      h('h2', {}, 'Who gets paid?'),
      h('p', { class: 'help-line' }, `Pay up to ${PAYOUT_MAX_ROWS} people in one transaction. Each payment is at least ${formatDoge(MIN_SEND)} DOGE; the fee is added on top.`),
      err ? stateCard('bad', err.code === 'INSUFFICIENT_FUNDS' ? 'Not enough DOGE' : 'The payment could not be built', err.message) : null,
      h('div', { class: 'card pm-in' }, pasteField.wrap, tools, importBox),
      h('div', { class: 'card pm-table' }, h('div', { class: 'pm-head', 'aria-hidden': 'true' }, h('span', {}, 'Address'), h('span', {}, 'Amount · Note')), rowsBox, h('div', { class: 'actions' }, addBtn)),
      summary,
      h('div', { class: 'actions stack' }, reviewBtn, button('Cancel', () => ctx.go('home'), 'btn ghost')),
    );
    drawRows();
    drawImport();
    return form;
  };

  /* ---------------------------------------------------------------- step 2: review */
  const reviewStep = (r: Review): HTMLElement => {
    const list0 = reviewed ?? [];
    const pays = r.payments ?? [];
    // Defence in depth: the review must be exactly the checked list, or it is not offered.
    if (r.mode !== 'batch' || pays.length !== list0.length || pays.some((p, i) => p.address !== list0[i]!.address || p.amount !== list0[i]!.amount)) {
      flow.cancel();
      return h('div', {}, stateCard('bad', 'Not offered', 'The payment could not be built exactly as listed, so it was not offered. Nothing was sent.'), h('div', { class: 'actions stack' }, button('Back to the list', () => render({ step: 'idle' }), 'btn primary big')));
    }
    const n = pays.length;
    const mainnet = w.settings.network === 'mainnet';
    const spend = w.spendable().reduce((s, u) => s + u.value, 0n);
    const after = spend >= r.total ? spend - r.total : 0n;
    const ack = h('input', { type: 'checkbox', id: 'pm-ack' }) as HTMLInputElement;
    const status = h('p', { class: 'form-status', role: 'status' });
    const payLabel = `Pay ${n} ${n === 1 ? 'person' : 'people'}`;
    const payBtn = button(payLabel, () => {
      if (!ack.checked || !r.feeCheck.ok) return;
      if (mainnet) return askSecret();
      payBtn.disabled = true;
      ctx.app.confirmSend(() => flow.confirm(), () => (payBtn.disabled = false));
    }, 'btn primary big');
    payBtn.id = 'pm-pay';
    payBtn.disabled = true;
    ack.addEventListener('change', () => (payBtn.disabled = !ack.checked || !r.feeCheck.ok));
    const backBtn = button('Back to the list', () => flow.cancel(), 'btn ghost');
    const actions = h('div', { class: 'actions stack' }, payBtn, backBtn);
    // Mainnet: the PIN or password again, right before signing.
    const askSecret = (): void => {
      ack.disabled = true;
      const prompt = secretPrompt(ctx, w.lockMethod === 'pin' ? `Enter your PIN to pay ${n} ${n === 1 ? 'person' : 'people'}` : `Enter your password to pay ${n} ${n === 1 ? 'person' : 'people'}`, payLabel, async (secret) => {
        await w.verifyLock(secret);
        ctx.app.confirmSend(() => flow.confirm());
        return true;
      }, status);
      actions.replaceChildren(prompt, button('Back to the list', () => flow.cancel(), 'btn ghost'));
      (prompt.querySelector('input') as HTMLInputElement | null)?.focus();
    };
    const hintBox = h('p', { class: 'hint fee-hint', 'aria-live': 'polite' });
    void w.feeEstimates().then((est) => {
      const hint = feeHint(est, r.feeRate);
      if (hint) hintBox.textContent = hint.text;
    });
    const table = h(
      'div',
      { class: 'pm-review-wrap', tabindex: 0, role: 'region', 'aria-label': `The ${n} payments` },
      h(
        'table',
        { class: 'pm-review', id: 'pm-review-table' },
        h('thead', {}, h('tr', {}, h('th', { scope: 'col', class: 'n' }, '#'), h('th', { scope: 'col' }, 'To'), h('th', { scope: 'col', class: 'amt' }, 'DOGE'))),
        h(
          'tbody',
          {},
          ...pays.map((p, i) =>
            h('tr', {}, h('td', { class: 'n' }, String(i + 1)), h('td', {}, h('span', { class: 'mono' }, p.address), list0[i]!.note ? h('span', { class: 'pm-rnote' }, list0[i]!.note) : null, w.isOwnAddress(p.address) ? h('span', { class: 'pm-rnote' }, 'Your own address') : null), h('td', { class: 'amt' }, groupDoge(p.amount))),
          ),
        ),
      ),
    );
    return h(
      'div',
      { class: 'review' },
      steps(STEPS, 1),
      h('h2', {}, 'Check every payment'),
      h(
        'div',
        { class: 'card sheet' },
        h('div', { class: 'review-hero' }, h('p', { class: 'label' }, 'You pay'), bigAmount(r.recipientGets), h('p', { class: 'small muted' }, `to ${n} ${n === 1 ? 'person' : 'people'} in one transaction`)),
        table,
        kvRows([
          ['Recipients', String(n)],
          ['Total to pay', doge(r.recipientGets)],
          ['Network fee', doge(r.fee)],
          ['Leaves your wallet', doge(r.total), 'strong total'],
          ['Balance after', doge(after)],
        ]),
        hintBox,
        h(
          'details',
          { class: 'mini' },
          h('summary', {}, 'Details'),
          kvRows([
            ['Fee rate', `${formatDoge(r.feeRate)} DOGE per 1000 bytes (Dogecoin Core's recommended rate)`, 'wide'],
            ['Change back to you', r.changeAddress ? doge(r.change) : 'none'],
            r.changeAddress ? ['Change address (yours)', h('span', { class: 'mono' }, r.changeAddress), 'wide'] : null,
            ['Coins spent', `${r.inputCount} (${doge(r.inputTotal)}), about ${r.estimatedSize} bytes`],
            ['Network', r.network.name],
          ]),
        ),
      ),
      r.discardedChange > 0n ? h('p', { class: 'help-line' }, `${doge(r.discardedChange)} of leftover change is under 0.01 DOGE and is included in the fee above.`) : null,
      h(
        'div',
        { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
        icon(r.feeCheck.ok ? 'check' : 'warn'),
        h('p', {}, h('strong', {}, r.feeCheck.ok ? 'Fee checked. ' : 'Fee check failed. '), r.feeCheck.ok ? `Fee ${doge(r.fee)} at ${formatDoge(r.feeRate)} DOGE per 1000 bytes, recomputed from the transaction. It runs again before signing.` : 'This payment cannot be sent.'),
      ),
      h('p', { class: 'help-line pm-privacy' }, PRIVACY_SENTENCE),
      h('div', { class: 'check big' }, ack, h('label', { for: 'pm-ack' }, 'I have checked the addresses and amounts')),
      status,
      actions,
    );
  };

  /* ---------------------------------------------------------------- step 4: done */
  const doneStep = (txid: string, r: Review | undefined, alreadyKnown: boolean): HTMLElement => {
    const list0 = reviewed ?? [];
    const n = r?.payments?.length ?? list0.length;
    const track = h('p', { class: 'track', role: 'status', 'aria-live': 'polite' });
    const upd = () => {
      const t = w.snapshot.tracking[txid];
      clear(track);
      if (!t) return append(track, chip('Waiting for your server', 'wait'));
      const label = t.phase === 'waiting' ? 'Waiting for your server to list it' : t.phase === 'pending' ? 'Pending: not in a block yet' : t.phase === 'reorged' ? 'Reorganized: it left its block. Still followed.' : t.confirmations >= 6 ? 'Confirmed (6+ blocks)' : `${t.confirmations} confirmation${t.confirmations === 1 ? '' : 's'}`;
      append(track, chip(label, t.phase === 'reorged' ? 'bad' : t.phase === 'confirmed' ? 'ok' : 'wait'), t.lastChecked ? h('span', { class: 'muted small' }, ` checked ${timeText(t.lastChecked)}`) : null);
    };
    upd();
    ctx.onLeave(w.subscribe(upd));
    const date = new Date();
    return h(
      'div',
      { class: 'done' },
      steps(STEPS, 3),
      h(
        'div',
        { class: 'card done-card' },
        h('div', { class: 'done-mark', 'aria-hidden': 'true' }, icon('check', 'ic big')),
        h('h2', {}, `Paid ${n} ${n === 1 ? 'person' : 'people'}`),
        r ? bigAmount(r.recipientGets) : null,
        track,
        h('p', { class: 'small muted' }, alreadyKnown ? 'The network already had this transaction. It was not sent twice.' : 'Your server accepted the transaction. It is followed until it has 6 confirmations.'),
      ),
      h('div', { class: 'card' }, h('p', { class: 'label' }, 'Transaction id'), h('p', { class: 'mono txid' }, txid)),
      h(
        'div',
        { class: 'actions stack' },
        button('Back to wallet', () => ctx.go('home'), 'btn primary big'),
        list0.length
          ? h('button', { type: 'button', class: 'btn', id: 'pm-receipt', onclick: () => toast(saveFile(`dogejs-receipt-${txid.slice(0, 8)}.csv`, receiptCsv(list0, txid, date), 'text/csv') ? 'Receipt saved.' : 'The file could not be saved.') }, icon('file'), ' Download receipt')
          : null,
        list0.length
          ? h('button', { type: 'button', class: 'btn', id: 'pm-save-template', onclick: () => toast(saveFile('dogejs-pay-many-list.csv', listTemplateCsv(list0), 'text/csv') ? 'List saved without amounts. Open it next time and fill in the amounts.' : 'The file could not be saved.') }, icon('file'), ' Save this list as a template')
          : null,
        h('button', { type: 'button', class: 'btn ghost', onclick: async () => toast((await copyText(txid)) ? 'Transaction id copied.' : 'Copy failed: select it and copy.') }, icon('copy'), ' Copy transaction id'),
      ),
      h('p', { class: 'help-line' }, 'The wallet does not keep this list. The receipt and the template are files on your device.'),
    );
  };

  render(flow.state);
  // The balance may still be loading: redraw the list step once it arrives.
  let lastStatus = w.snapshot.status;
  ctx.onLeave(
    w.subscribe((s) => {
      if (s.status !== lastStatus && (flow.state.step === 'idle' || flow.state.step === 'error') && s.status !== 'loading') {
        lastStatus = s.status;
        render(flow.state);
      }
      lastStatus = s.status;
    }),
  );
  if (w.settings.endpoints[w.settings.network].length > 0 && (w.snapshot.status === 'idle' || (w.snapshot.status === 'error' && !w.snapshot.problem))) void w.refresh();
}

/** "1250.5" -> "1,250.50" (display only; tabular digits in the table). */
function groupDoge(k: bigint): string {
  return doge(k).replace(/ DOGE$/, '');
}

