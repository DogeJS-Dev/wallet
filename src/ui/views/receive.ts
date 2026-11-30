/** Receive: large QR, address with copy, optional amount (updates the QR), new address, share. Works offline. */

import { REQUEST_NOTE_MAX, parseOptionalAmount, paymentUri, qrMatrix, qrPath, requestShareText } from '../../lib/uri.js';
import { requestPaid } from '../../lib/activity.js';
import { doge } from './main.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, setFieldError, svg, toast } from '../dom.js';
import { deviceAddressForScript } from '@dogejs/ledger';
import { userMessage } from '../../lib/errors.js';

export function qrSvg(text: string, label: string): SVGElement {
  const { d, size } = qrPath(qrMatrix(text));
  // Dark modules on white in both themes: scanners need dark-on-light.
  return svg(
    'svg',
    { viewBox: `0 0 ${size} ${size}`, class: 'qr', role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges' },
    svg('rect', { width: size, height: size, fill: '#ffffff' }),
    svg('path', { d, fill: '#2F220C' }),
  );
}

/**
 * 0.7.0: on mainnet, a wallet whose backup is not done shows no address ("Back up first"), so real
 * coins cannot arrive in a wallet whose recovery phrase exists nowhere but on this device.
 */
function backUpFirst(ctx: ViewCtx): void {
  append(
    ctx.main,
    screenHeader('Receive', undefined, { label: 'Home', onClick: () => ctx.go('home') }),
    h(
      'section',
      { class: 'card receive-card backup-first', 'aria-labelledby': 'bf-h' },
      h('span', { class: 'bk-ic big', 'aria-hidden': 'true' }, icon('shield')),
      h('h2', { id: 'bf-h' }, 'Back up first'),
      h('p', {}, 'Before you receive real DOGE, write down your recovery phrase. If this device is lost or reset, the phrase is the only way to get your coins back.'),
      h('p', { class: 'small muted' }, 'Your address appears here as soon as the backup is done. It takes about 3 minutes.'),
      h('div', { class: 'actions stack' }, h('button', { type: 'button', class: 'btn primary big', onclick: () => ctx.go('backup') }, 'Back up now')),
    ),
  );
}

export function receiveView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  if (w.receiveBlocked) return backUpFirst(ctx);
  const qrBox = h('div', { class: 'qr-box' });
  const addrEl = h('p', { class: 'address mono', id: 'recv-address' });
  const uriEl = h('p', { class: 'uri mono small' });
  const amount = field('Amount to request (optional)', h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: 'e.g. 25' }) as HTMLInputElement, 'In DOGE. The QR code and link include it. Leave empty to let the payer choose.');
  // 0.12.0: a note for the payer (BIP21 "message"), in the QR code and the shared request.
  const note = field('Note for the payer (optional)', h('input', { type: 'text', autocomplete: 'off', maxlength: String(REQUEST_NOTE_MAX), placeholder: 'e.g. Lunch on Friday', enterkeyhint: 'done' }) as HTMLInputElement);
  const paidLine = h('p', { class: 'paid-line', id: 'req-paid', role: 'status', 'aria-live': 'polite' });
  const limitNote = h('p', { class: 'help-line', 'aria-live': 'polite' });
  const listBox = h('div', {});
  const indexEl = h('span', { class: 'chip info idx' });
  let uri = '';
  const newAddress = () => {
    clear(deviceBox);
    const r = w.nextReceiveAddress();
    limitNote.textContent = r.atLimit
      ? 'This is the last fresh address before the 20-address gap limit. Use one of these until one of them receives coins, so a restore from your phrase finds everything.'
      : `Now showing address #${r.address.index}. Earlier unused addresses stay valid.`;
    draw();
    toast(`New address #${r.address.index}.`);
  };

  const draw = () => {
    const a = w.receiveAddress();
    const amt = parseOptionalAmount(amount.control.value);
    setFieldError(amount, amt.ok ? undefined : amt.reason);
    uri = paymentUri(a.address, amt.ok ? amt.koinu : undefined, note.control.value);
    // When the request starts (first amount or note for this address), remember it in memory for "Check if paid".
    const asking = (amt.ok && amt.koinu !== undefined) || note.control.value.trim() !== '';
    const req = ctx.app.request;
    if (asking && (!req || req.address !== a.address)) ctx.app.request = { address: a.address, since: Date.now() };
    checkBtn.hidden = !asking || noServer;
    shareBtn && (shareLabel.textContent = asking ? 'Share request' : 'Share');
    addrEl.textContent = a.address;
    uriEl.textContent = uri;
    indexEl.textContent = `#${a.index}`;
    clear(qrBox);
    append(qrBox, qrSvg(uri, `QR code for ${uri}`));
    clear(listBox);
    append(
      listBox,
      h(
        'details',
        { class: 'help card' },
        h('summary', {}, 'All receive addresses'),
        h(
          'ol',
          { class: 'addr-list', start: 0 },
          ...w.receiveList().map((r) => h('li', { value: r.address.index }, h('span', { class: 'mono' }, r.address.address), h('span', { class: 'muted' }, ` #${r.address.index} ${r.used ? `used (${r.txCount} tx)` : 'unused'}`))),
        ),
      ),
    );
  };
  amount.control.addEventListener('input', draw);
  note.control.addEventListener('input', draw);
  // 0.8.0: a Ledger account can show the address on the device, to check it against this screen.
  const deviceBox = h('div', { class: 'device-check', 'aria-live': 'polite', id: 'recv-device' });
  const showOnDevice = w.hardware
    ? button('Show on your Ledger', async () => {
        const a = w.receiveAddress();
        const form = deviceAddressForScript(a.script) ?? a.address;
        showOnDevice!.disabled = true;
        clear(deviceBox);
        append(
          deviceBox,
          h('p', { class: 'strong' }, 'Confirm on your Ledger. It should show:'),
          h('p', { class: 'mono address' }, form),
          form !== a.address ? h('p', { class: 'small muted' }, 'Your Ledger shows the mainnet form of this testnet address (the Dogecoin app has no testnet mode). Same key, same coins.') : null,
        );
        try {
          const dev = await ctx.app.ledger.get({ request: true });
          const r = await dev.showAddress(a.path, a.address, w.network);
          append(deviceBox, r.matches ? chip('Your Ledger approved this address. It belongs to its key.', 'ok') : chip('Your Ledger used a different key. Do not use this address.', 'bad'));
        } catch (e) {
          append(deviceBox, chip(userMessage(e), 'bad'));
        } finally {
          showOnDevice!.disabled = false;
        }
      }, 'btn')
    : null;
  if (showOnDevice) showOnDevice.id = 'recv-show-device';
  const noServer = w.settings.endpoints[w.settings.network].length === 0;
  // 0.11.0: "Offline" only when the browser is offline or the last refresh failed (it was also shown
  // while the balance was simply loading or not refreshed yet).
  const offline = !noServer && (ctx.app.doc.defaultView?.navigator.onLine === false || (w.snapshot.status === 'error' && !w.snapshot.problem));
  const share = ctx.env.share;
  const shareLabel = h('span', {}, 'Share');
  const shareBtn = share
    ? h('button', { type: 'button', class: 'btn', id: 'recv-share', onclick: async () => {
        const amt = parseOptionalAmount(amount.control.value);
        try {
          await share({ title: 'Dogecoin payment request', text: requestShareText(uri, amt.ok ? amt.koinu : undefined, note.control.value) });
        } catch {
          /* the user closed the share sheet */
        }
      } }, icon('share'), shareLabel)
    : null;
  // 0.12.0: "Check if paid", on demand only (one refresh, then the wallet's own history is read).
  const checkBtn = h('button', { type: 'button', class: 'btn small', id: 'req-check', hidden: true, onclick: async () => {
    const req = ctx.app.request;
    if (!req) return;
    const amt = parseOptionalAmount(amount.control.value);
    checkBtn.disabled = true;
    paidLine.className = 'paid-line';
    paidLine.textContent = 'Checking…';
    try {
      await w.refresh();
    } catch {
      /* the snapshot carries the error */
    }
    checkBtn.disabled = false;
    if (w.snapshot.status !== 'ready') {
      paidLine.textContent = `Could not check right now. ${w.snapshot.error ?? ''}`.trim();
      return;
    }
    const used = w.receiveList().some((r) => r.address.address === req.address && r.used);
    const hit = requestPaid(w.snapshot.history, { addressUsed: used, ...(amt.ok && amt.koinu !== undefined ? { amount: amt.koinu } : {}), sinceMs: req.since });
    paidLine.className = `paid-line ${hit ? 'ok' : ''}`;
    paidLine.textContent = hit ? `Paid: ${doge(hit.received)} arrived${hit.confirmed ? '.' : ' (pending, not in a block yet).'}` : `Not paid yet. Checked ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  } }, icon('refresh'), ' Check if paid') as HTMLButtonElement;
  // 0.11.0: the button itself says "Copied" for a moment (and the toast stays for screen readers).
  const copyLabel = h('span', {}, 'Copy address');
  const copyBtn = h('button', { type: 'button', class: 'btn primary big', id: 'copy-address', onclick: async () => {
    const ok = await copyText(w.receiveAddress().address);
    toast(ok ? 'Address copied.' : 'Copy failed: select the address and copy it.', 'ok');
    if (!ok) return;
    copyBtn.classList.add('copied');
    copyLabel.textContent = 'Copied';
    clear(copyIc);
    copyIc.append(icon('check'));
    setTimeout(() => {
      copyBtn.classList.remove('copied');
      copyLabel.textContent = 'Copy address';
      clear(copyIc);
      copyIc.append(icon('copy'));
    }, 1800);
  } }, h('span', { class: 'btn-ic' }, icon('copy')), copyLabel);
  const copyIc = copyBtn.firstChild as HTMLElement;
  append(
    ctx.main,
    screenHeader('Receive', undefined, { label: 'Home', onClick: () => ctx.go('home') }),
    h(
      'section',
      { class: 'card receive-card', 'aria-label': 'Your address' },
      h('button', { type: 'button', class: 'qr-tile', id: 'qr-big', 'aria-label': 'Show the QR code larger', onclick: () => openBigQr(ctx, uri, w.receiveAddress().address) }, qrBox, h('span', { class: 'qr-zoom', 'aria-hidden': 'true' }, icon('expand'))),
      h('div', { class: 'address-row' }, h('p', { class: 'label', id: 'recv-label' }, `Your ${w.settings.network === 'mainnet' ? 'Dogecoin' : 'testnet'} address `, indexEl), addrEl),
      h(
        'div',
        { class: 'actions stack' },
        copyBtn,
        shareBtn,
        showOnDevice,
      ),
      deviceBox,
    ),
    offline ? h('p', { class: 'help-line' }, 'Offline: this is the next unused address from the last check.') : null,
    noServer ? h('p', { class: 'help-line' }, 'Made on this device. Connect a server to see payments arrive.') : null,
    h('div', { class: 'card req-card' }, amount.wrap, note.wrap, h('p', { class: 'label' }, 'Payment link'), uriEl, h('div', { class: 'actions' }, checkBtn), paidLine),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', onclick: newAddress }, icon('plus'), ' New address')),
    limitNote,
    listBox,
  );
  draw();
}

/**
 * 0.11.0: the QR code full screen (tap the code): easier to scan from another phone, bright on white
 * in both themes. Closes with the button, Escape, or a tap anywhere; focus returns to the code.
 */
export function openBigQr(ctx: ViewCtx, uri: string, address: string): void {
  const doc = ctx.app.doc;
  const opener = doc.activeElement as HTMLElement | null;
  const close = () => {
    doc.removeEventListener('keydown', onKey);
    view.remove();
    doc.body.classList.remove('qr-open');
    opener?.focus?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  const closeBtn = h('button', { type: 'button', class: 'btn big', onclick: close }, 'Close');
  const view = h(
    'div',
    { class: 'qr-full', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'QR code', onclick: (e: Event) => {
      if (e.target === view) close();
    } },
    h('div', { class: 'qr-full-in' }, qrSvg(uri, `QR code for ${uri}`), h('p', { class: 'mono address' }, address), closeBtn),
  );
  doc.addEventListener('keydown', onKey);
  ctx.onLeave(() => {
    if (view.isConnected) close();
  });
  doc.body.append(view);
  doc.body.classList.add('qr-open');
  closeBtn.focus();
}
