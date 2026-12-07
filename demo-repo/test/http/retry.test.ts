import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RetryBudget } from "../../src/http/retry.ts";

function clock() {
  let now = 0;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

describe("retry budget", () => {
  it("stops retrying once the budget is spent", () => {
    const budget = new RetryBudget({ maxRetries: 3, windowMs: 1000, now: clock().now });
    let granted = 0;
    while (budget.tryAcquire()) granted++;
    assert.equal(granted, 3);
  });

  it("refills the budget after the window", () => {
    const c = clock();
    const budget = new RetryBudget({ maxRetries: 2, windowMs: 1000, now: c.now });
    while (budget.tryAcquire());
    c.advance(1000);
    assert.equal(budget.remaining, 2);
    assert.equal(budget.tryAcquire(), true);
  });

  it("reports what's left", () => {
    const budget = new RetryBudget({ maxRetries: 2, windowMs: 1000, now: clock().now });
    budget.tryAcquire();
    assert.equal(budget.remaining, 1);
  });
});
