import { HDNode, generateMnemonic, mainnet, mnemonicToSeedSync, testnet, validateMnemonic } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { AccountView, accountFromSeed, accountPath, privateKeyFor } from '../src/lib/account.js';
import { randomInt } from '../src/lib/bytes.js';
import { checkQuiz, pickQuizPositions, splitPhrase } from '../src/lib/quiz.js';

const ABANDON = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('quiz', () => {
  it('picks 4 distinct sorted positions in range', () => {
    for (let i = 0; i < 200; i++) {
      const p = pickQuizPositions(24);
      expect(p).toHaveLength(4);
      expect(new Set(p).size).toBe(4);
      expect([...p].sort((a, b) => a - b)).toEqual(p);
      for (const x of p) expect(x >= 0 && x < 24).toBe(true);
    }
  });

  it('covers every position over many draws (no bias towards the start)', () => {
    const seen = new Array(24).fill(0);
    for (let i = 0; i < 2000; i++) for (const x of pickQuizPositions(24)) seen[x] = (seen[x] ?? 0) + 1;
    for (const c of seen) expect(c).toBeGreaterThan(200); // expected ~333
  });

  it('checks answers case- and space-insensitively and lists wrong positions', () => {
    const words = generateMnemonic().split(' ');
    const pos = [1, 5, 12, 23];
    expect(checkQuiz(words, pos, pos.map((p) => words[p]!))).toEqual({ ok: true, wrong: [] });
    expect(checkQuiz(words, pos, pos.map((p) => `  ${words[p]!.toUpperCase()} `)).ok).toBe(true);
    const answers = pos.map((p) => words[p]!);
    answers[2] = 'zzz';
    answers[3] = '';
    expect(checkQuiz(words, pos, answers)).toEqual({ ok: false, wrong: [12, 23] });
    expect(checkQuiz(words, pos, answers.slice(0, 2)).ok).toBe(false);
    expect(checkQuiz(words, [], []).ok).toBe(false);
  });

  it('randomInt has no modulo bias for small n and validates n', () => {
    const counts = [0, 0, 0];
    for (let i = 0; i < 3000; i++) {
      const k = randomInt(3);
      counts[k] = (counts[k] ?? 0) + 1;
    }
    for (const c of counts) expect(c).toBeGreaterThan(850);
    expect(() => randomInt(0)).toThrow(RangeError);
    // Rejection sampling: a value above the limit is redrawn.
    let calls = 0;
    const seq = [0xffffffff, 7];
    expect(randomInt(10, (a) => ((a[0] = seq[calls++]!), a))).toBe(7);
    expect(calls).toBe(2);
  });

  it('splits a typed phrase', () => {
    expect(splitPhrase('  Abandon\nabandon \t ABOUT ')).toEqual(['abandon', 'abandon', 'about']);
  });
});

describe('account derivation against @dogejs/core', () => {
  it('uses m/44\'/3\'/0\' on mainnet and m/44\'/1\'/0\' on testnet', () => {
    expect(accountPath(mainnet)).toBe("m/44'/3'/0'");
    expect(accountPath(testnet)).toBe("m/44'/1'/0'");
  });

  for (const network of [mainnet, testnet]) {
    it(`matches HDNode.fromMnemonic + full path on ${network.name}`, () => {
      const phrase = generateMnemonic();
      expect(validateMnemonic(phrase)).toBe(true);
      const seed = mnemonicToSeedSync(phrase);
      const acct = accountFromSeed(seed, network);
      const view = AccountView.fromAccountNode(acct);
      const root = HDNode.fromMnemonic(phrase, { network });
      for (const chain of [0, 1] as const) {
        for (const index of [0, 1, 19, 20, 1000]) {
          const ref = root.derive(`m/44'/${network.bip44CoinType}'/0'/${chain}/${index}`);
          const d = view.derive(chain, index);
          expect(d.address).toBe(ref.toAddress());
          expect(d.path).toBe(`m/44'/${network.bip44CoinType}'/0'/${chain}/${index}`);
          const k = privateKeyFor(acct, chain, index);
          expect(Buffer.from(k).toString('hex')).toBe(Buffer.from(ref.privateKey!).toString('hex'));
        }
      }
      expect(view.xpub).toBe(root.derive(accountPath(network)).toExtendedPublicKey());
      expect(view.xpub.startsWith(network === mainnet ? 'dgub' : 'tpub')).toBe(true);
      expect(view.derive(0, 0).address[0]).toBe(network === mainnet ? 'D' : 'n');
    });
  }

  it('matches the widely published BIP44 Dogecoin vector for the "abandon ... about" phrase', () => {
    const view = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(ABANDON), mainnet));
    expect(view.derive(0, 0).address).toBe('DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC');
  });

  it('refuses private or non-account extended keys for the watch-only view', () => {
    const root = HDNode.fromMnemonic(ABANDON, { network: testnet });
    expect(() => new AccountView(root.derive("m/44'/1'/0'").toExtendedPrivateKey(), testnet)).toThrow(TypeError);
    expect(() => new AccountView(root.toExtendedPublicKey(), testnet)).toThrow(TypeError);
    expect(() => new AccountView(root.derive("m/44'/1'/0'").toExtendedPublicKey(), mainnet)).toThrow();
  });

  it('caches derivations and validates arguments', () => {
    const view = AccountView.fromAccountNode(accountFromSeed(mnemonicToSeedSync(ABANDON), testnet));
    expect(view.derive(0, 3)).toBe(view.derive(0, 3));
    expect(() => view.derive(2 as 0, 0)).toThrow(RangeError);
    expect(() => view.derive(0, -1)).toThrow(RangeError);
  });
});
