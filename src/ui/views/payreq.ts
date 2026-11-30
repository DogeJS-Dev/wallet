/**
 * 0.7.0: the payment request screen (docs/PAY-REQUEST.md). Shown when another site opened the
 * wallet with "pay this amount to this address". The person sees the requesting site (from the
 * browser, never from the message), the amount, the full address, the fee, the total and the
 * balance afterwards, and chooses "Pay" or "Cancel". The payment is built, checked, signed and
 * broadcast by the same SendFlow as a normal send, with every guard (fee guards, requirePrevTx,
 * servers-disagree block, wrong-network refusal, insufficient funds). Mainnet payments also need the
 * PIN or password on this sheet. Nothing is approved automatically and no site is remembered.
 */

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
    h('div', { class: 'signin-head pay-head' }, h('p', { class: 'eyebrow' }, 'Payment request'), h('h1', { class: 'signin-site' }, title), h('p', { class: 'signin-wants' }, sub));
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
        h('div', { class: 'actions stack' }, button('Close window', close, 'btn')),
      ),
    );
    (box.querySelector('h1') as HTMLElement).focus();
    ctx.announce(`${title}. ${text}`);
    if (autoClose) {
      const t = setTimeout(close, CLOSE_AFTER_MS);
      ctx.onLeave(() => clearTimeout(t));
    }
  };
  const closeBtn = (label = 'Close', cls = 'btn primary big'): HTMLButtonElement =>
    button(label, () => {
      s.reject();
      close();
    }, cls);
  const cancelBtn = (label = 'Cancel', cls = 'btn ghost big'): HTMLButtonElement =>
    button(label, () => {
      s.reject();
      final('cancel', 'Cancelled', 'Nothing was paid. You can close this window.');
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
    return stop(host, 'asked for a payment', h('div', {}, h('p', { class: 'check-result bad' }, icon('warn'), h('span', {}, h('strong', {}, 'Refused. '), s.refusal.text)), h('p', { class: 'muted small' }, 'Nothing was paid and nothing was shared.')), closeBtn());
  }
  if (s.busyElsewhere) {
    return stop(host, 'requests a payment', 'Another payment request is open in another wallet window. Finish or close it first, then try again.', closeBtn());
  }
  const req = s.request;
  if (!req) return ctx.go('welcome');
  if (s.answered) {
    if (s.outcome === 'paid') return final('ok', 'Payment sent', `You paid ${req.host}. You can close this window.`);
    return final('cancel', 'Cancelled', 'Nothing was paid.');
  }
  if (!w.hasVault && !w.hasWatchOnly) {
    return stop(req.host, 'requests a payment', 'There is no DogeJS Wallet on this device yet. Create one and add DOGE, then pay again from the site.', button('Create a wallet', () => ctx.go('welcome'), 'btn primary big'), cancelBtn());
  }
  if (!w.unlocked) return ctx.go('unlock');
  if (w.hardware) return stop(req.host, 'requests a payment', 'This wallet signs with a Ledger. Paying a site from this window is not available with a Ledger yet. Use Send instead.', closeBtn());
  if (!w.canSign) return stop(req.host, 'requests a payment', 'This is a watch-only wallet. It has no keys, so it cannot pay.', closeBtn());
  if (w.settings.endpoints[w.settings.network].length === 0) {
    return stop(req.host, 'requests a payment', 'No server is connected. The wallet needs a server to check your coins and send the payment.', button('Connect a server', () => ctx.go('endpoint', { from: 'payreq' }), 'btn primary big'), cancelBtn());
  }

  // Load the balance, then build the payment through the normal send flow.
  let flow: SendFlow | undefined;
  let started = false;
  const render = (st: SendState): void => {
    switch (st.step) {
      case 'idle':
      case 'preparing':
        return loading('Building the payment and checking your coins...');
      case 'error':
        return failed(st.code, st.message);
      case 'review':
        return sheet(st.review);
      case 'broadcasting':
        return loading('Signed and checked. Sending it through your server...');
      case 'sent':
        s.paid(st.txid);
        // 0.12.0: the site's page was closed meanwhile: it was not told, so keep the window and the id.
        if (siteGone()) {
          final('ok', 'Payment sent', `${doge(req.amount)} to ${req.host}. The site's page was closed, so it was not told. Keep this transaction id: ${st.txid}`, false);
          return;
        }
        return final('ok', 'Payment sent', `${doge(req.amount)} to ${req.host}. Taking you back to the site.`);
      case 'unknown':
        ctx.main.replaceChildren(box);
        box.replaceChildren(
          head(req.host, 'requests a payment'),
          h('div', { class: 'card pay-stop' }, h('p', { class: 'check-result bad' }, icon('warn'), h('span', {}, h('strong', {}, 'Not sure it was sent. '), st.message)), h('p', { class: 'mono small' }, `txid ${st.txid}`)),
          h('div', { class: 'actions stack' }, button('Try again (same transaction)', () => void flow?.retry(), 'btn primary big'), button('Close', () => {
            s.fail('unclear');
            close();
          }, 'btn ghost big')),
        );
        return;
      case 'rejected':
        s.fail('failed');
        return final('bad', 'Refused by the network', `${st.message} No coins moved.`, false);
    }
  };
  const loading = (text: string): void => {
    ctx.main.replaceChildren(box);
    box.replaceChildren(head(req.host, 'requests a payment'), stateBox('loading', text), h('div', { class: 'actions stack' }, cancelBtn()));
  };
  const failed = (code: string, message: string): void => {
    if (code === 'INSUFFICIENT_FUNDS') {
      const have = w.spendable().reduce((a, u) => a + u.value, 0n);
      return stop(req.host, 'requests a payment', h('div', {}, h('p', {}, h('strong', {}, 'Not enough DOGE. '), `This payment needs ${doge(req.amount)} plus the network fee. You can spend ${doge(have)}.`), h('p', { class: 'small muted' }, 'Coins still waiting for a confirmation cannot be spent yet.')), closeBtn());
    }
    if (code === 'DISAGREEMENT' || code === 'WRONG_NETWORK_ENDPOINT') return stop(req.host, 'requests a payment', message, button('Check again', () => void start(), 'btn primary big'), cancelBtn());
    if (code === 'ENDPOINT') return stop(req.host, 'requests a payment', `Your server did not answer, so the payment could not be built. ${message}`, button('Try again', () => void start(), 'btn primary big'), cancelBtn());
    return stop(req.host, 'requests a payment', message, cancelBtn('Close', 'btn primary big'));
  };

  const sheet = (r: Review): void => {
    // The built payment must be exactly what was requested (defence in depth: the flow built it from these values).
    if (r.recipient !== req.address || r.recipientGets !== req.amount || r.mode !== 'standard') {
      flow?.cancel();
      return failed('INTERNAL', 'The payment could not be built exactly as requested, so it was not offered.');
    }
    const mainnet = w.settings.network === 'mainnet';
    const spendable = w.spendable().reduce((a, u) => a + u.value, 0n);
    const after = spendable > r.total ? spendable - r.total : 0n;
    const status = h('p', { class: 'form-status', role: 'status' });
    const payBtn = button('Pay', () => {
      if (!r.feeCheck.ok) return;
      // 0.12.0: never pay a site whose page is gone (nobody is there to receive the answer).
      if (siteGone()) {
        flow?.cancel();
        s.reject();
        final('cancel', 'The site was closed', 'The page that asked for this payment was closed, so nothing was paid. Go back to the site and start again.', false);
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
      const prompt = secretPrompt(ctx, w.lockMethod === 'pin' ? 'Enter your PIN to pay' : 'Enter your password to pay', 'Pay', async (secret) => {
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
      const t = fiatText(r.total, ctx.app.fiatQuote());
      fiatBox.textContent = t ? `about ${t} with the fee` : '';
      fiatBox.hidden = !t;
    };
    drawFiat();
    if (ctx.app.fiat) void ctx.app.refreshRate().then(drawFiat);
    const addr = h('p', { class: 'pay-addr mono', 'aria-label': r.recipient }, ...groupAddress(r.recipient).map((g) => h('span', { class: 'g' }, g)));
    ctx.main.replaceChildren(box);
    box.replaceChildren(
      head(req.host, 'requests a payment'),
      h('p', { class: 'signin-origin mono small muted' }, req.origin),
      h(
        'div',
        { class: 'card sheet pay-sheet' },
        h('div', { class: 'review-hero' }, h('p', { class: 'label' }, 'Amount'), bigAmount(r.recipientGets, 'pay-amount'), fiatBox, req.label ? h('p', { class: 'pay-label' }, req.label) : null),
        h('p', { class: 'label' }, 'To'),
        addr,
        r.toSelf ? h('p', { class: 'small muted' }, 'This address belongs to this wallet. You only pay the fee.') : null,
        rows([
          ['Network fee', doge(r.fee)],
          ['Total', doge(r.total), 'strong total'],
          ['Balance after', doge(after)],
          ['Network', mainnet ? 'Mainnet' : 'Testnet'],
        ]),
        h(
          'div',
          { class: `check-result ${r.feeCheck.ok ? 'ok' : 'bad'}` },
          icon(r.feeCheck.ok ? 'check' : 'warn'),
          h('p', {}, h('strong', {}, r.feeCheck.ok ? 'Fee checked. ' : 'Fee check failed. '), r.feeCheck.ok ? `Recomputed from the transaction: ${doge(r.feeCheck.fee)}.` : 'This payment cannot be sent.'),
        ),
      ),
      h('p', { class: 'help-line center' }, 'Check the site and the amount. A payment cannot be undone.'),
      status,
      actions,
    );
    const h1 = box.querySelector('h1') as HTMLElement;
    h1.setAttribute('tabindex', '-1');
    h1.focus();
    ctx.announce(`${req.host} requests a payment of ${formatDoge(r.recipientGets)} DOGE. Total with fee ${formatDoge(r.total)} DOGE.`);
  };

  const start = async (): Promise<void> => {
    loading('Checking your balance with your server...');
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
