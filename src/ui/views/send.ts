/**
 * Send, as clear steps: recipient -> amount -> review -> sending -> done.
 * Inline validation on every field; the recipient field accepts a pasted or scanned `dogecoin:`
 * payment link; the amount has a Max button (core's sweep) and a "take the fee from the amount"
 * toggle; the review states what the recipient receives, the fee and what leaves the wallet, and
 * shows the result of the second, independent fee check. Watch-only wallets end the flow with an
 * unsigned transaction file instead of signing.
 */

import { formatDoge } from '@dogejs/core';
import { WalletError, userMessage } from '../../lib/errors.js';
import { feeHint } from '../../lib/fees.js';
import { MIN_SEND, checkRecipient, maxSendable, parseAmountInput, type DeviceProgress, type Review, type SendFlow, type SendState } from '../../lib/send.js';
import { deviceScreens } from '../../lib/hardware.js';
import { parsePaymentText } from '../../lib/uri.js';
import { screenHeader, type BarcodeDetectorCtor, type ViewCtx } from '../app.js';
import { focusStep as focusFirstStep, append, button, chip, clear, copyText, field, h, icon, note, rows, saveFile, setFieldError, stateBox, stateCard, steps, toast } from '../dom.js';
import { bigAmount, doge, sentTimeline, timeText } from './main.js';
import { recentRecipients, shortAddress } from '../../lib/activity.js';
import { fiatCents, fiatText, fiatToKoinu } from '../../lib/display.js';

const STEPS = ['Recipient', 'Amount', 'Review', 'Sending', 'Done'] as const;

interface FormState {
  recipient: string;
  amount: string;
  sweep: boolean;
  subtractFee: boolean;
  label?: string;
  message?: string;
  linkAmount?: bigint;
}

/**
 * 0.7.0: what a scanned or pasted code may be: a bare address, or a `dogecoin:` payment link (a
 * `web+dogecoin:` link from the wallet's protocol handler is read the same way). Any other scheme
 * (bitcoin:, https:, ...) is refused. The address is checked for this wallet's network.
 */
export function readPaymentCode(raw: string, network: Parameters<typeof checkRecipient>[1]): { ok: true; address: string; amount?: bigint; label?: string; message?: string } | { ok: false; reason: string } {
  let text = (raw ?? '').trim();
  if (/^web\+dogecoin:/i.test(text)) text = text.slice('web+'.length);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text);
  if (scheme && scheme[1]!.toLowerCase() !== 'dogecoin') return { ok: false, reason: `This code is not a Dogecoin payment code (it starts with "${scheme[1]!.slice(0, 20).toLowerCase()}:"). Nothing was filled in.` };
  const p = parsePaymentText(text);
  if (!p.ok) return p;
  try {
    const address = checkRecipient(p.value.address, network);
    return { ok: true, address, ...(p.value.amount !== undefined ? { amount: p.value.amount } : {}), ...(p.value.label ? { label: p.value.label } : {}), ...(p.value.message ? { message: p.value.message } : {}) };
  } catch (e) {
    return { ok: false, reason: userMessage(e) };
  }
}

export function sendView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const box = h('div', {});
  let local: 'recipient' | 'amount' = 'recipient';
  let form: FormState = { recipient: '', amount: '', sweep: false, subtractFee: false };
  /** What is typed in the recipient field, kept when the step is redrawn (the balance arriving redraws it). */
  let recipientDraft: string | undefined;
  let stopScan: (() => void) | undefined;
  ctx.onLeave(() => stopScan?.());
  // 0.8.0: a Ledger account signs on the device; the connection is opened after "Confirm on your Ledger".
  const flow: SendFlow = w.newSendFlow((s) => render(s), w.hardware ? { device: () => ctx.app.ledger.get({ request: true }) } : {});

  /**
   * 0.7.0: a scanned code or a pasted link. Checked first (scheme, address, network); then the form
   * is filled, and with an amount the payment goes straight to the review (which still needs the
   * person's tick and "Confirm and send"). Returns an error text, or undefined when it was used.
   */
  const useCode = (raw: string): string | undefined => {
    const c = readPaymentCode(raw, w.network);
    if (!c.ok) return c.reason;
    recipientDraft = undefined;
    form = { recipient: c.address, amount: c.amount !== undefined ? formatDoge(c.amount) : '', sweep: false, subtractFee: false, ...(c.label ? { label: c.label } : {}), ...(c.message ? { message: c.message } : {}), ...(c.amount !== undefined ? { linkAmount: c.amount } : {}) };
    if (flow.state.step === 'error') flow.cancel();
    if (c.amount !== undefined) {
      ctx.announce('Payment link read. Building the payment.');
      void flow.prepare({ recipient: form.recipient, amount: form.amount, sweep: false, subtractFee: false });
    } else {
      local = 'amount';
      ctx.announce('Address read. Enter the amount.');
      render(flow.state);
    }
    return undefined;
  };

  const focusStep = () => focusFirstStep(box, ctx.announce);

  const render = (s: SendState): void => {
    stopScan?.();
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
      case 'error': {
        const recipientError = s.step === 'error' && (s.code === 'INVALID_ADDRESS' || s.code === 'WRONG_NETWORK_ADDRESS');
        if (recipientError) local = 'recipient';
        append(box, local === 'recipient' ? recipientStep(recipientError ? s.message : undefined) : amountStep(s.step === 'error' ? s.message : undefined));
        break;
      }
      case 'preparing':
        append(box, steps(STEPS, 2), h('h2', { class: 'sr-only' }, 'Building the payment'), stateBox('loading', 'Checking your coins against their transactions and building the payment...'));
        break;
      case 'review':
        append(box, reviewStep(s.review, s.deviceError));
        break;
      case 'device':
        append(box, deviceStep(s.review, s.progress));
        break;
      case 'broadcasting':
        append(box, steps(STEPS, 3), h('h2', {}, 'Sending...'), stateBox('loading', 'Signed and checked. Handing it to your server...'));
        break;
      case 'sent':
        append(box, doneStep(s.txid, s.review, s.alreadyKnown));
        break;
      case 'unknown':
        append(
          box,
          steps(STEPS, 3),
          h('h2', {}, 'Not sure it was sent'),
          note('warn', s.message),
          h('p', { class: 'mono small' }, `txid ${s.txid}`),
          h('div', { class: 'actions stack' }, button('Try again (same transaction)', () => void flow.retry(), 'btn primary big'), button('Back to wallet', () => ctx.go('home'))),
        );
        break;
      case 'rejected':
        append(
          box,
          steps(STEPS, 3),
          h('h2', {}, 'Refused by the network'),
          note('danger', s.message, ' No coins moved. The coins are free to use again.'),
          h('div', { class: 'actions stack' }, button('Back to wallet', () => ctx.go('home'), 'btn primary big')),
        );
        break;
    }
    focusStep();
  };

  /* ---------------------------------------------------------------- step 1: recipient */
  const recipientStep = (error?: string): HTMLElement => {
    const input = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', class: 'mono', inputmode: 'text', placeholder: 'Address or dogecoin: link' }) as HTMLInputElement;
    const f = field('Recipient address', input, 'Paste an address or a dogecoin: payment link, or scan a QR code.');
    input.value = recipientDraft ?? form.recipient;
    input.addEventListener('input', () => (recipientDraft = input.value));
    const linkBox = h('div', {});
    const showLink = () => {
      clear(linkBox);
      if (form.label || form.message || form.linkAmount !== undefined) {
        linkBox.append(
          h(
            'div',
            { class: 'link-box' },
            h('p', { class: 'small muted' }, 'From the payment link. Check that it matches what you expect.'),
            rows([form.linkAmount !== undefined ? ['Asks for', doge(form.linkAmount)] : null, form.label ? ['Label', form.label] : null, form.message ? ['Message', form.message] : null]),
          ),
        );
      }
    };
    const validate = (final: boolean): string | undefined => {
      const p = parsePaymentText(input.value);
      if (!p.ok) {
        if (final || input.value.trim().length > 0) setFieldError(f, final || input.value.trim().length >= 25 ? p.reason : undefined);
        return undefined;
      }
      try {
        const addr = checkRecipient(p.value.address, w.network);
        setFieldError(f, undefined);
        return addr;
      } catch (e) {
        if (final || p.value.address.length >= 25) setFieldError(f, userMessage(e));
        return undefined;
      }
    };
    const accept = (text: string) => {
      const p = parsePaymentText(text);
      if (p.ok) {
        input.value = p.value.address;
        form.label = p.value.label;
        form.message = p.value.message;
        form.linkAmount = p.value.amount;
        if (p.value.amount !== undefined) {
          form.amount = formatDoge(p.value.amount);
          form.sweep = false;
        }
        showLink();
      } else {
        input.value = text.trim();
      }
      recipientDraft = input.value;
      validate(true);
    };
    input.addEventListener('input', () => {
      if (/^dogecoin:/i.test(input.value.trim())) accept(input.value);
      else validate(false);
    });
    input.addEventListener('blur', () => input.value && validate(true));
    if (error) setFieldError(f, error);
    showLink();
    const tools = h('div', { class: 'field-tools' });
    if (ctx.env.readClipboard) {
      tools.append(h('button', { type: 'button', class: 'btn small', onclick: async () => {
        try {
          accept(await ctx.env.readClipboard!());
        } catch {
          toast('Paste was not allowed. Long-press the field and paste.', 'warn');
        }
      } }, 'Paste'));
    }
    if (!tools.firstChild) tools.hidden = true;
    // 0.11.0: people this wallet paid before, from its own history (no address book is stored).
    const recent = recentRecipients(w.snapshot.history);
    const recentBox = recent.length
      ? h(
          'div',
          { class: 'recent', id: 'recent-recipients' },
          h('p', { class: 'label' }, 'Paid before'),
          h('ul', { class: 'recent-list' }, ...recent.map((r) =>
            h('li', {}, h('button', { type: 'button', class: 'recent-row', 'aria-label': `Pay ${r.address} again`, onclick: () => {
              accept(r.address);
              input.focus();
            } }, h('span', { class: 'mono' }, shortAddress(r.address)), h('span', { class: 'small muted' }, `last ${doge(r.lastAmount)}${r.time ? ` · ${new Date(r.time * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''}`))),
          )),
        )
      : null;
    // 0.7.0: one prominent way in from a QR code. With the browser's BarcodeDetector: the camera
    // view. Without it (no decoder is bundled): a field for the payment link.
    const Detector = ctx.env.barcodeDetector;
    let scanArea: HTMLElement;
    if (Detector) {
      const scanBtn = h('button', { type: 'button', class: 'btn big scan-btn', id: 'scan-qr' }, icon('scan'), h('span', {}, 'Scan QR code')) as HTMLButtonElement;
      scanBtn.addEventListener('click', () => {
        stopScan?.();
        stopScan = openScanner(ctx, Detector, useCode, () => {
          stopScan = undefined;
          scanBtn.focus();
        });
      });
      scanArea = h('div', { class: 'scan-area' }, scanBtn);
    } else {
      scanArea = h('div', { class: 'scan-area' }, linkField(ctx, useCode, 'paste-link'));
    }
    return h(
      'form',
      {
        novalidate: true,
        onsubmit: (e: Event) => {
          e.preventDefault();
          const addr = validate(true);
          if (!addr) return input.focus();
          form.recipient = addr;
          local = 'amount';
          if (flow.state.step === 'error') flow.cancel();
          render(flow.state);
        },
      },
      steps(STEPS, 0),
      h('h2', {}, 'Who gets the coins?'),
      scanArea,
      h('div', { class: 'card' }, f.wrap, tools, linkBox, recentBox),
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Next: amount'), button('Cancel', () => ctx.go('home'), 'btn ghost')),
      // 0.9.0: the secondary way to "Pay many" (also in More).
      w.canSign && !w.hardware ? h('p', { class: 'center pm-link' }, h('button', { type: 'button', class: 'linkish', id: 'to-paymany', onclick: () => ctx.go('paymany', { from: 'send' }) }, 'Paying several people? Pay many at once')) : null,
    );
  };

  /* ---------------------------------------------------------------- step 2: amount */
  const amountStep = (error?: string): HTMLElement => {
    const snap = w.snapshot;
    const spendable = w.spendable();
    const total = spendable.reduce((s, u) => s + u.value, 0n);
    const max = maxSendable(w.network, spendable, form.recipient);
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'amount-input', placeholder: '0.00' }) as HTMLInputElement;
    const f = field('Amount (DOGE)', input, `At least ${formatDoge(MIN_SEND)} DOGE.`);
    const maxBtn = h('button', { type: 'button', class: 'btn small max-btn', 'aria-pressed': String(form.sweep) }, 'Send all') as HTMLButtonElement;
    const sub = h('input', { type: 'checkbox', id: 'subtract-fee' }) as HTMLInputElement;
    const subWrap = h('div', { class: 'check' }, sub, h('label', { for: 'subtract-fee' }, 'Take the fee from the amount (the recipient gets a little less)'));
    const explain = h('p', { class: 'hint', 'aria-live': 'polite' });
    // 0.11.0: the value in the chosen currency, when one is chosen (display only; the payment is in DOGE).
    const fiatLine = h('p', { class: 'hint fiat-hint', id: 'amount-fiat' });
    // 0.12.0: type the amount in the chosen currency instead (DOGE | USD). The payment is always in
    // DOGE: the typed value is converted, rounded down to 0.01 DOGE, and the DOGE amount is shown here
    // and on the review. Only offered while a currency is chosen and a rate is loaded.
    let fiatMode = false;
    const converted = (): bigint | undefined => {
      const q = ctx.app.fiatQuote();
      return q ? fiatToKoinu(input.value, BigInt(q.priceE8)) : undefined;
    };
    const dogeValue = (): string => {
      if (!fiatMode) return input.value;
      const k = converted();
      return k === undefined ? (input.value.trim() ? 'x' : '') : formatDoge(k);
    };
    const drawFiat = () => {
      const q = ctx.app.fiatQuote();
      let t: string | undefined;
      if (fiatMode) {
        const k = converted();
        t = k !== undefined ? `= ${doge(k)} is sent` : input.value.trim() ? `Type an amount in ${q?.currency ?? ''}, like 12.50.` : undefined;
      } else {
        try {
          t = q && input.value.trim() ? `about ${fiatText(parseAmountInput(input.value), q)}` : undefined;
        } catch {
          t = undefined;
        }
      }
      fiatLine.textContent = t ?? '';
      fiatLine.hidden = !t;
      unitBox.hidden = !q || form.sweep;
      if (q) curBtn.textContent = q.currency;
    };
    const dogeBtn = h('button', { type: 'button', class: 'seg', 'aria-pressed': 'true', id: 'unit-doge' }, 'DOGE') as HTMLButtonElement;
    const curBtn = h('button', { type: 'button', class: 'seg', 'aria-pressed': 'false', id: 'unit-fiat' }, ctx.app.fiat ?? '') as HTMLButtonElement;
    const unitBox = h('div', { class: 'segs unit-segs', role: 'group', 'aria-label': 'Type the amount in', hidden: true }, dogeBtn, curBtn);
    const setMode = (on: boolean) => {
      if (on === fiatMode) return;
      const before = dogeValue();
      fiatMode = on;
      dogeBtn.setAttribute('aria-pressed', String(!on));
      curBtn.setAttribute('aria-pressed', String(on));
      const lab = f.wrap.querySelector('label');
      if (lab) lab.textContent = on ? `Amount (${ctx.app.fiat})` : 'Amount (DOGE)';
      // Carry the value across: DOGE -> its value in the currency, or the converted DOGE back.
      const q = ctx.app.fiatQuote();
      if (on && q && before.trim()) {
        try {
          const c = fiatCents(parseAmountInput(before), BigInt(q.priceE8));
          input.value = `${c / 100n}.${(c % 100n).toString().padStart(2, '0')}`;
        } catch {
          input.value = '';
        }
      } else if (!on) input.value = before === 'x' ? '' : before;
      form.amount = dogeValue();
      validate(false);
      drawFiat();
      input.focus();
    };
    dogeBtn.addEventListener('click', () => setMode(false));
    curBtn.addEventListener('click', () => setMode(true));
    sub.checked = form.subtractFee;
    const sync = () => {
      maxBtn.setAttribute('aria-pressed', String(form.sweep));
      maxBtn.textContent = form.sweep ? 'Sending all' : 'Send all';
      input.readOnly = form.sweep;
      sub.disabled = form.sweep;
      subWrap.classList.toggle('disabled', form.sweep);
      if (form.sweep) {
        input.value = max ? formatDoge(max.amount) : '';
        explain.textContent = max
          ? `Sends everything you can spend: ${doge(max.amount)} after the ${doge(max.fee)} fee. Nothing comes back as change. The exact numbers are on the next screen.`
          : 'There is not enough to send after the fee.';
      } else {
        explain.textContent = form.subtractFee ? 'The recipient gets the amount minus the network fee.' : 'The network fee is added on top. The exact fee is on the next screen.';
      }
    };
    const validate = (final: boolean): boolean => {
      if (form.sweep) {
        setFieldError(f, max ? undefined : 'There is not enough to send after the fee.');
        return !!max;
      }
      if (!input.value.trim()) {
        if (final) setFieldError(f, 'Enter an amount.');
        return false;
      }
      try {
        if (fiatMode && converted() === undefined) throw new WalletError('INVALID_AMOUNT', `Type an amount in ${ctx.app.fiat}, like 12.50.`);
        const v = parseAmountInput(dogeValue());
        if (v > total) throw new WalletError('INSUFFICIENT_FUNDS', `You can spend at most ${doge(total)}${form.subtractFee ? '' : ' before the fee'}.`);
        if (!form.subtractFee && max && v > max.amount && v <= total) throw new WalletError('INSUFFICIENT_FUNDS', `With the fee on top, the most you can send is about ${doge(max.amount)}. Use Send all, or take the fee from the amount.`);
        setFieldError(f, undefined);
        return true;
      } catch (e) {
        setFieldError(f, userMessage(e));
        return false;
      }
    };
    input.value = form.amount;
    input.addEventListener('input', () => {
      form.amount = dogeValue();
      validate(false);
      drawFiat();
    });
    maxBtn.addEventListener('click', () => {
      if (!form.sweep) setMode(false);
      form.sweep = !form.sweep;
      if (!form.sweep) input.value = form.amount;
      sync();
      validate(false);
      drawFiat();
    });
    drawFiat();
    if (ctx.app.fiat) void ctx.app.refreshRate().then(drawFiat);
    sub.addEventListener('change', () => {
      form.subtractFee = sub.checked;
      sync();
      if (input.value) validate(false);
    });
    sync();
    if (error) setFieldError(f, error);
    const amountRow = h('div', { class: 'amount-row' }, input, maxBtn);
    // field() put the input in its wrap; move it into the row so the Max button sits beside it.
    f.wrap.insertBefore(amountRow, f.error);
    return h(
      'form',
      {
        novalidate: true,
        onsubmit: (e: Event) => {
          e.preventDefault();
          if (!validate(true)) return input.focus();
          void flow.prepare({ recipient: form.recipient, amount: form.sweep ? '' : dogeValue().trim(), sweep: form.sweep, subtractFee: !form.sweep && form.subtractFee });
        },
      },
      steps(STEPS, 1),
      h('h2', {}, 'How much?'),
      h(
        'div',
        { class: 'card' },
        h('p', { class: 'label' }, 'To'),
        h('div', { class: 'to-line' }, h('p', { class: 'mono' }, form.recipient), h('button', { type: 'button', class: 'linkish', onclick: () => {
          local = 'recipient';
          render(flow.state);
        } }, 'Change')),
        h('p', { class: 'avail' }, snap.updatedAt ? `Available: ${doge(total)}` : 'The balance is not loaded yet.'),
        unitBox,
        f.wrap,
        fiatLine,
        subWrap,
        explain,
      ),
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Review payment'), button('Back', () => {
        local = 'recipient';
        render(flow.state);
      }, 'btn ghost')),
    );
  };

  /* ---------------------------------------------------------------- step 3: review */
  /* ---------------------------------------------------------------- 0.8.0: what the Ledger should show */
  const deviceList = (r: Review): HTMLElement => {
    const d = deviceScreens(r);
    return h(
      'div',
      { class: 'card device-screens', id: 'device-screens' },
      h('p', { class: 'label' }, 'Your Ledger should show'),
      rows([...d.outputs.map((o, i) => [`Output ${i + 1}`, h('span', {}, h('span', { class: 'strong' }, o.amount), h('br', {}), h('span', { class: 'mono small' }, o.address)), 'wide'] as const), ['Fees', d.fee]]),
      r.changeAddress ? h('p', { class: 'small muted' }, 'Your change is not shown: the Ledger checks that it goes back to its own key.') : null,
      r.network.name !== 'mainnet' ? h('p', { class: 'small muted' }, 'On testnet your Ledger shows addresses in their mainnet form (starting with D or A/9). Same key, same coins.') : null,
    );
  };

  const deviceStep = (r: Review, p: DeviceProgress): HTMLElement => {
    const of = p.index !== undefined && p.total !== undefined ? ` ${p.index + 1} of ${p.total}` : '';
    const text =
      p.kind === 'connect'
        ? 'Connecting to your Ledger. If the browser asks, choose your Ledger in its list.'
        : p.kind === 'app'
          ? 'Checking the Dogecoin app on your Ledger...'
          : p.kind === 'trusted-input'
            ? `Sending coin${of} to your Ledger, so it can check its amount...`
            : p.kind === 'public-key'
              ? `Checking the key of coin${of} on your Ledger...`
              : p.kind === 'review'
                ? 'Check the payment on your Ledger. If every line matches, approve it there.'
                : p.kind === 'signing'
                  ? `Signing coin${of} on your Ledger...`
                  : 'Checking the signatures on this device...';
    return h(
      'div',
      { class: 'device-sign' },
      steps(STEPS, 3),
      h('h2', {}, p.kind === 'review' ? 'Confirm on your Ledger' : 'Signing on your Ledger'),
      stateBox('loading', text),
      p.kind === 'review' || p.kind === 'connect' || p.kind === 'app' || p.kind === 'trusted-input' || p.kind === 'public-key' ? deviceList(r) : null,
      h('p', { class: 'help-line' }, 'If anything on the Ledger differs from this screen, reject it on the Ledger. Nothing is sent until the signed payment passes the checks here.'),
    );
  };

  const reviewStep = (r: Review, deviceError?: string): HTMLElement => {
    const ack = h('input', { type: 'checkbox', id: 'ack' }) as HTMLInputElement;
    const watchOnly = w.watchOnly;
    const hardware = w.hardware;
    const go = button(watchOnly ? 'Save unsigned transaction file' : hardware ? 'Confirm on your Ledger' : 'Confirm and send', () => {
      if (!ack.checked) return;
      go.disabled = true;
      if (watchOnly) {
        const f = w.unsignedFileFor(r);
        toast(saveFile(f.name, f.text) ? `Saved ${f.name}. Sign it on the device with your keys.` : 'The file could not be saved.');
        go.disabled = false;
        return;
      }
      ctx.app.confirmSend(() => flow.confirm(), () => (go.disabled = false));
    }, 'btn primary big');
    go.disabled = true;
    ack.addEventListener('change', () => (go.disabled = !ack.checked));
    const hintBox = h('p', { class: 'hint fee-hint', 'aria-live': 'polite' });
    void w.feeEstimates().then((est) => {
      const hint = feeHint(est, r.feeRate);
      if (hint) hintBox.textContent = hint.text;
    });
    const modeText = r.mode === 'sweep' ? 'Send max: every confirmed coin, no change.' : r.mode === 'subtract-fee' ? 'The fee is taken from the amount.' : 'The fee is added on top of the amount.';
    return h(
      'div',
      { class: 'review' },
      steps(STEPS, 2),
      h('h2', {}, 'Check every line'),
      deviceError ? stateCard('bad', 'Not signed', deviceError) : null,
      h(
        'div',
        { class: 'card sheet' },
        h('div', { class: 'review-hero' }, h('p', { class: 'label' }, 'The recipient gets'), bigAmount(r.recipientGets), h('p', { class: 'mono small to' }, r.recipient), r.toSelf ? chip('One of your own addresses', 'info') : null),
        reviewSentence(r, ctx.app.fiatQuote()),
        rows([
          ['Recipient gets', doge(r.recipientGets)],
          ['Network fee', doge(r.fee)],
          ['Change back to you', r.changeAddress ? doge(r.change) : 'none'],
          ['Leaves your wallet', doge(r.total), 'strong total'],
        ]),
        hintBox,
        h(
          'details',
          { class: 'mini' },
          h('summary', {}, 'Details'),
          rows([
            r.changeAddress ? ['Change address (yours)', h('span', { class: 'mono' }, r.changeAddress), 'wide'] : null,
            ['How', modeText, 'wide'],
            ['Fee rate', `${formatDoge(r.feeRate)} DOGE per 1000 bytes (Dogecoin Core's recommended rate)`, 'wide'],
            ['Coins spent', `${r.inputCount} (${doge(r.inputTotal)}), about ${r.estimatedSize} bytes`],
            ['Network', r.network.name],
          ]),
        ),
        r.mode === 'subtract-fee' && r.requested !== r.recipientGets ? h('p', { class: 'small muted' }, `You entered ${doge(r.requested)}; the fee comes out of it.`) : null,
      ),
      form.label || form.message
        ? h('div', { class: 'link-box' }, h('p', { class: 'small muted' }, 'From the payment link. Check that it matches what you expect.'), rows([form.label ? ['Label', form.label] : null, form.message ? ['Message', form.message] : null]))
        : null,
      r.changeTopUp > 0n ? h('p', { class: 'help-line' }, `${doge(r.changeTopUp)} more was taken from the payment so that your change is not below 0.01 DOGE (it would be lost as dust).`) : null,
      r.discardedChange > 0n ? h('p', { class: 'help-line' }, `${doge(r.discardedChange)} of leftover change is under 0.01 DOGE and is included in the fee above.`) : null,
      r.toSelf ? h('p', { class: 'help-line' }, 'This address belongs to this wallet. You only pay the fee.') : null,
      h(
        'div',
        { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
        icon(r.feeCheck.ok ? 'check' : 'warn'),
        h('p', {}, h('strong', {}, r.feeCheck.ok ? 'Second fee check passed. ' : 'Second fee check failed. '), r.feeCheck.ok ? `The fee was worked out again from the payment itself: ${doge(r.feeCheck.fee)}, under the ${doge(r.feeCheck.maxFee)} limit. Checked once more before signing.` : `Worked out again from the payment itself: ${doge(r.feeCheck.fee)}, over the ${doge(r.feeCheck.maxFee)} limit.`),
      ),
      watchOnly ? h('p', { class: 'help-line' }, 'This device cannot sign. Save the unsigned file and open it in the wallet that has your keys (Transaction file).') : null,
      hardware ? deviceList(r) : null,
      h('div', { class: 'check big' }, ack, h('label', { for: 'ack' }, watchOnly ? 'The address and amounts are right.' : 'The address and amounts are right. I understand this cannot be undone.')),
      h('div', { class: 'actions stack' }, go, button('Back', () => {
        local = 'amount';
        flow.cancel();
      }, 'btn ghost')),
    );
  };

  /* ---------------------------------------------------------------- step 5: done */
  const doneStep = (txid: string, r: Review | undefined, alreadyKnown: boolean): HTMLElement => {
    const track = h('div', { class: 'track', role: 'status', 'aria-live': 'polite' });
    const update = () => {
      const t = w.snapshot.tracking[txid];
      clear(track);
      // 0.12.0: the four steps (signed, accepted, in a block, settled) instead of one chip.
      append(track, sentTimeline(w.snapshot, txid));
      if (t?.lastChecked || t?.error) append(track, h('p', { class: 'muted small tl-checked' }, t.lastChecked ? `Checked ${timeText(t.lastChecked)}.` : '', t.error ? ` ${t.error}` : ''));
    };
    update();
    ctx.onLeave(w.subscribe(update));
    return h(
      'div',
      { class: 'done' },
      steps(STEPS, 4),
      h(
        'div',
        { class: 'card done-card' },
        h('div', { class: 'done-mark', 'aria-hidden': 'true' }, icon('check', 'ic big')),
        h('h2', {}, 'Sent'),
        r ? bigAmount(r.recipientGets) : null,
        r ? h('p', { class: 'mono small muted to' }, `to ${r.recipient}`) : null,
        track,
        h('p', { class: 'small muted' }, alreadyKnown ? 'The network already had this transaction. It was not sent twice.' : 'Your server accepted the transaction. It is followed until it has 6 confirmations.'),
      ),
      h('div', { class: 'card' }, h('p', { class: 'label' }, 'Transaction id'), h('p', { class: 'mono txid' }, txid)),
      h(
        'div',
        { class: 'actions stack' },
        button('Back to wallet', () => ctx.go('home'), 'btn primary big'),
        h('button', { type: 'button', class: 'btn', onclick: async () => toast((await copyText(txid)) ? 'Transaction id copied.' : 'Copy failed: select it and copy.') }, icon('copy'), ' Copy transaction id'),
        button('View details', () => ctx.go('tx', { txid }), 'btn ghost'),
      ),
    );
  };

  append(ctx.main, screenHeader(w.watchOnly ? 'Prepare a payment' : 'Send', undefined, { label: 'Home', onClick: () => ctx.go('home') }), box);
  const resume = typeof ctx.params.resume === 'string' ? ctx.params.resume : undefined;
  if (resume) {
    try {
      render(flow.resume(resume));
    } catch {
      render(flow.state);
    }
  } else {
    render(flow.state);
    // 0.7.0: a payment link opened with the wallet (web+dogecoin:), handed over after unlock.
    if (typeof ctx.params.link === 'string') {
      const err = useCode(ctx.params.link);
      if (err) toast(err, 'warn');
    }
  }
  // The balance may still be loading: re-render the form steps once it arrives.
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

/**
 * 0.11.0: the review in one sentence, above the line-by-line table: who gets what, the fee, and what
 * leaves the wallet. Same numbers as the rows (they come from the same review).
 */
export function reviewSentence(r: Review, quote?: Parameters<typeof fiatText>[1]): HTMLElement {
  const to = r.toSelf ? 'one of your own addresses' : shortAddress(r.recipient);
  const fiat = fiatText(r.total, quote);
  const what = r.mode === 'sweep' ? `everything you can spend, ${doge(r.recipientGets)},` : doge(r.recipientGets);
  return h(
    'p',
    { class: 'review-sentence', id: 'review-sentence' },
    `You are sending ${what} to ${to}. The network fee is ${doge(r.fee)}${r.mode === 'subtract-fee' ? ', taken from the amount' : ''}, so ${doge(r.total)}${fiat ? ` (about ${fiat})` : ''} leaves your wallet.`,
  );
}

/**
 * 0.7.0: "Paste the payment link": a field that takes a dogecoin: link (or an address) and fills the
 * payment. Shown instead of the camera where the browser cannot read QR codes, and in the camera
 * view when the camera cannot be opened.
 */
function linkField(ctx: ViewCtx, use: (text: string) => string | undefined, id: string): HTMLElement {
  const input = h('input', { type: 'text', id, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', class: 'mono', inputmode: 'url', placeholder: 'dogecoin:...' }) as HTMLInputElement;
  const f = field('Paste the payment link', input, 'A dogecoin: link from a shop or a friend. Its address, amount and label are filled in for you.');
  const tryIt = (text: string) => {
    if (!text.trim()) return;
    const err = use(text);
    setFieldError(f, err);
  };
  input.addEventListener('input', () => {
    if (/^(web\+)?dogecoin:/i.test(input.value.trim()) && /[?]amount=|^(web\+)?dogecoin:[A-Za-z0-9]{25,40}$/i.test(input.value.trim())) tryIt(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      tryIt(input.value);
    }
  });
  const row = h('div', { class: 'link-row' }, input, h('button', { type: 'button', class: 'btn small', onclick: async () => {
    if (input.value.trim()) return tryIt(input.value);
    if (!ctx.env.readClipboard) return input.focus();
    try {
      input.value = await ctx.env.readClipboard();
      tryIt(input.value);
    } catch {
      toast('Paste was not allowed. Long-press the field and paste.', 'warn');
    }
  } }, input.value ? 'Use' : 'Paste'));
  f.wrap.insertBefore(row, f.error);
  return h('div', { class: 'card link-card' }, f.wrap);
}

/**
 * 0.7.0: the camera view. Full screen: the rear camera, a framing guide, a torch toggle when the
 * camera has one, and Cancel. The browser's BarcodeDetector reads the code. The camera stops when
 * the view closes for any reason (a code was read, Cancel, Escape, leaving the screen, the page
 * being hidden). Returns the stop function.
 */
function openScanner(ctx: ViewCtx, Detector: BarcodeDetectorCtor, use: (text: string) => string | undefined, onClose: () => void): () => void {
  const doc = ctx.app.doc;
  let stream: MediaStream | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let detector: InstanceType<BarcodeDetectorCtor> | undefined;
  const video = h('video', { class: 'scan-video', playsinline: true, muted: true, autoplay: true, 'aria-hidden': 'true' }) as HTMLVideoElement;
  video.muted = true;
  const statusLine = h('p', { class: 'scan-status', role: 'status', 'aria-live': 'polite' }, 'Opening the camera...');
  const torchBtn = h('button', { type: 'button', class: 'btn scan-torch', 'aria-pressed': 'false', hidden: true }, icon('sun'), h('span', {}, 'Light')) as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'btn scan-cancel' }, 'Cancel') as HTMLButtonElement;
  const fallback = h('div', { class: 'scan-fallback', hidden: true });
  const view = h(
    'div',
    { class: 'scan-view', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'scan-h' },
    h('div', { class: 'scan-stage' }, video, h('div', { class: 'scan-frame', 'aria-hidden': 'true' }, h('i', { class: 'c tl' }), h('i', { class: 'c tr' }), h('i', { class: 'c bl' }), h('i', { class: 'c br' }))),
    h('div', { class: 'scan-panel' }, h('h2', { id: 'scan-h' }, 'Scan a payment code'), statusLine, fallback, h('div', { class: 'scan-actions' }, torchBtn, cancel)),
  );
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = undefined;
    video.srcObject = null;
    view.remove();
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('visibilitychange', onHidden);
    doc.body.classList.remove('scanning');
    onClose();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      stop();
    } else if (e.key === 'Tab') {
      const items = [...view.querySelectorAll<HTMLElement>('button:not([hidden]), input')].filter((x) => !x.closest('[hidden]'));
      if (items.length === 0) return;
      const i = items.indexOf(doc.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) {
        e.preventDefault();
        items[items.length - 1]!.focus();
      } else if (!e.shiftKey && i === items.length - 1) {
        e.preventDefault();
        items[0]!.focus();
      }
    }
  };
  const onHidden = () => {
    if (doc.visibilityState === 'hidden') stop();
  };
  /** A code was read: use it, or say why not and keep scanning. */
  const found = (text: string): boolean => {
    const err = use(text);
    if (err === undefined) {
      stop();
      return true;
    }
    statusLine.textContent = err;
    return false;
  };
  const showFallback = (why: string) => {
    statusLine.textContent = why;
    video.hidden = true;
    view.classList.add('no-camera');
    fallback.replaceChildren();
    if (detector) {
      const file = h('input', { type: 'file', accept: 'image/*', id: 'scan-photo', class: 'sr-only' }) as HTMLInputElement;
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        file.value = '';
        if (!f) return;
        statusLine.textContent = 'Reading the photo...';
        try {
          const bmp = await createImageBitmap(f);
          const codes = await detector!.detect(bmp);
          bmp.close?.();
          const text = codes[0]?.rawValue;
          if (!text) statusLine.textContent = 'No QR code was found in that photo. Try a sharper, closer photo.';
          else found(text);
        } catch {
          statusLine.textContent = 'That photo could not be read. Try another one, or paste the payment link.';
        }
      });
      fallback.append(h('label', { for: 'scan-photo', class: 'btn primary big scan-photo' }, icon('file'), h('span', {}, 'Choose a photo of the code')), file);
    }
    fallback.append(linkField(ctx, (t) => {
      const err = use(t);
      if (err === undefined) stop();
      return err;
    }, 'scan-link'));
    fallback.hidden = false;
  };
  const tick = async () => {
    if (stopped || !detector) return;
    try {
      if (video.readyState >= 2) {
        const codes = await detector.detect(video);
        const text = codes[0]?.rawValue;
        if (text && found(text)) return;
      }
    } catch {
      /* a frame that cannot be read: keep trying */
    }
    if (!stopped) timer = setTimeout(() => void tick(), 250);
  };
  cancel.addEventListener('click', stop);
  torchBtn.addEventListener('click', async () => {
    const track = stream?.getVideoTracks()[0];
    if (!track) return;
    const on = torchBtn.getAttribute('aria-pressed') !== 'true';
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      torchBtn.setAttribute('aria-pressed', String(on));
    } catch {
      torchBtn.hidden = true;
    }
  });
  doc.body.append(view);
  doc.body.classList.add('scanning');
  doc.addEventListener('keydown', onKey, true);
  doc.addEventListener('visibilitychange', onHidden);
  cancel.focus();
  try {
    detector = new Detector({ formats: ['qr_code'] });
  } catch {
    detector = undefined;
  }
  if (!detector) {
    showFallback('This browser cannot read QR codes.');
    return stop;
  }
  if (!ctx.env.getCamera) {
    showFallback('No camera is available here.');
    return stop;
  }
  void ctx.env.getCamera().then(
    async (s) => {
      if (stopped) {
        for (const t of s.getTracks()) t.stop();
        return;
      }
      stream = s;
      video.srcObject = s;
      const track = s.getVideoTracks()[0];
      const caps = (track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as { torch?: boolean };
      torchBtn.hidden = caps.torch !== true;
      try {
        await video.play();
      } catch {
        /* autoplay of a muted camera stream is allowed; detection still runs on frames */
      }
      statusLine.textContent = 'Point the camera at the QR code.';
      void tick();
    },
    (e: unknown) => {
      if (stopped) return;
      const name = (e as { name?: string } | null)?.name;
      showFallback(name === 'NotAllowedError' ? 'Camera access was not allowed.' : 'The camera could not be opened.');
    },
  );
  return stop;
}
