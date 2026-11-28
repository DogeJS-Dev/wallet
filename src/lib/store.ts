/** A tiny state store: get, set (shallow merge), subscribe. */

export type Listener<T> = (state: T, previous: T) => void;

export class Store<T extends object> {
  #state: T;
  readonly #listeners = new Set<Listener<T>>();

  constructor(initial: T) {
    this.#state = initial;
  }

  get(): T {
    return this.#state;
  }

  set(patch: Partial<T>): void {
    const prev = this.#state;
    this.#state = { ...prev, ...patch };
    for (const l of [...this.#listeners]) l(this.#state, prev);
  }

  subscribe(l: Listener<T>): () => void {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  }
}
