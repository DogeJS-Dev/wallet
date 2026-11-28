/**
 * The verification Web Worker (0.3.0). It only computes: merkle proofs, header hashes, scrypt
 * proof of work and the AuxPoW checks, with @dogejs/node/verify, on data the page sends it. It
 * makes no network request, touches no storage and holds no secret. The page fetches everything
 * under its own Content-Security-Policy (a worker started from a static file gets no policy from
 * the page's meta tag, so it is kept free of any network code instead).
 *
 * Built by build.mjs as verify-worker-<hash>.js, listed with its SHA-256 in sw.js (pinned like
 * every app file) and in the app bundle, which checks the hash before starting it.
 */
import { handleWorkerMessage } from '../lib/verify/protocol.js';

interface WorkerScope {
  onmessage: ((ev: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
}

const scope = globalThis as unknown as WorkerScope;
scope.onmessage = (ev: MessageEvent) => handleWorkerMessage(ev.data, (m) => scope.postMessage(m));
