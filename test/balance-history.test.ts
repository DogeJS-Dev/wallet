import { addressToScript, encodeTransactionHex, parseDoge, testnet, type Transaction } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { toHex } from '../src/lib/bytes.js';
import { reduceHistory, type TxRecord } from '../src/lib/history.js';
import { computeBalance, outpointKey, spendableUtxos, verifyUtxos, type WalletUtxo } from '../src/lib/utxos.js';
import { externalAddress, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);

describe('balance from verified UTXOs', () => {
  it('splits confirmed and unconfirmed, and spendable excludes unconfirmed and reserved coins', async () => {
    const { wallet, chain } = await setupWallet();
    const a0 = wallet.account.derive(0, 0).address;
    const a1 = wallet.account.derive(0, 1).address;
    chain.fund(a0, D('100'));
    chain.fund(a1, D('7.5'), { confirmed: false });
    const s = await wallet.refresh();
    expect(s.status).toBe('ready');
    expect(s.balance).toEqual({ confirmed: D('100'), unconfirmed: D('7.5'), spendable: D('100'), reserved: 0n, total: D('107.5') });
    expect(s.nextReceiveIndex).toBe(2);
    expect(s.history).toHaveLength(2);
    expect(s.history[0]!.confirmed).toBe(false); // unconfirmed first
    expect(s.history.every((h) => h.kind === 'receive')).toBe(true);
  });

  it('computeBalance / spendableUtxos honour reservations', () => {
    const u = (txid: string, value: bigint, confirmed: boolean): WalletUtxo => ({ txid, vout: 0, value, address: 'x', chain: 0, index: 0, script: new Uint8Array(), confirmed });
    const list = [u('aa'.repeat(32), 5n, true), u('bb'.repeat(32), 7n, true), u('cc'.repeat(32), 11n, false)];
    const reserved = new Set([outpointKey('bb'.repeat(32), 0)]);
    expect(computeBalance(list, reserved)).toEqual({ confirmed: 12n, unconfirmed: 11n, spendable: 5n, reserved: 7n, total: 23n });
    expect(spendableUtxos(list, reserved).map((x) => x.value)).toEqual([5n]);
  });

  it('excludes (and reports) a UTXO whose value does not match its transaction', async () => {
    const { wallet, chain } = await setupWallet();
    const txid = chain.fund(wallet.account.derive(0, 0).address, D('10'));
    chain.fund(wallet.account.derive(0, 0).address, D('3'));
    chain.utxoLies.set(`${txid}:0`, D('10000'));
    const s = await wallet.refresh();
    expect(s.rejectedUtxos).toBe(1);
    expect(s.balance.confirmed).toBe(D('3'));
    expect(s.error).toMatch(/do not match their transactions/);
  });

  it('verifyUtxos rejects a missing previous transaction and de-duplicates', () => {
    const address = { chain: 0 as const, index: 0, address: 'n', script: new Uint8Array([1]), scriptHex: '01', path: 'm' };
    const utxo = { txid: 'aa'.repeat(32), vout: 0, valueKoinu: 1n, status: { confirmed: true } };
    const r = verifyUtxos([{ address, utxos: [utxo, utxo] }], () => undefined);
    expect(r.good).toHaveLength(0);
    expect(r.bad).toHaveLength(1);
  });
});

describe('history reduction', () => {
  it('shows a send with fee and counterparty, and the change coming back', async () => {
    const { wallet, chain } = await setupWallet();
    chain.fund(wallet.account.derive(0, 0).address, D('50'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    const ext = externalAddress();
    await flow.prepare({ recipient: ext, amount: '12' });
    expect(flow.state.step).toBe('review');
    const st = await flow.confirm();
    expect(st.step).toBe('sent');
    const s = await wallet.refresh();
    const send = s.history.find((h) => h.kind === 'send')!;
    expect(send.confirmed).toBe(false);
    expect(send.toOthers).toBe(D('12'));
    expect(send.counterparties).toEqual([ext]);
    expect(send.fee).toBe(D('0.00226'));
    expect(send.net).toBe(-(D('12') + D('0.00226')));
    expect(s.balance.unconfirmed).toBe(D('50') - D('12') - D('0.00226')); // change
    expect(s.balance.confirmed).toBe(0n);
    chain.mine();
    const s2 = await wallet.refresh();
    expect(s2.balance.confirmed).toBe(D('37.99774'));
    expect(s2.history.find((h) => h.kind === 'send')!.confirmations).toBe(1);
    expect(s2.outbox).toHaveLength(0); // settled once confirmed
  });

  it('classifies a payment to our own address as a self-transfer costing only the fee', async () => {
    const { wallet, chain } = await setupWallet();
    chain.fund(wallet.account.derive(0, 0).address, D('20'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    const own = wallet.receiveAddress().address;
    await flow.prepare({ recipient: own, amount: '5' });
    expect(flow.state.step === 'review' && flow.state.review.toSelf).toBe(true);
    await flow.confirm();
    const s = await wallet.refresh();
    const self = s.history.find((h) => h.kind === 'self')!;
    expect(self).toBeDefined();
    expect(self.net).toBe(-D('0.00226'));
    expect(self.fee).toBe(D('0.00226'));
    expect(self.counterparties).toEqual([]);
    expect(s.balance.total).toBe(D('20') - D('0.00226'));
  });

  it('flags a reorged transaction (confirmed, then back in the mempool) and a dropped one', async () => {
    const { wallet, chain } = await setupWallet();
    const a = wallet.account.derive(0, 0).address;
    const t1 = chain.fund(a, D('1'), { height: 990 });
    const t2 = chain.fund(a, D('2'), { height: 995 });
    let s = await wallet.refresh();
    expect(s.history.map((h) => h.flag)).toEqual([undefined, undefined]);
    chain.txs.get(t1)!.status = { confirmed: false };
    chain.hidden.add(t2);
    s = await wallet.refresh();
    const e1 = s.history.find((h) => h.txid === t1)!;
    const e2 = s.history.find((h) => h.txid === t2)!;
    expect(e1.flag).toBe('reorged');
    expect(e1.confirmations).toBe(0);
    expect(e2.flag).toBe('dropped');
    expect(s.balance.confirmed).toBe(0n);
    expect(s.balance.unconfirmed).toBe(D('1'));
    // Re-mined in a new block: still marked as moved once, then normal.
    chain.mine();
    chain.hidden.delete(t2);
    s = await wallet.refresh();
    expect(s.history.find((h) => h.txid === t2)!.flag).toBeUndefined();
    expect(s.history.find((h) => h.txid === t1)!.confirmed).toBe(true);
  });

  it('reduceHistory: block change is a reorg; unknown inputs make the fee unknown', () => {
    const ours = addressToScript(externalAddress(5), testnet);
    const other = addressToScript(externalAddress(6), testnet);
    const fund: Transaction = { version: 1, inputs: [{ txid: '11'.repeat(32), vout: 0, scriptSig: Uint8Array.of(0x51), sequence: 0xffffffff }], outputs: [{ value: 1000n, script: ours }], locktime: 0 };
    const fundId = 'f'.repeat(64);
    // A spend mixing our input with a foreign one.
    const mixed: Transaction = {
      version: 1,
      inputs: [
        { txid: fundId, vout: 0, scriptSig: new Uint8Array(), sequence: 0xffffffff },
        { txid: '22'.repeat(32), vout: 1, scriptSig: new Uint8Array(), sequence: 0xffffffff },
      ],
      outputs: [{ value: 1500n, script: other }],
      locktime: 0,
    };
    void encodeTransactionHex;
    const records: TxRecord[] = [
      { txid: fundId, status: { confirmed: true, blockHeight: 10, blockHash: 'a'.repeat(64) }, tx: fund },
      { txid: 'e'.repeat(64), status: { confirmed: false }, tx: mixed },
    ];
    const scripts = new Set([toHex(ours)]);
    const h1 = reduceHistory({ records, ourScripts: scripts, tip: 12, network: testnet });
    const send = h1.find((h) => h.txid === 'e'.repeat(64))!;
    expect(send.kind).toBe('send');
    expect(send.spent).toBe(1000n);
    expect(send.fee).toBeUndefined();
    expect(h1.find((h) => h.txid === fundId)!.confirmations).toBe(3);
    const moved: TxRecord[] = [{ ...records[0]!, status: { confirmed: true, blockHeight: 11, blockHash: 'b'.repeat(64) } }, records[1]!];
    const h2 = reduceHistory({ records: moved, ourScripts: scripts, tip: 12, network: testnet, previous: h1 });
    expect(h2.find((h) => h.txid === fundId)!.flag).toBe('reorged');
  });
});
