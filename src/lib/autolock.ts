/**
 * Auto-lock: locks after `timeoutMs` without user activity, and (optionally) as soon as the page is
 * hidden (tab switched, app sent to background, screen locked). Timers are injectable for tests.
 */

export interface AutoLockOptions {
  timeoutMs: number;
  lockOnHide: boolean;
  onLock: (reason: 'idle' | 'hidden') => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export class AutoLock {
  #o: Required<AutoLockOptions>;
  #handle: unknown;
  #running = false;

  constructor(o: AutoLockOptions) {
    if (!(o.timeoutMs > 0) || !Number.isFinite(o.timeoutMs)) throw new RangeError('timeoutMs must be positive');
    this.#o = {
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      ...o,
    };
  }

  get running(): boolean {
    return this.#running;
  }

  /** Starts (or restarts) the idle timer. Call after unlocking. */
  start(): void {
    this.#running = true;
    this.#arm();
  }

  /** User activity (key press, pointer, scroll): pushes the deadline back. */
  activity(): void {
    if (this.#running) this.#arm();
  }

  /** Page visibility changed. */
  visibility(hidden: boolean): void {
    if (this.#running && hidden && this.#o.lockOnHide) this.#fire('hidden');
  }

  /** Changes the settings while running. */
  configure(timeoutMs: number, lockOnHide: boolean): void {
    if (!(timeoutMs > 0)) throw new RangeError('timeoutMs must be positive');
    this.#o = { ...this.#o, timeoutMs, lockOnHide };
    if (this.#running) this.#arm();
  }

  stop(): void {
    this.#running = false;
    if (this.#handle !== undefined) this.#o.clearTimer(this.#handle);
    this.#handle = undefined;
  }

  #arm(): void {
    if (this.#handle !== undefined) this.#o.clearTimer(this.#handle);
    this.#handle = this.#o.setTimer(() => this.#fire('idle'), this.#o.timeoutMs);
  }

  #fire(reason: 'idle' | 'hidden'): void {
    if (!this.#running) return;
    this.stop();
    this.#o.onLock(reason);
  }
}
