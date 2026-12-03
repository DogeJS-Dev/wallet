/**
 * 0.17.0: the free public services as a pool (@dogejs/backends 0.4). The wallet connects them by itself on
 * mainnet when no server is set (unless "Use your own server only" was chosen), keeps working when one service
 * fails (the next one answers), words failures plainly (never "CORS"), says when sending is paused, and keeps
 * the stored settings of people who chose their own server. BlockCypher and Blockchair are the fakes of
 * backends/test/fake-public.mjs; SoChain and Dogechain are made to fail here, so the pool must fall
 * through (their parsers are tested on captured answers in backends/test/free-pool.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { BackendError, PublicServiceBackend, type PublicPoolStatus } from '@dogejs/backends';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, validateSettings, withEndpoints, type Settings } from '../src/lib/settings.js';
import { MemoryStore, STORE_KEYS } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { backendMessage, userMessage } from '../src/lib/errors.js';
import { PRACTICE_FREE_URL, PUBLIC_SERVICE_URL, isPublicUrl, poolServiceLines, poolSummary } from '../src/lib/public-service.js';
import { FAST_VAULT, PASS, PHRASE } from './helpers.js';
// @ts-expect-error plain JavaScript test helper without types
import { createFakePublic } from './vendor/fake-public.mjs';

const mainnetSettings = (): Settings => {
  const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
  if (!m.ok) throw new Error('mainnet');
  return m.settings;
};

/** A pool whose SoChain and Dogechain do not answer (a network failure), BlockCypher and Blockchair the fakes. */
function pool() {
  const fake = createFakePublic({ time: Math.floor(Date.now() / 1000) });
  const dead = async (): Promise<Response> => {
    throw new TypeError('fetch failed');
  };
  const pub = new PublicServiceBackend({
    sochain: { fetch: dead },
    dogechain: { fetch: dead },
    blockcypher: { fetch: fake.fetch() },
    blockchair: { fetch: fake.fetch() },
  });
  return { fake, pub };
}

async function wallet(settings: Settings | undefined, pub: PublicServiceBackend) {
  const store = new MemoryStore();
  if (settings) store.data.set(STORE_KEYS.settings, JSON.stringify(settings));
  const w = new Wallet({
    store,
    vault: FAST_VAULT,
    sleep: async () => undefined,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
    endpointFactory: (url) => {
      if (!isPublicUrl(url)) throw new Error('only the free services in this test');
      return pub;
    },
  });
  await w.init();
  return { w, store };
}

describe('the "free services" setting', () => {
  it('on by default; settings saved by earlier versions read as on; an explicit "own server only" is kept', () => {
    expect(defaultSettings().freeServices).toBe(true);
    const old = { ...mainnetSettings() } as Partial<Settings>;
    delete old.freeServices;
    const r = validateSettings(JSON.parse(JSON.stringify(old)));
    expect(r.ok && r.settings.freeServices).toBe(true);
    const off = validateSettings({ ...mainnetSettings(), freeServices: false });
    expect(off.ok && off.settings.freeServices).toBe(false);
    const odd = validateSettings({ ...mainnetSettings(), freeServices: 'yes' });
    expect(odd.ok && odd.settings.freeServices).toBe(false);
  });
});

describe('connecting by itself (mainnet)', () => {
  it('an existing wallet with no server gets the free services without a press; one with its own server is left alone', async () => {
    const { pub } = pool();
    const none = await wallet(mainnetSettings(), pub);
    expect(none.w.freeServicesAvailable).toBe(true);
    expect(await none.w.useFreeServices()).toBe(true);
    expect(none.w.settings.endpoints.mainnet).toEqual([PUBLIC_SERVICE_URL]);
    expect(none.w.freeService).toBe(true);
    expect(await none.w.useFreeServices()).toBe(false); // a server is set now
    const ownSettings = withEndpoints(mainnetSettings(), 'mainnet', ['https://my-indexer.example'], 1);
    const own = await wallet(ownSettings, pub);
    const before = await own.store.get(STORE_KEYS.settings);
    expect(own.w.freeServicesAvailable).toBe(false);
    expect(await own.w.useFreeServices()).toBe(false);
    expect(await own.store.get(STORE_KEYS.settings)).toBe(before);
  });

  it('"Use your own server only" removes the free services and keeps them off; turning them on allows them again', async () => {
    const { pub } = pool();
    const { w } = await wallet(withEndpoints(mainnetSettings(), 'mainnet', [PUBLIC_SERVICE_URL], 1), pub);
    await w.setFreeServices(false);
    expect(w.settings.endpoints.mainnet).toEqual([]);
    expect(w.settings.freeServices).toBe(false);
    expect(w.freeServicesAvailable).toBe(false);
    expect(await w.useFreeServices()).toBe(false);
    await w.setFreeServices(true);
    expect(w.freeServicesAvailable).toBe(true);
    // Another server is never removed by the switch.
    const other = await wallet(withEndpoints(mainnetSettings(), 'mainnet', ['https://my-indexer.example'], 1), pub);
    await other.w.setFreeServices(false);
    expect(other.w.settings.endpoints.mainnet).toEqual(['https://my-indexer.example']);
  });
});

describe('the wallet on the pool', () => {
  it('SoChain and Dogechain not answering: the balance still loads (BlockCypher), and the status says who answered', { timeout: 60_000 }, async () => {
    const { pub, fake } = pool();
    const { w } = await wallet(withEndpoints(mainnetSettings(), 'mainnet', [PUBLIC_SERVICE_URL], 1), pub);
    await w.createFromPhrase(PHRASE, PASS, 'passphrase', { fresh: true });
    const s = await w.refresh();
    expect(s.status).toBe('ready');
    expect(s.serviceRequests?.blockcypher).toBeGreaterThan(0);
    expect(s.serviceRequests).toHaveProperty('sochain');
    expect(fake.state.counts.blockcypher).toBeGreaterThan(0);
    const st = w.publicStatus()!;
    expect(st.lastRead).toBe('BlockCypher');
    expect(st.services.find((x) => x.id === 'sochain')!.state).toBe('down');
    expect(poolSummary(st)).toBe('Free services: BlockCypher · sending available');
    const lines = poolServiceLines(st);
    expect(lines[0]).toMatch(/^SoChain: not answering from this connection right now\. Next try at /);
    expect(lines.find((l) => l.startsWith('BlockCypher'))).toMatch(/^BlockCypher: \d+ of 100 free requests left this hour\.$/);
  });

  it('BlockCypher refusing (no CORS headers) while the others are down: a plain sentence, sending paused, never "CORS"', { timeout: 60_000 }, async () => {
    const dead = async (): Promise<Response> => {
      throw new TypeError('fetch failed');
    };
    const pub = new PublicServiceBackend({ sochain: { fetch: dead }, dogechain: { fetch: dead }, blockcypher: { fetch: dead }, blockchair: { fetch: dead } });
    const { w } = await wallet(withEndpoints(mainnetSettings(), 'mainnet', [PUBLIC_SERVICE_URL], 1), pub);
    await w.createFromPhrase(PHRASE, PASS, 'passphrase', { fresh: true });
    const s = await w.refresh();
    expect(s.status).toBe('error');
    expect(s.error).toBe('None of the free services is answering right now. Check your connection; the wallet tries again by itself.');
    expect(s.error).not.toMatch(/CORS/);
    const st = w.publicStatus()!;
    expect(st.services.find((x) => x.id === 'blockcypher')!.state).toBe('paused');
    expect(st.sending.available).toBe(false);
    expect(poolSummary(st)).toMatch(/^Free services: none answering right now · sending paused until /);
    expect(w.freeNextAt()).toBeUndefined(); // SoChain and Dogechain are down, not over their allowance
  });
});

describe('plain words for the free services', () => {
  it('connection failures name the service or say none answers; a disagreement and bad data keep their own words', () => {
    expect(backendMessage(new BackendError('NETWORK', 'x', { service: 'all' }))).toBe('None of the free services is answering right now. Check your connection; the wallet tries again by itself.');
    expect(backendMessage(new BackendError('TIMEOUT', 'x', { service: 'SoChain' }))).toBe('SoChain is not answering right now. The wallet tries again by itself.');
    expect(backendMessage(new BackendError('HTTP', 'x', { service: 'Dogechain', status: 503 }))).toBe('Dogechain is not answering right now. The wallet tries again by itself.');
    expect(backendMessage(new BackendError('BAD_RESPONSE', 'x', { service: 'SoChain' }))).toMatch(/does not check out/);
    expect(backendMessage(new BackendError('BAD_RESPONSE', 'x', { service: 'all', disagreement: [] }))).toMatch(/did not agree/);
    // Someone's own server: the CORS hint stays (it can be the cause there).
    expect(userMessage(new BackendError('NETWORK', 'x'))).toMatch(/CORS/);
  });

  it('the status line: practice network, and sending paused', () => {
    const now = Date.parse('2026-12-03T09:00:00');
    const base: PublicPoolStatus = { network: 'mainnet', services: [{ id: 'sochain', name: 'SoChain', state: 'ok', roles: ['reads', 'utxos', 'tip'], remaining: 2480, limit: 2500, per: 'day' }, { id: 'blockcypher', name: 'BlockCypher', state: 'paused', retryAt: Date.parse('2026-12-03T10:00:00'), roles: ['reads', 'utxos', 'tip', 'send'] }], sending: { available: false, retryAt: Date.parse('2026-12-03T10:00:00') } };
    expect(poolSummary(base, now)).toMatch(/^Free services: SoChain · sending paused until 10:00\s?AM$/);
    expect(poolServiceLines(base, now)).toEqual(['SoChain: 2480 of 2500 free requests left today.', expect.stringMatching(/^BlockCypher: not answering from this connection right now\. Next try at 10:00\s?AM\.$/)]);
    expect(poolSummary({ network: 'testnet', services: [{ id: 'sochain', name: 'SoChain (testnet)', state: 'ok', roles: ['reads', 'utxos', 'tip'] }], sending: { available: false } }, now)).toBe('Free services: SoChain (testnet) · sending needs a community server');
  });
});

describe('the practice network fallback', () => {
  it('SoChain\'s test network is a free service there; sending is blocked with a calm reason', async () => {
    const pub = new PublicServiceBackend({ network: 'testnet', sochain: { fetch: async () => new Response('{}', { status: 503 }) } });
    const { w } = await wallet(withEndpoints(defaultSettings(), 'testnet', [PRACTICE_FREE_URL!], 1), pub);
    expect(w.freeService).toBe(true);
    await w.createFromPhrase(PHRASE, PASS, 'passphrase', { fresh: true });
    expect(w.sendBlocker()).toEqual({ code: 'NO_ENDPOINT', message: 'Sending on the practice network needs a community server. The free service shows your balance and history only.' });
    await expect(pub.broadcastTransaction('00')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});
