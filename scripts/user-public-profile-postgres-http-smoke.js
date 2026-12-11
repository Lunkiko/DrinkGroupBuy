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
const firstUserId = `profile-http-a-${suffix}`;
const secondUserId = `profile-http-b-${suffix}`;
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

async function requestProfile(token, init = {}) {
  const response = await fetch(`${baseUrl}/api/profile`, {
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
        ($1, $2, 'Profile HTTP A', 'active', now(), now()),
        ($3, $4, 'Profile HTTP B', 'active', now(), now())
    `, [firstUserId, `profile-http-a-${suffix}`, secondUserId, `profile-http-b-${suffix}`]);
    await database.query(`
      INSERT INTO user_roles (id, user_id, role, status, granted_at)
      VALUES
        ($1, $2, 'customer', 'active', now()),
        ($3, $4, 'customer', 'active', now())
    `, [`profile-role-a-${suffix}`, firstUserId, `profile-role-b-${suffix}`, secondUserId]);

    backend = spawn(process.execPath, [path.join(repoRoot, "backend", "server.js")], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        AUTH_DEV_MODE: "true",
        AUTH_PROFILE_READ_RUNTIME: "postgres",
        AUTH_SESSION_SECRET: "user-public-profile-http-smoke-secret",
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

    const unauthenticatedGet = await requestProfile(null);
    assert.equal(unauthenticatedGet.response.status, 401);
    const unauthenticatedPatch = await requestProfile(null, {
      method: "PATCH",
      body: JSON.stringify({ displayAlias: "小藍" }),
    });
    assert.equal(unauthenticatedPatch.response.status, 401);

    const initial = await requestProfile(firstToken);
    assert.equal(initial.response.status, 200);
    assert.deepEqual(initial.payload, { displayAlias: "Profile HTTP A", avatarKey: null });

    for (const body of [
      { displayAlias: "" },
      { displayAlias: "   " },
      { displayAlias: "x".repeat(21) },
    ]) {
      const invalid = await requestProfile(firstToken, { method: "PATCH", body: JSON.stringify(body) });
      assert.equal(invalid.response.status, 400, JSON.stringify(body));
      assert.deepEqual(invalid.payload, { error: "invalid_display_alias" });
    }
    const invalidAvatar = await requestProfile(firstToken, {
      method: "PATCH",
      body: JSON.stringify({ displayAlias: "小藍", avatarKey: "not_a_real_avatar" }),
    });
    assert.equal(invalidAvatar.response.status, 400);
    assert.deepEqual(invalidAvatar.payload, { error: "invalid_avatar_key" });

    // 絕不能讓使用者透過用戶端在請求內容中提供的 userId，寫入其他使用者的記錄。
    const updated = await requestProfile(firstToken, {
      method: "PATCH",
      body: JSON.stringify({ displayAlias: "小藍", avatarKey: "lemon_black_tea", userId: secondUserId }),
    });
    assert.equal(updated.response.status, 200);
    assert.deepEqual(updated.payload, { displayAlias: "小藍", avatarKey: "lemon_black_tea" });

    const rowsAfterUpdate = await database.query(
      "SELECT user_id, display_alias, avatar_key FROM user_public_profiles WHERE user_id = ANY($1::text[]) ORDER BY user_id",
      [[firstUserId, secondUserId]]
    );
    assert.equal(rowsAfterUpdate.rows.length, 1, "only the authenticated user's row should have been written");
    assert.equal(rowsAfterUpdate.rows[0].user_id, firstUserId);
    assert.equal(rowsAfterUpdate.rows[0].display_alias, "小藍");
    assert.equal(rowsAfterUpdate.rows[0].avatar_key, "lemon_black_tea");

    assert.deepEqual((await requestProfile(firstToken)).payload, { displayAlias: "小藍", avatarKey: "lemon_black_tea" });

    console.log("User public profile PostgreSQL HTTP proof passed.");
  } finally {
    if (backend && backend.exitCode == null) backend.kill();
    await database.query("DELETE FROM user_public_profiles WHERE user_id = ANY($1::text[])", [[firstUserId, secondUserId]]);
    await database.query("DELETE FROM users WHERE id = ANY($1::text[])", [[firstUserId, secondUserId]]);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
