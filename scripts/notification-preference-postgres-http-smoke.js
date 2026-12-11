"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { createRuntimeDatabaseAdapter } = require("../backend/database");

const repoRoot = path.join(__dirname, "..");
const port = 39800 + (process.pid % 150);
const baseUrl = `http://127.0.0.1:${port}`;
const suffix = randomUUID();
const firstUserId = `notification-http-a-${suffix}`;
const secondUserId = `notification-http-b-${suffix}`;
let backend;
let backendOutput = "";

async function waitForBackend() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // 後端可能還在啟動。
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Backend did not become healthy.\n${backendOutput}`);
}

async function createSession(userId) {
  const response = await fetch(`${baseUrl}/api/auth/dev-session`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return JSON.parse(text).token;
}

async function requestPreference(token, init = {}) {
  const response = await fetch(`${baseUrl}/api/notification-preferences`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  return { response, payload: text ? JSON.parse(text) : null };
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  try {
    await database.query(`
      INSERT INTO users (id, login_name, display_name, status, created_at, updated_at)
      VALUES
        ($1, $2, 'Notification HTTP A', 'active', now(), now()),
        ($3, $4, 'Notification HTTP B', 'active', now(), now())
    `, [firstUserId, `notification-http-a-${suffix}`, secondUserId, `notification-http-b-${suffix}`]);
    await database.query(`
      INSERT INTO user_roles (id, user_id, role, status, granted_at)
      VALUES
        ($1, $2, 'customer', 'active', now()),
        ($3, $4, 'customer', 'active', now())
    `, [`notification-role-a-${suffix}`, firstUserId, `notification-role-b-${suffix}`, secondUserId]);

    backend = spawn(process.execPath, [path.join(repoRoot, "backend", "server.js")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        AUTH_DEV_MODE: "true",
        AUTH_PROFILE_READ_RUNTIME: "postgres",
        AUTH_SESSION_SECRET: "notification-preference-http-smoke-secret",
        PAYMENT_RECONCILIATION_ENABLED: "false",
        SETTLEMENT_SCHEDULER_ENABLED: "false",
        PICKUP_EXPIRATION_SCHEDULER_ENABLED: "false",
      },
      windowsHide: true,
    });
    backend.stdout.on("data", (chunk) => { backendOutput += chunk; });
    backend.stderr.on("data", (chunk) => { backendOutput += chunk; });

    await waitForBackend();
    const firstToken = await createSession(firstUserId);

    const unauthenticatedGet = await requestPreference(null);
    assert.equal(unauthenticatedGet.response.status, 401);
    const unauthenticatedPatch = await requestPreference(null, {
      method: "PATCH",
      body: JSON.stringify({ orderNotificationsEnabled: false }),
    });
    assert.equal(unauthenticatedPatch.response.status, 401);

    const initial = await requestPreference(firstToken);
    assert.equal(initial.response.status, 200);
    assert.deepEqual(initial.payload, { orderNotificationsEnabled: true });

    for (const body of [null, {}, { orderNotificationsEnabled: null }, { orderNotificationsEnabled: 0 }, { orderNotificationsEnabled: "false" }]) {
      const invalid = await requestPreference(firstToken, { method: "PATCH", body: JSON.stringify(body) });
      assert.equal(invalid.response.status, 400, JSON.stringify(body));
      assert.deepEqual(invalid.payload, { error: "invalid_order_notifications_enabled" });
    }
    assert.deepEqual((await requestPreference(firstToken)).payload, { orderNotificationsEnabled: true });

    const disabled = await requestPreference(firstToken, {
      method: "PATCH",
      body: JSON.stringify({ orderNotificationsEnabled: false, userId: secondUserId }),
    });
    assert.equal(disabled.response.status, 200);
    assert.deepEqual(disabled.payload, { orderNotificationsEnabled: false });
    const rowsAfterDisable = await database.query(
      "SELECT id, order_notifications_enabled FROM users WHERE id = ANY($1::text[]) ORDER BY id",
      [[firstUserId, secondUserId]]
    );
    const valueById = Object.fromEntries(rowsAfterDisable.rows.map((row) => [row.id, row.order_notifications_enabled]));
    assert.equal(valueById[firstUserId], false);
    assert.equal(valueById[secondUserId], true);
    assert.deepEqual((await requestPreference(firstToken)).payload, { orderNotificationsEnabled: false });

    const enabled = await requestPreference(firstToken, {
      method: "PATCH",
      body: JSON.stringify({ orderNotificationsEnabled: true }),
    });
    assert.equal(enabled.response.status, 200);
    assert.deepEqual(enabled.payload, { orderNotificationsEnabled: true });
    assert.deepEqual((await requestPreference(firstToken)).payload, { orderNotificationsEnabled: true });

    console.log("Notification preference PostgreSQL HTTP proof passed.");
  } finally {
    if (backend && backend.exitCode == null) backend.kill();
    await database.query("DELETE FROM users WHERE id = ANY($1::text[])", [[firstUserId, secondUserId]]);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
