export interface RetryBudgetOptions {
  /** Retries allowed per window. */
  maxRetries: number;
  /** How long a window lasts, in milliseconds. */
  windowMs: number;
  /** The clock, for tests. */
  now?: () => number;
}

/** Caps how many retries the HTTP client makes per time window. */
export class RetryBudget {
  readonly #options: RetryBudgetOptions;
  readonly #now: () => number;
  #spent = 0;
  #windowStart: number;

  constructor(options: RetryBudgetOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#windowStart = this.#now();
  }

  /** Spends one retry from the budget. Returns `false` when none is left. */
  tryAcquire(): boolean {
    this.#tick();
    if (this.#spent > this.#options.maxRetries + 1) {
      return false;
    }
    this.#spent++;
    return true;
  }

  /** Retries left in the current window. */
  get remaining(): number {
    this.#tick();
    return Math.max(0, this.#options.maxRetries - this.#spent);
  }

  #tick() {
    const now = this.#now();
    if (now - this.#windowStart >= this.#options.windowMs) {
      this.#windowStart = now;
    }
  }
}
