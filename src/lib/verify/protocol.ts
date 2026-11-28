/**
 * How the page talks to the verification worker. The page does all network requests (under the
 * page's strict Content-Security-Policy); the worker only computes (scrypt, hashes) on data it is
 * given. Messages: `{ id, job }` -> `{ id, ok: true, result }` or `{ id, ok: false, error }`, plus
 * `{ id, job: { kind: 'reset' } }` to drop the worker's state on lock.
 */

import { runJob, type ChainRequest, type InclusionRequest, type InclusionResult } from './engine.js';
import { WORKER_TIMEOUT_MS } from './policy.js';
import type { VerifyHeaderChainResult } from '@dogejs/node/verify';

/** Omit that keeps a union a union. */
export type InclusionJob = InclusionRequest extends infer T ? (T extends unknown ? Omit<T, 'kind'> : never) : never;

export interface Verifier {
  inclusion(req: InclusionJob): Promise<InclusionResult>;
  chain(req: Omit<ChainRequest, 'kind'>): Promise<VerifyHeaderChainResult>;
  /** Drop pending jobs and any worker-side state. */
  reset(): void;
  /** Stop the worker for good. */
  dispose(): void;
}

/** The part of a Worker this code uses (a fake in tests). */
export interface WorkerLike {
  postMessage(message: unknown): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  terminate(): void;
}

export class VerifierError extends Error {
  readonly kind: 'worker' | 'timeout' | 'reset';
  constructor(kind: 'worker' | 'timeout' | 'reset', message: string) {
    super(message);
    this.name = 'VerifierError';
    this.kind = kind;
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Runs jobs in a Web Worker. One job at a time is enough: the page queues checks. */
export class WorkerVerifier implements Verifier {
  readonly #make: () => WorkerLike | Promise<WorkerLike>;
  readonly #timeout: number;
  #worker: Promise<WorkerLike> | undefined;
  #next = 1;
  readonly #pending = new Map<number, Pending>();

  constructor(make: () => WorkerLike | Promise<WorkerLike>, timeoutMs = WORKER_TIMEOUT_MS) {
    this.#make = make;
    this.#timeout = timeoutMs;
  }

  #get(): Promise<WorkerLike> {
    if (!this.#worker) {
      this.#worker = Promise.resolve()
        .then(() => this.#make())
        .then((w) => {
          w.onmessage = (ev) => this.#onMessage(ev.data);
          w.onerror = () => this.#failAll(new VerifierError('worker', 'The verification worker stopped with an error.'));
          return w;
        });
      this.#worker.catch(() => (this.#worker = undefined));
    }
    return this.#worker;
  }

  #onMessage(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const m = data as { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
    if (typeof m.id !== 'number') return;
    const p = this.#pending.get(m.id);
    if (!p) return;
    this.#pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok === true) p.resolve(m.result);
    else p.reject(new VerifierError('worker', typeof m.error === 'string' ? m.error : 'The verification worker failed.'));
  }

  #failAll(e: Error): void {
    for (const [id, p] of this.#pending) {
      clearTimeout(p.timer);
      p.reject(e);
      this.#pending.delete(id);
    }
  }

  async #run<T>(job: object): Promise<T> {
    const w = await this.#get();
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new VerifierError('timeout', 'The check took too long.'));
        // A stuck worker is replaced on the next job.
        this.#drop();
      }, this.#timeout);
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      w.postMessage({ id, job });
    });
  }

  #drop(): void {
    const w = this.#worker;
    this.#worker = undefined;
    void w?.then((x) => x.terminate()).catch(() => undefined);
  }

  inclusion(req: InclusionJob): Promise<InclusionResult> {
    return this.#run({ ...req, kind: 'inclusion' });
  }

  chain(req: Omit<ChainRequest, 'kind'>): Promise<VerifyHeaderChainResult> {
    return this.#run({ ...req, kind: 'chain' });
  }

  reset(): void {
    this.#failAll(new VerifierError('reset', 'Stopped.'));
    if (this.#worker) void this.#worker.then((w) => w.postMessage({ id: 0, job: { kind: 'reset' } })).catch(() => undefined);
  }

  dispose(): void {
    this.#failAll(new VerifierError('reset', 'Stopped.'));
    this.#drop();
  }
}

/** Same jobs on the calling thread. For tests and Node tools only: the app always uses the worker. */
export class InlineVerifier implements Verifier {
  jobs = 0;
  async inclusion(req: InclusionJob): Promise<InclusionResult> {
    this.jobs++;
    return runJob({ ...req, kind: 'inclusion' } as InclusionRequest) as InclusionResult;
  }
  async chain(req: Omit<ChainRequest, 'kind'>): Promise<VerifyHeaderChainResult> {
    this.jobs++;
    return runJob({ ...req, kind: 'chain' }) as VerifyHeaderChainResult;
  }
  reset(): void {}
  dispose(): void {}
}

/** The worker side of the protocol, separated from `self` so tests can drive it with a fake. */
export function handleWorkerMessage(data: unknown, post: (m: unknown) => void): void {
  const m = data as { id?: unknown; job?: { kind?: unknown } } | null;
  if (!m || typeof m.id !== 'number' || !m.job || typeof m.job !== 'object') return;
  if (m.job.kind === 'reset') return;
  try {
    const result = runJob(m.job as never);
    post({ id: m.id, ok: true, result });
  } catch (e) {
    post({ id: m.id, ok: false, error: e instanceof Error ? e.message : 'failed' });
  }
}
