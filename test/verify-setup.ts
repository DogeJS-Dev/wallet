/** Shared setup for the 0.3.0 wallet-level verification tests (unit and UI). */
import { parseDoge, testnet } from '@dogejs/core';
import { webcrypto } from 'node:crypto';
import { MemoryStore } from '../src/lib/storage.js';
import { defaultSettings, withEndpoints } from '../src/lib/settings.js';
import { Wallet } from '../src/lib/wallet.js';
import { InlineVerifier } from '../src/lib/verify/protocol.js';
import type { ProofSource } from '../src/lib/verify/source.js';
import { FakeChain } from './fake-chain.js';
import { FakeProofServer, SyntheticChain, txidN } from './fake-proofs.js';
import { FAST_VAULT, PASS, PHRASE } from './helpers.js';

export const D = (s: string) => parseDoge(s);

export async function setup(opts: { lieFor?: string[]; withhold?: boolean; noVerify?: boolean; rules?: 'regtest' | 'testnet' } = {}) {
  const chain = new FakeChain(testnet);
  const store = new MemoryStore();
  const synth = new SyntheticChain(2000);
  const server = new FakeProofServer(() => synth.blocks);
  const lies = new Set<string>();
  // A source that lies for chosen txids: it answers with the proof of another transaction's block.
  const source: ProofSource = {
    label: 'fake server',
    merkleBlockProof: async (txid) => {
      if (opts.withhold) return null;
      if (lies.has(txid)) {
        const other = synth.blocks.find((b) => !b.txids.includes(txid))!;
        return server.merkleBlockProof(other.txids[0]!);
      }
      return server.merkleBlockProof(txid);
    },
    merkleProof: async (t) => (opts.withhold ? null : server.merkleProof(t)),
    blockHashAt: (h) => server.blockHashAt(h),
    blockHeader: (h) => server.blockHeader(h),
  };
  const verifier = new InlineVerifier();
  const wallet = new Wallet({
    store,
    vault: { ...FAST_VAULT, subtle: webcrypto.subtle as unknown as SubtleCrypto },
    sleep: async () => undefined,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
    backendFactory: () => chain,
    ...(opts.noVerify ? {} : { verification: { verifier, sourceFor: () => source, rules: opts.rules ?? 'regtest' } }),
  });
  await wallet.init();
  await wallet.saveSettings(withEndpoints(defaultSettings(), 'testnet', ['https://fake.example']));
  await wallet.createFromPhrase(PHRASE, PASS);
  // Two coins, in two self-mined blocks, then four more blocks on top.
  const a = chain.fund(wallet.account.derive(0, 0).address, D('50'));
  const b = chain.fund(wallet.account.derive(0, 1).address, D('30'));
  const ba = synth.add([txidN(), a]);
  const bb = synth.add([b, txidN()]);
  for (let i = 0; i < 4; i++) synth.add();
  chain.txs.get(a)!.status = { confirmed: true, blockHeight: ba.height, blockHash: ba.hash };
  chain.txs.get(b)!.status = { confirmed: true, blockHeight: bb.height, blockHash: bb.hash };
  chain.tip = synth.tip;
  for (const t of opts.lieFor === undefined ? [] : opts.lieFor.map((x) => (x === 'b' ? b : a))) lies.add(t);
  return { wallet, chain, synth, server, verifier, a, b, store };
}

