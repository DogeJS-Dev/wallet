/**
 * 0.8.0, beta: Settings > "Hardware wallet (beta)" (connect a Ledger account) and the device check
 * for the first test on a real Ledger. Off by default.
 */

import { TransactionBuilder, getTxid, type Network } from '@dogejs/core';
import { LEDGER_PACKAGE_VERSION, SUPPORTED_APP, deviceAddressForScript, deviceAmount, deviceMessageHash, describeRecord, getLegacyAppVersion, type DogecoinLedger, type ExchangeRecord } from '@dogejs/ledger';
import { AccountView } from '../../lib/account.js';
import { userMessage } from '../../lib/errors.js';
import { LEDGER_ACCOUNT_PATH } from '../../lib/hardware.js';
import { screenHeader, type ViewCtx } from '../app.js';
import { append, button, chip, clear, copyText, h, note, rows, stateBox, toast } from '../dom.js';

/** The one status note of the feature (the brief allows it here only). */
export const HARDWARE_STATUS_NOTE = "Built to Ledger's published protocol. Not yet confirmed on a real device.";

const UNAVAILABLE = 'Not available in this browser. A Ledger connects through WebHID, which only Chrome and Edge on a computer have. Phones, Firefox and Safari cannot use it.';

function backTo(ctx: ViewCtx): () => void {
  return () => ctx.go(ctx.wallet.unlocked ? 'settings' : ctx.wallet.hasVault || ctx.wallet.hasWatchOnly ? 'unlock' : 'welcome');
}

export function hardwareView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  const s = w.settings;
  const available = ctx.app.ledger.available;
  const status = h('p', { class: 'form-status', role: 'status', 'aria-live': 'polite' });
  const toggle = h('input', { type: 'checkbox', id: 'hw-on' }) as HTMLInputElement;
  toggle.checked = s.hardwareWallet;
  const locked = w.hasLedger; // cannot turn it off while a Ledger account exists
  toggle.disabled = !available || locked;
  toggle.addEventListener('change', async () => {
    await w.saveSettings({ ...w.settings, hardwareWallet: toggle.checked });
    ctx.go('hardware');
  });
  const body: (HTMLElement | null)[] = [];
  if (!available) {
    body.push(h('p', { class: 'hw-unavailable' }, UNAVAILABLE));
  } else if (s.hardwareWallet) {
    const net = s.network;
    if (w.hasLedger) {
      const a = w.ledgerAccount!;
      body.push(
        h('div', { class: 'card' }, h('h2', {}, 'Ledger account'), rows([['Network', a.network], ['Account path', a.path], ['Connected with', a.app]]), h('p', { class: 'small muted' }, 'The keys stay on your Ledger. This device keeps only the account public key.')),
        h('div', { class: 'actions stack' }, w.unlocked ? button('Open the wallet', () => ctx.go('home'), 'btn primary') : null, button('Remove the Ledger account', () => ctx.go('wipe'), 'btn ghost')),
      );
    } else if (w.hasVault || w.hasWatchOnly) {
      body.push(h('p', { class: 'help-line' }, 'This device already has a wallet. A Ledger account needs its own: remove the current wallet first (More, then Remove this wallet). You can still run the device check.'));
    } else {
      const connect = button('Connect Ledger', () => void connectLedger(ctx, connect, status), 'btn primary big');
      connect.id = 'hw-connect';
      body.push(
        h('ol', { class: 'hw-steps' }, h('li', {}, 'Plug in your Ledger and unlock it with its PIN.'), h('li', {}, 'Open the Dogecoin app on it.'), h('li', {}, 'Click Connect Ledger and choose it in the list the browser shows.')),
        h('div', { class: 'actions stack' }, connect),
        status,
      );
    }
    body.push(
      h('p', { class: 'small muted' }, 'A Ledger account keeps its keys on the device. This wallet shows your balance and builds each payment; the Ledger shows it and signs it after you approve. The wallet then checks that the signed payment is exactly the one you reviewed before it is sent.'),
      net === 'testnet' ? h('p', { class: 'small muted' }, "On testnet, your Ledger shows addresses in their mainnet form (starting with D): the Dogecoin app has no testnet mode. The wallet shows that form next to each address so you can compare.") : null,
      h('div', { class: 'actions' }, button('Run device check', () => ctx.go('ledgercheck'), 'btn')),
    );
  }
  append(
    ctx.main,
    screenHeader('Hardware wallet (beta)', undefined, { label: 'Back', onClick: backTo(ctx) }),
    note('info', HARDWARE_STATUS_NOTE),
    h('div', { class: `check big${toggle.disabled ? ' disabled' : ''}` }, toggle, h('label', { for: 'hw-on' }, 'Use a Ledger hardware wallet', h('span', { class: 'small muted block' }, available ? 'Off by default. Adds Connect Ledger and the device check.' : 'Unavailable here.'))),
    locked ? h('p', { class: 'small muted' }, 'To turn this off, remove the Ledger account first.') : null,
    ...body,
  );
}

async function connectLedger(ctx: ViewCtx, btn: HTMLButtonElement, status: HTMLElement): Promise<void> {
  const w = ctx.wallet;
  btn.disabled = true;
  status.textContent = 'Choose your Ledger in the list the browser shows.';
  try {
    const dev = await ctx.app.ledger.get({ request: true });
    status.textContent = 'Checking the Dogecoin app on your Ledger...';
    const app = await dev.checkApp();
    status.textContent = 'Reading the account key from your Ledger...';
    const acct = await dev.getAccount(w.network);
    if (acct.path !== LEDGER_ACCOUNT_PATH) throw new Error('Unexpected account path.');
    await w.setupLedger(acct, `${app.name} ${app.version}`);
    status.textContent = '';
    toast(app.updateRecommended ? `Ledger connected. Your Dogecoin app ${app.version} is older than ${SUPPORTED_APP.recommended}: update it in Ledger Live when you can.` : 'Ledger connected.', app.updateRecommended ? 'warn' : 'ok');
    ctx.app.unlocked({ firstRun: true });
  } catch (e) {
    status.textContent = userMessage(e);
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ device check */

type StepState = 'todo' | 'run' | 'ok' | 'bad' | 'skip';

interface CheckStep {
  title: string;
  state: StepState;
  detail: string;
}

/** A coin that does not exist, paying `address`: the device needs a full previous transaction, and this one can never be spent on the network. */
function syntheticFunding(script: Uint8Array, value: bigint): string {
  const v = new Uint8Array(8);
  new DataView(v.buffer).setBigUint64(0, value, true);
  const marker = new TextEncoder().encode('DogeJS device check: not a real coin');
  const bytes = [1, 0, 0, 0, 1, ...new Uint8Array(32), 0xff, 0xff, 0xff, 0xff, marker.length + 1, marker.length, ...marker, 0xff, 0xff, 0xff, 0xff, 1, ...v, script.length, ...script, 0, 0, 0, 0];
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function ledgerCheckView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  if (!w.settings.hardwareWallet || !ctx.app.ledger.available) return ctx.go('hardware');
  const net: Network = w.network;
  const steps: CheckStep[] = [
    { title: 'Connect', state: 'todo', detail: '' },
    { title: 'App and version', state: 'todo', detail: '' },
    { title: 'Address on the device', state: 'todo', detail: '' },
    { title: 'Sign a test message', state: 'todo', detail: '' },
    { title: 'Sign a test payment (not sent)', state: 'todo', detail: net.name === 'testnet' ? '' : 'Testnet only: switch to testnet to run this step.' },
  ];
  const log: ExchangeRecord[] = [];
  const facts: [string, string][] = [];
  const list = h('ol', { class: 'hw-check' });
  const panel = h('div', { class: 'hw-panel', 'aria-live': 'polite' });
  const reportBox = h('textarea', { class: 'mono report', readonly: 'true', rows: '12', 'aria-label': 'Device check report' }) as HTMLTextAreaElement;
  const reportWrap = h('div', { class: 'card', hidden: 'true' }, h('h2', {}, 'Report for the DogeJS team'), h('p', { class: 'small muted' }, 'Plain text, no keys, addresses or signatures. Copy it and send it to the DogeJS team.'), reportBox, h('div', { class: 'actions' }, button('Copy report', async () => toast((await copyText(reportBox.value)) ? 'Report copied.' : 'Copy failed: select the text and copy it.'), 'btn primary')));
  const start = button('Start the check', () => void run(), 'btn primary big');
  start.id = 'hw-check-start';
  const draw = () => {
    clear(list);
    for (const [i, s] of steps.entries()) {
      const label = s.state === 'ok' ? chip('Passed', 'ok') : s.state === 'bad' ? chip('Failed', 'bad') : s.state === 'run' ? chip('Running', 'wait') : s.state === 'skip' ? chip('Skipped', 'info') : chip('Not run', 'info');
      append(list, h('li', { class: `hw-step ${s.state}`, 'data-step': String(i + 1) }, h('p', { class: 'hw-step-t' }, `${i + 1}. ${s.title} `, label), s.detail ? h('p', { class: 'small' }, s.detail) : null));
    }
  };
  const set = (i: number, state: StepState, detail = steps[i]!.detail) => {
    steps[i] = { ...steps[i]!, state, detail };
    draw();
  };
  const ask = (question: string, detail: HTMLElement | null): Promise<boolean> =>
    new Promise((resolve) => {
      clear(panel);
      append(panel, h('div', { class: 'card ask' }, h('p', { class: 'strong' }, question), detail, h('div', { class: 'actions' }, button('Yes, it matches', () => (clear(panel), resolve(true)), 'btn primary'), button('No, it is different', () => (clear(panel), resolve(false)), 'btn'))));
    });
  const show = (...nodes: (Node | null)[]) => {
    clear(panel);
    append(panel, ...nodes);
  };
  const finish = () => {
    clear(panel);
    const lines = [
      'DogeJS Ledger device check',
      `Date: ${new Date().toISOString()}`,
      `Wallet: ${ctx.env.version} (build ${ctx.env.buildHash.slice(0, 16)}), @dogejs/ledger ${LEDGER_PACKAGE_VERSION}`,
      `Browser: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}`,
      `Network: ${net.name}`,
      ...facts.map(([k, v]) => `${k}: ${v}`),
      '',
      ...steps.map((s, i) => `Step ${i + 1} ${s.title}: ${s.state.toUpperCase()}${s.detail ? ` - ${s.detail}` : ''}`),
      '',
      `APDU exchanges (${log.length}; command header, data length, status word; no data):`,
      ...log.map((r, i) => `${String(i + 1).padStart(3)}. ${describeRecord(r)}`),
      '',
      'Not included: keys, addresses, signatures, transaction bytes.',
    ];
    reportBox.value = lines.join('\n');
    reportWrap.hidden = false;
    start.disabled = false;
    start.textContent = 'Run the check again';
  };

  const run = async () => {
    start.disabled = true;
    reportWrap.hidden = true;
    log.length = 0;
    facts.length = 0;
    steps.forEach((_s, i) => set(i, i === 4 && net.name !== 'testnet' ? 'skip' : 'todo', i === 4 && net.name !== 'testnet' ? 'Testnet only.' : ''));
    const stopLog = ctx.app.ledger.log((r) => log.push(r));
    ctx.onLeave(stopLog);
    let dev: DogecoinLedger;
    // 1. Connect.
    set(0, 'run', 'Choose your Ledger in the list the browser shows.');
    try {
      dev = await ctx.app.ledger.get({ request: true });
      facts.push(['Device', ctx.app.ledger.productName ?? 'unknown']);
      set(0, 'ok', `Connected: ${ctx.app.ledger.productName ?? 'Ledger'}.`);
    } catch (e) {
      set(0, 'bad', userMessage(e));
      stopLog();
      return finish();
    }
    // 2. App and version.
    set(1, 'run', 'Reading the app name, version and coin.');
    try {
      const raw = await dev.appAndVersion();
      facts.push(['Running app', `${raw.name} ${raw.version}`]);
      const app = await dev.checkApp();
      facts.push(['Coin (GET_COIN_VER)', `${app.coin.coinId} / ${app.coin.shortName}, P2PKH ${app.coin.p2pkhVersion}, P2SH ${app.coin.p2shVersion}, family ${app.coin.family}`]);
      try {
        const v = await getLegacyAppVersion(dev.channel);
        facts.push(['App version (E0 C4)', `${v.major}.${v.minor}.${v.patch}`]);
      } catch (e) {
        facts.push(['App version (E0 C4)', `not read: ${userMessage(e)}`]);
      }
      set(1, 'ok', `Dogecoin app ${app.version}${app.updateRecommended ? ` (older than ${SUPPORTED_APP.recommended}: an update is recommended)` : ''}.`);
    } catch (e) {
      set(1, 'bad', userMessage(e));
      stopLog();
      return finish();
    }
    // 3. Address on the device.
    let view: AccountView | undefined;
    try {
      set(2, 'run', 'Reading the account key.');
      const acct = await dev.getAccount(net);
      view = new AccountView(acct.xpub, net, acct.path);
      const a = view.derive(0, 0);
      const deviceForm = deviceAddressForScript(a.script) ?? a.address;
      set(2, 'run', 'Approve the address on your Ledger.');
      show(h('div', { class: 'card' }, h('p', { class: 'strong' }, 'Your Ledger now shows an address. It should be:'), h('p', { class: 'mono address big-mono', id: 'hw-expect-address' }, deviceForm), net.name === 'testnet' ? h('p', { class: 'small muted' }, `That is the mainnet form of the testnet address ${a.address}.`) : null, h('p', { class: 'small' }, 'Check every character on the Ledger, then approve it there.')));
      const r = await dev.showAddress(a.path, a.address, net);
      const same = await ask('Did your Ledger show exactly this address?', h('p', { class: 'mono address' }, deviceForm));
      if (!r.matches) set(2, 'bad', 'The key the Ledger used does not match the address this wallet derived.');
      else if (!same) set(2, 'bad', 'You said the Ledger showed a different address.');
      else set(2, 'ok', 'Approved on the Ledger; the address matched what you saw and what the wallet derived.');
    } catch (e) {
      clear(panel);
      set(2, 'bad', userMessage(e));
    }
    // 4. Message.
    try {
      const msg = `DogeJS device check ${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
      const path = view ? view.derive(0, 0).path : `${LEDGER_ACCOUNT_PATH}/0/0`;
      set(3, 'run', 'Approve the message on your Ledger.');
      show(h('div', { class: 'card' }, h('p', { class: 'strong' }, 'Your Ledger shows a message hash. It should be:'), h('p', { class: 'mono hash', id: 'hw-expect-hash' }, deviceMessageHash(msg)), h('p', { class: 'small muted' }, `Message: "${msg}"`)));
      await dev.signMessage(path, msg, net);
      clear(panel);
      set(3, 'ok', 'Signed on the Ledger and verified on this device (Dogecoin Core message format).');
    } catch (e) {
      clear(panel);
      set(3, 'bad', userMessage(e));
    }
    // 5. Test payment (testnet only, never broadcast: the coin it spends does not exist).
    if (net.name === 'testnet' && view) {
      try {
        set(4, 'run', 'Building a test payment to yourself.');
        const from = view.derive(0, 0);
        const to = view.derive(0, 1);
        const prevTxHex = syntheticFunding(from.script, 100_000_000n);
        const built = new TransactionBuilder({ network: net, requirePrevTx: true })
          .addUtxo({ txid: getTxid(Uint8Array.from(prevTxHex.match(/../g)!.map((x) => parseInt(x, 16)))), vout: 0, value: 100_000_000n, script: from.script, prevTxHex })
          .sweepTo(to.address)
          .build();
        show(
          h(
            'div',
            { class: 'card' },
            h('p', { class: 'strong' }, 'Your Ledger shows a test payment. Approve it there if it shows:'),
            rows([...built.tx.outputs.map((o, i): [string, string, string] => [`Output ${i + 1}`, `${deviceAmount(o.value)} to ${deviceAddressForScript(o.script) ?? '?'}`, 'wide']), ['Fees', deviceAmount(built.fee)]]),
            h('p', { class: 'small muted' }, 'It spends a coin that does not exist, so it can never be sent. The wallet does not send it.'),
          ),
        );
        const signed = await dev.signTransaction({ network: net, tx: built.tx, inputs: [{ prevTxHex, path: from.path, publicKey: from.publicKey! }] });
        clear(panel);
        set(4, 'ok', `Signed on the Ledger, every signature verified on this device${signed.highS ? `, ${signed.highS} high-S signature(s) normalized` : ''}. Not sent.`);
      } catch (e) {
        clear(panel);
        set(4, 'bad', userMessage(e));
      }
    } else if (net.name === 'testnet') {
      set(4, 'skip', 'Skipped: the account key could not be read.');
    }
    stopLog();
    finish();
  };

  draw();
  append(
    ctx.main,
    screenHeader('Device check', 'Hardware wallet (beta)', { label: 'Back', onClick: () => ctx.go('hardware') }),
    note('info', HARDWARE_STATUS_NOTE),
    h('p', { class: 'lead' }, 'For a first test on a real Ledger. It connects, reads the app, shows an address and signs a test message on the device, and on testnet signs a test payment that is never sent. Then it makes a report for the DogeJS team.'),
    h('div', { class: 'actions stack' }, start),
    list,
    panel,
    reportWrap,
    stateBox('empty', 'Nothing is sent to the network.', h('p', { class: 'small muted' }, 'The check needs no server. Keep the Dogecoin app open on your Ledger.')),
  );
}
