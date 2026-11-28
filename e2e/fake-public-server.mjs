#!/usr/bin/env node
// FAKE FREE PUBLIC SERVICES FOR TESTS ONLY (0.10.0). Not BlockCypher, not Blockchair, holds no coins.
//
// One local HTTP server that answers like BlockCypher's Dogecoin mainnet API under /v1/doge/main and
// like Blockchair's under /dogecoin, with the response shapes captured from the real services
// (backends/test/fake-public.mjs). CORS: Access-Control-Allow-Origin * (as the real ones);
// like the real ones, no rate-limit header is exposed to the page.
// Broadcasts are decoded and their signatures verified with @dogejs/core against the spent outputs
// before they are accepted.
//
// Usage: node e2e/fake-public-server.mjs <port>
// Test controls (clearly not the services' API):
//   POST /__fake/fund {"address","koinu","confirmations"?}   payment from outside to a mainnet address
//   POST /__fake/mine {"n"?}                                  confirm the mempool
//   POST /__fake/tamper {...}                                 set fake.state.tamper (e.g. {"utxoScript":"..."}), {} clears
//   POST /__fake/blockchair-missing {"txid"}                  Blockchair claims not to know a transaction
//   POST /__fake/429 {"on":true|false}                        every BlockCypher request answers HTTP 429
//   GET  /__fake/stats                                        request counts, pushes, log
import { createServer } from 'node:http';
import { decodeTransaction, verifyTransaction } from '@dogejs/core';
import { createFakePublic, txidOf } from './vendor/fake-public.mjs';

const port = Number(process.argv[2] ?? 8981);
const fake = createFakePublic({ time: Math.floor(Date.now() / 1000) });

const hexToBytes = (h) => Uint8Array.from(Buffer.from(h, 'hex'));

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });
}

createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, '');
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const body = req.method === 'POST' ? await readBody(req) : '';
    if (p.startsWith('/v1/doge/main')) {
      const rest = req.url.slice('/v1/doge/main'.length) || '/';
      if (req.method === 'POST' && rest.startsWith('/txs/push') && !fake.state.bc429) {
        // Signatures must verify against the outputs they spend.
        try {
          const hex = JSON.parse(body).tx;
          const tx = decodeTransaction(hex);
          const prevouts = tx.inputs.map((i) => {
            const o = fake.state.txs.get(i.txid)?.d.outputs[i.vout];
            if (!o) throw new Error('missing input');
            return { script: hexToBytes(o.script), value: o.value };
          });
          if (!verifyTransaction(tx, prevouts).valid) return send(res, 400, JSON.stringify({ error: 'Error validating transaction: Script was NOT verified successfully..' }));
        } catch {
          return send(res, 400, JSON.stringify({ error: 'Error validating transaction: Transaction missing input or output..' }));
        }
      }
      const r = fake.blockcypher(req.method, rest, body);
      return send(res, r.status, r.body);
    }
    if (p.startsWith('/dogecoin')) {
      const r = fake.blockchair(req.method, req.url.slice('/dogecoin'.length));
      return send(res, r.status, r.body);
    }
    if (req.method === 'POST' && p === '/__fake/fund') {
      const j = JSON.parse(body);
      const conf = j.confirmations ?? 6;
      const txid = fake.fund(j.address, BigInt(j.koinu), { height: conf === 0 ? null : fake.state.height - conf + 1 });
      return send(res, 200, JSON.stringify({ txid }));
    }
    if (req.method === 'POST' && p === '/__fake/mine') {
      fake.mine(JSON.parse(body || '{}').n ?? 1);
      return send(res, 200, JSON.stringify({ height: fake.state.height }));
    }
    if (req.method === 'POST' && p === '/__fake/tamper') {
      fake.state.tamper = JSON.parse(body || '{}');
      return send(res, 200, '{}');
    }
    if (req.method === 'POST' && p === '/__fake/blockchair-missing') {
      fake.state.blockchairMissing.add(JSON.parse(body).txid);
      return send(res, 200, '{}');
    }
    if (req.method === 'POST' && p === '/__fake/429') {
      fake.state.bc429 = JSON.parse(body).on === true;
      return send(res, 200, '{}');
    }
    if (req.method === 'GET' && p === '/__fake/stats') {
      return send(res, 200, JSON.stringify({ counts: fake.state.counts, height: fake.state.height, pushes: fake.state.pushes.map((h) => ({ txid: txidOf(h), hex: h })), log: fake.state.log.slice(-400) }));
    }
    if (p === '/') return send(res, 200, '{"fake":"public services"}');
    return send(res, 404, JSON.stringify({ error: 'not found' }));
  } catch (e) {
    return send(res, 500, JSON.stringify({ error: String(e && e.message) }));
  }
}).listen(port, '127.0.0.1');
