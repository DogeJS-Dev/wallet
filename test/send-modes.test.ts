/** 0.2.0 send modes: Send max (core's sweep), "take the fee from the amount", the independent fee check. */
import { addressToScript, decodeTransaction, estimateSize, feeForSize, parseDoge, testnet, verifyTransaction } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { WalletError } from '../src/lib/errors.js';
import { feeHint } from '../src/lib/fees.js';
import { maxSendable, signReview, sweepFee, type Review } from '../src/lib/send.js';
import { parsePaymentText } from '../src/lib/uri.js';
import { FakeChain } from './fake-chain.js';
import { externalAddress, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);

async function funded(amounts: string[]) {
  const ctx = await setupWallet();
  amounts.forEach((a, i) => ctx.chain.fund(ctx.wallet.account.derive(0, i).address, D(a)));
  await ctx.wallet.refresh();
  return ctx;
}

async function review(wallet: Awaited<ReturnType<typeof setupWallet>>['wallet'], req: Parameters<ReturnType<typeof wallet.newSendFlow>['prepare']>[0]) {
  const flow = wallet.newSendFlow();
  await flow.prepare(req);
  const st = flow.state;
  if (st.step !== 'review') throw new Error(`expected review, got ${JSON.stringify(st, (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`);
  return { flow, r: st.review };
}

function decodedOutputs(hex: string, chain: FakeChain) {
  const tx = decodeTransaction(hex);
  const prevouts = tx.inputs.map((i) => chain.txs.get(i.txid)!.tx.outputs[i.vout]!);
  expect(verifyTransaction(tx, prevouts).valid).toBe(true);
  const inSum = prevouts.reduce((s, p) => s + p.value, 0n);
  const outSum = tx.outputs.reduce((s, o) => s + o.value, 0n);
  return { tx, fee: inSum - outSum };
}

describe('Send max (sweep)', () => {
  it('spends every spendable coin to one output; recipient gets total minus the exact fee', async () => {
    const { wallet, chain } = await funded(['10', '2.5', '0.75']);
    const to = externalAddress();
    const max = maxSendable(testnet, wallet.spendable(), to)!;
    const fee = feeForSize(estimateSize({ inputs: [0, 1, 2].map(() => ({ type: 'p2pkh' as const, compressed: true })), outputs: [{ script: addressToScript(to, testnet) }] }), D('0.01'));
    expect(max.fee).toBe(fee);
    expect(max.amount).toBe(D('13.25') - fee);
    const { flow, r } = await review(wallet, { recipient: to, sweep: true });
    expect(r.mode).toBe('sweep');
    expect(r.built.mode).toBe('sweep');
    expect(r.inputCount).toBe(3);
    expect(r.changeAddress).toBeUndefined();
    expect(r.fee).toBe(fee);
    expect(r.recipientGets).toBe(max.amount);
    expect(r.total).toBe(D('13.25')); // everything leaves the wallet
    expect(r.recipientGets + r.fee).toBe(r.total);
    expect(r.feeCheck.ok).toBe(true);
    expect(r.feeCheck.fee).toBe(fee);
    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    const { tx, fee: paid } = decodedOutputs(chain.broadcasts[0]!, chain);
    expect(tx.outputs).toHaveLength(1);
    expect(tx.outputs[0]!.value).toBe(max.amount);
    expect(paid).toBe(fee);
  });

  it('refuses when the fee would leave less than 0.01 DOGE', async () => {
    const { wallet } = await funded(['0.0115']);
    expect(maxSendable(testnet, wallet.spendable(), externalAddress())).toBeUndefined();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), sweep: true });
    expect(flow.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
  });

  it('maxSendable without a recipient assumes a P2PKH output (never under-estimates the fee)', async () => {
    const { wallet } = await funded(['5']);
    const a = maxSendable(testnet, wallet.spendable())!;
    const b = maxSendable(testnet, wallet.spendable(), externalAddress())!;
    expect(a).toEqual(b);
    expect(sweepFee(testnet, externalAddress(), 1)).toBe(D('0.00192'));
  });
});

describe('take the fee from the amount', () => {
  it('recipient receives amount minus fee; the wallet loses exactly the amount', async () => {
    const { wallet, chain } = await funded(['100']);
    const to = externalAddress();
    const { flow, r } = await review(wallet, { recipient: to, amount: '25', subtractFee: true });
    expect(r.mode).toBe('subtract-fee');
    expect(r.requested).toBe(D('25'));
    expect(r.fee).toBe(D('0.00226'));
    expect(r.recipientGets).toBe(D('25') - D('0.00226'));
    expect(r.total).toBe(D('25'));
    expect(r.change).toBe(D('75'));
    expect(r.changeTopUp).toBe(0n);
    expect(r.feeCheck.ok).toBe(true);
    await flow.confirm();
    const { tx, fee } = decodedOutputs(chain.broadcasts[0]!, chain);
    expect(tx.outputs[0]!.value).toBe(D('25') - D('0.00226'));
    expect(tx.outputs[1]!.value).toBe(D('75'));
    expect(fee).toBe(D('0.00226'));
  });

  it('change that would be dust is lifted to 0.01 DOGE from the payment (core top-up), shown in the review', async () => {
    const { wallet } = await funded(['10']);
    const { r } = await review(wallet, { recipient: externalAddress(), amount: '9.995', subtractFee: true });
    expect(r.changeTopUp).toBe(D('0.005'));
    expect(r.change).toBe(D('0.01'));
    expect(r.recipientGets).toBe(D('9.995') - r.fee - D('0.005'));
    expect(r.total).toBe(r.recipientGets + r.fee);
  });

  it('can spend the whole balance as the amount (fee comes out of it)', async () => {
    const { wallet } = await funded(['10']);
    const { r } = await review(wallet, { recipient: externalAddress(), amount: '10', subtractFee: true });
    expect(r.change).toBe(0n);
    expect(r.recipientGets).toBe(D('10') - r.fee);
    // without the toggle the same amount is not affordable
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '10' });
    expect(flow.state).toMatchObject({ step: 'error', code: 'INSUFFICIENT_FUNDS' });
  });

  it('refuses when the fee leaves the recipient under the minimum', async () => {
    const { wallet } = await funded(['10']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '0.011', subtractFee: true });
    expect(flow.state.step).toBe('error');
    expect(['DUST', 'INSUFFICIENT_FUNDS']).toContain((flow.state as { code: string }).code);
  });

  it('standard mode is unchanged: amount on top of the fee', async () => {
    const { wallet } = await funded(['100']);
    const { r } = await review(wallet, { recipient: externalAddress(), amount: '25' });
    expect(r.mode).toBe('standard');
    expect(r.recipientGets).toBe(D('25'));
    expect(r.total).toBe(D('25.00226'));
  });
});

describe('the independent fee check (core checkTransactionFee) refuses a tampered transaction', () => {
  // Core returns frozen objects, so a tampering replaces them (as a bug or an attacker with access to
  // the review object would): r.built is swapped for a modified copy.
  const withOutputs = (r: Review, f: (o: { value: bigint; script: Uint8Array }[]) => void) => {
    const outputs = r.built.tx.outputs.map((o) => ({ ...o }));
    f(outputs);
    (r as { built: Review['built'] }).built = { ...r.built, tx: { ...r.built.tx, outputs } };
  };
  const withPrevout0 = (r: Review, patch: Record<string, unknown>) => {
    const prevouts = r.built.prevouts.map((p, i) => (i === 0 ? { ...p, ...patch } : p));
    (r as { built: Review['built'] }).built = { ...r.built, prevouts } as Review['built'];
  };
  const tamperings: [string, (r: Review) => void][] = [
    ['change lowered after review (fee burned)', (r) => withOutputs(r, (o) => (o[1]!.value -= D('50')))],
    ['previous output value understated', (r) => withPrevout0(r, { value: r.built.prevouts[0]!.value - D('1') })],
    ['previous transaction removed', (r) => withPrevout0(r, { prevTxHex: undefined })],
    ['recipient output raised so outputs exceed inputs', (r) => withOutputs(r, (o) => (o[0]!.value += D('80')))],
  ];
  for (const [what, mutate] of tamperings) {
    it(`${what}: refused before any key is touched, nothing sent`, async () => {
      const { wallet, chain } = await funded(['100']);
      const { r } = await review(wallet, { recipient: externalAddress(), amount: '10' });
      mutate(r);
      let keyCalls = 0;
      let err: unknown;
      try {
        signReview(r, () => {
          keyCalls++;
          return new Uint8Array(32).fill(1);
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(WalletError);
      expect(['FEE_GUARD', 'UTXO_MISMATCH', 'INTERNAL']).toContain((err as WalletError).code);
      expect(keyCalls).toBe(0);
      expect(chain.broadcasts).toHaveLength(0);
    });
  }

  it('the first tampering is caught by the fee check itself (code FEE_GUARD)', async () => {
    const { wallet } = await funded(['100']);
    const { r } = await review(wallet, { recipient: externalAddress(), amount: '10' });
    withOutputs(r, (o) => (o[1]!.value -= D('50')));
    expect(() => signReview(r, () => new Uint8Array(32))).toThrow(/second fee check/);
  });

  it('a SendFlow whose review was tampered ends in error and broadcasts nothing', async () => {
    const { wallet, chain } = await funded(['100']);
    const { flow, r } = await review(wallet, { recipient: externalAddress(), amount: '10' });
    withOutputs(r, (o) => (o[1]!.value -= D('30')));
    const s = await flow.confirm();
    expect(s).toMatchObject({ step: 'error', code: 'FEE_GUARD' });
    expect(chain.broadcasts).toHaveLength(0);
  });
});

describe('payment links and fee hints', () => {
  it('reads bare addresses and dogecoin: links', () => {
    const a = externalAddress();
    expect(parsePaymentText(`  ${a} `)).toEqual({ ok: true, value: { address: a } });
    expect(parsePaymentText(`dogecoin:${a}?amount=12.5&label=Shop%20Doge&message=Order+42`)).toEqual({ ok: true, value: { address: a, amount: D('12.5'), label: 'Shop Doge', message: 'Order 42' } });
    expect(parsePaymentText(`DOGECOIN:${a}`)).toEqual({ ok: true, value: { address: a } });
    expect(parsePaymentText(`dogecoin:${a}?amount=1e3`).ok).toBe(false);
    expect(parsePaymentText(`dogecoin:${a}?amount=1&amount=2`).ok).toBe(false);
    expect(parsePaymentText(`dogecoin:${a}?req-somethingnew=1`)).toMatchObject({ ok: false });
    expect(parsePaymentText(`dogecoin:${a}?label=%E2%80%AEevil`)).toMatchObject({ ok: true, value: { label: 'evil' } });
    expect(parsePaymentText('two words').ok).toBe(false);
    expect(parsePaymentText('').ok).toBe(false);
  });

  it('gives a speed hint only when the server reported estimates', () => {
    expect(feeHint(undefined, D('0.01'))).toBeUndefined();
    expect(feeHint({ koinuPerKb: {} }, D('0.01'))).toBeUndefined();
    expect(feeHint({ koinuPerKb: { 1: 1000n, 6: 1000n } }, D('0.01'))?.text).toMatch(/next block/);
    expect(feeHint({ koinuPerKb: { 1: D('0.05'), 6: D('0.005') } }, D('0.01'))).toMatchObject({ target: 6 });
    expect(feeHint({ koinuPerKb: { 1: D('0.05'), 25: D('0.02') } }, D('0.01'))?.text).toMatch(/may take longer/);
  });

  it('wallet.feeEstimates is undefined when the server fails', async () => {
    const { wallet, chain } = await funded(['1']);
    chain.getFeeEstimates = async () => {
      throw new Error('no');
    };
    expect(await wallet.feeEstimates()).toBeUndefined();
  });
});
