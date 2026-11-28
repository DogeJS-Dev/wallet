/**
 * 0.8.0: Ledger accounts (beta), with the simulated device of @dogejs/ledger behind a fake
 * navigator.hid. The simulator was written by the same author as the client: these tests check the
 * wallet's logic and guards, not the reading of Ledger's protocol (see ledger/docs/PROTOCOL.md).
 */
import { HDNode, addressToScript, decodeTransaction, encodeTransactionHex, generateMnemonic, parseDoge, signInputs, testnet, verifyMessage } from '@dogejs/core';
import { DogecoinLedger, WebHidTransport } from '@dogejs/ledger';
import { FakeHid, SimulatedLedger, type SimPrompt } from '@dogejs/ledger/simulator';
import { describe, expect, it } from 'vitest';
import { LEDGER_ACCOUNT_PATH, deviceScreens, parseLedgerAccount, serializeLedgerAccount } from '../src/lib/hardware.js';
import { defaultSettings, validateSettings, withEndpoints } from '../src/lib/settings.js';
import { postSignCheck, type Review, type SendState } from '../src/lib/send.js';
import { MemoryStore, STORE_KEYS } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { FAST_VAULT, PASS, PHRASE, externalAddress } from './helpers.js';

const D = (s: string) => parseDoge(s);

async function ledgerWallet(opts: { confirm?: (p: SimPrompt) => boolean | Promise<boolean>; tamper?: ConstructorParameters<typeof SimulatedLedger>[0]['tamper']; hardwareWallet?: boolean } = {}) {
  const mnemonic = generateMnemonic(256);
  const sim = new SimulatedLedger({ mnemonic, ...(opts.confirm ? { confirm: opts.confirm } : {}), ...(opts.tamper ? { tamper: opts.tamper } : {}) });
  const hid = new FakeHid(sim);
  const chain = new FakeChain(testnet);
  const store = new MemoryStore();
  const wallet = new Wallet({ store, vault: FAST_VAULT, sleep: async () => undefined, healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
  await wallet.init();
  await wallet.saveSettings({ ...withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']), hardwareWallet: opts.hardwareWallet ?? true });
  const device = new DogecoinLedger(await WebHidTransport.request(hid, { timeoutMs: 3000 }));
  const ref = HDNode.fromMnemonic(mnemonic, { network: testnet }).derive(LEDGER_ACCOUNT_PATH);
  return { wallet, chain, store, sim, hid, device, mnemonic, ref };
}

async function connected(opts: Parameters<typeof ledgerWallet>[0] = {}) {
  const c = await ledgerWallet(opts);
  const app = await c.device.checkApp();
  await c.wallet.setupLedger(await c.device.getAccount(testnet), `${app.name} ${app.version}`);
  return c;
}

describe('settings: Hardware wallet (beta) is off by default', () => {
  it('defaults to off; settings saved by 0.7.0 read as off; a wrong type is refused', () => {
    expect(defaultSettings().hardwareWallet).toBe(false);
    const old = { ...defaultSettings() } as Record<string, unknown>;
    delete old.hardwareWallet;
    const c = validateSettings(old);
    expect(c.ok && c.settings.hardwareWallet).toBe(false);
    expect(validateSettings({ ...defaultSettings(), hardwareWallet: 'yes' }).ok).toBe(false);
  });
});

describe('the stored Ledger account record', () => {
  it('round-trips and refuses damage, private keys and other paths', () => {
    const node = HDNode.fromMnemonic(PHRASE, { network: testnet }).derive(LEDGER_ACCOUNT_PATH);
    const info = { network: 'testnet' as const, xpub: node.toExtendedPublicKey(), path: LEDGER_ACCOUNT_PATH, app: 'Dogecoin 2.4.15', receiveIndex: 2, changeIndex: 1 };
    const text = serializeLedgerAccount(info);
    expect(parseLedgerAccount(text)).toEqual(info);
    expect(() => parseLedgerAccount(text.replace('"receiveIndex": 2', '"receiveIndex": 3'))).toThrow(/changed or damaged/);
    expect(() => parseLedgerAccount(text.replace(node.toExtendedPublicKey(), node.toExtendedPrivateKey()))).toThrow(/private key/);
    expect(() => parseLedgerAccount(text.replace("m/44'/3'/0'", "m/44'/1'/0'"))).toThrow(/path/);
    expect(() => serializeLedgerAccount({ ...info, xpub: node.toExtendedPrivateKey() })).toThrow();
  });
});

describe('setting up a Ledger account', () => {
  it('needs the toggle on, and a device with no other wallet', async () => {
    const off = await ledgerWallet({ hardwareWallet: false });
    await expect(off.wallet.setupLedger(await off.device.getAccount(testnet), 'Dogecoin 2.4.15')).rejects.toThrow(/Hardware wallet \(beta\)/);
    const withVault = await ledgerWallet();
    await withVault.wallet.createFromPhrase(PHRASE, PASS);
    await expect(withVault.wallet.setupLedger(await withVault.device.getAccount(testnet), 'Dogecoin 2.4.15')).rejects.toThrow(/already has a wallet with keys/);
  });

  it('opens like a watch-only account with the Ledger\'s keys at m/44\'/3\'/0\' (also on testnet); nothing secret stored', async () => {
    const { wallet, store, ref } = await connected();
    expect(wallet.hardware).toBe(true);
    expect(wallet.watchOnly).toBe(false);
    expect(wallet.canSign).toBe(false);
    expect(wallet.hasWatchOnly).toBe(true);
    expect(wallet.accountPath).toBe("m/44'/3'/0'");
    expect(wallet.receiveAddress().address).toBe(HDNode.fromExtendedKey(ref.toExtendedPublicKey(), testnet).derive('0/0').toAddress());
    expect(wallet.receiveAddress().path).toBe("m/44'/3'/0'/0/0");
    expect([...store.data.keys()].sort()).toEqual(['ledger', 'meta:testnet', 'outbox:testnet', 'settings'].filter((k) => store.data.has(k)).sort());
    expect(store.data.has(STORE_KEYS.vault)).toBe(false);
    for (const v of store.data.values()) expect(v).not.toMatch(/tprv|xprv|dgpv/);
    // A fresh start opens it again from storage.
    const again = new Wallet({ store, backendFactory: () => new FakeChain(testnet), healthPollSeconds: 0, trackPollSeconds: 0 });
    await again.init();
    expect(again.hasLedger).toBe(true);
    await again.openWatchOnly();
    expect(again.hardware).toBe(true);
    expect(() => again.exportWatchOnly()).toThrow(/cannot be exported on testnet/);
    await again.wipe();
    expect(again.hasLedger).toBe(false);
    expect(store.data.size).toBe(0);
  });

  it('a watch-only file cannot be imported over a Ledger account', async () => {
    const { wallet } = await connected();
    await expect(wallet.setupWatchOnly('{}')).rejects.toThrow(/Ledger account/);
  });
});

async function fundedLedger(opts: Parameters<typeof ledgerWallet>[0] = {}) {
  const c = await connected(opts);
  c.chain.fund(c.wallet.account.derive(0, 0).address, D('60'));
  c.chain.fund(c.wallet.account.derive(0, 1).address, D('50'));
  await c.wallet.refresh();
  return c;
}

describe('sending with a Ledger account', () => {
  it('builds as usual, signs on the device, checks, broadcasts exactly once; the device showed exactly the reviewed outputs and fee', async () => {
    const shown: SimPrompt[] = [];
    const { wallet, chain, device } = await fundedLedger({ confirm: (p) => (shown.push(p), true) });
    const states: SendState[] = [];
    const flow = wallet.newSendFlow((s) => states.push(s), { device: async () => device });
    const to = externalAddress();
    await flow.prepare({ recipient: to, amount: '75' });
    const st = flow.state;
    if (st.step !== 'review') throw new Error(st.step);
    const r = st.review;
    expect(r.inputCount).toBe(2);
    expect(r.changeKeyIndex).toBe(0);
    const screens = deviceScreens(r);
    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
    const tx = decodeTransaction(chain.broadcasts[0]!);
    expect(tx.outputs[0]!.script).toEqual(addressToScript(to, testnet));
    expect(tx.outputs[0]!.value).toBe(D('75'));
    // The device showed the recipient (mainnet form) and the fee; the change was hidden.
    expect(shown).toEqual([
      { kind: 'output', number: 1, amount: screens.outputs[0]!.amount, address: screens.outputs[0]!.address },
      { kind: 'fee', fee: screens.fee },
    ]);
    expect(screens.outputs[0]!.address.startsWith('D')).toBe(true);
    const kinds = states.filter((s) => s.step === 'device').map((s) => (s.step === 'device' ? s.progress.kind : ''));
    expect(kinds[0]).toBe('connect');
    expect(kinds).toContain('review');
    expect(kinds).toContain('verifying');
    expect(states.at(-1)!.step).toBe('sent');
  });

  it('rejected on the device: back to the same review with the reason; nothing sent; confirm again works', async () => {
    let answer = false;
    const { wallet, chain, device } = await fundedLedger({ confirm: () => answer });
    const flow = wallet.newSendFlow(undefined, { device: async () => device });
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const s1 = await flow.confirm();
    expect(s1.step).toBe('review');
    expect(s1.step === 'review' && s1.deviceError).toMatch(/rejected it on your Ledger/);
    expect(chain.broadcasts).toHaveLength(0);
    answer = true;
    expect((await flow.confirm()).step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('no device connected, device locked, unplugged: nothing sent, plain messages', async () => {
    const a = await fundedLedger();
    const f1 = a.wallet.newSendFlow();
    await f1.prepare({ recipient: externalAddress(), amount: '5' });
    const s1 = await f1.confirm();
    expect(s1.step === 'review' && s1.deviceError).toMatch(/Connect your Ledger/);
    a.sim.state = 'locked';
    const f2 = a.wallet.newSendFlow(undefined, { device: async () => a.device });
    await f2.prepare({ recipient: externalAddress(), amount: '5' });
    const s2 = await f2.confirm();
    expect(s2.step === 'review' && s2.deviceError).toMatch(/locked/);
    a.sim.state = 'app';
    a.sim.confirm = () => {
      a.hid.unplug();
      return new Promise(() => undefined);
    };
    const s3 = await f2.confirm();
    expect(s3.step === 'review' && s3.deviceError).toMatch(/disconnected/);
    expect(a.chain.broadcasts).toHaveLength(0);
  });

  it('a tampered signature from the device: refused before anything is sent', async () => {
    const { wallet, chain, device } = await fundedLedger({ tamper: (ins, cla, r) => (cla === 0xe0 && ins === 0x48 && r.length > 20 ? (r.set([r[10]! ^ 1], 10), r) : r) });
    const flow = wallet.newSendFlow(undefined, { device: async () => device });
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const s = await flow.confirm();
    expect(s.step === 'review' && s.deviceError).toMatch(/does not verify/);
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('servers that disagree block a Ledger payment like any other (nothing reaches the device)', async () => {
    const mnemonic = generateMnemonic(256);
    const sim = new SimulatedLedger({ mnemonic });
    const device = new DogecoinLedger(await WebHidTransport.request(new FakeHid(sim)));
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a);
    const wallet = new Wallet({ store: new MemoryStore(), healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: (_u, i) => [a, b][i]! });
    await wallet.init();
    await wallet.saveSettings({ ...withEndpoints(defaultSettings(), 'testnet', ['https://a.example', 'https://b.example'], 2), hardwareWallet: true });
    await wallet.setupLedger(await device.getAccount(testnet), 'Dogecoin 2.4.15');
    a.fund(wallet.account.derive(0, 0).address, D('40'));
    expect((await wallet.refresh()).status).toBe('ready');
    b.hidden.add(a.fund(wallet.account.derive(0, 1).address, D('1')));
    expect((await wallet.refresh()).problem?.kind).toBe('disagree');
    const flow = wallet.newSendFlow(undefined, { device: async () => device });
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'DISAGREEMENT' });
    expect(sim.shown).toHaveLength(0);
    expect(a.broadcasts.length + b.broadcasts.length).toBe(0);
  });

  it('the wallet refuses a signed transaction that pays other outputs than reviewed, even with valid signatures', async () => {
    const { wallet, chain, ref } = await fundedLedger();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const st = flow.state;
    if (st.step !== 'review') throw new Error(st.step);
    const r: Review = st.review;
    // A device (or a host bug) that signs the change over to someone else, with the real keys: every signature is valid.
    const keys = r.inputs.map((m) => ref.deriveChild(m.chain).deriveChild(m.index).privateKey!);
    const evilTx = { ...r.built.tx, outputs: r.built.tx.outputs.map((o, i) => (i === 1 ? { ...o, script: addressToScript(externalAddress(3), testnet) } : o)) };
    const hex = encodeTransactionHex(signInputs(evilTx, r.built.prevouts, keys));
    expect(() => postSignCheck(r, hex)).toThrow(/does not match the review/);
    const lowFee = { ...r.built.tx, outputs: r.built.tx.outputs.map((o, i) => (i === 0 ? { ...o, value: o.value - 1n } : o)) };
    expect(() => postSignCheck(r, encodeTransactionHex(signInputs(lowFee, r.built.prevouts, keys)))).toThrow(/Nothing was sent/);
    // The honest transaction passes.
    expect(postSignCheck(r, encodeTransactionHex(signInputs(r.built.tx, r.built.prevouts, keys))).txid).toBeDefined();
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('a message signed on the device verifies for the address', async () => {
    const { wallet, device } = await connected();
    const r = await wallet.signMessageOnDevice('such ledger', 0, device);
    expect(r.address).toBe(wallet.receiveAddress().address);
    expect(verifyMessage('such ledger', r.address, r.signature)).toBe(true);
    expect(r.deviceMessageHash).toMatch(/^[0-9A-F]{64}$/);
  });
});
