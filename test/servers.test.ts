/** 0.2.0 server safety: network check, history agreement ("servers disagree"), health, fewer raw downloads. */
import { parseDoge, testnet } from '@dogejs/core';
import { describe, expect, it, vi } from 'vitest';
import { WalletError } from '../src/lib/errors.js';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { FAST_VAULT, PASS, PHRASE, externalAddress, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);
const URLS = ['https://one.example', 'https://two.example'];

/** A wallet over several fake servers through the real FallbackBackend (endpointFactory path). */
async function multi(chains: FakeChain[], opts: { quorum?: number; healthPollSeconds?: number; trackPollSeconds?: number } = {}) {
  const store = new MemoryStore();
  const wallet = new Wallet({
    store,
    vault: FAST_VAULT,
    sleep: async () => undefined,
    healthPollSeconds: opts.healthPollSeconds ?? 0,
    trackPollSeconds: opts.trackPollSeconds ?? 0,
    endpointFactory: (_url, i) => chains[i]!,
  });
  await wallet.init();
  const urls = chains.map((_c, i) => URLS[i] ?? `https://s${i}.example`);
  await wallet.saveSettings(withEndpoints(defaultSettings(), 'testnet', urls, opts.quorum));
  await wallet.createFromPhrase(PHRASE, PASS);
  return wallet;
}

describe('network check of every server', () => {
  it('testEndpoints refuses a server on another network, naming it', async () => {
    const good = new FakeChain(testnet, 'good');
    const bad = new FakeChain(testnet, 'bad', good);
    bad.reportNetwork = 'mainnet';
    const wallet = await multi([good, bad]);
    const err = await wallet.testEndpoints(URLS, 2).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect((err as WalletError).code).toBe('WRONG_NETWORK_ENDPOINT');
    expect((err as WalletError).message).toMatch(/Server 2 \(https:\/\/two\.example\) serves mainnet, but this wallet is on testnet/);
    expect(await wallet.testEndpoints([URLS[0]!], 1)).toBe(1000);
  });

  it('a single wrong-network server: refresh refuses it, health says so, sending is blocked', async () => {
    const chain = new FakeChain(testnet);
    chain.reportNetwork = 'mainnet';
    const { wallet } = await setupWallet({ chain });
    chain.fund(wallet.account.derive(0, 0).address, D('5'));
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.problem).toMatchObject({ kind: 'wrong-network' });
    expect(s.balance.total).toBe(0n); // nothing from it was used
    expect(chain.calls.getAddressTransactions ?? 0).toBe(0);
    expect(wallet.sendBlocker()?.code).toBe('WRONG_NETWORK_ENDPOINT');
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'WRONG_NETWORK_ENDPOINT' });
  });

  it('an "unknown" genesis hash is refused too, and a server with no network route is refused', async () => {
    const chain = new FakeChain(testnet);
    chain.reportNetwork = 'unknown';
    const { wallet } = await setupWallet({ chain });
    expect((await wallet.refresh()).problem?.kind).toBe('wrong-network');
    const old = new FakeChain(testnet);
    (old as { getNetwork?: unknown }).getNetwork = undefined;
    const w2 = (await setupWallet({ chain: old })).wallet;
    const s2 = await w2.refresh();
    expect(s2.problem?.kind).toBe('wrong-network');
    expect(s2.error).toMatch(/cannot say which network/);
  });

  it('one of two servers on the wrong network: per-server health shows which one', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a);
    b.reportNetwork = 'mainnet';
    const wallet = await multi([a, b]);
    const s = await wallet.refresh();
    expect(s.problem?.kind).toBe('wrong-network');
    expect(s.endpoints.map((e) => e.state)).toEqual(['ok', 'wrong-network']);
    expect(s.endpoints[1]!.network).toBe('mainnet');
  });

  it('the network is checked once per server, not on every refresh', async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await setupWallet({ chain });
    await wallet.refresh();
    await wallet.refresh();
    expect(chain.calls.getNetwork).toBe(1);
  });

  it('an offline server is checked again on the next refresh', async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await setupWallet({ chain });
    chain.failures.getNetwork = [new (await import('@dogejs/backends')).BackendError('NETWORK', 'offline')];
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.problem).toBeUndefined();
    expect((await wallet.refresh()).status).toBe('ready');
  });
});

describe('servers that disagree', () => {
  it('history agreement: a server hiding a transaction puts the wallet in "servers disagree" and blocks sending', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a); // honest mirror of a
    const wallet = await multi([a, b], { quorum: 2 });
    a.fund(wallet.account.derive(0, 0).address, D('40'));
    const ok = await wallet.refresh();
    expect(ok.status).toBe('ready');
    expect(ok.balance.confirmed).toBe(D('40'));
    expect(ok.endpoints).toHaveLength(2);
    // b now hides a payment from the address history (not the UTXO list): only history agreement sees it.
    const extra = a.fund(wallet.account.derive(0, 1).address, D('1'));
    b.hidden.add(extra);
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.problem?.kind).toBe('disagree');
    expect(s.error).toMatch(/different answers/);
    if (s.problem?.kind === 'disagree') expect(s.problem.groups.length).toBeGreaterThanOrEqual(2);
    expect(wallet.sendBlocker()?.code).toBe('DISAGREEMENT');
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'DISAGREEMENT' });
    expect(a.broadcasts.length + b.broadcasts.length).toBe(0);
    // When they agree again, the block lifts.
    b.hidden.clear();
    const back = await wallet.refresh();
    expect(back.status).toBe('ready');
    expect(back.problem).toBeUndefined();
    expect(wallet.sendBlocker()).toBeUndefined();
  });

  it('a review made before the disagreement cannot be broadcast after it', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a);
    const wallet = await multi([a, b], { quorum: 2 });
    a.fund(wallet.account.derive(0, 0).address, D('40'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state.step).toBe('review');
    b.hidden.add([...a.txs.keys()][0]!);
    await wallet.refresh();
    const s = await flow.confirm();
    expect(['unknown', 'error']).toContain(s.step);
    expect(a.broadcasts.length + b.broadcasts.length).toBe(0);
  });

  it('quorum 1 with two servers is plain fail-over (no agreement), and the network is still checked', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a);
    const wallet = await multi([a, b], { quorum: 1 });
    a.fund(wallet.account.derive(0, 0).address, D('3'));
    b.hidden.add([...a.txs.keys()][0]!);
    const s = await wallet.refresh();
    expect(s.status).toBe('ready');
    // Checked by the wallet (to name the server) and by the FallbackBackend (expectedNetwork), then cached.
    expect(a.calls.getNetwork).toBe(2);
    expect(b.calls.getNetwork).toBe(2);
    await wallet.refresh();
    expect(a.calls.getNetwork).toBe(2);
  });
});

describe('history from transactions with inputs', () => {
  it('raw transactions are downloaded only for coins held, not for every history entry', async () => {
    const { wallet, chain } = await setupWallet();
    const a0 = wallet.account.derive(0, 0).address;
    chain.fund(a0, D('10'));
    chain.fund(a0, D('5'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '12' }); // spends both coins
    await flow.confirm();
    chain.mine();
    const before = chain.calls.getRawTransaction ?? 0;
    const s = await wallet.refresh();
    // History has 3 transactions; only the new change coin's transaction is downloaded (the
    // spent coins' transactions are cached from before or no longer needed).
    expect(s.history).toHaveLength(3);
    expect((chain.calls.getRawTransaction ?? 0) - before).toBe(1);
    expect(s.rawFetches).toBe(1);
    const send = s.history.find((h) => h.kind === 'send')!;
    expect(send.fee).toBe(D('0.00374'));
    expect(send.toOthers).toBe(D('12'));
  });

  it('a server that leaves inputs out still works (raw fallback), with the same history', async () => {
    const chain = new FakeChain(testnet);
    const { wallet } = await setupWallet({ chain });
    chain.fund(wallet.account.derive(0, 0).address, D('10'));
    const s1 = await wallet.refresh();
    chain.omitInputs = true;
    wallet.lock();
    await wallet.unlock(PASS);
    const s2 = await wallet.refresh();
    expect(s2.history.map((h) => [h.txid, h.kind, h.net])).toEqual(s1.history.map((h) => [h.txid, h.kind, h.net]));
    expect(s2.rawFetches).toBe(1);
  });

  it('coins are still verified against their previous transaction (a lying UTXO value is excluded)', async () => {
    const { wallet, chain } = await setupWallet();
    const id = chain.fund(wallet.account.derive(0, 0).address, D('10'));
    chain.utxoLies.set(`${id}:0`, D('1000'));
    const s = await wallet.refresh();
    expect(s.balance.total).toBe(0n);
    expect(s.rejectedUtxos).toBe(1);
  });
});

describe('per-server health from the watchers\' poll event', () => {
  it('records the last successful check per server and marks a failing one', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b', a);
    const wallet = await multi([a, b], { quorum: 1, healthPollSeconds: 0.02 });
    await wallet.refresh();
    await vi.waitFor(() => {
      const e = wallet.snapshot.endpoints;
      if (!(e[0]?.lastOk && e[1]?.lastOk)) throw new Error('waiting for polls');
    }, { timeout: 5000, interval: 10 });
    const t0 = wallet.snapshot.endpoints[1]!.lastOk!;
    const { BackendError } = await import('@dogejs/backends');
    b.failures.getAddressTransactions = Array.from({ length: 50 }, () => new BackendError('NETWORK', 'down'));
    await vi.waitFor(() => {
      if (wallet.snapshot.endpoints[1]?.state !== 'error') throw new Error('waiting for error');
    }, { timeout: 5000, interval: 10 });
    expect(wallet.snapshot.endpoints[0]!.state).toBe('ok');
    expect(wallet.snapshot.endpoints[1]!.lastOk).toBeGreaterThanOrEqual(t0);
    expect(wallet.snapshot.endpoints[1]!.lastError).toMatch(/Could not reach/);
    wallet.lock(); // stops the watchers
    const calls = a.calls.getAddressTransactions;
    await new Promise((r) => setTimeout(r, 80));
    expect(a.calls.getAddressTransactions).toBe(calls);
  });
});
