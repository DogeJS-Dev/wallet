import { BackendError, FallbackBackend } from '@dogejs/backends';
import {
  addressToScript,
  decodeTransaction,
  encodeTransactionHex,
  estimateSize,
  feeForSize,
  getTxid,
  parseDoge,
  testnet,
  verifyTransaction,
  type Transaction,
} from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { WalletError } from '../src/lib/errors.js';
import { checkRecipient, parseAmountInput, prepareSend, type PrepareContext } from '../src/lib/send.js';
import { FakeChain } from './fake-chain.js';
import { externalAddress, mainnetAddress, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);

function verifyAgainstChain(hex: string, chain: FakeChain): Transaction {
  const tx = decodeTransaction(hex);
  const prevouts = tx.inputs.map((i) => chain.txs.get(i.txid)!.tx.outputs[i.vout]!);
  expect(verifyTransaction(tx, prevouts).valid).toBe(true);
  return tx;
}

async function funded(amounts: string[] = ['100']) {
  const ctx = await setupWallet();
  amounts.forEach((a, i) => ctx.chain.fund(ctx.wallet.account.derive(0, i).address, D(a)));
  await ctx.wallet.refresh();
  return ctx;
}

describe('send: happy path', () => {
  it('builds with authenticated previous transactions, signs, verifies, broadcasts exactly once', async () => {
    const { wallet, chain } = await funded(['100']);
    const rawCallsBefore = chain.calls.getRawTransaction ?? 0;
    const states: string[] = [];
    const flow = wallet.newSendFlow((s) => states.push(s.step));
    const to = externalAddress();
    await flow.prepare({ recipient: to, amount: '25.5' });
    const st = flow.state;
    if (st.step !== 'review') throw new Error(`expected review, got ${JSON.stringify(st)}`);
    const r = st.review;
    expect(r.recipient).toBe(to);
    expect(r.amount).toBe(D('25.5'));
    expect(r.feeRate).toBe(D('0.01'));
    expect(r.fee).toBe(D('0.00226')); // 226 bytes at 0.01 DOGE/kB
    expect(r.total).toBe(D('25.50226'));
    expect(r.change).toBe(D('100') - D('25.50226'));
    expect(r.changeAddress).toBe(wallet.account.derive(1, 0).address);
    expect(r.built.prevouts.every((p) => typeof p.prevTxHex === 'string' && p.prevTxHex.length > 0)).toBe(true);
    expect(r.toSelf).toBe(false);
    // previous transactions came from the refresh cache (fetched and verified once)
    expect(chain.calls.getRawTransaction ?? 0).toBe(rawCallsBefore);
    expect(chain.broadcasts).toHaveLength(0); // nothing leaves before confirm

    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
    const tx = verifyAgainstChain(chain.broadcasts[0]!, chain);
    expect(done.step === 'sent' && done.txid).toBe(getTxid(tx));
    expect(tx.outputs[0]!.value).toBe(D('25.5'));
    expect(tx.outputs[0]!.script).toEqual(addressToScript(to, testnet));
    expect(states).toEqual(['preparing', 'review', 'broadcasting', 'sent']);
    // retry after success is a no-op
    await flow.retry();
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('a double click on confirm sends one transaction', async () => {
    const { wallet, chain } = await funded(['10']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    const [a, b] = await Promise.all([flow.confirm(), flow.confirm()]);
    expect(a).toBe(b);
    expect(chain.broadcasts).toHaveLength(1);
    await expect(flow.confirm()).rejects.toBeInstanceOf(WalletError);
    expect(chain.broadcasts).toHaveLength(1);
  });

  it('sweep sends everything spendable, no change, exact fee, no rounding', async () => {
    const { wallet, chain } = await funded(['10', '3.33333333']);
    chain.fund(wallet.account.derive(0, 2).address, D('1'), { confirmed: false }); // not spendable yet
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), sweep: true });
    const st = flow.state;
    if (st.step !== 'review') throw new Error(JSON.stringify(st));
    const size = estimateSize({ inputs: [{ type: 'p2pkh' }, { type: 'p2pkh' }], outputs: [{ type: 'p2pkh' }] });
    expect(size).toBe(340);
    const fee = feeForSize(size, D('0.01'));
    expect(st.review.fee).toBe(fee);
    expect(st.review.amount).toBe(D('13.33333333') - fee);
    expect(st.review.total).toBe(D('13.33333333'));
    expect(st.review.change).toBe(0n);
    expect(st.review.changeAddress).toBeUndefined();
    expect(st.review.sweep).toBe(true);
    await flow.confirm();
    const tx = verifyAgainstChain(chain.broadcasts[0]!, chain);
    expect(tx.outputs).toHaveLength(1);
    expect(tx.inputs).toHaveLength(2);
    expect(tx.outputs[0]!.value).toBe(D('13.33333333') - fee);
  });

  it('refuses a sweep that would leave less than 0.01 DOGE after the fee', async () => {
    const { wallet } = await funded(['0.011']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), sweep: true });
    expect(flow.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
  });
});

describe('send: broadcast failures and retry', () => {
  it('a lost response becomes "unknown"; retry re-sends the same bytes; never two different transactions', async () => {
    const { wallet, chain } = await funded(['50']);
    chain.loseNextBroadcastResponse = true;
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const s1 = await flow.confirm();
    expect(s1.step).toBe('unknown');
    expect(s1.step === 'unknown' && s1.message).toMatch(/cannot pay twice/);
    // coins stay reserved: a new payment cannot reuse them
    const flow2 = wallet.newSendFlow();
    await flow2.prepare({ recipient: externalAddress(1), amount: '5' });
    expect(flow2.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
    const s2 = await flow.retry();
    expect(s2).toMatchObject({ step: 'sent', alreadyKnown: true });
    expect(chain.broadcasts).toHaveLength(2);
    expect(chain.broadcasts[0]).toBe(chain.broadcasts[1]); // byte-identical
    const ids = new Set([...chain.txs.keys()].filter((id) => !chain.txs.get(id)!.status.confirmed));
    expect(ids.size).toBe(1);
  });

  it('a timeout before reaching the server: retry sends it once', async () => {
    const { wallet, chain } = await funded(['50']);
    chain.failures.broadcastTransaction = [new BackendError('TIMEOUT', 'slow')];
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    expect((await flow.confirm()).step).toBe('unknown');
    expect(chain.calls.broadcastTransaction).toBe(1);
    expect((await flow.retry()).step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
    const snap = await wallet.refresh();
    expect(snap.outbox.map((e) => [e.state, e.attempts])).toEqual([['sent', 2]]);
  });

  it('the outbox survives a reload: the pending transaction can be resumed and re-sent, not rebuilt', async () => {
    const { wallet, chain, store } = await funded(['50']);
    chain.failures.broadcastTransaction = [new BackendError('NETWORK', 'offline')];
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const s = await flow.confirm();
    const txid = s.step === 'unknown' ? s.txid : '';
    // "reload": a new controller on the same storage
    const again = await setupWallet({ chain, store });
    await again.wallet.unlock('violet tractor puzzle ember lagoon');
    const snap = await again.wallet.refresh();
    expect(snap.outbox.map((e) => [e.txid, e.state])).toEqual([[txid, 'unknown']]);
    expect(snap.balance.reserved).toBe(D('50'));
    const resumed = again.wallet.newSendFlow();
    expect(resumed.resume(txid).step).toBe('unknown');
    expect((await resumed.retry()).step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
    expect(getTxid(decodeTransaction(chain.broadcasts[0]!))).toBe(txid);
  });

  it('a rejection shows the node reason (cleaned) and releases the coins', async () => {
    const { wallet, chain } = await funded(['50']);
    chain.rejectReason = 'min relay fee not met\u0007<script>';
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const s = await flow.confirm();
    expect(s.step).toBe('rejected');
    const msg = s.step === 'rejected' ? s.message : '';
    expect(msg).toContain('min relay fee not met');
    expect(msg).not.toContain('\u0007');
    await expect(flow.retry()).rejects.toBeInstanceOf(WalletError); // rejected is final
    chain.rejectReason = undefined;
    const s2 = await wallet.refresh();
    expect(s2.balance.reserved).toBe(0n);
    expect(s2.balance.spendable).toBe(D('50'));
    await wallet.forgetOutbox(s.step === 'rejected' ? s.txid : '');
    expect(wallet.snapshot.outbox).toHaveLength(0);
  });

  it('cannot sign after the wallet is locked', async () => {
    const { wallet, chain } = await funded(['50']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    wallet.lock();
    const s = await flow.confirm();
    expect(s).toMatchObject({ step: 'error', code: 'LOCKED' });
    expect(chain.broadcasts).toHaveLength(0);
  });
});

describe('send: refusals', () => {
  it('wrong network address', async () => {
    const { wallet, chain } = await funded(['50']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: mainnetAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'WRONG_NETWORK_ADDRESS' });
    expect(flow.state.step === 'error' && flow.state.message).toMatch(/mainnet address, but this wallet is on testnet/);
    expect(() => checkRecipient(externalAddress(), testnet)).not.toThrow();
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('bad checksum and empty address', () => {
    const a = externalAddress();
    const typo = a.slice(0, -1) + (a.endsWith('a') ? 'b' : 'a');
    expect(() => checkRecipient(typo, testnet)).toThrow(/not a valid Dogecoin address/);
    expect(() => checkRecipient('  ', testnet)).toThrow(/Enter the recipient/);
  });

  it('dust and malformed amounts', () => {
    expect(() => parseAmountInput('0.001')).toThrow(/smallest payment is 0.01 DOGE/);
    expect(() => parseAmountInput('0.00999999')).toThrow(WalletError);
    expect(parseAmountInput('0.01')).toBe(D('0.01'));
    expect(parseAmountInput('.5')).toBe(D('0.5'));
    for (const bad of ['', '0', '-1', '1e3', '1,5', '1.123456789', 'abc', 'NaN']) expect(() => parseAmountInput(bad), bad).toThrow(WalletError);
  });

  it('insufficient funds (amount, and amount plus fee)', async () => {
    const { wallet } = await funded(['10']);
    const f1 = wallet.newSendFlow();
    await f1.prepare({ recipient: externalAddress(), amount: '10.00000001' });
    expect(f1.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
    const f2 = wallet.newSendFlow();
    await f2.prepare({ recipient: externalAddress(), amount: '10' }); // fee does not fit
    expect(f2.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
  });

  it('fee guard: core default ceilings are enforced (a fee rate above 10 DOGE/kB is refused)', async () => {
    const { wallet } = await funded(['10']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    const st = flow.state;
    if (st.step !== 'review') throw new Error('expected review');
    const ctx: PrepareContext = {
      network: testnet,
      utxos: [],
      getRawTx: async () => '',
      changeAddress: { address: wallet.account.derive(1, 0).address, chain: 1, index: 0 },
    };
    const utxo = { txid: st.review.built.prevouts[0]!.txid, vout: 0, value: D('10'), address: '', chain: 0 as const, index: 0, script: st.review.built.prevouts[0]!.script, confirmed: true };
    const raw = st.review.built.prevouts[0]!.prevTxHex!;
    const e = await prepareSend({ ...ctx, utxos: [utxo], getRawTx: async () => raw, feeRate: D('11') }, { recipient: externalAddress(), amount: '1' }).catch((x) => x);
    expect(e).toBeInstanceOf(WalletError);
    expect((e as WalletError).code).toBe('FEE_GUARD');
  });

  it('a lying backend that understates a coin value is caught by the previous-transaction check', async () => {
    const { wallet } = await funded(['10']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    const st = flow.state;
    if (st.step !== 'review') throw new Error('expected review');
    const p = st.review.built.prevouts[0]!;
    // The server claims the coin is 1 DOGE (it is 10): the difference would have become fee.
    const lie = { txid: p.txid, vout: p.vout, value: D('1.5'), address: '', chain: 0 as const, index: 0, script: p.script, confirmed: true };
    const e = await prepareSend(
      { network: testnet, utxos: [lie], getRawTx: async () => p.prevTxHex!, changeAddress: { address: wallet.account.derive(1, 0).address, chain: 1, index: 0 } },
      { recipient: externalAddress(), amount: '1' },
    ).catch((x) => x);
    expect((e as WalletError).code).toBe('UTXO_MISMATCH');
  });

  it('a backend serving a different transaction for a txid is refused', async () => {
    // 0.2.0: history no longer needs raw transactions, but every coin held still does. A server that
    // answers with another transaction makes that coin fail verification: it is not counted.
    const { wallet, chain } = await setupWallet();
    const real = chain.fund(wallet.account.derive(0, 0).address, D('10'));
    const other = chain.fund(externalAddress(), D('10'));
    const orig = chain.getRawTransaction.bind(chain);
    chain.getRawTransaction = async (id: string) => (id === real ? orig(other) : orig(id));
    const s = await wallet.refresh();
    expect(s.balance.total).toBe(0n);
    expect(s.rejectedUtxos).toBe(1);
    expect(s.error).toMatch(/do not match their transactions/);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('two endpoints that disagree on UTXOs stop the refresh (and so any send)', async () => {
    const a = new FakeChain(testnet, 'a');
    const b = new FakeChain(testnet, 'b');
    const fb = new FallbackBackend([a, b], { agreement: { quorum: 2, critical: ['getAddressUtxos', 'getTransaction', 'getTipHeight'] } });
    const { wallet } = await setupWallet({ backend: fb });
    const addr = wallet.account.derive(0, 0).address;
    const fund: Transaction = {
      version: 1,
      inputs: [{ txid: '33'.repeat(32), vout: 0, scriptSig: Uint8Array.of(0x51), sequence: 0xffffffff }],
      outputs: [{ value: D('10'), script: addressToScript(addr, testnet) }],
      locktime: 0,
    };
    const hex = encodeTransactionHex(fund);
    for (const c of [a, b]) c.addTx(hex, { confirmed: true, blockHeight: 999, blockHash: 'cd'.repeat(32) });
    expect((await wallet.refresh()).balance.confirmed).toBe(D('10'));
    b.utxoLies.set(`${getTxid(fund)}:0`, D('20'));
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.error).toMatch(/different answers/);
    expect(s.problem?.kind).toBe('disagree');
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'DISAGREEMENT' });
    expect(a.broadcasts.length + b.broadcasts.length).toBe(0);
  });
});
