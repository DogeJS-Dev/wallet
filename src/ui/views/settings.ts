/** More / Settings (a grouped list with detail pages), mainnet switch, watch-only export, remove, and About. */

import { isPublicUrl, pausedText, PUBLIC_SERVICE_NAME } from '../../lib/public-service.js';
import type { BudgetStatus } from '@dogejs/backends';
import { AUTO_LOCK_CHOICES, MAINNET_CONFIRM_PHRASE, enableMainnet, useTestnet } from '../../lib/settings.js';
import { KDF_ITERATIONS, PIN_KDF_ITERATIONS } from '../../lib/vault.js';
import { GAP_LIMIT } from '../../lib/scan.js';
import type { EndpointHealth } from '../../lib/wallet.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, field, h, icon, listGroup, listRow, saveFile, setFieldError, toast } from '../dom.js';
import { timeText } from './main.js';
import { RULES_LABEL, TEST_RULES, rulesFor } from '../../lib/verify/policy.js';
import { qrSvg } from './receive.js';
import { FIAT_CURRENCIES, RATE_ORIGIN, RATE_SOURCE, readFiat } from '../../lib/display.js';
import { deviceFactsRows } from './storage.js';
import { protection } from '../../lib/durability.js';

export const WIPE_PHRASE = 'delete this wallet';

function healthChip(e: EndpointHealth): HTMLElement {
  switch (e.state) {
    case 'ok':
      return chip(e.lastOk ? `OK, checked ${timeText(e.lastOk)}` : 'OK', 'ok');
    case 'error':
      return chip(`Failing${e.lastOk ? `, last OK ${timeText(e.lastOk)}` : ''}`, 'wait');
    case 'wrong-network':
      return chip(`Wrong network${e.network ? `: ${e.network}` : ''}`, 'bad');
    default:
      return chip('Not checked yet', 'info');
  }
}

function section(id: string, title: string, ...children: (Node | null)[]): HTMLElement {
  return h('section', { class: 'card settings-sec', id: `sec-${id}`, 'aria-labelledby': `sec-${id}-h` }, h('h2', { id: `sec-${id}-h` }, title), ...children);
}

type SectionId = 'network' | 'servers' | 'verify' | 'lock' | 'security' | 'display' | 'device';
const SECTION_TITLES: Record<SectionId, string> = { network: 'Network', servers: 'Servers', verify: 'Confirmation checks', lock: 'PIN and password', security: 'Auto-lock', display: 'Display', device: 'This device' };

export function settingsView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const s = w.settings;
  const sectionId = typeof ctx.params.section === 'string' && ctx.params.section in SECTION_TITLES ? (ctx.params.section as SectionId) : undefined;
  if (sectionId) return settingsSection(ctx, sectionId);
  const n = s.endpoints[s.network].length;
  const open = (section: SectionId) => () => ctx.go('settings', { section });
  append(
    ctx.main,
    screenHeader('More'),
    // 0.7.0: first, with a dot, until the backup is done.
    w.canSign && w.backupPending
      ? listGroup(null, listRow('Back up your wallet', () => ctx.go('backup'), { icon: 'shield', value: h('span', { class: 'row-dot', 'aria-label': 'Not done yet' }), id: 'row-backup' }))
      : null,
    listGroup(
      'Tools',
      // 0.9.0: batch payouts (one transaction). Shown on a Ledger too: the screen says why it is not available there.
      w.watchOnly && !w.hardware ? null : listRow('Pay many', () => ctx.go('paymany'), { icon: 'people', id: 'row-paymany' }),
      w.canSign ? listRow('Sign a message', () => ctx.go('sign'), { icon: 'sign' }) : null,
      listRow('Transaction file', () => ctx.go('txfile'), { icon: 'file' }),
      w.hardware && w.accountPath !== `m/44'/${w.network.bip44CoinType}'/0'` ? null : listRow('Watch-only export', () => ctx.go('xpub'), { icon: 'eye' }),
    ),
    listGroup(
      'Settings',
      listRow('Network', open('network'), { icon: 'globe', value: s.network === 'mainnet' ? 'Mainnet' : 'Testnet' }),
      listRow('Servers', open('servers'), { icon: 'server', value: n === 0 ? 'None' : n === 1 ? '1 server' : `${n} servers`, id: 'row-servers' }),
      listRow('Confirmation checks', open('verify'), { icon: 'badge', value: w.freeService ? 'Not available' : w.verificationAvailable && s.verifyConfirmations ? 'On' : 'Off' }),
      w.canSign ? listRow('PIN and password', open('lock'), { icon: 'key', value: w.lockMethod === 'pin' ? 'PIN' : 'Password', id: 'row-lock' }) : null,
      w.canSign ? listRow('Auto-lock', open('security'), { icon: 'lock', value: `${s.autoLockMinutes} min` }) : null,
      listRow('Display', open('display'), { icon: 'eye', value: ctx.app.fiat ?? (ctx.app.hideBalance ? 'Hidden' : ''), id: 'row-display' }),
      listRow('This device', open('device'), { icon: 'phone', value: protection(ctx.app.device()) === 'protected' ? 'Protected' : protection(ctx.app.device()) === 'not-protected' ? 'Not protected' : '', id: 'row-device' }),
      listRow('Hardware wallet (beta)', () => ctx.go('hardware'), { icon: 'usb', value: s.hardwareWallet ? 'On' : 'Off', id: 'row-hardware' }),
    ),
    listGroup(null, listRow('About this wallet', () => ctx.go('about'), { icon: 'info' })),
    listGroup(null, listRow(w.hardware ? 'Remove the Ledger account' : w.watchOnly ? 'Remove watch-only wallet' : 'Remove this wallet', () => ctx.go('wipe'), { icon: 'trash', danger: true })),
  );
}

function settingsSection(ctx: ViewCtx, id: SectionId): void {
  const w = ctx.wallet;
  const s = w.settings;
  const back = { label: 'More', onClick: () => ctx.go('settings') };
  const body: (Node | null)[] = [];
  if (id === 'network') {
    body.push(
      h('p', {}, s.network === 'mainnet' ? 'This wallet uses the main Dogecoin network.' : 'This wallet uses the Dogecoin test network. Test coins are free, so it is the place to try things out.'),
      h('p', { class: 'small muted' }, "Each network has its own account, servers and history. Mainnet uses the account m/44'/3'/0'."),
      h(
        'div',
        { class: 'actions' },
        s.network === 'testnet'
          ? button('Switch to mainnet', () => ctx.go('mainnet'), 'btn')
          : button('Switch back to testnet', async () => {
              await w.saveSettings(useTestnet(w.settings));
              ctx.env.reload();
            }, 'btn'),
      ),
    );
  } else if (id === 'servers') {
    const n = s.endpoints[s.network].length;
    const serverList = h('ul', { class: 'server-list' });
    const drawServers = () => {
      clear(serverList);
      const eps: EndpointHealth[] = w.snapshot.endpoints.length ? w.snapshot.endpoints : s.endpoints[s.network].map((url, i) => ({ url, label: `Server ${i + 1}`, state: 'unknown' as const }));
      for (const e of eps) {
        const free = isPublicUrl(e.url);
        serverList.append(h('li', {}, h('span', { class: `srv-dot ${e.state}`, 'aria-hidden': 'true' }), h('div', { class: 'srv-main' }, free ? h('span', { class: 'srv-name' }, PUBLIC_SERVICE_NAME) : null, h('span', { class: 'mono small srv-url' }, e.url), healthChip(e), e.lastError ? h('p', { class: 'small muted' }, e.lastError) : null)));
      }
      // 0.10.0: the free service's hourly allowance, quietly.
      const b = w.publicBudget();
      budgetLine.textContent = b ? budgetText(b) : '';
    };
    const budgetLine = h('p', { class: 'small muted', id: 'free-budget-line' });
    drawServers();
    ctx.onLeave(w.subscribe(drawServers));
    body.push(
      n ? serverList : h('p', {}, 'No server yet. The wallet needs one to show balances and send.'),
      n > 1 ? h('p', { class: 'small muted' }, s.quorum[s.network] >= 2 ? `${s.quorum[s.network]} of ${n} must agree on your addresses, coins and history. If they disagree, sending stops until they agree.` : 'Agreement is off: the first server that answers is used.') : null,
      h('p', { class: 'small muted' }, 'Each server is checked to be on this network before it is used.'),
      w.freeService ? h('p', { class: 'small muted' }, 'The service sees the addresses you look up. Confirmations are as it reports them: it sends no block headers to check.') : null,
      budgetLine,
      h('div', { class: 'actions' }, button(n ? 'Change servers' : 'Add a server', () => ctx.go('endpoint'), 'btn')),
    );
  } else if (id === 'verify') {
    const verifyBox = h('input', { type: 'checkbox', id: 'verify-on' }) as HTMLInputElement;
    verifyBox.checked = s.verifyConfirmations;
    body.push(
      h('p', {}, 'When your server reports a confirmation, this device checks the proof itself: the merkle proof, the block header and the proof of work of the next blocks.'),
      w.freeService
        ? h('p', { class: 'small', id: 'verify-free' }, 'Not available with the free public service: it sends no block headers, so confirmations show as reported by the server.')
        : w.verificationAvailable
          ? h('div', { class: 'check' }, verifyBox, h('label', { for: 'verify-on' }, 'Check confirmations on this device'))
          : h('p', { class: 'small' }, 'This browser cannot run the check (no Web Worker support).'),
      h('p', { class: 'small muted' }, `Rules: ${RULES_LABEL[rulesFor(s.network)]}. A few block headers are downloaded per payment, within fixed limits.`),
      h(
        'div',
        { class: 'actions' },
        w.verificationAvailable && !w.freeService
          ? button('Save', async () => {
              await w.saveSettings({ ...w.settings, verifyConfirmations: verifyBox.checked });
              toast(verifyBox.checked ? 'Confirmation checks are on.' : 'Confirmation checks are off. Confirmations are as your server reports them.');
              if (verifyBox.checked && w.unlocked) void w.refresh();
            }, 'btn primary')
          : null,
        h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('verify') }, 'How it works'),
      ),
    );
  } else if (id === 'lock') {
    const pin = w.lockMethod === 'pin';
    body.push(
      h('p', {}, pin ? 'The wallet opens with a 6-digit PIN on this device.' : 'The wallet opens with a password on this device.'),
      h(
        'div',
        { class: 'actions' },
        pin ? button('Change PIN', () => ctx.go('lock', { action: 'change-pin' }), 'btn') : button('Switch to a PIN', () => ctx.go('lock', { action: 'to-pin' }), 'btn'),
        pin ? button('Switch to a password', () => ctx.go('lock', { action: 'to-password' }), 'btn') : button('Change password', () => ctx.go('lock', { action: 'change-password' }), 'btn'),
      ),
      h('p', { class: 'small muted' }, pin
        ? 'A PIN keeps other people who use this device out. For stronger protection, use a password. After 5 wrong PINs the wallet waits before the next try: 1 minute, then 5 minutes, 30 minutes and 2 hours. Nothing is erased.'
        : 'A long password protects the wallet even if someone copies this browser\'s data. A PIN is quicker to type.'),
    );
  } else if (id === 'display') {
    // 0.11.0: "Hide balance" and the optional value in a currency (off until chosen).
    const hideBox = h('input', { type: 'checkbox', id: 'hide-bal-set' }) as HTMLInputElement;
    hideBox.checked = ctx.app.hideBalance;
    const curSel = h('select', { id: 'fiat-sel' }) as HTMLSelectElement;
    curSel.append(h('option', { value: '' }, 'Off'), ...FIAT_CURRENCIES.map((c) => h('option', { value: c }, c)));
    curSel.value = ctx.app.fiat ?? '';
    const curField = field('Show the value in', curSel, `Off by default. When on, the rate comes from ${RATE_SOURCE}, asked at most once a minute; it sees your IP address, never your addresses. Payments are always in DOGE.`);
    const bigBox = h('input', { type: 'checkbox', id: 'text-large-set' }) as HTMLInputElement;
    bigBox.checked = ctx.app.textLarge;
    const conBox = h('input', { type: 'checkbox', id: 'contrast-set' }) as HTMLInputElement;
    conBox.checked = ctx.app.contrastMore;
    // Shown at once, so the person can see the effect before saving.
    const preview = () => {
      ctx.app.doc.documentElement.classList.toggle('text-large', bigBox.checked);
      ctx.app.doc.documentElement.classList.toggle('contrast-more', conBox.checked);
    };
    bigBox.addEventListener('change', preview);
    conBox.addEventListener('change', preview);
    ctx.onLeave(() => ctx.app.applyDisplay());
    body.push(
      h('div', { class: 'check' }, hideBox, h('label', { for: 'hide-bal-set' }, 'Hide the balance on Home (tap the eye to show it)')),
      curField.wrap,
      h('div', { class: 'check' }, bigBox, h('label', { for: 'text-large-set' }, 'Larger text')),
      h('div', { class: 'check' }, conBox, h('label', { for: 'contrast-set' }, 'Stronger contrast (darker text and borders)')),
      h('div', { class: 'actions' }, button('Save', async () => {
        await ctx.app.setDisplayOptions({ textLarge: bigBox.checked, contrastMore: conBox.checked });
        await ctx.app.setHideBalance(hideBox.checked);
        const cur = readFiat(curSel.value);
        await ctx.app.setFiat(cur);
        // The page's connection list was fixed at start; adding the rate source needs a reload.
        if (cur && !ctx.env.canConnect([RATE_ORIGIN])) {
          toast('Saved. The app reloads to allow the rate source. Unlock again afterwards.');
          ctx.env.reload();
          return;
        }
        toast('Display saved.');
        ctx.go('settings');
      }, 'btn primary')),
      h('p', { class: 'small muted' }, "The app follows your system's light or dark setting, text size and contrast setting."),
    );
  } else if (id === 'security') {
    const lockSel = h('select', {}) as HTMLSelectElement;
    for (const m of AUTO_LOCK_CHOICES) lockSel.append(h('option', { value: String(m) }, `${m} minute${m === 1 ? '' : 's'}`));
    lockSel.value = String(s.autoLockMinutes);
    const lockField = field('Lock after no activity for', lockSel);
    const hide = h('input', { type: 'checkbox', id: 'lock-hide' }) as HTMLInputElement;
    hide.checked = s.lockOnHide;
    body.push(
      h('p', {}, 'Locking clears the keys from memory. To open the wallet again you enter your PIN or password; your balance and history stay.'),
      lockField.wrap,
      h('div', { class: 'check' }, hide, h('label', { for: 'lock-hide' }, 'Lock as soon as the app is hidden (tab switched, phone locked)')),
      h('p', { class: 'small muted' }, 'Shorter is safer if others use this device. Locking when hidden is recommended on a phone: someone who picks it up finds the wallet locked.'),
      h('div', { class: 'actions' }, button('Save', async () => {
        await w.saveSettings({ ...w.settings, autoLockMinutes: Number(lockSel.value), lockOnHide: hide.checked });
        ctx.app.reconfigureAutoLock();
        toast('Auto-lock saved.');
      }, 'btn primary')),
    );
  } else {
    // 0.12.0: where the wallet is kept and whether the browser promised to keep it, in plain words.
    const factsBox = h('div', {}, deviceFactsRows(ctx));
    const again = button('Ask the browser to keep it', async () => {
      again.disabled = true;
      await ctx.app.checkStorage();
      factsBox.replaceChildren(deviceFactsRows(ctx));
      again.disabled = false;
      toast(ctx.app.storagePersisted ? 'The browser will keep the wallet\'s data.' : 'The browser did not promise to keep it. Keep your recovery phrase safe.', ctx.app.storagePersisted ? 'ok' : 'warn');
    }, 'btn small');
    again.id = 'storage-ask';
    body.push(
      factsBox,
      h('div', { class: 'actions' }, ctx.app.storagePersisted ? null : again, h('button', { type: 'button', class: 'linkish', id: 'storage-explain', onclick: () => ctx.go('storage') }, 'Where is my wallet kept?')),
      h('p', { class: 'small muted' }, 'Your recovery phrase is the backup that does not depend on this device.'),
    );
  }
  append(ctx.main, screenHeader(SECTION_TITLES[id], undefined, back), section(id, SECTION_TITLES[id], ...body));
  ctx.main.querySelector(`#sec-${id}-h`)?.classList.add('sr-only');
}

export function mainnetView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const input = field(`Type ${MAINNET_CONFIRM_PHRASE}`, h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters' }) as HTMLInputElement);
  const backTo = () => (w.unlocked ? ctx.go('settings', { section: 'network' }) : ctx.go(w.hasVault ? 'unlock' : 'watch'));
  append(
    ctx.main,
    screenHeader('Switch to mainnet', undefined, { label: 'Back', onClick: backTo }),
    h('p', { class: 'lead' }, `You are switching to the main Dogecoin network. Coins here have real value. Type ${MAINNET_CONFIRM_PHRASE} to continue.`),
    h('p', { class: 'help-line' }, "Mainnet has its own account (m/44'/3'/0'), servers and history. The wallet locks and reloads, and you can switch back at any time."),
    h(
      'form',
      {
        novalidate: true,
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const r = enableMainnet(w.settings, input.control.value);
          if (!r.ok) return setFieldError(input, r.reason);
          await w.saveSettings(r.settings);
          ctx.env.reload();
        },
      },
      input.wrap,
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn primary big' }, 'Switch to mainnet')),
    ),
  );
}

export function xpubView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  // 0.7.0: the xpub gives every receive address, so on mainnet it waits for the backup too.
  if (w.receiveBlocked) {
    append(
      ctx.main,
      screenHeader('Watch-only export', undefined, { label: 'More', onClick: () => ctx.go('settings') }),
      h('div', { class: 'card' }, h('h2', {}, 'Back up first'), h('p', {}, 'On mainnet, this wallet shares its addresses only after the recovery phrase is backed up.'), h('div', { class: 'actions' }, button('Back up now', () => ctx.go('backup'), 'btn primary'))),
    );
    return;
  }
  const xpub = w.xpub();
  append(
    ctx.main,
    screenHeader('Watch-only export', undefined, { label: 'More', onClick: () => ctx.go('settings') }),
    h('p', { class: 'lead' }, 'Share the public part of this account with another device or program. It can then show your balance and prepare payments, but not spend.'),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Watch-only file'),
      h('p', { class: 'small muted' }, 'For another copy of this wallet ("Set up watch-only from a file") or DogeJS tools. It holds the account public key, the network and the address counters, with a checksum.'),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: () => {
        const name = `dogejs-watch-only-${w.settings.network}.json`;
        toast(saveFile(name, w.exportWatchOnly()) ? `Saved ${name}.` : 'The file could not be saved.');
      } }, icon('file'), ' Save watch-only file')),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Account xpub'),
      h('p', { class: 'small muted' }, `Path ${w.account.path}, P2PKH addresses, receive chain 0 and change chain 1, gap limit ${GAP_LIMIT}.`),
      h('div', { class: 'qr-box' }, qrSvg(xpub, 'QR code of the account xpub')),
      h('p', { class: 'mono xpub' }, xpub),
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: async () => toast((await copyText(xpub)) ? 'xpub copied.' : 'Copy failed.') }, icon('copy'), ' Copy xpub')),
    ),
    h('p', { class: 'help-line' }, 'Anyone with this key can see all your addresses, balance and history. Share it only with devices and software you trust.'),
  );
}

export function wipeView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const input = field(`Type: ${WIPE_PHRASE}`, h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement);
  append(
    ctx.main,
    screenHeader(w.hasVault ? 'Remove this wallet' : w.hasLedger ? 'Remove the Ledger account' : 'Remove the watch-only wallet', undefined, { label: 'Back', onClick: () => ctx.go(w.unlocked ? 'settings' : 'unlock') }),
    h('p', { class: 'lead' }, 'This removes the wallet, its settings and pending payments from this browser. Nothing changes on the network.'),
    w.hasLedger ? h('p', { class: 'help-line' }, 'Your keys stay on your Ledger. You can connect it again later.') : null,
    w.hasVault ? h('p', { class: 'help-line' }, 'Your recovery phrase is the only way to restore the wallet afterwards. Have the paper with your words at hand.') : null,
    // 0.7.0: a wallet whose phrase was never written down cannot be restored after removal.
    w.backupPending && w.canSign
      ? h('div', { class: 'note danger', role: 'note' }, h('strong', {}, 'This wallet is not backed up. '), 'Its recovery phrase exists only on this device. If it holds coins, removing it loses them. ', button('Back up first', () => ctx.go('backup'), 'btn small'))
      : null,
    h(
      'form',
      {
        novalidate: true,
        class: 'card',
        onsubmit: async (e: Event) => {
          e.preventDefault();
          if (input.control.value.trim().toLowerCase() !== WIPE_PHRASE) return setFieldError(input, `Type exactly: ${WIPE_PHRASE}`);
          await w.wipe();
          ctx.env.reload();
        },
      },
      input.wrap,
      h('div', { class: 'actions stack' }, h('button', { type: 'submit', class: 'btn danger big' }, 'Remove wallet')),
    ),
  );
}

export function aboutView(ctx: ViewCtx): void {
  const sec = (title: string, ...items: (string | HTMLElement)[]) => h('section', { class: 'card' }, h('h2', {}, title), ...items.map((t) => (typeof t === 'string' ? h('p', {}, t) : t)));
  append(
    ctx.main,
    screenHeader('About this wallet', undefined, { label: 'Back', onClick: () => ctx.go(ctx.wallet.unlocked ? 'settings' : ctx.wallet.hasVault || ctx.wallet.hasWatchOnly ? 'unlock' : 'welcome') }),
    TEST_RULES ? h('p', { class: 'test-build' }, `TEST BUILD: built with --test-rules ${TEST_RULES} for automated tests. Testnet headers are checked against regtest rules.`) : null,
    sec(
      'Your keys',
      "Your 24-word recovery phrase is made on this device from the browser's secure random number generator. Until you back it up, it is kept inside the encrypted vault; after the backup check, only the encrypted seed is stored.",
      ctx.wallet.lockMethod === 'pin'
        ? `The seed is encrypted with AES-256-GCM. The key comes from your 6-digit PIN through PBKDF2-SHA-256 with ${PIN_KDF_ITERATIONS.toLocaleString('en-US')} iterations and a random salt, so each guess takes about two seconds on a computer. After 5 wrong PINs the app makes you wait. A PIN has a million possible values: someone who copies this browser's data can try them all on their own hardware, so a password protects better.`
        : `The seed is encrypted with AES-256-GCM. The key comes from your password through PBKDF2-SHA-256 with ${KDF_ITERATIONS.toLocaleString('en-US')} iterations and a random salt, so each guess at the password is slow.`,
      'While the wallet is unlocked, the account key is held in memory. Locking clears it, and the wallet locks itself after a few idle minutes.',
      'Nothing secret is sent anywhere, logged, put in a link or copied to the clipboard. The recovery phrase goes into a file or onto a printer only when you choose "Save a copy" or "Print" on the phrase screen. There is no analytics.',
    ),
    sec(
      'Your servers',
      'Balances and history come from the servers you choose. Before a server is used, it must report the same network as the wallet (its genesis block must match).',
      'Community servers run by volunteers are offered when you connect a server. Each is checked when the screen opens and is used only if you tap "Use this server". A server can see your addresses; it cannot move your coins.',
      'With two or more servers, they must agree on your addresses, coins and history. If they do not, sending is blocked until they agree.',
      'Payments are built, checked and signed on this device. Every coin spent is checked against its full previous transaction, and the fee is checked twice, the second time right before signing.',
      'Confirmation checks: for a confirmed payment, this device checks the merkle proof, the block header and the proof of work of the next few blocks.',
      h('p', {}, h('button', { type: 'button', class: 'linkish', onclick: () => ctx.go('verify') }, 'How confirmation checks work')),
    ),
    sec(
      'Updates',
      "The app runs under a strict Content Security Policy (no inline or third-party scripts; network access limited to your servers) and loads its own files with integrity hashes.",
      'A service worker keeps the installed version. An update installs only when you accept it, after the app shows the new version and its build hash.',
      'You can compare the build hash below with the published build-info.json, or run a copy you downloaded and checked from your own computer.',
    ),
    sec(
      'This build',
      h('p', { class: 'mono' }, `Version ${ctx.env.version}`),
      h('p', { class: 'mono build-hash' }, `Build ${ctx.env.buildHash}`),
    ),
  );
}

/** "87 of 100 free requests left this hour.", or the paused sentence. */
export function budgetText(b: BudgetStatus, now = Date.now()): string {
  if (b.nextAt > now + 2000) return pausedText(b.nextAt);
  const hour = b.windows.find((x) => x.label === 'hour');
  // 0.12.0: the allowance stays out of sight until it runs low (a quarter left).
  return hour && hour.remaining * 4 <= hour.max ? `${hour.remaining} of ${hour.max} free requests left this hour. Refreshes may pause soon.` : '';
}
