/**
 * 0.7.0: the payment request screen (docs/PAY-REQUEST.md). Shown when another site opened the
 * wallet with "pay this amount to this address". The person sees the requesting site (from the
 * browser, never from the message), the amount, the full address, the fee, the total and the
 * balance afterwards, and chooses "Pay" or "Cancel". The payment is built, checked, signed and
 * broadcast by the same SendFlow as a normal send, with every guard (fee guards, requirePrevTx,
 * servers-disagree block, wrong-network refusal, insufficient funds). Mainnet payments also need the
 * PIN or password on this sheet. Nothing is approved automatically and no site is remembered.
 */

import { publicServiceFor } from '../../lib/public-service.js';
import { formatDoge } from '@dogejs/core';
import { WalletError, userMessage } from '../../lib/errors.js';
import { groupAddress } from '../../lib/pay-request.js';
import type { Review, SendFlow, SendState } from '../../lib/send.js';
import type { ViewCtx } from '../app.js';
import { append, button, h, icon, rows, stateBox } from '../dom.js';
import { secretPrompt } from './onboarding.js';
import { bigAmount, doge } from './main.js';
import { APPROVE_DELAY_MS } from './signin.js';
import { fiatText } from '../../lib/display.js';
import { t } from '../../lib/i18n.js';

const CLOSE_AFTER_MS = 1600;

export function payreqView(ctx: ViewCtx): void {
  const s = ctx.app.pay;
  const w = ctx.wallet;
  if (!s) return ctx.go(w.unlocked ? 'home' : w.hasVault || w.hasWatchOnly ? 'unlock' : 'welcome');
  // 0.12.0: back to the site: bring its window forward, then close this one.
  const close = (): void => {
    ctx.env.focusOpener?.();
    ctx.env.closeWindow?.();
  };
  const siteGone = (): boolean => ctx.env.openerOpen?.() === false;
  const host = s.request?.host ?? s.refusal?.host ?? s.refusal?.origin ?? 'A site';
  const head = (title: string, sub: string): HTMLElement =>
    h('div', { class: 'signin-head pay-head' }, h('p', { class: 'eyebrow' }, t('payreq.paymentRequest')), h('h1', { class: 'signin-site' }, title), h('p', { class: 'signin-wants' }, sub));
  const box = h('div', { class: 'payreq' });

  const final = (kind: 'ok' | 'cancel' | 'bad', title: string, text: string, autoClose = true): void => {
    box.replaceChildren();
    ctx.main.replaceChildren(box);
    append(
      box,
      h(
        'div',
        { class: 'card done-card signin-done' },
        h('div', { class: kind === 'ok' ? 'done-mark' : 'done-mark muted-mark', 'aria-hidden': 'true' }, icon(kind === 'ok' ? 'check' : kind === 'bad' ? 'warn' : 'back', 'ic big')),
        h('h1', { tabindex: '-1' }, title),
        h('p', { class: 'muted' }, text),
        h('div', { class: 'actions stack' }, button(t('payreq.closeWindow'), close, 'btn')),
      ),
    );
    (box.querySelector('h1') as HTMLElement).focus();
    ctx.announce(`${title}. ${text}`);
    if (autoClose) {
      const tq = setTimeout(close, CLOSE_AFTER_MS);
      ctx.onLeave(() => clearTimeout(tq));
    }
  };
  const closeBtn = (label = t('payreq.close'), cls = 'btn primary big'): HTMLButtonElement =>
    button(label, () => {
      s.reject();
      close();
    }, cls);
  const cancelBtn = (label = t('start.cancel'), cls = 'btn ghost big'): HTMLButtonElement =>
    button(label, () => {
      s.reject();
      final('cancel', t('payreq.cancelled'), t('payreq.nothingWasPaidYou'));
    }, cls);
  /** A plain message with the one fitting action, then Close/Cancel. */
  const stop = (title: string, sub: string, message: HTMLElement | string, ...actions: (HTMLElement | null)[]): void => {
    ctx.main.replaceChildren(box);
    box.replaceChildren(
      head(title, sub),
      h('div', { class: 'card pay-stop' }, typeof message === 'string' ? h('p', {}, message) : message),
      h('div', { class: 'actions stack' }, ...actions),
    );
  };

  if (s.refusal) {
    return stop(host, t('payreq.askedForAPayment'), h('div', {}, h('p', { class: 'check-result bad' }, icon('warn'), h('span', {}, h('strong', {}, t('payreq.refused')), s.refusal.text)), h('p', { class: 'muted small' }, t('payreq.nothingWasPaidAnd'))), closeBtn());
  }
  if (s.busyElsewhere) {
    return stop(host, t('payreq.requestsAPayment'), t('payreq.anotherPaymentRequestIs'), closeBtn());
  }
  const req = s.request;
  if (!req) return ctx.go('welcome');
  if (s.answered) {
    if (s.outcome === 'paid') return final('ok', t('payreq.paymentSent'), t('payreq.youPaidYouCan', { host: req.host }));
    return final('cancel', t('payreq.cancelled'), t('payreq.nothingWasPaid'));
  }
  if (!w.hasVault && !w.hasWatchOnly) {
    return stop(req.host, t('payreq.requestsAPayment'), t('payreq.thereIsNoDogejs'), button(t('payreq.createAWallet'), () => ctx.go('welcome'), 'btn primary big'), cancelBtn());
  }
  if (!w.unlocked) return ctx.go('unlock');
  if (w.hardware) return stop(req.host, t('payreq.requestsAPayment'), t('payreq.thisWalletSignsWith'), closeBtn());
  if (!w.canSign) return stop(req.host, t('payreq.requestsAPayment'), t('payreq.thisIsAWatch'), closeBtn());
  if (w.settings.endpoints[w.settings.network].length === 0) {
    // 0.17.0: on mainnet the free public services connect by themselves, then the request goes on.
    if (publicServiceFor(w.settings.network) && ctx.app.autoFree && w.freeServicesAvailable) {
      void ctx.app.connectFreeServices().then((ok) => {
        if (ctx.main.dataset.screen !== 'payreq') return;
        if (ok) ctx.go('payreq');
        else ctx.go('endpoint', { from: 'payreq' });
      });
      return stop(req.host, t('payreq.requestsAPayment'), t('home.connectingToTheFree'), cancelBtn());
    }
    return stop(req.host, t('payreq.requestsAPayment'), t('payreq.noServerIsConnected'), button(t('home.connectAServer'), () => ctx.go('endpoint', { from: 'payreq' }), 'btn primary big'), cancelBtn());
  }

  // Load the balance, then build the payment through the normal send flow.
  let flow: SendFlow | undefined;
  let started = false;
  const render = (st: SendState): void => {
    switch (st.step) {
      case 'idle':
      case 'preparing':
        return loading(t('payreq.buildingThePaymentAnd'));
      case 'error':
        return failed(st.code, st.message);
      case 'review':
        return sheet(st.review);
      case 'broadcasting':
        return loading(t('payreq.signedAndCheckedSending'));
      case 'sent':
        s.paid(st.txid);
        // 0.12.0: the site's page was closed meanwhile: it was not told, so keep the window and the id.
        if (siteGone()) {
          final('ok', t('payreq.paymentSent'), t('payreq.toTheSiteS', { amount: doge(req.amount), host: req.host, txid: st.txid }), false);
          return;
        }
        return final('ok', t('payreq.paymentSent'), t('payreq.toTakingYouBack', { amount: doge(req.amount), host: req.host }));
      case 'unknown':
        ctx.main.replaceChildren(box);
        box.replaceChildren(
          head(req.host, t('payreq.requestsAPayment')),
          h('div', { class: 'card pay-stop' }, h('p', { class: 'check-result bad' }, icon('warn'), h('span', {}, h('strong', {}, t('payreq.notSureItWas')), st.message)), h('p', { class: 'mono small' }, t('paymany.txid', { txid: st.txid }))),
          h('div', { class: 'actions stack' }, button(t('home.tryAgainSameTransaction'), () => void flow?.retry(), 'btn primary big'), button(t('payreq.close'), () => {
            s.fail('unclear'); // i18n-ignore (protocol code)
            close();
          }, 'btn ghost big')),
        );
        return;
      case 'rejected':
        s.fail('failed'); // i18n-ignore (protocol code)
        return final('bad', t('receipt.refusedByTheNetwork'), t('payreq.noCoinsMoved', { message: st.message }), false);
    }
  };
  const loading = (text: string): void => {
    ctx.main.replaceChildren(box);
    box.replaceChildren(head(req.host, t('payreq.requestsAPayment')), stateBox('loading', text), h('div', { class: 'actions stack' }, cancelBtn()));
  };
  const failed = (code: string, message: string): void => {
    if (code === 'INSUFFICIENT_FUNDS') {
      const have = w.spendable().reduce((a, u) => a + u.value, 0n);
      return stop(req.host, t('payreq.requestsAPayment'), h('div', {}, h('p', {}, h('strong', {}, t('payreq.notEnoughDoge')), t('payreq.thisPaymentNeedsPlus', { amount: doge(req.amount), amount2: doge(have) })), h('p', { class: 'small muted' }, t('payreq.coinsStillWaitingFor'))), closeBtn());
    }
    if (code === 'DISAGREEMENT' || code === 'WRONG_NETWORK_ENDPOINT') return stop(req.host, t('payreq.requestsAPayment'), message, button(t('home.checkAgain'), () => void start(), 'btn primary big'), cancelBtn());
    if (code === 'ENDPOINT') return stop(req.host, t('payreq.requestsAPayment'), t('payreq.yourServerDidNot', { message }), button(t('payreq.tryAgain'), () => void start(), 'btn primary big'), cancelBtn());
    return stop(req.host, t('payreq.requestsAPayment'), message, cancelBtn(t('payreq.close'), 'btn primary big'));
  };

  const sheet = (r: Review): void => {
    // The built payment must be exactly what was requested (defence in depth: the flow built it from these values).
    if (r.recipient !== req.address || r.recipientGets !== req.amount || r.mode !== 'standard') {
      flow?.cancel();
      return failed('INTERNAL', t('payreq.thePaymentCouldNot'));
    }
    const mainnet = w.settings.network === 'mainnet';
    const spendable = w.spendable().reduce((a, u) => a + u.value, 0n);
    const after = spendable > r.total ? spendable - r.total : 0n;
    const status = h('p', { class: 'form-status', role: 'status' });
    const payBtn = button(t('payreq.pay'), () => {
      if (!r.feeCheck.ok) return;
      // 0.12.0: never pay a site whose page is gone (nobody is there to receive the answer).
      if (siteGone()) {
        flow?.cancel();
        s.reject();
        final('cancel', t('payreq.theSiteWasClosed'), t('payreq.thePageThatAsked'), false);
        return;
      }
      if (mainnet) return askSecret();
      payBtn.disabled = true;
      if (flow) ctx.app.confirmSend(() => flow!.confirm(), () => (payBtn.disabled = false));
    }, 'btn primary big');
    const cancel = cancelBtn();
    payBtn.disabled = true;
    cancel.disabled = true;
    const arm = setTimeout(() => {
      payBtn.disabled = !r.feeCheck.ok;
      cancel.disabled = false;
    }, APPROVE_DELAY_MS);
    ctx.onLeave(() => clearTimeout(arm));
    const actions = h('div', { class: 'actions stack' }, payBtn, cancel);
    // Mainnet: the PIN or password again, on this sheet, right before signing.
    const askSecret = (): void => {
      const prompt = secretPrompt(ctx, w.lockMethod === 'pin' ? t('payreq.enterYourPinTo') : t('payreq.enterYourPasswordTo'), t('payreq.pay'), async (secret) => {
        await w.verifyLock(secret);
        if (flow) ctx.app.confirmSend(() => flow!.confirm());
        return true;
      }, status);
      actions.replaceChildren(prompt, cancelBtn());
      (prompt.querySelector('input') as HTMLInputElement | null)?.focus();
    };
    // 0.12.0: the value in the person's chosen currency (More, Display), when one is chosen. Display only.
    const fiatBox = h('p', { class: 'pay-fiat', id: 'pay-fiat', hidden: true });
    const drawFiat = () => {
      const tq = fiatText(r.total, ctx.app.fiatQuote());
      fiatBox.textContent = tq ? t('payreq.aboutWithTheFee', { t: tq }) : '';
      fiatBox.hidden = !tq;
    };
    drawFiat();
    if (ctx.app.fiat) void ctx.app.refreshRate().then(drawFiat);
    const addr = h('p', { class: 'pay-addr mono', 'aria-label': r.recipient }, ...groupAddress(r.recipient).map((g) => h('span', { class: 'g' }, g)));
    ctx.main.replaceChildren(box);
    box.replaceChildren(
      head(req.host, t('payreq.requestsAPayment')),
      h('p', { class: 'signin-origin mono small muted' }, req.origin),
      h(
        'div',
        { class: 'card sheet pay-sheet' },
        h('div', { class: 'review-hero' }, h('p', { class: 'label' }, t('home.amount')), bigAmount(r.recipientGets, 'pay-amount'), fiatBox, req.label ? h('p', { class: 'pay-label' }, req.label) : null),
        h('p', { class: 'label' }, t('home.to')),
        addr,
        r.toSelf ? h('p', { class: 'small muted' }, t('payreq.thisAddressBelongsTo')) : null,
        rows([
          [t('home.networkFee'), doge(r.fee)],
          [t('payreq.total'), doge(r.total), 'strong total'],
          [t('paymany.balanceAfter'), doge(after)],
          [t('ledger.network2'), mainnet ? t('app.mainnet') : t('app.testnet')],
        ]),
        h(
          'div',
          { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
          icon(r.feeCheck.ok ? 'check' : 'warn'),
          h('p', {}, h('strong', {}, r.feeCheck.ok ? t('paymany.feeChecked') : t('paymany.feeCheckFailed')), r.feeCheck.ok ? t('payreq.recomputedFromTheTransaction', { amount: doge(r.feeCheck.fee) }) : t('paymany.thisPaymentCannotBe')),
        ),
      ),
      h('p', { class: 'help-line center' }, t('payreq.checkTheSiteAnd')),
      status,
      actions,
    );
    const h1 = box.querySelector('h1') as HTMLElement;
    h1.setAttribute('tabindex', '-1');
    h1.focus();
    ctx.announce(t('payreq.requestsAPaymentOf', { host: req.host, amount: formatDoge(r.recipientGets), amount2: formatDoge(r.total) }));
  };

  const start = async (): Promise<void> => {
    loading(t('payreq.checkingYourBalanceWith'));
    try {
      await w.refresh();
    } catch {
      /* the snapshot carries the error */
    }
    if (s.answered) return;
    const b = w.sendBlocker();
    if (b) return failed(b.code === 'NOT_LOADED' ? 'ENDPOINT' : b.code, b.code === 'NOT_LOADED' ? (w.snapshot.error ?? '') : b.message);
    if (!flow) flow = w.newSendFlow((st) => {
      if (!s.answered || st.step === 'sent') render(st);
    });
    try {
      await flow.prepare({ recipient: req.address, amount: formatDoge(req.amount), sweep: false, subtractFee: false });
    } catch (e) {
      failed(e instanceof WalletError ? e.code : 'INTERNAL', userMessage(e));
    }
  };
  if (!started) {
    started = true;
    void start();
  }
}
