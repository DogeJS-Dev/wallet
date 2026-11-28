/** 0.2.0: transaction files (import, review, sign, export) and watch-only files. */
import {
  addressToScript,
  createTxFile,
  encodeTransactionHex,
  jsonChecksum,
  mnemonicToSeedSync,
  parseDoge,
  parseTxFile,
  signP2pkhInput,
  testnet,
  mainnet,
  verifyTransaction,
  type Transaction,
} from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { AccountView, accountFromSeed, privateKeyFor } from '../src/lib/account.js';
import { toHex } from '../src/lib/bytes.js';
import { WalletError } from '../src/lib/errors.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { exportWatchOnly, parseWatchOnly } from '../src/lib/watchonly.js';
import { FakeChain } from './fake-chain.js';
import { FAST_VAULT, PASS, PHRASE, externalAddress, setupWallet } from './helpers.js';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';

const D = (s: string) => parseDoge(s);
const OTHER = 'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
const otherNode = accountFromSeed(mnemonicToSeedSync(OTHER), testnet);
const otherView = AccountView.fromAccountNode(otherNode);

async function fundedWallet(amounts: string[] = ['100']) {
  const ctx = await setupWallet();
  const ids = amounts.map((a, i) => ctx.chain.fund(ctx.wallet.account.derive(0, i).address, D(a)));
  await ctx.wallet.refresh();
  return { ...ctx, ids };
}

/** A tx spending `prev` outputs (hex of the funding tx, vout) to outputs. */
function spend(inputs: { txid: string; vout: number }[], outputs: { address: string; value: bigint }[]): Transaction {
  return {
    version: 1,
    inputs: inputs.map((i) => ({ txid: i.txid, vout: i.vout, scriptSig: new Uint8Array(), sequence: 0xffffffff })),
    outputs: outputs.map((o) => ({ value: o.value, script: addressToScript(o.address, testnet) })),
    locktime: 0,
  };
}

function prevoutOf(chain: FakeChain, txid: string, vout: number, withPrev = true) {
  const e = chain.txs.get(txid)!;
  return { value: e.tx.outputs[vout]!.value, script: e.tx.outputs[vout]!.script, ...(withPrev ? { prevTxHex: e.hex } : {}) };
}

/** Rewrites a v2 file's JSON, recomputing the summary fields given and the checksum (what a careful liar does). */
function relabel(text: string, edit: (j: Record<string, any>) => void): string {
  const j = JSON.parse(text);
  edit(j);
  delete j.checksum;
  j.checksum = jsonChecksum(j);
  return JSON.stringify(j, null, 2);
}

describe('transaction file: watch-only prepares, keys sign', () => {
  it('watch-only wallet writes an unsigned v2 file; the key wallet reviews, signs and exports it; it broadcasts fine', async () => {
    const { wallet, chain } = await fundedWallet(['100']);
    // A watch-only copy of the same account, on another "device", same server.
    const watchText = wallet.exportWatchOnly();
    const watch = new Wallet({ store: new MemoryStore(), vault: FAST_VAULT, healthPollSeconds: 0, trackPollSeconds: 0, backendFactory: () => chain });
    await watch.init();
    await watch.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
    await watch.setupWatchOnly(watchText);
    expect(watch.watchOnly).toBe(true);
    expect(watch.canSign).toBe(false);
    await watch.refresh();
    expect(watch.snapshot.balance.confirmed).toBe(D('100'));
    const flow = watch.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '30' });
    if (flow.state.step !== 'review') throw new Error('no review');
    const review = flow.state.review;
    // Signing is impossible here...
    const s = await flow.confirm();
    expect(s).toMatchObject({ step: 'error', code: 'WATCH_ONLY' });
    expect(chain.broadcasts).toHaveLength(0);
    // ...but the unsigned file can be written.
    const unsigned = watch.unsignedFileFor(review);
    expect(parseTxFile(unsigned.text).state).toBe('unsigned');

    const r = await wallet.reviewTxFile(unsigned.text);
    expect(r.blockers).toEqual([]);
    expect(r.toSign).toEqual([0]);
    expect(r.inputs[0]!.ours).toMatchObject({ chain: 0, index: 0 });
    expect(r.inputs[0]!.prevTx).toBe('file');
    expect(r.outputs.map((o) => o.ours)).toEqual([false, true]);
    expect(r.toOthers).toBe(D('30'));
    expect(r.fee).toBe(D('0.00226'));
    expect(r.leavesWallet).toBe(D('30.00226'));
    expect(r.feeCheck?.ok).toBe(true);
    const signed = wallet.signTxFile(r);
    expect(signed.state).toBe('signed');
    expect(signed.text).toContain('"state": "signed"');
    const back = parseTxFile(signed.text, { network: testnet });
    expect(verifyTransaction(back.tx, back.inputs).valid).toBe(true);
    // Nothing private in the file.
    const node = accountFromSeed(mnemonicToSeedSync(PHRASE), testnet);
    for (const c of [0, 1] as const) for (let i = 0; i < 3; i++) {
      const k = privateKeyFor(node, c, i);
      expect(signed.text.toLowerCase()).not.toContain(toHex(k));
    }
    expect(signed.text).not.toMatch(/[xt]prv/);
    // The signed transaction is valid for the (fake) network.
    const txid = await chain.broadcastTransaction(encodeTransactionHex(back.tx));
    expect(txid).toBe(signed.txid);
  });

  it('reads the browser tools\' older "dogejs-unsigned-tx" v1 and writes v2', async () => {
    const { wallet, chain, ids } = await fundedWallet(['10']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('9.99774') }]);
    const legacy = {
      format: 'dogejs-unsigned-tx',
      version: 1,
      network: 'testnet',
      status: 'UNSIGNED',
      unsignedTxHex: encodeTransactionHex(tx),
      feeKoinu: String(D('0.00226')),
      estimatedSignedSize: 191,
      prevouts: [{ txid: ids[0], vout: 0, valueKoinu: String(D('10')), scriptPubKey: toHex(wallet.account.derive(0, 0).script), prevTxHex: chain.txs.get(ids[0]!)!.hex }],
      note: 'made by the old browser tool',
    };
    const r = await wallet.reviewTxFile(JSON.stringify(legacy));
    expect(r.sourceLabel).toBe('dogejs-unsigned-tx v1');
    expect(r.checksummed).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/no checksum/);
    expect(r.note).toBe('made by the old browser tool');
    expect(r.blockers).toEqual([]);
    const out = wallet.signTxFile(r);
    expect(JSON.parse(out.text)).toMatchObject({ format: 'dogejs-tx', version: 2, state: 'signed' });
  });

  it('partially signs: only this wallet\'s input; another key completes it later', async () => {
    const { wallet, chain, ids } = await fundedWallet(['10']);
    const foreign = chain.fund(otherView.derive(0, 0).address, D('5'));
    const tx = spend([{ txid: ids[0]!, vout: 0 }, { txid: foreign, vout: 0 }], [{ address: externalAddress(1), value: D('14.99') }]);
    const file = createTxFile({ network: testnet, tx, prevouts: [prevoutOf(chain, ids[0]!, 0), prevoutOf(chain, foreign, 0)], requirePrevTx: true });
    const { serializeTxFile } = await import('@dogejs/core');
    const r = await wallet.reviewTxFile(serializeTxFile(file));
    expect(r.inputs.map((i) => !!i.ours)).toEqual([true, false]);
    expect(r.toSign).toEqual([0]);
    expect(r.warnings.join(' ')).toMatch(/not from this wallet and are not signed/);
    expect(r.ourInputTotal).toBe(D('10'));
    expect(r.leavesWallet).toBe(D('10'));
    const partial = wallet.signTxFile(r);
    expect(partial.state).toBe('partial');
    // The other signer adds theirs.
    const pf = parseTxFile(partial.text);
    const k = privateKeyFor(otherNode, 0, 0);
    const done = signP2pkhInput(pf.tx, 1, k, pf.inputs[1]!.script);
    expect(verifyTransaction(done, pf.inputs).valid).toBe(true);
    // Re-importing the partial file: nothing left for this wallet.
    const again = await wallet.reviewTxFile(partial.text);
    expect(again.toSign).toEqual([]);
    expect(() => wallet.signTxFile(again)).toThrow(WalletError);
  });
});

describe('transaction file: lying and broken files are refused', () => {
  it('an understated input WITH its previous transaction: refused when read (UTXO_MISMATCH)', async () => {
    const { wallet, chain, ids } = await fundedWallet(['100']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('60') }]);
    const honest = createTxFile({ network: testnet, tx, prevouts: [{ ...prevoutOf(chain, ids[0]!, 0), value: D('100') }], requirePrevTx: true });
    const { serializeTxFile } = await import('@dogejs/core');
    const lie = relabel(serializeTxFile(honest), (j) => {
      j.inputs[0].valueKoinu = String(D('60.01'));
      j.summary.inputTotalKoinu = String(D('60.01'));
      j.summary.feeKoinu = String(D('0.01'));
    });
    const err = await wallet.reviewTxFile(lie).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletError);
    expect((err as Error).message).toMatch(/does not match its previous transaction.*hide a large fee/);
  });

  it('an understated input WITHOUT a previous transaction: the server\'s copy exposes it; signing blocked', async () => {
    const { wallet, chain, ids } = await fundedWallet(['100']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('60') }]);
    // The file claims the coin is worth 60.01 DOGE (so the shown fee is 0.01); it is really worth 100.
    const lying = createTxFile({ network: testnet, tx, prevouts: [{ ...prevoutOf(chain, ids[0]!, 0, false), value: D('60.01') }] });
    const { serializeTxFile } = await import('@dogejs/core');
    const r = await wallet.reviewTxFile(serializeTxFile(lying));
    expect(r.fee).toBe(D('0.01')); // what the file says
    expect(r.blockers.join(' ')).toMatch(/Input #1: the file states 60\.01 DOGE.*hiding a fee/);
    expect(r.feeCheck).toBeUndefined();
    let keys = 0;
    expect(() => wallet.signTxFile(r)).toThrow(/cannot be signed/);
    expect(keys).toBe(0);
  });

  it('no previous transaction and no server: blocked (value cannot be checked)', async () => {
    const { wallet, chain, ids } = await fundedWallet(['100']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('99.99808') }]);
    const f = createTxFile({ network: testnet, tx, prevouts: [prevoutOf(chain, ids[0]!, 0, false)] });
    wallet.lock(); // forget cached transactions
    await wallet.unlock(PASS);
    chain.getRawTransaction = async () => null;
    const { serializeTxFile } = await import('@dogejs/core');
    const r = await wallet.reviewTxFile(serializeTxFile(f));
    expect(r.blockers.join(' ')).toMatch(/does not include its previous transaction/);
    expect(() => wallet.signTxFile(r)).toThrow(WalletError);
  });

  it('a fee far above this wallet\'s rate trips the fee check; a stated high fee rate does not widen it', async () => {
    const { wallet, chain, ids } = await fundedWallet(['100']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('99') }]);
    const f = createTxFile({ network: testnet, tx, prevouts: [prevoutOf(chain, ids[0]!, 0)], feeRate: D('9') });
    const { serializeTxFile } = await import('@dogejs/core');
    const r = await wallet.reviewTxFile(serializeTxFile(f));
    expect(r.feeCheck?.ok).toBe(false);
    expect(r.blockers.some((b) => b.startsWith('Fee check'))).toBe(true);
    expect(() => wallet.signTxFile(r)).toThrow(/cannot be signed/);
  });

  it('checksum damage, wrong network, garbage and prototype keys are plain errors', async () => {
    const { wallet, chain, ids } = await fundedWallet(['100']);
    const tx = spend([{ txid: ids[0]!, vout: 0 }], [{ address: externalAddress(), value: D('99.99') }]);
    const { serializeTxFile } = await import('@dogejs/core');
    const text = serializeTxFile(createTxFile({ network: testnet, tx, prevouts: [prevoutOf(chain, ids[0]!, 0)] }));
    const damaged = text.replace(/"checksum": "sha256:([0-9a-f])/, (_m, c: string) => `"checksum": "sha256:${c === '0' ? '1' : '0'}`);
    await expect(wallet.reviewTxFile(damaged)).rejects.toThrow(/checksum does not match/);
    const main = relabel(text, (j) => (j.network = 'mainnet'));
    await expect(wallet.reviewTxFile(main)).rejects.toThrow(/another network|inconsistent|refused/);
    await expect(wallet.reviewTxFile('not json')).rejects.toThrow(/not strict JSON/);
    await expect(wallet.reviewTxFile('{"__proto__":{"x":1}}')).rejects.toThrow(WalletError);
    await expect(wallet.reviewTxFile(JSON.stringify({ format: 'dogejs-tx', version: 9 }))).rejects.toThrow(/newer version/);
  });

  it('a file spending only someone else\'s coins: shown, nothing to sign', async () => {
    const { wallet, chain } = await fundedWallet(['1']);
    const foreign = chain.fund(otherView.derive(0, 0).address, D('5'));
    const tx = spend([{ txid: foreign, vout: 0 }], [{ address: wallet.account.derive(0, 3).address, value: D('4.99') }]);
    const { serializeTxFile } = await import('@dogejs/core');
    const r = await wallet.reviewTxFile(serializeTxFile(createTxFile({ network: testnet, tx, prevouts: [prevoutOf(chain, foreign, 0)] })));
    expect(r.toSign).toEqual([]);
    expect(r.outputs[0]!.ours).toBe(true);
    expect(r.leavesWallet).toBe(-D('4.99')); // the wallet would receive
    expect(r.warnings.join(' ')).toMatch(/None of the inputs are from this wallet/);
  });
});

describe('watch-only file', () => {
  it('exports public data only, round-trips, and the checksum catches edits', async () => {
    const { wallet } = await fundedWallet(['1']);
    const text = wallet.exportWatchOnly();
    const j = JSON.parse(text);
    expect(Object.keys(j)).toEqual(['format', 'version', 'network', 'xpub', 'path', 'scriptType', 'gapLimit', 'receiveIndex', 'changeIndex', 'checksum']);
    expect(j.xpub).toBe(wallet.xpub());
    expect(j.xpub.startsWith('tpub')).toBe(true);
    expect(text).not.toMatch(/[xt]prv/);
    expect(j.receiveIndex).toBe(1);
    const info = parseWatchOnly(text, 'testnet');
    expect(info).toMatchObject({ network: 'testnet', xpub: wallet.xpub(), receiveIndex: 1, changeIndex: 0 });
    expect(() => parseWatchOnly(text.replace('"receiveIndex": 1', '"receiveIndex": 2'))).toThrow(/checksum/);
    expect(() => parseWatchOnly(text, 'mainnet')).toThrow(/for testnet/);
  });

  it('refuses a private key, a wrong-depth key, a key for another network, unknown fields', () => {
    const node = accountFromSeed(mnemonicToSeedSync(OTHER), testnet);
    const body = (o: Record<string, unknown>) => {
      const b = { format: 'dogejs-watch-only', version: 1, network: 'testnet', xpub: otherView.xpub, path: "m/44'/1'/0'", scriptType: 'p2pkh', gapLimit: 20, receiveIndex: 0, changeIndex: 0, ...o };
      return JSON.stringify({ ...b, checksum: jsonChecksum(b) });
    };
    expect(parseWatchOnly(body({})).xpub).toBe(otherView.xpub);
    expect(() => parseWatchOnly(body({ xpub: node.toExtendedPrivateKey() }))).toThrow(/PRIVATE key/);
    expect(() => parseWatchOnly(body({ xpub: node.deriveChild(0).toExtendedPublicKey() }))).toThrow(/account-level public key/);
    const mainView = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(OTHER), mainnet));
    expect(() => parseWatchOnly(body({ xpub: mainView.xpub }))).toThrow(/account-level public key for testnet/);
    expect(() => parseWatchOnly(body({ extra: 1 }))).toThrow(/Unknown field/);
    expect(() => parseWatchOnly('{"format":"dogejs-watch-only","format":"x"}')).toThrow(/not a valid watch-only file/);
    expect(() => exportWatchOnly(otherView, 'mainnet', 0, 0)).toThrow(WalletError);
  });

  it('a watch-only wallet cannot sign messages or files, has no vault, and opens without a passphrase', async () => {
    const { wallet } = await fundedWallet(['1']);
    const text = wallet.exportWatchOnly();
    const store = new MemoryStore();
    const w = new Wallet({ store, vault: FAST_VAULT, healthPollSeconds: 0, trackPollSeconds: 0 });
    await w.init();
    await w.setupWatchOnly(text);
    expect(store.data.has('vault')).toBe(false);
    expect(store.data.get('watch')).not.toMatch(/prv/);
    expect(() => w.signMessage('hi', 0)).toThrow(/watch-only/);
    // reopen from storage
    const w2 = new Wallet({ store, vault: FAST_VAULT, healthPollSeconds: 0, trackPollSeconds: 0 });
    const st = await w2.init();
    expect(st.watchOnly).toBe(true);
    await w2.openWatchOnly();
    expect(w2.receiveAddress().address).toBe(wallet.account.derive(0, 1).address);
    // A mainnet file on a testnet wallet is refused with the way forward.
    const mainText = exportWatchOnly(AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(OTHER), mainnet)), 'mainnet', 0, 0);
    const w3 = new Wallet({ store: new MemoryStore(), vault: FAST_VAULT, healthPollSeconds: 0, trackPollSeconds: 0 });
    await w3.init();
    await expect(w3.setupWatchOnly(mainText)).rejects.toThrow(/Turn on mainnet first/);
    // and a device with keys does not take a watch-only file
    await expect(wallet.setupWatchOnly(text)).rejects.toThrow(/already has a wallet with keys/);
  });
});
