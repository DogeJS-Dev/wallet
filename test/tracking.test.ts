/** 0.2.0: payments the user sent are followed by txid (watchTransaction), through a reorg. */
import { parseDoge } from '@dogejs/core';
import { describe, expect, it, vi } from 'vitest';
import { TRACK_CONFIRMATIONS } from '../src/lib/wallet.js';
import { externalAddress, PASS, setupWallet } from './helpers.js';

const D = (s: string) => parseDoge(s);
const until = (cond: () => boolean, what: string) =>
  vi.waitFor(() => {
    if (!cond()) throw new Error(`waiting for ${what}`);
  }, { timeout: 8000, interval: 10 });

describe('sent-txid tracking', () => {
  it('pending -> confirmed -> reorged -> confirmed again -> done, by txid', async () => {
    const { wallet, chain } = await setupWallet({ trackPollSeconds: 0.02 });
    chain.fund(wallet.account.derive(0, 0).address, D('50'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '5' });
    const sent = await flow.confirm();
    if (sent.step !== 'sent') throw new Error('not sent');
    const txid = sent.txid;
    const phase = () => wallet.snapshot.tracking[txid]?.phase;
    await until(() => phase() === 'pending', 'pending');
    expect(wallet.snapshot.tracking[txid]!.lastChecked).toBeGreaterThan(0);

    chain.mine();
    await until(() => phase() === 'confirmed' && wallet.snapshot.tracking[txid]!.confirmations === 1, 'first confirmation');
    expect((await wallet.refresh()).history.find((x) => x.txid === txid)?.confirmations).toBe(1);

    // Reorg: the block is gone, the transaction is back in the mempool.
    const entry = chain.txs.get(txid)!;
    entry.status = { confirmed: false };
    chain.tip -= 1;
    await until(() => phase() === 'reorged', 'reorged');
    expect(wallet.snapshot.tracking[txid]!.reorgReason).toBe('unconfirmed');
    // History shows it too after a refresh.
    const h = (await wallet.refresh()).history.find((x) => x.txid === txid);
    expect(h?.flag).toBe('reorged');

    // Mined again, in another block, then deep enough: tracking stops.
    chain.mine();
    await until(() => phase() === 'confirmed', 'confirmed again');
    for (let i = 1; i < TRACK_CONFIRMATIONS; i++) chain.tip++;
    await until(() => (wallet.snapshot.tracking[txid]?.confirmations ?? 0) >= TRACK_CONFIRMATIONS, 'six confirmations');
    const calls = chain.calls.getTransaction ?? 0;
    expect(calls).toBeGreaterThan(3);
    await new Promise((r) => setTimeout(r, 120));
    expect(chain.calls.getTransaction).toBe(calls); // the watcher stopped at the target
    wallet.lock();
  });

  it('a broadcast whose response was lost is not tracked until it is known as sent', async () => {
    const { wallet, chain } = await setupWallet({ trackPollSeconds: 0.02 });
    chain.fund(wallet.account.derive(0, 0).address, D('20'));
    await wallet.refresh();
    chain.loseNextBroadcastResponse = true;
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '1' });
    const s = await flow.confirm();
    expect(s.step).toBe('unknown');
    expect(Object.keys(wallet.snapshot.tracking)).toHaveLength(0);
    // The refresh sees it at the server: outbox -> sent -> tracked.
    await wallet.refresh();
    const txid = (s as { txid: string }).txid;
    await until(() => wallet.snapshot.tracking[txid]?.phase === 'pending', 'tracked after refresh');
    wallet.lock();
  });

  it('tracking survives lock/unlock (resumes from the outbox) and stops on lock', async () => {
    const { wallet, chain } = await setupWallet({ trackPollSeconds: 0.02 });
    chain.fund(wallet.account.derive(0, 0).address, D('20'));
    await wallet.refresh();
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: externalAddress(), amount: '2' });
    const s = await flow.confirm();
    const txid = (s as { txid: string }).txid;
    wallet.lock();
    const n = chain.calls.getTransaction ?? 0;
    await new Promise((r) => setTimeout(r, 80));
    expect(chain.calls.getTransaction ?? 0).toBe(n);
    await wallet.unlock(PASS);
    await until(() => wallet.snapshot.tracking[txid]?.phase === 'pending', 'resumed');
    wallet.lock();
  });
});
