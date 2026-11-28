#!/usr/bin/env node
// FAKE ESPLORA SERVER FOR TESTS ONLY. Not a Dogecoin node, not an indexer, holds no real coins.
//
// Serves the subset of the Esplora REST API that @dogejs/backends uses, for TESTNET, from an
// in-memory list of transactions. Coins are created out of thin air by /__fake/fund. Broadcasts
// are decoded and verified with @dogejs/core (signatures against the spent outputs, inputs exist
// and are unspent, outputs <= inputs) and recorded, so the test can check that exactly one valid
// transaction arrived.
//
// Usage: node e2e/fake-esplora.mjs <port> [--genesis testnet|mainnet] [--mirror http://127.0.0.1:<port>] [--hang]
//   --genesis mainnet: a WRONG-NETWORK server: it answers /block-height/0 with the mainnet genesis
//                      hash (everything else is the same testnet data). The wallet must refuse it.
//   --mirror URL:      a second server that forwards every Esplora request to URL (an honest copy),
//                      until POST /__fake/disagree {"on":true}: then it hides the newest transaction
//                      from address histories and UTXO lists, so the two servers disagree.
// Test controls (clearly not Esplora): POST /__fake/fund {"address","koinu","auxpow"?}, POST /__fake/mine,
// POST /__fake/reorg (newest block's transactions go back to the mempool), GET /__fake/broadcasts,
// GET /__fake/external-address, GET /__fake/stats, POST /__fake/disagree (mirror only),
// POST /__fake/lie {"mode","txid"} (0.3.0, see below), GET /__fake/blocks.
//
// 0.3.0: the blocks are REAL headers of a small self-mined chain under REGTEST proof-of-work rules
// (nBits 0x207fffff, scrypt checked; every third block merged-mined with a genuine AuxPoW built like
// Dogecoin Core's auxpow_tests.cpp CAuxpowBuilder), so the wallet's in-browser verification has real
// work to check. A production wallet (testnet rules) must refuse these headers (target above the
// testnet limit); the test build (--test-rules regtest-for-testnet) accepts them.
// Extra electrs-doge routes: GET /block-height/:h, /block/:hash/header, /blocks/tip/hash,
// /tx/:txid/merkleblock-proof, /tx/:txid/merkle-proof.
// Lies (only for the transaction "txid", and for the headers ABOVE its block):
//   wrong-root, other-tx, truncate, oversized, withhold   (its merkle proof)
//   header-swap  (a later block's header is replaced by another real header)
//   bad-link     (the later blocks are a separate chain that does not point back)
//   low-work     (the later blocks link correctly but miss their proof-of-work target)
//   strip-auxpow (headers and proof without the AuxPoW data)

import { createServer } from 'node:http';
import {
  HDNode,
  addressToScript,
  decodeTransaction,
  encodeTransactionHex,
  getTxid,
  mainnet,
  scriptToAddress,
  testnet,
  verifyTransaction,
} from '@dogejs/core';
import { GENESIS_HASHES } from '@dogejs/backends';
import {
  ByteWriter,
  MERGED_MINING_HEADER,
  bigIntToHash,
  buildPartialMerkleTree,
  bytesToHex,
  checkMerkleBranch,
  compactToTarget,
  getExpectedIndex,
  hashToBigInt,
  hashToHex,
  headerHash,
  hexToHash,
  makeTransaction,
  makeVersion,
  merkleBranch,
  merkleRoot,
  powHash,
  serializeBlockHeader,
  serializeMerkleBlock,
  serializePureHeader,
} from '@dogejs/node';

const port = Number(process.argv[2] ?? 3333);
const argv = process.argv.slice(3);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const GENESIS = opt('--genesis') ?? 'testnet';
const MIRROR = opt('--mirror');
// 0.9.0: --addresses mainnet: funding, history and broadcasts use MAINNET addresses (with
// --genesis mainnet: a mainnet server for the mainnet re-auth test of "Pay many"). Default testnet.
const ADDR_NET = opt('--addresses') === 'mainnet' ? mainnet : testnet;
let disagree = false;
// 0.5.0: --hang (or POST /__fake/hang {"on":true}) makes every non-test request hang without an
// answer: a community server that does not answer in time.
let hang = argv.includes('--hang');
const txs = new Map(); // txid -> { hex, tx, status, seq }
let tip = 5000;
let lie = { mode: 'none', txid: '' };

// ---------------------------------------------------------------- the self-mined header chain
const BITS = 0x207fffff; // regtest powLimit compact (Dogecoin Core chainparams.cpp:446)
const ZERO32 = new Uint8Array(32);
const blocks = []; // index = height - FIRST
const FIRST = 4995;
let clock = Math.floor(Date.now() / 1000) - 3600;
const minedTo = (h, ok = true) => {
  const target = compactToTarget(h.bits).target;
  for (let nonce = 0; ; nonce++) {
    const c = { ...h, nonce };
    if ((hashToBigInt(powHash(serializePureHeader(c))) <= target) === ok) return c;
  }
};
function pushData(d) {
  const w = new ByteWriter();
  if (d.length < 0x4c) w.u8(d.length);
  else w.u8(0x4c).u8(d.length);
  return w.bytes(d).finish();
}
/** A merged-mined header: our block (AuxPoW flag, chain ID 0x62) committed in a mined parent coinbase. */
function auxpowHeader(base) {
  const ourChainId = 0x62;
  const hgt = 3;
  const mmNonce = 7;
  const block = { ...base, version: makeVersion(4, ourChainId, true), nonce: 0 };
  const index = getExpectedIndex(mmNonce, ourChainId, hgt);
  const chainBranch = [0n, 1n, 2n].map((i) => bigIntToHash(i));
  const auxRoot = checkMerkleBranch(headerHash(serializePureHeader(block)), chainBranch, index).slice().reverse();
  const data = new ByteWriter().bytes(MERGED_MINING_HEADER).bytes(auxRoot).i32(1 << hgt).i32(mmNonce).finish();
  const coinbaseTx = makeTransaction({ version: 1, inputs: [{ prevHash: ZERO32, prevIndex: 0xffffffff, scriptSig: pushData(data), sequence: 0xffffffff, witness: [] }], outputs: [], locktime: 0 });
  const parent = minedTo({ version: makeVersion(5, 42), prevHash: ZERO32, merkleRoot: merkleRoot([coinbaseTx.txid]).root, time: base.time, bits: base.bits, nonce: 0 });
  return { ...block, auxpow: { coinbaseTx, parentHash: headerHash(serializePureHeader(parent)), merkleBranch: merkleBranch([coinbaseTx.txid], 0), index: 0, chainMerkleBranch: chainBranch, chainIndex: index, parentBlock: parent } };
}
function makeBlock(height, prevHash, txids, opts = {}) {
  const ids = txids.length ? txids : [hex(crypto.getRandomValues(new Uint8Array(32)))];
  const base = { version: makeVersion(4, 0x62), prevHash, merkleRoot: merkleRoot(ids.map((t) => hexToHash(t))).root, time: clock++, bits: BITS, nonce: 0 };
  const header = opts.auxpow ?? height % 3 === 0 ? auxpowHeader(base) : minedTo(base, opts.badPow !== true);
  return { height, header, hex: bytesToHex(serializeBlockHeader(header)), pure: bytesToHex(serializePureHeader(header)), hash: hashToHex(headerHash(serializePureHeader(header))), txids: ids };
}
function pushBlock(txids, opts) {
  const prev = blocks.length ? hexToHash(blocks[blocks.length - 1].hash) : crypto.getRandomValues(new Uint8Array(32));
  const b = makeBlock(FIRST + blocks.length, prev, txids, opts);
  blocks.push(b);
  tip = b.height;
  return b;
}
const blockByHash = (hash) => blocks.find((b) => b.hash === hash);
const blockOfTx = (txid) => blocks.find((b) => b.txids.includes(txid));
const sideBlocks = new Map(); // hash -> block (lies: bad-link / low-work chains)
function sideAt(height) {
  const base = blockOfTx(lie.txid);
  if (!base || height <= base.height) return undefined;
  const key = `${lie.mode}:${base.hash}`;
  if (!sideBlocks.has(key)) sideBlocks.set(key, []);
  const list = sideBlocks.get(key);
  while (list.length < height - base.height) {
    const prev = list.length ? hexToHash(list[list.length - 1].hash) : lie.mode === 'bad-link' ? crypto.getRandomValues(new Uint8Array(32)) : hexToHash(base.hash);
    list.push(makeBlock(base.height + list.length + 1, prev, [], { badPow: lie.mode === 'low-work', auxpow: false }));
  }
  return list[height - base.height - 1];
}
function findSide(hash) {
  for (const list of sideBlocks.values()) for (const b of list) if (b.hash === hash) return b;
  return undefined;
}
const lieAbove = (height) => {
  const base = blockOfTx(lie.txid);
  return base && height > base.height;
};
function proofHex(b, txid) {
  const lying = lie.txid === txid;
  let leaves = b.txids.map((t) => hexToHash(t));
  let match = b.txids.map((t) => t === txid);
  // other-tx: a correct proof, but for the other transaction in the block (the root still matches).
  if (lying && lie.mode === 'other-tx') match = b.txids.map((t) => t !== txid);
  // wrong-root: our transaction, but under a tree whose root is not the header's.
  if (lying && lie.mode === 'wrong-root') leaves = leaves.map((l, i) => (b.txids[i] === txid ? l : new Uint8Array(32).fill(3)));
  const tree = buildPartialMerkleTree(leaves, match);
  const treeHex = bytesToHex(serializeMerkleBlock({ header: b.header, tree })).slice(b.hex.length);
  const hdrHex = lie.mode === 'strip-auxpow' && (lying || lieAbove(b.height)) ? b.pure : b.hex;
  let out = hdrHex + treeHex;
  if (lying && lie.mode === 'truncate') out = out.slice(0, out.length - 12);
  if (lying && lie.mode === 'oversized') out = out + '00'.repeat(150_000);
  return out;
}
function electrumProof(b, txid) {
  const leaves = b.txids.map((t) => hexToHash(t));
  const pos = b.txids.indexOf(txid);
  return { block_height: b.height, merkle: merkleBranch(leaves, pos).map(hashToHex), pos };
}
let seq = 0;
const broadcasts = [];
const stats = { requests: 0, byRoute: {}, addresses: {} };
const hex = (b) => Buffer.from(b).toString('hex');
for (let h = FIRST; h <= 5000; h++) pushBlock([]);
// A recipient that is not in the wallet under test (fixed throwaway phrase, testnet).
const EXTERNAL = HDNode.fromMnemonic('zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong', { network: testnet }).derive("m/44'/1'/0'/0/0").toAddress();

function addTx(rawHex, status) {
  const tx = decodeTransaction(rawHex);
  const txid = getTxid(tx);
  txs.set(txid, { hex: rawHex, tx, status, seq: seq++ });
  return txid;
}

function spentBy(txid, vout) {
  for (const [id, e] of txs) if (e.tx.inputs.some((i) => i.txid === txid && i.vout === vout)) return id;
  return undefined;
}

function statusJson(s) {
  return s.confirmed ? { confirmed: true, block_height: s.height, block_hash: s.hash, block_time: s.time } : { confirmed: false };
}

function confirmIn(b, ids) {
  for (const id of ids) {
    const e = txs.get(id);
    if (e) e.status = { confirmed: true, height: b.height, hash: b.hash, time: b.header.time };
  }
}

function txJson(txid, e) {
  let inSum = 0n;
  let known = true;
  for (const i of e.tx.inputs) {
    const p = txs.get(i.txid)?.tx.outputs[i.vout];
    if (p) inSum += p.value;
    else known = false;
  }
  const outSum = e.tx.outputs.reduce((s, o) => s + o.value, 0n);
  return {
    txid,
    version: e.tx.version,
    locktime: e.tx.locktime,
    vin: e.tx.inputs.map((i) => {
      const p = txs.get(i.txid)?.tx.outputs[i.vout];
      let paddr;
      try {
        paddr = p ? scriptToAddress(p.script, ADDR_NET) : undefined;
      } catch {}
      return {
        txid: i.txid,
        vout: i.vout,
        is_coinbase: false,
        scriptsig: hex(i.scriptSig),
        sequence: i.sequence,
        // Like electrs-doge: the spent output when the index knows it, else null.
        prevout: p ? { scriptpubkey: hex(p.script), scriptpubkey_type: 'p2pkh', ...(paddr ? { scriptpubkey_address: paddr } : {}), value: '__BIG__' + p.value } : null,
      };
    }),
    vout: e.tx.outputs.map((o) => {
      let address;
      try {
        address = scriptToAddress(o.script, ADDR_NET);
      } catch {}
      return { scriptpubkey: hex(o.script), scriptpubkey_type: 'p2pkh', ...(address ? { scriptpubkey_address: address } : {}), value: '__BIG__' + o.value };
    }),
    ...(known ? { fee: '__BIG__' + (inSum - outSum) } : {}),
    status: statusJson(e.status),
  };
}

// JSON with exact integers (values are bigint koinu).
const json = (v) => JSON.stringify(v).replace(/"__BIG__(\d+)"/g, '$1');

function addressTxs(address) {
  const script = hex(addressToScript(address, ADDR_NET));
  const hits = [];
  for (const [id, e] of txs) {
    const pays = e.tx.outputs.some((o) => hex(o.script) === script);
    const spends = e.tx.inputs.some((i) => {
      const p = txs.get(i.txid)?.tx.outputs[i.vout];
      return p && hex(p.script) === script;
    });
    if (pays || spends) hits.push([id, e]);
  }
  hits.sort(([, a], [, b]) => {
    const ha = a.status.confirmed ? a.status.height : Infinity;
    const hb = b.status.confirmed ? b.status.height : Infinity;
    return ha !== hb ? hb - ha : b.seq - a.seq;
  });
  return hits;
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
  res.end(body);
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const p = url.pathname;
  stats.requests++;
  const route = p.replace(/[0-9a-f]{64}/g, ':txid').replace(/\/address\/[^/]+/, '/address/:a');
  const am = p.match(/^\/address\/([^/]+)/);
  if (am) stats.addresses[am[1]] = (stats.addresses[am[1]] ?? 0) + 1;
  stats.byRoute[`${req.method} ${route}`] = (stats.byRoute[`${req.method} ${route}`] ?? 0) + 1;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, accept' });
    return res.end();
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    try {
      let m;
      if (req.method === 'POST' && p === '/__fake/hang') {
        hang = JSON.parse(body || '{}').on === true;
        return send(res, 200, JSON.stringify({ hang }));
      }
      if (hang && !p.startsWith('/__fake/')) {
        setTimeout(() => res.destroy(), 60_000);
        return;
      }
      if (req.method === 'GET' && p === '/block-height/0') return send(res, 200, GENESIS_HASHES[GENESIS], 'text/plain');
      if (MIRROR && req.method === 'POST' && p === '/__fake/disagree') {
        disagree = JSON.parse(body || '{}').on === true;
        return send(res, 200, JSON.stringify({ disagree }));
      }
      if (MIRROR && req.method === 'GET' && p === '/__fake/stats') return send(res, 200, JSON.stringify(stats));
      if (MIRROR && !p.startsWith('/__fake/')) {
        const up = await fetch(MIRROR + req.url, { method: req.method, ...(req.method === 'POST' ? { body } : {}) });
        let text = await up.text();
        if (disagree && up.ok && /^\/address\/[^/]+\/(txs|utxo)$/.test(p)) {
          // Hide the newest transaction from this address's history and coins.
          const list = JSON.parse(text.replace(/:(\d{16,})/g, ':"__BIG__$1"'));
          if (Array.isArray(list) && list.length > 0) {
            const hideTxid = p.endsWith('/txs') ? list[0].txid : [...list].sort((a, b) => (b.status.block_height ?? 1e9) - (a.status.block_height ?? 1e9))[0].txid;
            text = json(list.filter((x) => x.txid !== hideTxid));
          }
        }
        res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'text/plain', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
        return res.end(text);
      }
      if (req.method === 'GET' && p === '/blocks/tip/height') return send(res, 200, String(tip), 'text/plain');
      if (req.method === 'GET' && p === '/blocks/tip/hash') return send(res, 200, blocks[blocks.length - 1].hash, 'text/plain');
      if (req.method === 'GET' && (m = p.match(/^\/block-height\/(\d+)$/))) {
        const h = Number(m[1]);
        if ((lie.mode === 'bad-link' || lie.mode === 'low-work') && lieAbove(h) && h <= tip) return send(res, 200, sideAt(h).hash, 'text/plain');
        const b = blocks.find((x) => x.height === h);
        return b ? send(res, 200, b.hash, 'text/plain') : send(res, 404, 'Block not found', 'text/plain');
      }
      if (req.method === 'GET' && (m = p.match(/^\/block\/([0-9a-f]{64})\/header$/))) {
        const side = findSide(m[1]);
        if (side) return send(res, 200, side.hex, 'text/plain');
        const b = blockByHash(m[1]);
        if (!b) return send(res, 404, 'Block not found', 'text/plain');
        if (lie.mode === 'header-swap' && lieAbove(b.height)) return send(res, 200, blocks[0].hex, 'text/plain');
        if (lie.mode === 'strip-auxpow' && (lieAbove(b.height) || b.txids.includes(lie.txid))) return send(res, 200, b.pure, 'text/plain');
        return send(res, 200, b.hex, 'text/plain');
      }
      if (req.method === 'GET' && (m = p.match(/^\/tx\/([0-9a-f]{64})\/merkleblock-proof$/))) {
        const b = blockOfTx(m[1]);
        if (!b || (lie.mode === 'withhold' && lie.txid === m[1])) return send(res, 404, 'Transaction not found or is unconfirmed', 'text/plain');
        return send(res, 200, proofHex(b, m[1]), 'text/plain');
      }
      if (req.method === 'GET' && (m = p.match(/^\/tx\/([0-9a-f]{64})\/merkle-proof$/))) {
        const b = blockOfTx(m[1]);
        if (!b || (lie.mode === 'withhold' && lie.txid === m[1])) return send(res, 404, 'Transaction not found or is unconfirmed', 'text/plain');
        return send(res, 200, JSON.stringify(electrumProof(b, m[1])));
      }
      if (req.method === 'GET' && (m = p.match(/^\/address\/([1-9A-HJ-NP-Za-km-z]{25,64})\/utxo$/))) {
        const script = hex(addressToScript(m[1], ADDR_NET));
        const out = [];
        for (const [id, e] of txs)
          e.tx.outputs.forEach((o, vout) => {
            if (hex(o.script) === script && !spentBy(id, vout)) out.push({ txid: id, vout, status: statusJson(e.status), value: '__BIG__' + o.value });
          });
        return send(res, 200, json(out));
      }
      if (req.method === 'GET' && (m = p.match(/^\/address\/([1-9A-HJ-NP-Za-km-z]{25,64})\/txs$/))) {
        const hits = addressTxs(m[1]);
        const mem = hits.filter(([, e]) => !e.status.confirmed).slice(0, 50);
        const conf = hits.filter(([, e]) => e.status.confirmed).slice(0, 25);
        return send(res, 200, json([...mem, ...conf].map(([id, e]) => txJson(id, e))));
      }
      if (req.method === 'GET' && (m = p.match(/^\/address\/([1-9A-HJ-NP-Za-km-z]{25,64})\/txs\/chain\/([0-9a-f]{64})$/))) {
        const conf = addressTxs(m[1]).filter(([, e]) => e.status.confirmed);
        const i = conf.findIndex(([id]) => id === m[2]);
        return send(res, 200, json(conf.slice(i + 1, i + 26).map(([id, e]) => txJson(id, e))));
      }
      if (req.method === 'GET' && (m = p.match(/^\/tx\/([0-9a-f]{64})$/))) {
        const e = txs.get(m[1]);
        return e ? send(res, 200, json(txJson(m[1], e))) : send(res, 404, 'Transaction not found', 'text/plain');
      }
      if (req.method === 'GET' && (m = p.match(/^\/tx\/([0-9a-f]{64})\/hex$/))) {
        const e = txs.get(m[1]);
        return e ? send(res, 200, e.hex, 'text/plain') : send(res, 404, 'Transaction not found', 'text/plain');
      }
      if (req.method === 'GET' && p === '/fee-estimates') return send(res, 200, '{"1": 1.0, "6": 1.0}');
      if (req.method === 'POST' && p === '/tx') {
        const rawHex = body.trim().toLowerCase();
        const record = { hex: rawHex, at: Date.now() };
        broadcasts.push(record);
        let tx;
        try {
          tx = decodeTransaction(rawHex);
        } catch (e) {
          record.error = 'decode';
          return send(res, 400, 'TX decode failed', 'text/plain');
        }
        const txid = getTxid(tx);
        record.txid = txid;
        if (txs.has(txid)) return send(res, 400, 'sendrawtransaction RPC error: {"code":-27,"message":"txn-already-in-mempool"}', 'text/plain');
        const prevouts = [];
        for (const i of tx.inputs) {
          const prev = txs.get(i.txid)?.tx.outputs[i.vout];
          if (!prev || spentBy(i.txid, i.vout)) return send(res, 400, 'sendrawtransaction RPC error: {"code":-25,"message":"bad-txns-inputs-missingorspent"}', 'text/plain');
          prevouts.push({ script: prev.script, value: prev.value });
        }
        const v = verifyTransaction(tx, prevouts);
        record.valid = v.valid;
        const inSum = prevouts.reduce((s, x) => s + x.value, 0n);
        const outSum = tx.outputs.reduce((s, o) => s + o.value, 0n);
        record.fee = String(inSum - outSum);
        record.outputs = tx.outputs.map((o) => ({ address: scriptToAddress(o.script, ADDR_NET), koinu: String(o.value) }));
        if (!v.valid) return send(res, 400, 'sendrawtransaction RPC error: {"code":-26,"message":"mandatory-script-verify-flag-failed"}', 'text/plain');
        if (outSum > inSum) return send(res, 400, 'bad-txns-in-belowout', 'text/plain');
        addTx(rawHex, { confirmed: false });
        return send(res, 200, txid, 'text/plain');
      }
      // ---- test controls ----
      if (req.method === 'POST' && p === '/__fake/fund') {
        const { address, koinu } = JSON.parse(body);
        const tx = {
          version: 1,
          inputs: [{ txid: hex(crypto.getRandomValues(new Uint8Array(32))), vout: 0, scriptSig: Uint8Array.of(0x51), sequence: 0xffffffff }],
          outputs: [{ value: BigInt(koinu), script: addressToScript(address, ADDR_NET) }],
          locktime: 0,
        };
        const txid = addTx(encodeTransactionHex(tx), { confirmed: false });
        if (lie.txid === 'next') lie.txid = txid; // a lie set before the payment existed
        // A filler first (like a coinbase), then the payment: two transactions per funding block.
        const b = pushBlock([hex(crypto.getRandomValues(new Uint8Array(32))), txid], JSON.parse(body).auxpow === true ? { auxpow: true } : {});
        confirmIn(b, [txid]);
        return send(res, 200, JSON.stringify({ txid, tip, block: b.hash }));
      }
      if (req.method === 'POST' && p === '/__fake/mine') {
        const n = Math.max(1, Math.min(20, Number(JSON.parse(body || '{}').blocks ?? 1)));
        for (let i = 0; i < n; i++) {
          const ids = [...txs].filter(([, e]) => !e.status.confirmed).map(([id]) => id);
          confirmIn(pushBlock(ids), ids);
        }
        return send(res, 200, JSON.stringify({ tip }));
      }
      if (req.method === 'POST' && p === '/__fake/reorg') {
        // The newest block is replaced by an empty one... then the tip is lowered: its transactions are unconfirmed again.
        const moved = [];
        for (const [id, e] of txs) if (e.status.confirmed && e.status.height === tip) {
          e.status = { confirmed: false };
          moved.push(id);
        }
        blocks.pop();
        tip = blocks[blocks.length - 1].height;
        return send(res, 200, JSON.stringify({ tip, moved }));
      }
      if (req.method === 'GET' && p === '/__fake/broadcasts') return send(res, 200, JSON.stringify(broadcasts));
      if (req.method === 'POST' && p === '/__fake/lie') {
        const j = JSON.parse(body || '{}');
        lie = { mode: String(j.mode ?? 'none'), txid: String(j.txid ?? '') };
        return send(res, 200, JSON.stringify(lie));
      }
      if (req.method === 'GET' && p === '/__fake/blocks') return send(res, 200, JSON.stringify(blocks.map((b) => ({ height: b.height, hash: b.hash, auxpow: !!b.header.auxpow, txids: b.txids }))));
      if (req.method === 'GET' && p === '/__fake/external-address') return send(res, 200, JSON.stringify({ address: EXTERNAL }));
      if (req.method === 'GET' && p === '/__fake/stats') return send(res, 200, JSON.stringify(stats));
      return send(res, 404, 'not found', 'text/plain');
    } catch (e) {
      return send(res, 500, `fake server error: ${e.message}`, 'text/plain');
    }
  });
});

server.listen(port, '127.0.0.1', () => console.log(`FAKE esplora (testnet data, genesis ${GENESIS}${MIRROR ? `, mirror of ${MIRROR}` : ''}, test only) on http://127.0.0.1:${port}`));
