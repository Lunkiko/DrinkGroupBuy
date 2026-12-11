// 在 PostgreSQL 上檢查公開暱稱與頭像的儲存。

"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("../backend/database");
const {
  createUserPublicProfileRepository,
} = require("../backend/database/repositories/userPublicProfileRepository");

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const suffix = randomUUID();
  const userId = `user-public-profile-${suffix}`;
  const database = createRuntimeDatabaseAdapter({ runtime: "postgres" });
  const profileRepository = createUserPublicProfileRepository({ database });

  try {
    await database.query(`
      INSERT INTO users (id, login_name, display_name, status, created_at, updated_at)
      VALUES ($1, $2, 'Profile Smoke Fallback Name', 'active', now(), now())
    `, [userId, `user-public-profile-${suffix}`]);

    assert.deepEqual(
      await profileRepository.getUserPublicProfile(userId, "Profile Smoke Fallback Name"),
      { displayAlias: "Profile Smoke Fallback Name", avatarKey: null }
    );

    assert.deepEqual(
      await profileRepository.updateUserPublicProfile(userId, { displayAlias: "小藍", avatarKey: "lemon_tea" }),
      { displayAlias: "小藍", avatarKey: "lemon_tea" }
    );
    assert.deepEqual(
      await profileRepository.getUserPublicProfile(userId, "Profile Smoke Fallback Name"),
      { displayAlias: "小藍", avatarKey: "lemon_tea" }
    );

    assert.deepEqual(
      await profileRepository.updateUserPublicProfile(userId, { displayAlias: "小藍二號", avatarKey: null }),
      { displayAlias: "小藍二號", avatarKey: null }
    );

    console.log("User public profile PostgreSQL repository proof passed.");
  } finally {
    await database.query("DELETE FROM user_public_profiles WHERE user_id = $1", [userId]);
    await database.query("DELETE FROM users WHERE id = $1", [userId]);
    const cleanup = await database.query(
      "SELECT COUNT(*)::integer AS count FROM users WHERE id = $1",
      [userId]
    );
    assert.equal(cleanup.rows[0].count, 0);
    await database.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
