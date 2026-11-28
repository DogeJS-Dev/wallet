/** 0.5.0: built-in community servers and the probe on "Connect your server". */
import { BackendError, EsploraBackend } from '@dogejs/backends';
import { testnet } from '@dogejs/core';
import { describe, expect, it } from 'vitest';
import { COMMUNITY_SERVERS } from '../src/lib/community-servers.js';
import { communityOrigins, communityServers } from '../src/lib/community.js';
import { MemoryStore } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FakeChain } from './fake-chain.js';
import { FAST_VAULT } from './helpers.js';
import type { ChainBackend } from '@dogejs/backends';

async function walletWith(factory: (url: string) => ChainBackend) {
  const w = new Wallet({ store: new MemoryStore(), vault: FAST_VAULT, healthPollSeconds: 0, trackPollSeconds: 0, endpointFactory: (url) => factory(url) });
  await w.init();
  return w;
}

describe('community-server list', () => {
  it('ships the QED instances, one per network, https only', () => {
    expect(communityServers('testnet')).toEqual([{ url: 'https://doge-electrs-testnet-demo.qed.me', operator: 'QED' }]);
    expect(communityServers('mainnet')).toEqual([{ url: 'https://doge-electrs-demo.qed.me', operator: 'QED' }]);
    expect(communityOrigins('testnet')).toEqual(['https://doge-electrs-testnet-demo.qed.me']);
    expect(COMMUNITY_SERVERS.testnet.every((s) => s.url.startsWith('https://'))).toBe(true);
  });

  it('drops entries that fail the endpoint rules, plain http and duplicates', () => {
    const list = communityServers('testnet', {
      testnet: [
        { url: 'https://ok.example/', operator: 'A' },
        { url: 'https://ok.example', operator: 'A again' },
        { url: 'http://127.0.0.1:3000', operator: 'local' },
        { url: 'https://user:pw@x.example', operator: 'creds' },
        { url: 'https://q.example/?k=1', operator: 'query' },
        { url: 'javascript:alert(1)', operator: 'js' },
      ],
      mainnet: [],
    });
    expect(list).toEqual([{ url: 'https://ok.example', operator: 'A' }]);
  });
});

describe('probing a community server', () => {
  it('online: right network, answers in time, reports the tip; nothing is saved', async () => {
    const chain = new FakeChain(testnet);
    const w = await walletWith(() => chain);
    const r = await w.probeServer('https://doge-electrs-testnet-demo.qed.me');
    expect(r).toMatchObject({ state: 'online', tip: chain.currentTip });
    expect(chain.calls.getNetwork).toBe(1);
    expect(Object.keys(chain.calls).sort()).toEqual(['getNetwork', 'getTipHeight']); // no address asked
    expect(w.settings.endpoints.testnet).toEqual([]);
  });

  it('timeout: a server that never answers is reported as not answering, within the time limit', async () => {
    const chain = new FakeChain(testnet);
    let aborted = false;
    const hang: ChainBackend = Object.assign(Object.create(chain), {
      getNetwork: (o: { signal?: AbortSignal } = {}) =>
        new Promise((_r, j) => o.signal?.addEventListener('abort', () => ((aborted = true), j(new BackendError('NETWORK', 'aborted'))))),
    });
    const w = await walletWith(() => hang);
    const t0 = Date.now();
    expect(await w.probeServer('https://slow.example', 80)).toEqual({ state: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(aborted).toBe(true); // the request was cancelled, not left running
    // Even a backend that ignores the abort cannot hold the probe.
    const deaf: ChainBackend = Object.assign(Object.create(chain), { getNetwork: () => new Promise(() => undefined) });
    const w2 = await walletWith(() => deaf);
    expect(await w2.probeServer('https://deaf.example', 50)).toEqual({ state: 'timeout' });
  });

  it('wrong network: a mainnet server offered to a testnet wallet is refused (genesis check)', async () => {
    const chain = new FakeChain(testnet);
    chain.reportNetwork = 'mainnet';
    const w = await walletWith(() => chain);
    expect(await w.probeServer('https://doge-electrs-demo.qed.me')).toEqual({ state: 'wrong-network', network: 'mainnet' });
    expect(chain.calls.getTipHeight).toBeUndefined();
  });

  it('offline and bad URLs: reported, never thrown', async () => {
    const chain = new FakeChain(testnet);
    chain.failures.getNetwork = [new BackendError('NETWORK', 'refused')];
    const w = await walletWith(() => chain);
    expect(await w.probeServer('https://down.example')).toMatchObject({ state: 'offline', message: expect.stringMatching(/Could not reach the server/) });
    expect(await w.probeServer('http://remote.example')).toMatchObject({ state: 'offline' });
  });

  it('through the real Esplora client: genesis route, then tip; a hanging fetch times out', async () => {
    const seen: string[] = [];
    const genesis = '1a91e3dace36e2be3bf030a65679fe821aa1d6ef92e7c9902eb318182c355691'; // mainnet
    const ok = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } });
    const fetchOk = async (u: string | URL | Request) => {
      const s = String(u);
      seen.push(new URL(s).pathname);
      if (s.endsWith('/block-height/0')) return ok('bb0a78264637406b6360aad926284d544d7049f45189db5664f3c4d07350559e'); // testnet genesis
      if (s.endsWith('/blocks/tip/height')) return ok('6543210');
      return new Response('nope', { status: 404 });
    };
    const w = await walletWith((url) => new EsploraBackend({ baseUrl: url, fetch: fetchOk as never }));
    expect(await w.probeServer('https://doge-electrs-testnet-demo.qed.me')).toMatchObject({ state: 'online', tip: 6543210 });
    expect(seen).toEqual(['/block-height/0', '/blocks/tip/height']);
    const wrong = await walletWith((url) => new EsploraBackend({ baseUrl: url, fetch: (async () => ok(genesis)) as never }));
    expect(await wrong.probeServer('https://doge-electrs-demo.qed.me')).toMatchObject({ state: 'wrong-network', network: 'mainnet' });
    const hanging = (_u: unknown, init?: { signal?: AbortSignal }) => new Promise<Response>((_r, j) => init?.signal?.addEventListener('abort', () => j(new DOMException('aborted', 'AbortError'))));
    const slow = await walletWith((url) => new EsploraBackend({ baseUrl: url, fetch: hanging as never }));
    expect(await slow.probeServer('https://doge-electrs-testnet-demo.qed.me', 100)).toEqual({ state: 'timeout' });
  });
});
