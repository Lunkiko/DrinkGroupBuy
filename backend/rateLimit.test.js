"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createIpRateLimiter, formatLockoutMinutes } = require("./rateLimit");

test("locks a key out after maxAttempts failures within the window", () => {
  const limiter = createIpRateLimiter({ maxAttempts: 3, windowMs: 60_000, lockoutMs: 120_000 });
  assert.equal(limiter.getLockoutRemainingMs("ip1"), 0);

  limiter.recordAttempt("ip1");
  limiter.recordAttempt("ip1");
  assert.equal(limiter.getLockoutRemainingMs("ip1"), 0);

  limiter.recordAttempt("ip1");
  assert.ok(limiter.getLockoutRemainingMs("ip1") > 0);
});

test("keys are independent of each other", () => {
  const limiter = createIpRateLimiter({ maxAttempts: 1, windowMs: 60_000, lockoutMs: 120_000 });
  limiter.recordAttempt("ip1");
  assert.ok(limiter.getLockoutRemainingMs("ip1") > 0);
  assert.equal(limiter.getLockoutRemainingMs("ip2"), 0);
});

test("clear() removes the lockout for a key", () => {
  const limiter = createIpRateLimiter({ maxAttempts: 1, windowMs: 60_000, lockoutMs: 120_000 });
  limiter.recordAttempt("ip1");
  assert.ok(limiter.getLockoutRemainingMs("ip1") > 0);
  limiter.clear("ip1");
  assert.equal(limiter.getLockoutRemainingMs("ip1"), 0);
});

test("formatLockoutMinutes rounds up and never returns less than 1", () => {
  assert.equal(formatLockoutMinutes(1), 1);
  assert.equal(formatLockoutMinutes(60_000), 1);
  assert.equal(formatLockoutMinutes(60_001), 2);
});
