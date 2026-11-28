/** Receive: large QR, address with copy, optional amount (updates the QR), new address, share. Works offline. */

import { parseOptionalAmount, paymentUri, qrMatrix, qrPath } from '../../lib/uri.js';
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
    uri = paymentUri(a.address, amt.ok ? amt.koinu : undefined);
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
  const offline = !noServer && w.snapshot.status !== 'ready';
  const share = ctx.env.share;
  append(
    ctx.main,
    screenHeader('Receive', undefined, { label: 'Home', onClick: () => ctx.go('home') }),
    h(
      'section',
      { class: 'card receive-card', 'aria-label': 'Your address' },
      h('div', { class: 'qr-tile' }, qrBox),
      h('div', { class: 'address-row' }, h('p', { class: 'label', id: 'recv-label' }, `Your ${w.settings.network === 'mainnet' ? 'Dogecoin' : 'testnet'} address `, indexEl), addrEl),
      h(
        'div',
        { class: 'actions stack' },
        h('button', { type: 'button', class: 'btn primary big', onclick: async () => toast((await copyText(w.receiveAddress().address)) ? 'Address copied.' : 'Copy failed: select the address and copy it.', 'ok') }, icon('copy'), ' Copy address'),
        share
          ? h('button', { type: 'button', class: 'btn', onclick: async () => {
              try {
                await share({ title: 'My Dogecoin address', text: uri });
              } catch {
                /* the user closed the share sheet */
              }
            } }, icon('share'), ' Share')
          : null,
        showOnDevice,
      ),
      deviceBox,
    ),
    offline ? h('p', { class: 'help-line' }, 'Offline: this is the next unused address from the last check.') : null,
    noServer ? h('p', { class: 'help-line' }, 'Made on this device. Connect a server to see payments arrive.') : null,
    h('div', { class: 'card' }, amount.wrap, h('p', { class: 'label' }, 'Payment link'), uriEl),
    h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn small', onclick: newAddress }, icon('plus'), ' New address')),
    limitNote,
    listBox,
  );
  draw();
}
