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
import { groupAddress } from '../../lib/pay-request.js';
import { fiatCents, fiatText, fiatToKoinu } from '../../lib/display.js';
import { fmtDate, lazy, t } from '../../lib/i18n.js';

const STEPS = lazy(() => ([t('send.recipient'), t('home.amount'), t('paymany.review'), t('paymany.sending2'), t('start.done')] as const));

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
  if (scheme && scheme[1]!.toLowerCase() !== 'dogecoin') return { ok: false, reason: t('send.thisCodeIsNot', { toLowerCase: scheme[1]!.slice(0, 20).toLowerCase() }) };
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
  // 0.14.0: a redraw (the balance arriving) waits while the camera is open, instead of closing it under the person.
  let redrawAfterScan = false;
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
      ctx.announce(t('send.paymentLinkReadBuilding'));
      void flow.prepare({ recipient: form.recipient, amount: form.amount, sweep: false, subtractFee: false });
    } else {
      local = 'amount';
      ctx.announce(t('send.addressReadEnterThe'));
      render(flow.state);
    }
    return undefined;
  };

  const focusStep = () => focusFirstStep(box, ctx.announce);

  const render = (s: SendState): void => {
    redrawAfterScan = false; // this is the redraw
    stopScan?.();
    clear(box);
    const blocked = w.sendBlocker();
    if ((s.step === 'idle' || s.step === 'error') && blocked && blocked.code !== 'NOT_LOADED') {
      const card = stateCard(
        blocked.code === 'NO_ENDPOINT' ? 'info' : 'bad',
        blocked.code === 'DISAGREEMENT' ? t('home.yourServersDisagree') : blocked.code === 'NO_ENDPOINT' ? t('paymany.connectAServerFirst') : t('paymany.sendingIsBlocked'),
        blocked.message,
        blocked.code === 'NO_ENDPOINT' ? button(t('paymany.addAServer'), () => ctx.go('endpoint'), 'btn small primary') : button(t('home.checkAgain'), () => void w.refresh(), 'btn small'),
        button(t('paymany.backToWallet'), () => ctx.go('home'), 'btn small ghost'),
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
        append(box, steps(STEPS, 2), h('h2', { class: 'sr-only' }, t('paymany.buildingThePayment')), stateBox('loading', t('send.checkingYourCoinsAgainst')));
        break;
      case 'review':
        append(box, reviewStep(s.review, s.deviceError));
        break;
      case 'device':
        append(box, deviceStep(s.review, s.progress));
        break;
      case 'broadcasting':
        append(box, steps(STEPS, 3), h('h2', {}, t('paymany.sending')), stateBox('loading', t('send.signedAndCheckedHanding')));
        break;
      case 'sent':
        append(box, doneStep(s.txid, s.review, s.alreadyKnown));
        break;
      case 'unknown':
        append(
          box,
          steps(STEPS, 3),
          h('h2', {}, t('paymany.notSureItWas')),
          note('warn', s.message),
          h('p', { class: 'mono small' }, t('paymany.txid', { txid: s.txid })),
          h('div', { class: 'actions stack' }, button(t('home.tryAgainSameTransaction'), () => void flow.retry(), 'btn primary big'), button(t('paymany.backToWallet'), () => ctx.go('home'))),
        );
        break;
      case 'rejected':
        append(
          box,
          steps(STEPS, 3),
          h('h2', {}, t('receipt.refusedByTheNetwork')),
          note('danger', s.message, t('send.noCoinsMovedThe')),
          h('div', { class: 'actions stack' }, button(t('paymany.backToWallet'), () => ctx.go('home'), 'btn primary big')),
        );
        break;
    }
    focusStep();
  };

  /* ---------------------------------------------------------------- step 1: recipient */
  const recipientStep = (error?: string): HTMLElement => {
    const input = h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', class: 'mono', inputmode: 'text', placeholder: t('send.addressOrDogecoinLink') }) as HTMLInputElement;
    const f = field(t('send.recipientAddress'), input, t('send.pasteAnAddressOr'));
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
            h('p', { class: 'small muted' }, t('send.fromThePaymentLink')),
            rows([form.linkAmount !== undefined ? [t('send.asksFor'), doge(form.linkAmount)] : null, form.label ? [t('send.label'), form.label] : null, form.message ? [t('send.message'), form.message] : null]),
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
          toast(t('send.pasteWasNotAllowed'), 'warn');
        }
      } }, t('send.paste')));
    }
    if (!tools.firstChild) tools.hidden = true;
    // 0.11.0: people this wallet paid before, from its own history (no address book is stored).
    const recent = recentRecipients(w.snapshot.history);
    const recentBox = recent.length
      ? h(
          'div',
          { class: 'recent', id: 'recent-recipients' },
          h('p', { class: 'label' }, t('send.paidBefore')),
          h('ul', { class: 'recent-list' }, ...recent.map((r) =>
            h('li', {}, h('button', { type: 'button', class: 'recent-row', 'aria-label': t('send.payAgain', { address: r.address }), onclick: () => {
              accept(r.address);
              input.focus();
            } }, h('span', { class: 'mono' }, shortAddress(r.address)), h('span', { class: 'small muted' }, t('send.last', { amount: doge(r.lastAmount), v: r.time ? ` · ${fmtDate(r.time * 1000)}` : '' })))),
          )),
        )
      : null;
    // 0.7.0: one prominent way in from a QR code. With the browser's BarcodeDetector: the camera
    // view. Without it (no decoder is bundled): a field for the payment link.
    const Detector = ctx.env.barcodeDetector;
    let scanArea: HTMLElement;
    if (Detector) {
      const scanBtn = h('button', { type: 'button', class: 'btn big scan-btn', id: 'scan-qr' }, icon('scan'), h('span', {}, t('send.scanQrCode'))) as HTMLButtonElement;
      scanBtn.addEventListener('click', () => {
        stopScan?.();
        stopScan = openScanner(ctx, Detector, useCode, () => {
          stopScan = undefined;
          if (redrawAfterScan && scanBtn.isConnected) renderKeepingTyping();
          redrawAfterScan = false;
          (scanBtn.isConnected ? scanBtn : box.querySelector<HTMLButtonElement>('#scan-qr'))?.focus();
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
      h('h2', {}, t('send.whoGetsTheCoins')),
      scanArea,
      h('div', { class: 'card' }, f.wrap, tools, linkBox, recentBox),
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('send.nextAmount')), button(t('start.cancel'), () => ctx.go('home'), 'btn ghost')),
      // 0.9.0: the secondary way to "Pay many" (also in More).
      w.canSign && !w.hardware ? h('p', { class: 'center pm-link' }, h('button', { type: 'button', class: 'linkish', id: 'to-paymany', onclick: () => ctx.go('paymany', { from: 'send' }) }, t('send.payingSeveralPeoplePay'))) : null,
    );
  };

  /* ---------------------------------------------------------------- step 2: amount */
  const amountStep = (error?: string): HTMLElement => {
    const snap = w.snapshot;
    const spendable = w.spendable();
    const total = spendable.reduce((s, u) => s + u.value, 0n);
    const max = maxSendable(w.network, spendable, form.recipient);
    const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'amount-input', placeholder: '0.00' }) as HTMLInputElement;
    const f = field(t('send.amountDoge'), input, t('send.atLeastDoge', { amount: formatDoge(MIN_SEND) }));
    const maxBtn = h('button', { type: 'button', class: 'btn small max-btn', 'aria-pressed': String(form.sweep) }, t('send.sendAll')) as HTMLButtonElement;
    const sub = h('input', { type: 'checkbox', id: 'subtract-fee' }) as HTMLInputElement;
    const subWrap = h('div', { class: 'check' }, sub, h('label', { for: 'subtract-fee' }, t('send.takeTheFeeFrom')));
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
      let tq: string | undefined;
      if (fiatMode) {
        const k = converted();
        tq = k !== undefined ? t('send.isSent', { amount: doge(k) }) : input.value.trim() ? t('send.typeAnAmountIn2', { v: q?.currency ?? '' }) : undefined;
      } else {
        try {
          tq = q && input.value.trim() ? t('paymany.about', { amount: fiatText(parseAmountInput(input.value), q) }) : undefined;
        } catch {
          tq = undefined;
        }
      }
      fiatLine.textContent = tq ?? '';
      fiatLine.hidden = !tq;
      unitBox.hidden = !q || form.sweep;
      if (q) curBtn.textContent = q.currency;
    };
    const dogeBtn = h('button', { type: 'button', class: 'seg', 'aria-pressed': 'true', id: 'unit-doge' }, 'DOGE') as HTMLButtonElement;
    const curBtn = h('button', { type: 'button', class: 'seg', 'aria-pressed': 'false', id: 'unit-fiat' }, ctx.app.fiat ?? '') as HTMLButtonElement;
    const unitBox = h('div', { class: 'segs unit-segs', role: 'group', 'aria-label': t('send.typeTheAmountIn'), hidden: true }, dogeBtn, curBtn);
    const setMode = (on: boolean) => {
      if (on === fiatMode) return;
      const before = dogeValue();
      fiatMode = on;
      dogeBtn.setAttribute('aria-pressed', String(!on));
      curBtn.setAttribute('aria-pressed', String(on));
      const lab = f.wrap.querySelector('label');
      if (lab) lab.textContent = on ? t('send.amount', { fiat: ctx.app.fiat }) : t('send.amountDoge');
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
      maxBtn.textContent = form.sweep ? t('send.sendingAll') : t('send.sendAll');
      input.readOnly = form.sweep;
      sub.disabled = form.sweep;
      subWrap.classList.toggle('disabled', form.sweep);
      if (form.sweep) {
        input.value = max ? formatDoge(max.amount) : '';
        explain.textContent = max
          ? t('send.sendsEverythingYouCan', { amount: doge(max.amount), amount2: doge(max.fee) })
          : t('send.thereIsNotEnough');
      } else {
        explain.textContent = form.subtractFee ? t('send.theRecipientGetsThe') : t('send.theNetworkFeeIs');
      }
    };
    const validate = (final: boolean): boolean => {
      if (form.sweep) {
        setFieldError(f, max ? undefined : t('send.thereIsNotEnough'));
        return !!max;
      }
      if (!input.value.trim()) {
        if (final) setFieldError(f, t('payout.enterAnAmount'));
        return false;
      }
      try {
        if (fiatMode && converted() === undefined) throw new WalletError('INVALID_AMOUNT', t('send.typeAnAmountIn', { fiat: ctx.app.fiat }));
        const v = parseAmountInput(dogeValue());
        // 0.14.0: before the balance has loaded (just after unlocking), say so instead of "at most 0.00 DOGE".
        if (!snap.updatedAt) {
          setFieldError(f, final ? t('payout.theBalanceIsNot') : undefined);
          return false;
        }
        if (v > total) throw new WalletError('INSUFFICIENT_FUNDS', t('send.youCanSpendAt', { amount: doge(total), v: form.subtractFee ? '' : t('sending.beforeTheFee') }));
        if (!form.subtractFee && max && v > max.amount && v <= total) throw new WalletError('INSUFFICIENT_FUNDS', t('send.withTheFeeOn', { amount: doge(max.amount) }));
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
      h('h2', {}, t('send.howMuch')),
      h(
        'div',
        { class: 'card' },
        h('p', { class: 'label' }, t('home.to')),
        h('div', { class: 'to-line' }, h('p', { class: 'mono' }, form.recipient), h('button', { type: 'button', class: 'linkish', onclick: () => {
          local = 'recipient';
          render(flow.state);
        } }, t('send.change'))),
        h('p', { class: 'avail' }, snap.updatedAt ? t('send.available', { amount: doge(total) }) : t('payout.theBalanceIsNot')),
        unitBox,
        f.wrap,
        fiatLine,
        subWrap,
        explain,
      ),
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, t('send.reviewPayment')), button(t('ledger.back'), () => {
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
      h('p', { class: 'label' }, t('send.yourLedgerShouldShow')),
      rows([...d.outputs.map((o, i) => [t('ledger.output', { v: i + 1 }), h('span', {}, h('span', { class: 'strong' }, o.amount), h('br', {}), h('span', { class: 'mono small' }, o.address)), 'wide'] as const), [t('ledger.fees'), d.fee]]),
      r.changeAddress ? h('p', { class: 'small muted' }, t('send.yourChangeIsNot')) : null,
      r.network.name !== 'mainnet' ? h('p', { class: 'small muted' }, t('send.onTestnetYourLedger')) : null,
    );
  };

  const deviceStep = (r: Review, p: DeviceProgress): HTMLElement => {
    const of = p.index !== undefined && p.total !== undefined ? t('send.of', { v: p.index + 1, total: p.total }) : '';
    const text =
      p.kind === 'connect'
        ? t('send.connectingToYourLedger')
        : p.kind === 'app'
          ? t('ledger.checkingTheDogecoinApp')
          : p.kind === 'trusted-input'
            ? t('send.sendingCoinToYour', { of })
            : p.kind === 'public-key'
              ? t('send.checkingTheKeyOf', { of })
              : p.kind === 'review'
                ? t('send.checkThePaymentOn')
                : p.kind === 'signing'
                  ? t('send.signingCoinOnYour', { of })
                  : t('send.checkingTheSignaturesOn');
    return h(
      'div',
      { class: 'device-sign' },
      steps(STEPS, 3),
      h('h2', {}, p.kind === 'review' ? t('send.confirmOnYourLedger') : t('send.signingOnYourLedger')),
      stateBox('loading', text),
      p.kind === 'review' || p.kind === 'connect' || p.kind === 'app' || p.kind === 'trusted-input' || p.kind === 'public-key' ? deviceList(r) : null,
      h('p', { class: 'help-line' }, t('send.ifAnythingOnThe')),
    );
  };

  const reviewStep = (r: Review, deviceError?: string): HTMLElement => {
    const ack = h('input', { type: 'checkbox', id: 'ack' }) as HTMLInputElement;
    const watchOnly = w.watchOnly;
    const hardware = w.hardware;
    const go = button(watchOnly ? t('send.saveUnsignedTransactionFile') : hardware ? t('send.confirmOnYourLedger') : t('send.confirmAndSend'), () => {
      if (!ack.checked) return;
      go.disabled = true;
      if (watchOnly) {
        const f = w.unsignedFileFor(r);
        toast(saveFile(f.name, f.text) ? t('send.savedSignItOn', { name: f.name }) : t('home.theFileCouldNot'));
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
    const modeText = r.mode === 'sweep' ? t('send.sendMaxEveryConfirmed') : r.mode === 'subtract-fee' ? t('send.theFeeIsTaken') : t('send.theFeeIsAdded');
    return h(
      'div',
      { class: 'review' },
      steps(STEPS, 2),
      h('h2', {}, t('send.checkEveryLine')),
      deviceError ? stateCard('bad', t('send.notSigned'), deviceError) : null,
      h(
        'div',
        { class: 'card sheet' },
        h('div', { class: 'review-hero' }, h('p', { class: 'label' }, t('send.theRecipientGets')), bigAmount(r.recipientGets), h('p', { class: 'mono small to grouped', 'aria-label': r.recipient }, ...groupAddress(r.recipient).flatMap((g, i) => [i ? h('wbr') : null, h('span', { class: 'g' }, g)])), r.toSelf ? chip(t('send.oneOfYourOwn2'), 'info') : null),
        reviewSentence(r, ctx.app.fiatQuote()),
        rows([
          [t('send.recipientGets'), doge(r.recipientGets)],
          [t('home.networkFee'), doge(r.fee)],
          [t('paymany.changeBackToYou'), r.changeAddress ? doge(r.change) : 'none'],
          [t('paymany.leavesYourWallet'), doge(r.total), 'strong total'],
        ]),
        hintBox,
        h(
          'details',
          { class: 'mini' },
          h('summary', {}, t('home.details')),
          rows([
            r.changeAddress ? [t('paymany.changeAddressYours'), h('span', { class: 'mono' }, r.changeAddress), 'wide'] : null,
            [t('send.how'), modeText, 'wide'],
            [t('paymany.feeRate'), t('paymany.dogePer1000Bytes', { amount: formatDoge(r.feeRate) }), 'wide'],
            [t('paymany.coinsSpent'), t('paymany.aboutBytes', { inputCount: r.inputCount, amount: doge(r.inputTotal), estimatedSize: r.estimatedSize })],
            [t('ledger.network2'), r.network.name],
          ]),
        ),
        r.mode === 'subtract-fee' && r.requested !== r.recipientGets ? h('p', { class: 'small muted' }, t('send.youEnteredTheFee', { amount: doge(r.requested) })) : null,
      ),
      form.label || form.message
        ? h('div', { class: 'link-box' }, h('p', { class: 'small muted' }, t('send.fromThePaymentLink')), rows([form.label ? [t('send.label'), form.label] : null, form.message ? [t('send.message'), form.message] : null]))
        : null,
      r.changeTopUp > 0n ? h('p', { class: 'help-line' }, t('send.moreWasTakenFrom', { amount: doge(r.changeTopUp) })) : null,
      r.discardedChange > 0n ? h('p', { class: 'help-line' }, t('paymany.ofLeftoverChangeIs', { amount: doge(r.discardedChange) })) : null,
      r.toSelf ? h('p', { class: 'help-line' }, t('payreq.thisAddressBelongsTo')) : null,
      h(
        'div',
        { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
        icon(r.feeCheck.ok ? 'check' : 'warn'),
        h('p', {}, h('strong', {}, r.feeCheck.ok ? t('send.secondFeeCheckPassed') : t('send.secondFeeCheckFailed')), r.feeCheck.ok ? t('send.theFeeWasWorked', { amount: doge(r.feeCheck.fee), amount2: doge(r.feeCheck.maxFee) }) : t('send.workedOutAgainFrom', { amount: doge(r.feeCheck.fee), amount2: doge(r.feeCheck.maxFee) })),
      ),
      watchOnly ? h('p', { class: 'help-line' }, t('send.thisDeviceCannotSign')) : null,
      hardware ? deviceList(r) : null,
      h('div', { class: 'check big' }, ack, h('label', { for: 'ack' }, watchOnly ? t('send.theAddressAndAmounts2') : t('send.theAddressAndAmounts'))),
      h('div', { class: 'actions stack' }, go, button(t('ledger.back'), () => {
        local = 'amount';
        flow.cancel();
      }, 'btn ghost')),
    );
  };

  /* ---------------------------------------------------------------- step 5: done */
  let buzzedFor: string | undefined;
  const doneStep = (txid: string, r: Review | undefined, alreadyKnown: boolean): HTMLElement => {
    // 0.15.0: one short vibration when a payment has just gone out (once per payment, where the device can).
    if (!alreadyKnown && buzzedFor !== txid) {
      buzzedFor = txid;
      ctx.app.haptic('ok');
    }
    const track = h('div', { class: 'track', role: 'status', 'aria-live': 'polite' });
    const update = () => {
      const tq = w.snapshot.tracking[txid];
      clear(track);
      // 0.12.0: the four steps (signed, accepted, in a block, settled) instead of one chip.
      append(track, sentTimeline(w.snapshot, txid));
      if (tq?.lastChecked || tq?.error) append(track, h('p', { class: 'muted small tl-checked' }, tq.lastChecked ? t('send.checked', { time: timeText(tq.lastChecked) }) : '', tq.error ? ` ${tq.error}` : ''));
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
        h('h2', {}, t('home.sent')),
        r ? bigAmount(r.recipientGets) : null,
        r ? h('p', { class: 'mono small muted to' }, t('send.to', { recipient: r.recipient })) : null,
        track,
        h('p', { class: 'small muted' }, alreadyKnown ? t('paymany.theNetworkAlreadyHad') : t('paymany.yourServerAcceptedThe')),
      ),
      h('div', { class: 'card' }, h('p', { class: 'label' }, t('home.transactionId')), h('p', { class: 'mono txid' }, txid)),
      h(
        'div',
        { class: 'actions stack' },
        button(t('paymany.backToWallet'), () => ctx.go('home'), 'btn primary big'),
        h('button', { type: 'button', class: 'btn', onclick: async () => toast((await copyText(txid)) ? t('home.transactionIdCopied') : t('home.copyFailedSelectIt')) }, icon('copy'), t('paymany.copyTransactionId')),
        button(t('send.viewDetails'), () => ctx.go('tx', { txid }), 'btn ghost'),
      ),
    );
  };

  append(ctx.main, screenHeader(w.watchOnly ? t('send.prepareAPayment') : t('home.send'), undefined, { label: t('home.home'), onClick: () => ctx.go('home') }), box);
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
    } else if (ctx.params.scan === true) {
      // 0.15.0: the "Scan" shortcut of the installed app opens the camera at once (where the browser can scan).
      box.querySelector<HTMLButtonElement>('#scan-qr')?.click();
    }
  }
  /**
   * 0.13.1: the redraw that the arriving balance causes must not take the field away from someone who is
   * typing. What is in the fields, which one has the cursor and where the cursor is are put back when the
   * same fields are there after the redraw (same count and kinds, so never across a change of step).
   */
  const renderKeepingTyping = (): void => {
    const fields = (): (HTMLInputElement | HTMLTextAreaElement)[] => Array.from(box.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=file]), textarea'));
    const before = fields();
    const active = document.activeElement;
    const kept = before.map((f) => ({
      kind: f.tagName + ':' + (f as HTMLInputElement).type,
      value: f.value,
      checked: (f as HTMLInputElement).checked,
      focused: f === active,
      start: f === active && f.type !== 'checkbox' ? f.selectionStart : null,
      end: f === active && f.type !== 'checkbox' ? f.selectionEnd : null,
    }));
    render(flow.state);
    const after = fields();
    if (after.length !== kept.length || after.some((f, i) => f.tagName + ':' + (f as HTMLInputElement).type !== kept[i]!.kind)) return;
    after.forEach((f, i) => {
      const k = kept[i]!;
      if ((f as HTMLInputElement).type === 'checkbox') {
        if ((f as HTMLInputElement).checked !== k.checked) (f as HTMLInputElement).click();
      } else if (f.value !== k.value) {
        f.value = k.value;
        f.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (k.focused) {
        f.focus({ preventScroll: true });
        if (k.start !== null && k.end !== null) {
          try {
            f.setSelectionRange(k.start, k.end);
          } catch {
            /* this kind of field has no text selection */
          }
        }
      }
    });
  };

  // The balance may still be loading: re-render the form steps once it arrives.
  let lastStatus = w.snapshot.status;
  ctx.onLeave(
    w.subscribe((s) => {
      if (s.status !== lastStatus && (flow.state.step === 'idle' || flow.state.step === 'error') && s.status !== 'loading') {
        lastStatus = s.status;
        if (stopScan) redrawAfterScan = true;
        else renderKeepingTyping();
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
  const to = r.toSelf ? t('send.oneOfYourOwn') : shortAddress(r.recipient);
  const fiat = fiatText(r.total, quote);
  const what = r.mode === 'sweep' ? t('send.everythingYouCanSpend', { amount: doge(r.recipientGets) }) : doge(r.recipientGets);
  return h(
    'p',
    { class: 'review-sentence', id: 'review-sentence' },
    t('send.youAreSendingTo', { what, to, amount: doge(r.fee), v: r.mode === 'subtract-fee' ? t('send.takenFromTheAmount') : '', amount2: doge(r.total), v2: fiat ? t('send.about', { fiat }) : '' }),
  );
}

/**
 * 0.7.0: "Paste the payment link": a field that takes a dogecoin: link (or an address) and fills the
 * payment. Shown instead of the camera where the browser cannot read QR codes, and in the camera
 * view when the camera cannot be opened.
 */
function linkField(ctx: ViewCtx, use: (text: string) => string | undefined, id: string): HTMLElement {
  const input = h('input', { type: 'text', id, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', class: 'mono', inputmode: 'url', placeholder: 'dogecoin:...' }) as HTMLInputElement; // i18n-ignore (a payment-link example)
  const f = field(t('send.pasteThePaymentLink'), input, t('send.aDogecoinLinkFrom'));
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
      toast(t('send.pasteWasNotAllowed'), 'warn');
    }
  } }, input.value ? t('send.use') : t('send.paste')));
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
  const statusLine = h('p', { class: 'scan-status', role: 'status', 'aria-live': 'polite' }, t('send.openingTheCamera'));
  const torchBtn = h('button', { type: 'button', class: 'btn scan-torch', 'aria-pressed': 'false', hidden: true }, icon('sun'), h('span', {}, t('send.light'))) as HTMLButtonElement;
  const cancel = h('button', { type: 'button', class: 'btn scan-cancel' }, t('start.cancel')) as HTMLButtonElement;
  const fallback = h('div', { class: 'scan-fallback', hidden: true });
  const view = h(
    'div',
    { class: 'scan-view', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'scan-h' },
    h('div', { class: 'scan-stage' }, video, h('div', { class: 'scan-frame', 'aria-hidden': 'true' }, h('i', { class: 'c tl' }), h('i', { class: 'c tr' }), h('i', { class: 'c bl' }), h('i', { class: 'c br' }))),
    h('div', { class: 'scan-panel' }, h('h2', { id: 'scan-h' }, t('send.scanAPaymentCode')), statusLine, fallback, h('div', { class: 'scan-actions' }, torchBtn, cancel)),
  );
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    for (const tq of stream?.getTracks() ?? []) tq.stop();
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
        statusLine.textContent = t('send.readingThePhoto');
        try {
          const bmp = await createImageBitmap(f);
          const codes = await detector!.detect(bmp);
          bmp.close?.();
          const text = codes[0]?.rawValue;
          if (!text) statusLine.textContent = t('send.noQrCodeWas');
          else found(text);
        } catch {
          statusLine.textContent = t('send.thatPhotoCouldNot');
        }
      });
      fallback.append(h('label', { for: 'scan-photo', class: 'btn primary big scan-photo' }, icon('file'), h('span', {}, t('send.chooseAPhotoOf'))), file);
    }
    fallback.append(linkField(ctx, (tq) => {
      const err = use(tq);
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
    showFallback(t('send.thisBrowserCannotRead'));
    return stop;
  }
  if (!ctx.env.getCamera) {
    showFallback(t('send.noCameraIsAvailable'));
    return stop;
  }
  void ctx.env.getCamera().then(
    async (s) => {
      if (stopped) {
        for (const tq of s.getTracks()) tq.stop();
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
      statusLine.textContent = t('send.pointTheCameraAt');
      void tick();
    },
    (e: unknown) => {
      if (stopped) return;
      const name = (e as { name?: string } | null)?.name;
      showFallback(name === 'NotAllowedError' ? t('send.cameraAccessWasNot') : t('send.theCameraCouldNot'));
    },
  );
  return stop;
}
