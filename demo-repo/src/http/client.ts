import { RetryBudget } from "./retry.ts";

export interface HttpClientOptions {
  baseUrl: string;
  /** The number of retries allowed each minute, for all requests. */
  retriesPerMinute?: number;
}

/** A small fetch wrapper. It retries 5xx responses in the limit of a retry budget. */
export class HttpClient {
  readonly #baseUrl: string;
  readonly #budget: RetryBudget;

  constructor(options: HttpClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/$/, "");
    this.#budget = new RetryBudget({ maxRetries: options.retriesPerMinute ?? 10, windowMs: 60_000 });
  }

  async get(path: string): Promise<Response> {
    for (;;) {
      const res = await fetch(`${this.#baseUrl}${path}`);
      if (res.status < 500 || !this.#budget.tryAcquire()) {
        return res;
      }
    }
  }
}
