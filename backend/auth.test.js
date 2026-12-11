// 驗證 session/CSRF 共用密鑰的最低長度與預設值防呆。

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAuthToken } = require("./auth");

function withAuthSecret(value, fn) {
  const previous = process.env.AUTH_SESSION_SECRET;
  if (value == null) delete process.env.AUTH_SESSION_SECRET;
  else process.env.AUTH_SESSION_SECRET = value;
  try {
    return fn();
  } finally {
    if (previous == null) delete process.env.AUTH_SESSION_SECRET;
    else process.env.AUTH_SESSION_SECRET = previous;
  }
}

test("rejects a secret shorter than 32 characters", () => {
  withAuthSecret("a".repeat(31), () => {
    assert.throws(() => createAuthToken({ id: "user-1", roles: ["customer"] }), /at least 32/);
  });
});

test("rejects the committed .env.example placeholder value, even at full length", () => {
  withAuthSecret("replace_with_backend_session_secret_at_least_32_random_chars", () => {
    assert.throws(() => createAuthToken({ id: "user-1", roles: ["customer"] }), /placeholder/);
  });
});

test("accepts a real random secret of sufficient length", () => {
  withAuthSecret("b".repeat(32), () => {
    assert.doesNotThrow(() => createAuthToken({ id: "user-1", roles: ["customer"] }));
  });
});
