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
import { t } from '../../lib/i18n.js';

/** The one status note of the feature (the brief allows it here only). */
export const hardwareStatusNote = (): string => t('ledger.builtToLedgerS');

const unavailable = (): string => t('ledger.notAvailableInThis');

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
    body.push(h('p', { class: 'hw-unavailable' }, unavailable()));
  } else if (s.hardwareWallet) {
    const net = s.network;
    if (w.hasLedger) {
      const a = w.ledgerAccount!;
      body.push(
        h('div', { class: 'card' }, h('h2', {}, t('ledger.ledgerAccount')), rows([[t('ledger.network2'), a.network], [t('ledger.accountPath'), a.path], [t('ledger.connectedWith'), a.app]]), h('p', { class: 'small muted' }, t('ledger.theKeysStayOn'))),
        h('div', { class: 'actions stack' }, w.unlocked ? button(t('ledger.openTheWallet'), () => ctx.go('home'), 'btn primary') : null, button(t('ledger.removeTheLedgerAccount'), () => ctx.go('wipe'), 'btn ghost')),
      );
    } else if (w.hasVault || w.hasWatchOnly) {
      body.push(h('p', { class: 'help-line' }, t('ledger.thisDeviceAlreadyHas')));
    } else {
      const connect = button(t('ledger.connectLedger'), () => void connectLedger(ctx, connect, status), 'btn primary big');
      connect.id = 'hw-connect';
      body.push(
        h('ol', { class: 'hw-steps' }, h('li', {}, t('ledger.plugInYourLedger')), h('li', {}, t('ledger.openTheDogecoinApp')), h('li', {}, t('ledger.clickConnectLedgerAnd'))),
        h('div', { class: 'actions stack' }, connect),
        status,
      );
    }
    body.push(
      h('p', { class: 'small muted' }, t('ledger.aLedgerAccountKeeps')),
      net === 'testnet' ? h('p', { class: 'small muted' }, t('ledger.onTestnetYourLedger')) : null,
      h('div', { class: 'actions' }, button(t('ledger.runDeviceCheck'), () => ctx.go('ledgercheck'), 'btn')),
    );
  }
  append(
    ctx.main,
    screenHeader(t('ledger.hardwareWalletBeta'), undefined, { label: t('ledger.back'), onClick: backTo(ctx) }),
    note('info', hardwareStatusNote()),
    h('div', { class: `check big${toggle.disabled ? ' disabled' : ''}` }, toggle, h('label', { for: 'hw-on' }, t('ledger.useALedgerHardware'), h('span', { class: 'small muted block' }, available ? t('ledger.offByDefaultAdds') : t('ledger.unavailableHere')))),
    locked ? h('p', { class: 'small muted' }, t('ledger.toTurnThisOff')) : null,
    ...body,
  );
}

async function connectLedger(ctx: ViewCtx, btn: HTMLButtonElement, status: HTMLElement): Promise<void> {
  const w = ctx.wallet;
  btn.disabled = true;
  status.textContent = t('ledger.chooseYourLedgerIn');
  try {
    const dev = await ctx.app.ledger.get({ request: true });
    status.textContent = t('ledger.checkingTheDogecoinApp');
    const app = await dev.checkApp();
    status.textContent = t('ledger.readingTheAccountKey2');
    const acct = await dev.getAccount(w.network);
    if (acct.path !== LEDGER_ACCOUNT_PATH) throw new Error('Unexpected account path.');
    await w.setupLedger(acct, `${app.name} ${app.version}`);
    status.textContent = '';
    toast(app.updateRecommended ? t('ledger.ledgerConnectedYourDogecoin', { version: app.version, recommended: SUPPORTED_APP.recommended }) : t('ledger.ledgerConnected'), app.updateRecommended ? 'warn' : 'ok');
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
  const marker = new TextEncoder().encode(t('ledger.dogejsDeviceCheckNot'));
  const bytes = [1, 0, 0, 0, 1, ...new Uint8Array(32), 0xff, 0xff, 0xff, 0xff, marker.length + 1, marker.length, ...marker, 0xff, 0xff, 0xff, 0xff, 1, ...v, script.length, ...script, 0, 0, 0, 0];
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function ledgerCheckView(ctx: ViewCtx): void {
  const w = ctx.wallet;
  if (!w.settings.hardwareWallet || !ctx.app.ledger.available) return ctx.go('hardware');
  const net: Network = w.network;
  const steps: CheckStep[] = [
    { title: t('ledger.connect'), state: 'todo', detail: '' },
    { title: t('ledger.appAndVersion'), state: 'todo', detail: '' },
    { title: t('ledger.addressOnTheDevice'), state: 'todo', detail: '' },
    { title: t('ledger.signATestMessage'), state: 'todo', detail: '' },
    { title: t('ledger.signATestPayment'), state: 'todo', detail: net.name === 'testnet' ? '' : t('ledger.testnetOnlySwitchTo') },
  ];
  const log: ExchangeRecord[] = [];
  const facts: [string, string][] = [];
  const list = h('ol', { class: 'hw-check' });
  const panel = h('div', { class: 'hw-panel', 'aria-live': 'polite' });
  const reportBox = h('textarea', { class: 'mono report', readonly: 'true', rows: '12', 'aria-label': t('ledger.deviceCheckReport') }) as HTMLTextAreaElement;
  const reportWrap = h('div', { class: 'card', hidden: 'true' }, h('h2', {}, t('ledger.reportForTheDogejs')), h('p', { class: 'small muted' }, t('ledger.plainTextNoKeys')), reportBox, h('div', { class: 'actions' }, button(t('ledger.copyReport'), async () => toast((await copyText(reportBox.value)) ? t('ledger.reportCopied') : t('ledger.copyFailedSelectThe')), 'btn primary')));
  const start = button(t('ledger.startTheCheck'), () => void run(), 'btn primary big');
  start.id = 'hw-check-start';
  const draw = () => {
    clear(list);
    for (const [i, s] of steps.entries()) {
      const label = s.state === 'ok' ? chip(t('ledger.passed'), 'ok') : s.state === 'bad' ? chip(t('ledger.failed'), 'bad') : s.state === 'run' ? chip(t('ledger.running'), 'wait') : s.state === 'skip' ? chip(t('ledger.skipped'), 'info') : chip(t('ledger.notRun'), 'info');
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
      append(panel, h('div', { class: 'card ask' }, h('p', { class: 'strong' }, question), detail, h('div', { class: 'actions' }, button(t('ledger.yesItMatches'), () => (clear(panel), resolve(true)), 'btn primary'), button(t('ledger.noItIsDifferent'), () => (clear(panel), resolve(false)), 'btn'))));
    });
  const show = (...nodes: (Node | null)[]) => {
    clear(panel);
    append(panel, ...nodes);
  };
  const finish = () => {
    clear(panel);
    const lines = [
      t('ledger.dogejsLedgerDeviceCheck'),
      t('ledger.date', { toISOString: new Date().toISOString() }),
      t('ledger.walletBuildDogejsLedger', { version: ctx.env.version, v: ctx.env.buildHash.slice(0, 16), LEDGER_PACKAGE_VERSION }),
      t('ledger.browser', { v: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown' }),
      t('ledger.network', { name: net.name }),
      ...facts.map(([k, v]) => `${k}: ${v}`),
      '',
      ...steps.map((s, i) => t('ledger.step', { v: i + 1, title: s.title, toUpperCase: s.state.toUpperCase(), v2: s.detail ? ` - ${s.detail}` : '' })),
      '',
      `APDU exchanges (${log.length}; command header, data length, status word; no data):`,
      ...log.map((r, i) => `${String(i + 1).padStart(3)}. ${describeRecord(r)}`),
      '',
      t('ledger.notIncludedKeysAddresses'),
    ];
    reportBox.value = lines.join('\n');
    reportWrap.hidden = false;
    start.disabled = false;
    start.textContent = t('ledger.runTheCheckAgain');
  };

  const run = async () => {
    start.disabled = true;
    reportWrap.hidden = true;
    log.length = 0;
    facts.length = 0;
    steps.forEach((_s, i) => set(i, i === 4 && net.name !== 'testnet' ? 'skip' : 'todo', i === 4 && net.name !== 'testnet' ? t('ledger.testnetOnly') : ''));
    const stopLog = ctx.app.ledger.log((r) => log.push(r));
    ctx.onLeave(stopLog);
    let dev: DogecoinLedger;
    // 1. Connect.
    set(0, 'run', t('ledger.chooseYourLedgerIn'));
    try {
      dev = await ctx.app.ledger.get({ request: true });
      facts.push([t('ledger.device'), ctx.app.ledger.productName ?? 'unknown']);
      set(0, 'ok', t('ledger.connected', { v: ctx.app.ledger.productName ?? t('ledger.ledger') }));
    } catch (e) {
      set(0, 'bad', userMessage(e));
      stopLog();
      return finish();
    }
    // 2. App and version.
    set(1, 'run', t('ledger.readingTheAppName'));
    try {
      const raw = await dev.appAndVersion();
      facts.push([t('ledger.runningApp'), `${raw.name} ${raw.version}`]);
      const app = await dev.checkApp();
      facts.push([t('ledger.coinGetCoinVer'), t('ledger.p2pkhP2shFamily', { coinId: app.coin.coinId, shortName: app.coin.shortName, p2pkhVersion: app.coin.p2pkhVersion, p2shVersion: app.coin.p2shVersion, family: app.coin.family })]);
      try {
        const v = await getLegacyAppVersion(dev.channel);
        facts.push([t('ledger.appVersionE0C4'), `${v.major}.${v.minor}.${v.patch}`]);
      } catch (e) {
        facts.push([t('ledger.appVersionE0C4'), t('ledger.notRead', { reason: userMessage(e) })]);
      }
      set(1, 'ok', t('ledger.dogecoinApp', { version: app.version, v: app.updateRecommended ? t('ledger.olderThanAnUpdate', { recommended: SUPPORTED_APP.recommended }) : '' }));
    } catch (e) {
      set(1, 'bad', userMessage(e));
      stopLog();
      return finish();
    }
    // 3. Address on the device.
    let view: AccountView | undefined;
    try {
      set(2, 'run', t('ledger.readingTheAccountKey'));
      const acct = await dev.getAccount(net);
      view = new AccountView(acct.xpub, net, acct.path);
      const a = view.derive(0, 0);
      const deviceForm = deviceAddressForScript(a.script) ?? a.address;
      set(2, 'run', t('ledger.approveTheAddressOn'));
      show(h('div', { class: 'card' }, h('p', { class: 'strong' }, t('ledger.yourLedgerNowShows')), h('p', { class: 'mono address big-mono', id: 'hw-expect-address' }, deviceForm), net.name === 'testnet' ? h('p', { class: 'small muted' }, t('ledger.thatIsTheMainnet', { address: a.address })) : null, h('p', { class: 'small' }, t('ledger.checkEveryCharacterOn'))));
      const r = await dev.showAddress(a.path, a.address, net);
      const same = await ask(t('ledger.didYourLedgerShow'), h('p', { class: 'mono address' }, deviceForm));
      if (!r.matches) set(2, 'bad', t('ledger.theKeyTheLedger'));
      else if (!same) set(2, 'bad', t('ledger.youSaidTheLedger'));
      else set(2, 'ok', t('ledger.approvedOnTheLedger'));
    } catch (e) {
      clear(panel);
      set(2, 'bad', userMessage(e));
    }
    // 4. Message.
    try {
      const msg = t('ledger.dogejsDeviceCheck', { v: Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('') });
      const path = view ? view.derive(0, 0).path : `${LEDGER_ACCOUNT_PATH}/0/0`;
      set(3, 'run', t('ledger.approveTheMessageOn'));
      show(h('div', { class: 'card' }, h('p', { class: 'strong' }, t('ledger.yourLedgerShowsA2')), h('p', { class: 'mono hash', id: 'hw-expect-hash' }, deviceMessageHash(msg)), h('p', { class: 'small muted' }, t('ledger.message', { msg }))));
      await dev.signMessage(path, msg, net);
      clear(panel);
      set(3, 'ok', t('ledger.signedOnTheLedger2'));
    } catch (e) {
      clear(panel);
      set(3, 'bad', userMessage(e));
    }
    // 5. Test payment (testnet only, never broadcast: the coin it spends does not exist).
    if (net.name === 'testnet' && view) {
      try {
        set(4, 'run', t('ledger.buildingATestPayment'));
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
            h('p', { class: 'strong' }, t('ledger.yourLedgerShowsA')),
            rows([...built.tx.outputs.map((o, i): [string, string, string] => [t('ledger.output', { v: i + 1 }), t('ledger.to', { deviceAmount: deviceAmount(o.value), v: deviceAddressForScript(o.script) ?? '?' }), 'wide']), [t('ledger.fees'), deviceAmount(built.fee)]]),
            h('p', { class: 'small muted' }, t('ledger.itSpendsACoin')),
          ),
        );
        const signed = await dev.signTransaction({ network: net, tx: built.tx, inputs: [{ prevTxHex, path: from.path, publicKey: from.publicKey! }] });
        clear(panel);
        set(4, 'ok', t('ledger.signedOnTheLedger', { v: signed.highS ? t('ledger.highSSignatureS', { highS: signed.highS }) : '' }));
      } catch (e) {
        clear(panel);
        set(4, 'bad', userMessage(e));
      }
    } else if (net.name === 'testnet') {
      set(4, 'skip', t('ledger.skippedTheAccountKey'));
    }
    stopLog();
    finish();
  };

  draw();
  append(
    ctx.main,
    screenHeader(t('ledger.deviceCheck'), t('ledger.hardwareWalletBeta'), { label: t('ledger.back'), onClick: () => ctx.go('hardware') }),
    note('info', hardwareStatusNote()),
    h('p', { class: 'lead' }, t('ledger.forAFirstTest')),
    h('div', { class: 'actions stack' }, start),
    list,
    panel,
    reportWrap,
    stateBox('empty', t('ledger.nothingIsSentTo'), h('p', { class: 'small muted' }, t('ledger.theCheckNeedsNo'))),
  );
}
