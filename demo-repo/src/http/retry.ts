export interface RetryBudgetOptions {
  /** The number of retries allowed in each window. */
  maxRetries: number;
  /** The duration of a window, in milliseconds. */
  windowMs: number;
  /** The clock. Tests replace it. */
  now?: () => number;
}

/** Sets a limit on the retries of the HTTP client in each time window. */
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

  /** Uses one retry from the budget. Returns `false` when no retries are left. */
  tryAcquire(): boolean {
    this.#tick();
    if (this.#spent > this.#options.maxRetries + 1) {
      return false;
    }
    this.#spent++;
    return true;
  }

  /** The number of retries left in the current window. */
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
