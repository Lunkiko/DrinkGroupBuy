// 將顧客的顯示暱稱和頭像鍵與驗證身分分開儲存。

"use strict";

const { createRuntimeDatabaseAdapter } = require("..");

function mapProfileRow(row, fallbackDisplayName) {
  if (!row) return { displayAlias: fallbackDisplayName, avatarKey: null };
  return { displayAlias: row.display_alias, avatarKey: row.avatar_key };
}

async function getUserPublicProfilePostgres(database, userId, fallbackDisplayName) {
  const result = await database.query(
    "SELECT display_alias, avatar_key FROM user_public_profiles WHERE user_id = $1",
    [userId]
  );
  return mapProfileRow(result.rows[0], fallbackDisplayName);
}

async function updateUserPublicProfilePostgres(database, userId, { displayAlias, avatarKey }) {
  const result = await database.query(`
    INSERT INTO user_public_profiles (user_id, display_alias, avatar_key, created_at, updated_at)
    VALUES ($1, $2, $3, now(), now())
    ON CONFLICT (user_id) DO UPDATE
    SET display_alias = EXCLUDED.display_alias, avatar_key = EXCLUDED.avatar_key, updated_at = now()
    RETURNING display_alias, avatar_key
  `, [userId, displayAlias, avatarKey]);
  return mapProfileRow(result.rows[0]);
}

function createUserPublicProfileRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getUserPublicProfile: (userId, fallbackDisplayName) => (
      getUserPublicProfilePostgres(database, userId, fallbackDisplayName)
    ),
    updateUserPublicProfile: (userId, profile) => (
      updateUserPublicProfilePostgres(database, userId, profile)
    ),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

module.exports = {
  createUserPublicProfileRepository,
};
