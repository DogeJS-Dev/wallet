/**
 * 0.9.0 "Pay many": the CSV/paste parser (parity with the CLI's parser and fixtures), the row and
 * list checks, totals in integer koinu, the limits, and the batch through the real send flow with
 * the pre-broadcast verification (including tampered outputs and fee).
 */
import { randomBytes } from 'node:crypto';
import {
  MAX_MONEY, addressToScript, decodeTransaction, encodeAddress, encodeTransactionHex, mainnet, mnemonicToSeedSync, parseDoge, signInputs, testnet, verifyTransaction,
  type Transaction,
} from '@dogejs/core';
import { describe, expect, it } from 'vitest';
// The CLI's own parser, read straight from its source, so the two cannot drift apart unnoticed.
import { parsePayoutCsv } from './vendor/cli-csv.js';
import { accountFromSeed, privateKeyFor } from '../src/lib/account.js';
import { WalletError } from '../src/lib/errors.js';
import {
  PAYOUT_MAX_ROWS, RECEIPT_HEADER, TEMPLATE_HEADER, checkPayout, csvEscape, estimatePayoutFee, listTemplateCsv, parsePayoutFile, parsePayoutPaste, receiptCsv, templateCsv, type PayoutRow,
} from '../src/lib/payout.js';
import { MAX_PAYMENTS, SendFlow, postSignCheck, preSignCheck, type Review } from '../src/lib/send.js';
import { FakeChain } from './fake-chain.js';
import { PHRASE, externalAddress, mainnetAddress, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);
const randomAddress = (): string => encodeAddress('p2pkh', randomBytes(20), testnet);
const randomMain = (): string => encodeAddress('p2pkh', randomBytes(20), mainnet);
const BIG = 10n ** 18n;

/** Every line the wallet would refuse for this file (shape problems, invalid rows, unconfirmed duplicates). */
function walletIssueLines(text: string, allowDuplicates = false): number[] {
  const p = parsePayoutFile(text);
  const c = checkPayout(p.rows, { network: testnet, spendable: BIG, duplicatesConfirmed: allowDuplicates });
  const lines = [...p.problems.map((x) => x.line), ...c.rows.filter((r) => r.errors.length).map((r) => r.row.line!)];
  if (!allowDuplicates) {
    const seen = new Set<string>();
    for (const r of c.rows) {
      if (seen.has(r.row.address)) lines.push(r.row.line!);
      seen.add(r.row.address);
    }
  }
  return [...new Set(lines)].sort((a, b) => a - b);
}
function cliIssueLines(text: string, allowDuplicates = false): number[] {
  return [...new Set(parsePayoutCsv(text, testnet, { allowDuplicates }).issues.map((i) => i.line))].sort((a, b) => a - b);
}
const fill = (csv: string) => csv.replace(/ADDR/g, () => randomAddress()).replace(/MAIN/g, () => randomMain());

describe('CSV parity with the CLI (dogejs payout --csv)', () => {
  // The CLI's own fixtures (cli/test/payout.test.ts, "rejects: ...").
  const cliCases: [string, string][] = [
    ['float with exponent', 'address,amount\nADDR,1e3\n'],
    ['too many decimals', 'address,amount\nADDR,1.123456789\n'],
    ['negative', 'address,amount\nADDR,-5\n'],
    ['no leading digit', 'address,amount\nADDR,.5\n'],
    ['thousands separator', 'address,amount\nADDR,"1,000"\n'],
    ['dust', 'address,amount\nADDR,0.001\n'],
    ['zero', 'address,amount\nADDR,0\n'],
    ['wrong network', 'address,amount\nADDR,5\nMAIN,5\n'],
    ['invalid address', 'address,amount\nnotanaddress,5\n'],
    ['missing column', 'address,amount\nADDR\n'],
    ['extra column', 'address,amount\nADDR,5,x\n'],
    ['bad header', 'addr,amt\nADDR,5\n'],
    ['empty line', 'address,amount\nADDR,5\n\nADDR,5\n'],
    ['unterminated quote', 'address,amount,label\nADDR,5,"oops\n'],
    ['spaces', 'address,amount\nADDR, 5\n'],
    ['empty file', ''],
    ['header only', 'address,amount\n'],
    ['control characters in label', 'address,amount,label\nADDR,5,bad\u0007\n'],
    ['every problem listed', 'address,amount\nADDR,1e3\nADDR,0.0001\nnope,5\nMAIN,2\n'],
  ];
  for (const [name, csv0] of cliCases) {
    it(`refuses the same lines as the CLI: ${name}`, () => {
      const csv = fill(csv0);
      const cli = cliIssueLines(csv);
      expect(cli.length).toBeGreaterThan(0);
      expect(walletIssueLines(csv)).toEqual(cli);
    });
  }

  it('accepts what the CLI accepts, with the same rows: quoted labels, CRLF, a BOM, both headers', () => {
    const a = randomAddress();
    const b = randomAddress();
    const files = [
      `﻿address,amount,label\r\n${a},5,"Smith, ""Jo"""\r\n${b},6.12345678,again\r\n`,
      `address,amount\n${a},1\n${b},0.01\n`,
      `address,amount,label\n${a},10000000000,\n`,
    ];
    for (const f of files) {
      const cli = parsePayoutCsv(f, testnet, { allowDuplicates: false });
      expect(cli.issues).toEqual([]);
      const p = parsePayoutFile(f);
      expect(p.problems).toEqual([]);
      const c = checkPayout(p.rows, { network: testnet, spendable: BIG });
      expect(c.ready).toBe(true);
      expect(c.rows.map((r) => [r.row.line, r.row.address, r.amountKoinu, r.row.note])).toEqual(cli.rows.map((r) => [r.line, r.address, r.amountKoinu, r.label]));
    }
  });

  it('duplicates: refused like the CLI until confirmed (--allow-duplicates / the tick)', () => {
    const a = randomAddress();
    const f = `address,amount\n${a},5\n${a},6\n`;
    expect(walletIssueLines(f)).toEqual(cliIssueLines(f));
    expect(walletIssueLines(f, true)).toEqual(cliIssueLines(f, true));
    expect(cliIssueLines(f, true)).toEqual([]);
  });

  it('random mixes of good and bad lines: same accept/refuse and the same lines', () => {
    const pool = ['ADDR,5', 'ADDR,0.01', 'ADDR,1.5,"a, b"', 'ADDR,1e2', 'ADDR,-1', 'nope,3', 'MAIN,4', 'ADDR, 2', 'ADDR,2,x,y', 'ADDR', '', 'ADDR,"3"', 'ADDR,3,"x', 'ADDR,0.009', 'ADDR,10000000000.00000001', 'ADDR,12.123456789', 'ADDR,7,""', '"ADDR",8'];
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let k = 0; k < 300; k++) {
      const header = rnd(2) ? 'address,amount,label' : 'address,amount';
      const lines = Array.from({ length: 1 + rnd(6) }, () => pool[rnd(pool.length)]!);
      const csv = fill(`${header}\n${lines.join('\n')}\n`);
      expect(walletIssueLines(csv), csv).toEqual(cliIssueLines(csv));
    }
  });

  it('files the wallet writes are read by the CLI: the template header, a saved list once amounts are filled in', () => {
    expect(templateCsv()).toBe(`${TEMPLATE_HEADER}\n`);
    expect(parsePayoutCsv(templateCsv(), testnet, { allowDuplicates: false }).issues.map((i) => i.message)).toEqual(['the file has no payments']);
    const rows = [{ address: randomAddress(), note: 'Ana, kitchen' }, { address: randomAddress(), note: '=SUM(A1)' }];
    const saved = listTemplateCsv(rows);
    expect(saved).not.toMatch(/\d+\.\d+/); // no amounts
    const filled = saved.split('\n').map((l, i) => (i === 0 || !l ? l : l.replace(/^([^,]+),,/, '$1,2.5,'))).join('\n');
    const cli = parsePayoutCsv(filled, testnet, { allowDuplicates: false });
    expect(cli.issues).toEqual([]);
    expect(cli.rows.map((r) => r.label)).toEqual(['Ana, kitchen', "'=SUM(A1)"]);
    // The wallet reads the saved list back: addresses and notes, amounts to fill in.
    const back = parsePayoutFile(saved);
    expect(back.problems).toEqual([]);
    expect(back.rows.map((r) => [r.address, r.amount])).toEqual(rows.map((r) => [r.address, '']));
    expect(checkPayout(back.rows, { network: testnet, spendable: BIG }).rows.every((r) => r.errors.includes('Enter an amount.'))).toBe(true);
  });
});

describe('pasted rows', () => {
  it('reads commas or tabs, spaces, an optional header, quotes, blank lines and a missing amount', () => {
    const [a, b, c, d] = [randomAddress(), randomAddress(), randomAddress(), randomAddress()];
    const p = parsePayoutPaste(`Address, Amount, Note\n${a}, 12.5, Alice\n\n${b}\t3\tBob (tips)\n  ${c} ,  0.01 , "Smith, Jo"  \r\n${d}\n`);
    expect(p.problems).toEqual([]);
    expect(p.rows.map((r) => [r.address, r.amount, r.note])).toEqual([[a, '12.5', 'Alice'], [b, '3', 'Bob (tips)'], [c, '0.01', 'Smith, Jo'], [d, '', '']]);
    expect(p.rows.map((r) => r.line)).toEqual([2, 4, 5, 6]);
  });

  it('a line it cannot read stops the import and nothing is added', () => {
    const a = randomAddress();
    const p = parsePayoutPaste(`${a},1,ok\n${a},2,"broken\n${a},3,x,y\n`);
    expect(p.problems.map((x) => x.line)).toEqual([2, 3]); // the screen adds nothing when there are problems
    expect(p.problems[0]!.message).toMatch(/quote/);
    expect(p.problems[1]!.message).toMatch(/4 cells/);
    expect(parsePayoutPaste('  \n\n').problems[0]!.message).toMatch(/no rows/);
  });

  it(`limits: at most ${PAYOUT_MAX_ROWS} rows and ${'200,000'} characters`, () => {
    expect(PAYOUT_MAX_ROWS).toBe(MAX_PAYMENTS);
    const line = `${randomAddress()},1\n`;
    expect(parsePayoutPaste(line.repeat(PAYOUT_MAX_ROWS)).rows).toHaveLength(PAYOUT_MAX_ROWS);
    expect(parsePayoutPaste(line.repeat(PAYOUT_MAX_ROWS + 1)).problems[0]!.message).toMatch(/at most 500/);
    expect(parsePayoutFile(`address,amount\n${line.repeat(PAYOUT_MAX_ROWS + 1)}`).problems[0]!.message).toMatch(/at most 500/);
    expect(parsePayoutPaste('x'.repeat(200_001)).problems[0]!.message).toMatch(/too much text/);
    const rows: PayoutRow[] = Array.from({ length: PAYOUT_MAX_ROWS + 1 }, (_v, i) => ({ id: i, address: randomAddress(), amount: '1', note: '' }));
    const c = checkPayout(rows, { network: testnet, spendable: BIG });
    expect(c.ready).toBe(false);
    expect(c.problems.join(' ')).toMatch(/at most 500/);
  });
});

describe('checks before anything can be sent', () => {
  const row = (address: string, amount: string, note = ''): PayoutRow => ({ id: Math.random(), address, amount, note });

  it('every row: address for this network, amount above dust, note; plain messages per row', () => {
    const c = checkPayout(
      [row(externalAddress(1), '5'), row(mainnetAddress(1), '5'), row('DxNotAnAddress', '5'), row(externalAddress(2), '0.001'), row(externalAddress(3), '0'), row(externalAddress(4), '1e3'), row(externalAddress(5), '1.123456789'), row(externalAddress(6), '2', 'x‮y'), row(externalAddress(7), '2', 'n'.repeat(201)), row(externalAddress(8), '')],
      { network: testnet, spendable: BIG },
    );
    const e = c.rows.map((r) => r.errors.join(' '));
    expect(e[0]).toBe('');
    expect(e[1]).toMatch(/mainnet address.*testnet/);
    expect(e[2]).toMatch(/not a valid Dogecoin address/);
    expect(e[3]).toMatch(/smallest payment is 0\.01 DOGE/);
    expect(e[4]).toMatch(/more than zero/);
    expect(e[5]).toMatch(/like 12\.5/);
    expect(e[6]).toMatch(/at most 8 decimals/);
    expect(e[7]).toMatch(/hidden or control/);
    expect(e[8]).toMatch(/longer than 200/);
    expect(e[9]).toBe('Enter an amount.');
    expect(c.invalid).toBe(9);
    expect(c.ready).toBe(false);
    expect(c.total).toBe(D('5')); // only valid rows count
  });

  it('duplicates are flagged and allowed only after the tick; own addresses are flagged', async () => {
    const { wallet } = await setupWallet();
    const a = externalAddress(1);
    const own = wallet.account.derive(0, 3).address;
    const rows = [row(a, '1'), row(a, '2'), row(own, '3')];
    const base = { network: testnet, spendable: BIG, isOwnAddress: (x: string) => wallet.isOwnAddress(x) };
    const c = checkPayout(rows, base);
    expect(c.duplicates).toEqual([a]);
    expect(c.rows.map((r) => r.duplicate)).toEqual([true, true, false]);
    expect(c.needsDuplicateTick).toBe(true);
    expect(c.ready).toBe(false);
    expect(c.ownCount).toBe(1);
    expect(c.rows[2]!.own).toBe(true);
    expect(checkPayout(rows, { ...base, duplicatesConfirmed: true }).ready).toBe(true);
  });

  it('totals are exact integer koinu; more than the balance is refused; an unloaded balance blocks', () => {
    const rows = [row(externalAddress(1), '0.1'), row(externalAddress(2), '0.2'), row(externalAddress(3), '0.00000001'.replace('0.00000001', '0.01')), row(externalAddress(4), '9999999.99999999')];
    const c = checkPayout(rows, { network: testnet, spendable: BIG });
    expect(c.total).toBe(30_000_000n + 1_000_000n + 999_999_999_999_999n);
    expect(typeof c.total).toBe('bigint');
    const tight = checkPayout(rows, { network: testnet, spendable: c.total - 1n });
    expect(tight.ready).toBe(false);
    expect(tight.problems[0]).toMatch(/you can spend/);
    expect(checkPayout(rows, { network: testnet, spendable: c.total }).ready).toBe(true);
    expect(checkPayout(rows, { network: testnet }).problems).toContain('The balance is not loaded yet.');
    expect(checkPayout([row(externalAddress(1), '10000000000.00000001')], { network: testnet, spendable: MAX_MONEY * 2n }).rows[0]!.errors[0]).toMatch(/too large/);
  });

  it('the fee estimate counts every output, the change and enough coins', () => {
    const pays = [{ address: externalAddress(1), amount: D('5') }, { address: externalAddress(2), amount: D('5') }];
    // 1 input, 3 outputs (2 + change): 10 + 148 + 3 * 34 = 260 bytes at 0.01 DOGE/kB.
    expect(estimatePayoutFee(testnet, [D('100')], pays)).toBe(D('0.0026'));
    expect(estimatePayoutFee(testnet, [D('6'), D('6')], pays)).toBe(D('0.00408')); // two coins
    expect(estimatePayoutFee(testnet, [D('6')], pays)).toBeUndefined(); // not enough
  });

  it('CSV escaping of files the wallet writes: formulas neutralised, quotes doubled; the receipt', () => {
    expect(csvEscape('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvEscape('+1')).toBe("'+1");
    expect(csvEscape('plain')).toBe('plain');
    const a = randomAddress();
    const text = receiptCsv([{ address: a, amount: D('12.5'), note: 'Ana, tips' }], 'ab'.repeat(32), new Date(Date.UTC(2026, 10, 27, 9, 30, 0)));
    expect(text).toBe(`${RECEIPT_HEADER}\n${a},12.5,"Ana, tips",${'ab'.repeat(32)},2026-11-27T09:30:00Z\n`);
  });
});

/* ------------------------------------------------------------------ the batch through the send flow */

async function funded(amounts: string[] = ['1000']) {
  const ctx = await setupWallet();
  amounts.forEach((a, i) => ctx.chain.fund(ctx.wallet.account.derive(0, i).address, D(a)));
  await ctx.wallet.refresh();
  return ctx;
}
const pays = (n: number, amount = '2.5') => Array.from({ length: n }, (_v, i) => ({ address: externalAddress(10 + i), amount: D(amount) + BigInt(i) }));

async function batchReview(wallet: Awaited<ReturnType<typeof setupWallet>>['wallet'], payments: { address: string; amount: bigint }[], extra: { duplicatesConfirmed?: boolean } = {}) {
  const flow = wallet.newSendFlow();
  await flow.prepare({ recipient: '', payments, ...extra });
  return { flow, st: flow.state };
}

function decoded(hex: string, chain: FakeChain): { tx: Transaction; fee: bigint } {
  const tx = decodeTransaction(hex);
  const prevouts = tx.inputs.map((i) => chain.txs.get(i.txid)!.tx.outputs[i.vout]!);
  expect(verifyTransaction(tx, prevouts).valid).toBe(true);
  return { tx, fee: prevouts.reduce((s, p) => s + p.value, 0n) - tx.outputs.reduce((s, o) => s + o.value, 0n) };
}

describe('Pay many: one transaction through the normal send path', () => {
  it('5 payments -> one transaction with exactly 5 outputs + change, fee as reviewed, broadcast once', async () => {
    const { wallet, chain } = await funded(['1000']);
    const list = pays(5);
    const { flow, st } = await batchReview(wallet, list);
    if (st.step !== 'review') throw new Error(JSON.stringify(st, (_k, v) => (typeof v === 'bigint' ? String(v) : v)));
    const r = st.review;
    expect(r.mode).toBe('batch');
    expect(r.payments).toEqual(list);
    const sum = list.reduce((s, p) => s + p.amount, 0n);
    expect(r.recipientGets).toBe(sum);
    // 1 input, 6 outputs: 10 + 148 + 6 * 34 = 362 bytes at 0.01 DOGE/kB.
    expect(r.fee).toBe(D('0.00362'));
    expect(r.total).toBe(sum + r.fee);
    expect(r.change).toBe(D('1000') - sum - r.fee);
    expect(r.feeCheck.ok).toBe(true);
    expect(r.changeAddress).toBe(wallet.account.derive(1, 0).address);
    expect(chain.broadcasts).toHaveLength(0);
    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    expect(chain.broadcasts).toHaveLength(1);
    const { tx, fee } = decoded(chain.broadcasts[0]!, chain);
    expect(tx.outputs).toHaveLength(6);
    list.forEach((p, i) => {
      expect(tx.outputs[i]!.script).toEqual(addressToScript(p.address, testnet));
      expect(tx.outputs[i]!.value).toBe(p.amount);
    });
    expect(tx.outputs[5]!.script).toEqual(addressToScript(wallet.account.derive(1, 0).address, testnet));
    expect(fee).toBe(r.fee);
    const ob = wallet.snapshot.outbox.find((e) => e.txid === (done.step === 'sent' ? done.txid : ''));
    expect(ob?.payees).toBe(5);
    expect(ob?.amount).toBe(String(sum));
    // The activity shows it as one entry with 5 payments.
    await wallet.refresh();
    const h = wallet.snapshot.history.find((x) => x.txid === ob!.txid)!;
    expect(h.kind).toBe('send');
    expect(h.paid?.map((p) => [p.address, p.value])).toEqual(list.map((p) => [p.address, p.amount]));
  });

  it('refuses: insufficient funds (plain), duplicates without the tick, too many, wrong network, dust, sweep or subtract-fee', async () => {
    const { wallet, chain } = await funded(['10']);
    const tooMuch = await batchReview(wallet, pays(5));
    expect(tooMuch.st.step === 'error' && tooMuch.st.code).toBe('INSUFFICIENT_FUNDS');
    // The payments fit but not the fee.
    const edge = await batchReview(wallet, [{ address: externalAddress(1), amount: D('10') }]);
    expect(edge.st.step === 'error' && edge.st.code).toBe('INSUFFICIENT_FUNDS');
    const a = externalAddress(3);
    const dup = await batchReview(wallet, [{ address: a, amount: D('1') }, { address: a, amount: D('1') }]);
    expect(dup.st.step === 'error' && dup.st.code).toBe('DUPLICATE');
    const dupOk = await batchReview(wallet, [{ address: a, amount: D('1') }, { address: a, amount: D('1') }], { duplicatesConfirmed: true });
    expect(dupOk.st.step).toBe('review');
    const many = await batchReview(wallet, Array.from({ length: MAX_PAYMENTS + 1 }, () => ({ address: randomAddress(), amount: D('0.01') })));
    expect(many.st.step === 'error' && many.st.code).toBe('TOO_MANY');
    const wrong = await batchReview(wallet, [{ address: externalAddress(1), amount: D('1') }, { address: mainnetAddress(1), amount: D('1') }]);
    expect(wrong.st.step === 'error' && wrong.st.code).toBe('WRONG_NETWORK_ADDRESS');
    expect(wrong.st.step === 'error' && wrong.st.message).toMatch(/^Payment 2:/);
    const dust = await batchReview(wallet, [{ address: externalAddress(1), amount: D('0.001') }]);
    expect(dust.st.step === 'error' && dust.st.code).toBe('DUST');
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: '', payments: pays(1, '1'), subtractFee: true });
    expect(flow.state.step).toBe('error');
    expect(chain.broadcasts).toHaveLength(0);
  });

  it('a Ledger (device signer) cannot pay many: refused before anything is built', async () => {
    // The hardware path is chosen by the wallet; here the flow is given a device signer directly.
    const flow = new SendFlow({
      prepareContext: async () => { throw new Error('must not be called'); },
      backend: { broadcastTransaction: async () => { throw new Error('no'); } },
      outbox: undefined as never,
      getKey: () => { throw new Error('no'); },
      deviceSigner: async () => { throw new Error('no'); },
    });
    const st = await flow.prepare({ recipient: '', payments: pays(2, '1') });
    expect(st.step === 'error' && st.code).toBe('NOT_AVAILABLE');
    expect(st.step === 'error' && st.message).toMatch(/not available with a Ledger/);
  });

  it('size: 500 payments fit in one standard transaction; many tiny coins that do not fit are refused plainly', async () => {
    const { wallet, chain } = await funded(['5000']);
    const list = Array.from({ length: MAX_PAYMENTS }, () => ({ address: randomAddress(), amount: D('0.5') }));
    const { flow, st } = await batchReview(wallet, list);
    expect(st.step).toBe('review');
    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    const { tx } = decoded(chain.broadcasts[0]!, chain);
    expect(tx.outputs).toHaveLength(MAX_PAYMENTS + 1);
    expect(chain.broadcasts[0]!.length / 2).toBeLessThan(100_000);
  }, 60_000);
});

describe('pre-broadcast verification of the signed transaction', () => {
  async function setup() {
    const { wallet, chain } = await funded(['1000']);
    const list = pays(4);
    const { st } = await batchReview(wallet, list);
    if (st.step !== 'review') throw new Error('no review');
    const node = accountFromSeed(mnemonicToSeedSync(PHRASE), testnet);
    const sign = (tx: Transaction): string => encodeTransactionHex(signInputs(tx, st.review.built.prevouts, st.review.inputs.map((m) => privateKeyFor(node, m.chain, m.index))));
    return { wallet, chain, r: st.review, sign, list };
  }
  const withOutputs = (r: Review, f: (o: { script: Uint8Array; value: bigint }[]) => { script: Uint8Array; value: bigint }[]): Transaction => ({ ...r.built.tx, outputs: f(r.built.tx.outputs.map((o) => ({ ...o }))) });

  it('the honest signed transaction passes', async () => {
    const { r, sign } = await setup();
    expect(postSignCheck(r, sign(r.built.tx)).txid).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses validly signed transactions whose outputs or fee differ from the review', async () => {
    const { r, sign } = await setup();
    const n = r.payments!.length;
    const other = addressToScript(externalAddress(99), testnet);
    const tampered: [string, Transaction][] = [
      ['one amount changed (paid from the change)', withOutputs(r, (o) => ((o[2]!.value += 1n), (o[n]!.value -= 1n), o))],
      ['two payments swapped', withOutputs(r, (o) => ([o[0], o[1]] = [o[1]!, o[0]!], o))],
      ['an address replaced', withOutputs(r, (o) => ((o[1]!.script = other), o))],
      ['an extra output', withOutputs(r, (o) => [...o.slice(0, n), { script: other, value: D('1') }, { ...o[n]!, value: o[n]!.value - D('1') }])],
      ['a payment dropped', withOutputs(r, (o) => [...o.slice(1)])],
      ['change sent elsewhere', withOutputs(r, (o) => ((o[n]!.script = other), o))],
      ['a higher fee (less change)', withOutputs(r, (o) => ((o[n]!.value -= 100_000n), o))],
      ['a lower fee (more change)', withOutputs(r, (o) => ((o[n]!.value += 100n), o))],
    ];
    for (const [what, tx] of tampered) {
      expect(() => postSignCheck(r, sign(tx)), what).toThrow(WalletError);
      expect(() => postSignCheck(r, sign(tx)), what).toThrow(/does not match|fee check/);
    }
  });

  it('refuses a review whose unsigned transaction was changed after the review (before signing)', async () => {
    const { r } = await setup();
    const n = r.payments!.length;
    const bad: Review = { ...r, built: { ...r.built, tx: withOutputs(r, (o) => ((o[0]!.value += 1n), (o[n]!.value -= 1n), o)) } };
    expect(() => preSignCheck(bad)).toThrow(/reviewed list|second fee check/);
    const badList: Review = { ...r, payments: [...r.payments!.slice(0, -1), { ...r.payments!.at(-1)!, amount: r.payments!.at(-1)!.amount + 1n }] };
    expect(() => preSignCheck(badList)).toThrow(/reviewed list/);
  });

  it('the flow stops before the outbox when the change is not this wallet\'s', async () => {
    const { wallet, chain } = await funded(['1000']);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: '', payments: pays(2) });
    const st = flow.state;
    if (st.step !== 'review') throw new Error('no review');
    // Claim another change index than the one used: the wallet re-derives it and refuses.
    (st.review as { changeKeyIndex?: number }).changeKeyIndex = 7;
    const out = await flow.confirm();
    expect(out.step === 'error' && out.message).toMatch(/change would not go back/);
    expect(chain.broadcasts).toHaveLength(0);
    expect(wallet.snapshot.outbox).toHaveLength(0);
  });
});
