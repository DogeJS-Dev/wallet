/**
 * 0.10.0: the free public service (BlockCypher + Blockchair) as the wallet's mainnet server, against the
 * fake services in backends/test/fake-public.mjs, which speak the response shapes captured from
 * the real services. Request counts here are what the report quotes.
 */
import { describe, expect, it } from 'vitest';
import { PublicServiceBackend, RequestBudget, BLOCKCYPHER_FREE_LIMITS, type BudgetStore } from '@dogejs/backends';
import { MAINNET_CONFIRM_PHRASE, defaultSettings, enableMainnet, endpointOrigins, withEndpoints } from '../src/lib/settings.js';
import { MemoryStore, STORE_KEYS } from '../src/lib/storage.js';
import { Wallet } from '../src/lib/wallet.js';
import { FREE_RECEIVE_GAP, PRACTICE_FREE_URL, PUBLIC_SERVICE_URL, isPublicUrl, pausedText, practiceFreeFor, publicOrigins, publicServiceFor } from '../src/lib/public-service.js';
import { FAST_VAULT, PASS, PHRASE, mainnetAddress } from './helpers.js';
// @ts-expect-error plain JavaScript test helper without types
import { createFakePublic } from './vendor/fake-public.mjs';

const D = 100_000_000n;
type Fake = ReturnType<typeof createFakePublic>;

function memBudget(): BudgetStore & { v: string | null } {
  const s = { v: null as string | null, get: () => s.v, set: (x: string) => void (s.v = x) };
  return s;
}

async function setup(opts: { fresh?: boolean; budget?: BudgetStore; verification?: boolean } = {}) {
  const fake: Fake = createFakePublic({ time: Math.floor(Date.now() / 1000) });
  // Real time plus an offset, so the per-second waits of the budget pass while tests can jump ahead.
  let off = 0;
  const clock = { now: () => Date.now() + off, advance: (ms: number) => (off += ms) };
  const budget = new RequestBudget({ windows: BLOCKCYPHER_FREE_LIMITS, now: clock.now, ...(opts.budget ? { store: opts.budget } : {}) });
  const pub = new PublicServiceBackend({
    now: clock.now,
    blockcypher: { fetch: fake.fetch(), now: clock.now, budget },
    blockchair: { fetch: fake.fetch(), now: clock.now },
  });
  const store = new MemoryStore();
  const wallet = new Wallet({
    store,
    vault: FAST_VAULT,
    sleep: async () => undefined,
    healthPollSeconds: 0,
    trackPollSeconds: 0,
    endpointFactory: (url) => {
      if (!isPublicUrl(url)) throw new Error('only the free service in this test');
      return pub;
    },
    ...(opts.verification ? { verification: { verifier: { verify: async () => { throw new Error('must not run'); } } as never } } : {}),
  });
  await wallet.init();
  const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
  if (!m.ok) throw new Error('mainnet');
  await wallet.saveSettings(withEndpoints(m.settings, 'mainnet', [PUBLIC_SERVICE_URL], 1));
  await wallet.createFromPhrase(PHRASE, PASS, 'passphrase', opts.fresh ? { fresh: true } : {});
  return { wallet, fake, pub, store, clock, budget };
}

const bc = (fake: Fake) => fake.state.counts.blockcypher as number;
const ch = (fake: Fake) => fake.state.counts.blockchair as number;

describe('free public service in the wallet: costs', () => {
  it('a fresh mainnet wallet connects and refreshes in at most 5 BlockCypher requests', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    expect(wallet.freeService).toBe(true);
    const s = await wallet.refresh();
    expect(s.status).toBe('ready');
    // GET / (network check, also the tip) + 3 receive + 1 change histories (gap 3 and 1).
    expect(bc(fake)).toBe(5);
    expect(ch(fake)).toBe(1); // Blockchair /stats: the tip cross-check
    expect(s.serviceRequests).toEqual({ blockcypher: 5, blockchair: 1 });
    expect(fake.state.log.filter((l: string) => l.includes('/full')).length).toBe(4);
  });

  it('a refresh without news costs 4 (histories only, tip from cache or the answers), a minute later', async () => {
    const { wallet, fake, clock } = await setup({ fresh: true });
    await wallet.refresh();
    clock.advance(61_000);
    const n = bc(fake);
    await wallet.refresh();
    expect(bc(fake) - n).toBeLessThanOrEqual(5);
    expect(bc(fake) - n).toBeGreaterThanOrEqual(4);
  });

  it('a restored wallet does one full scan (gap 20 on both chains) once, then the small gap', async () => {
    const { wallet, fake, store, clock } = await setup();
    const addr0 = wallet.receiveAddress().address;
    fake.fund(addr0, 50n * D, { height: fake.state.height - 10 });
    const s = await wallet.refresh();
    expect(s.balance.confirmed).toBe(50n * D);
    // 1 (GET /) + 21 receive (0 used + 20) + 20 change + 1 unspent list (the used address) = 43
    expect(bc(fake)).toBe(43);
    expect(await store.get(STORE_KEYS.freeScan('mainnet'))).toBeDefined();
    clock.advance(61_000);
    const n = bc(fake);
    await wallet.refresh();
    // 1 used + 3 receive + 1 change histories; the used address's unspent list is reused (history unchanged)
    expect(bc(fake) - n).toBeLessThanOrEqual(6);
  });

  it('a send: previous transactions from Blockchair, no BlockCypher request until the broadcast, then exactly one', async () => {
    const { wallet, fake, pub } = await setup({ fresh: true });
    const addr0 = wallet.receiveAddress().address;
    const fundId = fake.fund(addr0, 20n * D, { height: fake.state.height - 10 });
    await wallet.refresh();
    expect(wallet.snapshot.balance.spendable).toBe(20n * D);
    const beforeBc = bc(fake);
    const beforeCh = ch(fake);
    const flow = wallet.newSendFlow();
    const st = await flow.prepare({ recipient: mainnetAddress(), amount: '5' });
    expect(st.step).toBe('review');
    expect(bc(fake)).toBe(beforeBc);
    expect(ch(fake) - beforeCh).toBe(1); // GET /raw/transaction/:fundId
    expect(pub.independentlySeen(fundId)).toBe(true);
    const done = await flow.confirm();
    expect(done.step).toBe('sent');
    expect(bc(fake) - beforeBc).toBe(1); // POST /txs/push
    const pushed = fake.state.pushes[0] as string;
    expect((done as { txid: string }).txid).toBe(Object.keys(Object.fromEntries(fake.state.txs)).find((k: string) => fake.state.txs.get(k).hex === pushed));
  });
});

describe('free public service in the wallet: refusals', () => {
  it('an unspent output with another script is not counted (the service is reported as not checking out)', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    fake.fund(wallet.receiveAddress().address, 9n * D, { height: fake.state.height - 3 });
    fake.state.tamper.utxoScript = '76a914' + '00'.repeat(20) + '88ac';
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.balance.confirmed).toBe(0n);
    expect(s.error).toMatch(/does not check out/);
  });

  it('a raw transaction that does not hash to its txid is refused', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    fake.fund(wallet.receiveAddress().address, 9n * D, { height: fake.state.height - 3 });
    fake.state.tamper.flipHex = true;
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.balance.confirmed).toBe(0n);
  });

  it('a broadcast answered with another txid is not taken as sent', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    fake.fund(wallet.receiveAddress().address, 9n * D, { height: fake.state.height - 3 });
    await wallet.refresh();
    fake.state.tamper.pushTxid = 'ee'.repeat(32);
    const flow = wallet.newSendFlow();
    await flow.prepare({ recipient: mainnetAddress(), amount: '1' });
    const r = await flow.confirm();
    expect(r.step).not.toBe('sent');
  });

  it('the two services disagreeing on the tip blocks sending (servers disagree)', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    fake.state.tamper.blockchairTipHash = 'ab'.repeat(32);
    const s = await wallet.refresh();
    expect(s.problem?.kind).toBe('disagree');
    expect(wallet.sendBlocker()?.code).toBe('DISAGREEMENT');
  });

  it('Blockchair not knowing a well-confirmed coin stops the send with a disagreement', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    const id = fake.fund(wallet.receiveAddress().address, 9n * D, { height: fake.state.height - 10 });
    await wallet.refresh();
    fake.state.blockchairMissing.add(id);
    const flow = wallet.newSendFlow();
    const r = await flow.prepare({ recipient: mainnetAddress(), amount: '1' });
    expect(r.step).toBe('error');
    expect((r as { message: string }).message).toMatch(/did not agree/);
    expect(fake.state.pushes).toHaveLength(0);
  });

  it('when Blockchair cannot be reached the send still works, from BlockCypher\'s hash-checked copy', async () => {
    const { wallet, fake, pub } = await setup({ fresh: true });
    const id = fake.fund(wallet.receiveAddress().address, 9n * D, { height: fake.state.height - 10 });
    await wallet.refresh();
    fake.state.blockchairDown = true;
    const flow = wallet.newSendFlow();
    expect((await flow.prepare({ recipient: mainnetAddress(), amount: '1' })).step).toBe('review');
    expect(pub.independentlySeen(id)).toBe(false);
  });
});

describe('free public service in the wallet: budget', () => {
  it('a used-up hourly allowance: nothing is sent, and the plain sentence says when it resumes', async () => {
    const store = memBudget();
    const now = Date.now();
    store.v = JSON.stringify({ v: 1, t: Array.from({ length: 100 }, (_, k) => now - 600_000 + k) });
    const { wallet, fake } = await setup({ fresh: true, budget: store });
    const s = await wallet.refresh();
    expect(s.status).toBe('error');
    expect(s.error).toMatch(/^Paused to stay within the free service's limits\. Resumes at \d{1,2}:\d{2}/);
    expect(bc(fake)).toBe(0);
    // Receiving still works: the address is made on this device.
    expect(wallet.receiveAddress().address).toMatch(/^D/);
  });

  it('a refresh that the remaining allowance cannot cover is not started', async () => {
    const store = memBudget();
    const now = Date.now();
    store.v = JSON.stringify({ v: 1, t: Array.from({ length: 97 }, (_, k) => now - 600_000 + k) });
    const { wallet, fake } = await setup({ fresh: true, budget: store });
    const s = await wallet.refresh();
    expect(s.error).toMatch(/^Paused/);
    expect(bc(fake)).toBe(0);
  });

  it('HTTP 429 from the service pauses it', async () => {
    const { wallet, fake } = await setup({ fresh: true });
    fake.state.bc429 = true;
    const s = await wallet.refresh();
    expect(s.error).toMatch(/Paused to stay within the free service's limits/);
    expect(wallet.publicBudget()?.pausedUntil).toBeGreaterThan(Date.now());
  });
});

describe('free public service in the wallet: what changes and what does not', () => {
  it('confirmations are "reported by server": no check runs even when the device could verify', async () => {
    const { wallet, fake } = await setup({ fresh: true, verification: true });
    fake.fund(wallet.receiveAddress().address, 3n * D, { height: fake.state.height - 3 });
    const s = await wallet.refresh();
    expect(s.status).toBe('ready');
    expect(s.verifyActive).toBe(false);
    expect(Object.keys(s.verification)).toHaveLength(0);
  });

  it('"New address" stays within the small gap', async () => {
    const { wallet } = await setup({ fresh: true });
    await wallet.refresh();
    let r = wallet.nextReceiveAddress();
    for (let k = 0; k < 10; k++) r = wallet.nextReceiveAddress();
    expect(r.atLimit).toBe(true);
    expect(r.address.index).toBe(FREE_RECEIVE_GAP - 1);
  });

  it('no fee estimate is shown from the default rate', async () => {
    const { wallet } = await setup({ fresh: true });
    expect(await wallet.feeEstimates()).toBeUndefined();
  });

  // 0.17.0 (deliberate change): the pool adds SoChain and Dogechain.com, and SoChain's test network is the
  // practice network's fallback. No other outside host.
  it('the connection policy lists the free services\' origins, and no other host', () => {
    expect(publicServiceFor('mainnet')).toBe(true);
    expect(publicServiceFor('testnet')).toBe(false);
    expect(practiceFreeFor('testnet')).toBe(true);
    const m = enableMainnet(defaultSettings(), MAINNET_CONFIRM_PHRASE);
    if (!m.ok) throw new Error('x');
    expect(endpointOrigins(withEndpoints(m.settings, 'mainnet', [PUBLIC_SERVICE_URL], 1))).toEqual(['https://api.blockcypher.com', 'https://sochain.com', 'https://dogechain.com', 'https://api.blockchair.com']);
    expect(publicOrigins()).toEqual(['https://sochain.com', 'https://dogechain.com', 'https://api.blockcypher.com', 'https://api.blockchair.com']);
    expect(publicOrigins('testnet')).toEqual(['https://sochain.com']);
    expect(PRACTICE_FREE_URL).toBe('https://sochain.com/api/v3/DOGETEST');
    expect(endpointOrigins(withEndpoints(defaultSettings(), 'testnet', [PRACTICE_FREE_URL!], 1))).toEqual(['https://sochain.com']);
    expect(isPublicUrl(PRACTICE_FREE_URL!)).toBe(true);
  });

  it('the paused sentence', () => {
    const now = Date.parse('2026-11-28T12:00:00');
    expect(pausedText(Date.parse('2026-11-28T15:00:00'), now)).toMatch(/^Paused to stay within the free service's limits\. Resumes at 3:00\s?PM\.$/);
  });
});
