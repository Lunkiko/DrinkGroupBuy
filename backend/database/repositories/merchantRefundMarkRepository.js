"use strict";

const { randomUUID } = require("node:crypto");
const { createRuntimeDatabaseAdapter } = require("..");

// 方案 B 為商家自行登記退款（2026-10-21）。與 merchantApplicationRepository.js 一樣，從第一版起只支援 PostgreSQL。
// 本功能新增的資料表沒有舊版 SQLite 實作，且專案已永久切換至 PostgreSQL（見 AGENTS.md）。
// 此資料存取模組實施的規則見 docs/payment-rules-and-flow.md 的「退款」一節。
function createMerchantRefundMarkRepository(input = {}) {
  const ownsDatabase = !input.database;
  const database = input.database || createRuntimeDatabaseAdapter({ ...input, runtime: "postgres" });
  return {
    kind: "postgres",
    getOrderStoreId: (value) => getOrderStoreIdPostgres(database, value),
    createRefundMark: (value) => createRefundMarkPostgres(database, value),
    revokeRefundMark: (value) => revokeRefundMarkPostgres(database, value),
    getActiveRefundTotalForOrder: (value) => getActiveRefundTotalForOrderPostgres(database, value),
    listRefundMarksForStore: (value) => listRefundMarksForStorePostgres(database, value),
    close: async () => {
      if (ownsDatabase) await database.close();
    },
  };
}

const REVOKE_WINDOW_MS = 24 * 60 * 60 * 1000;

async function createRefundMarkPostgres(database, input = {}) {
  const now = input.now || new Date().toISOString();
  const markId = `refund-mark-${randomUUID()}`;
  const idempotencyKey = normalizeKey(input.idempotencyKey);
  if (!idempotencyKey) return { error: "idempotency_key_required" };

  try {
    return await database.transaction(async (transaction) => {
      // 冪等鍵的範圍限於個別商家（marked_by_user_id, idempotency_key），因此查詢時必須帶入操作者。原因見此資料表的 migration 註解。
      const existing = await transaction.query(
        "SELECT * FROM merchant_refund_marks WHERE marked_by_user_id = $1 AND idempotency_key = $2",
        [input.actorUserId, idempotencyKey]
      );
      if (existing.rows[0]) {
        return matchesIdempotentReplay(existing.rows[0], input)
          ? { refundMark: mapRefundMark(existing.rows[0]), alreadyExists: true }
          : { error: "idempotency_key_conflict" };
      }

      // 鎖住訂單資料列直到交易結束，讓同一筆訂單的兩次並行標記依序處理。下方的金額加總會讀取此訂單的其他有效標記。與上面的冪等鍵不同，這裡沒有唯一索引可獨立防止競態，
      // 第二筆交易對同一列執行 FOR UPDATE 時，必須等第一筆提交或回滾。請款、解除授權、退款等付款生命週期操作也會取得同一資料列的鎖（paymentRefundRepository.js、
      // paymentCaptureRepository.js），所以和這些操作之間同樣會依序執行。
      // FOR UPDATE OF orders 只鎖訂單資料列。JOIN 進來的活動資料列維持未鎖定，和原本的鎖定範圍一致，因為這筆交易不必跟活動層級的操作依序執行。
      const orderResult = await transaction.query(`
        SELECT orders.*, activity.store_id AS activity_store_id
        FROM orders
        JOIN group_buy_activities activity ON activity.id = orders.activity_id
        WHERE orders.id = $1
        FOR UPDATE OF orders
      `, [input.orderId]);
      const order = orderResult.rows[0];
      if (!order) return { error: "order_not_found" };
      if (order.payment_status !== "captured" || order.final_amount == null) {
        return { error: "order_not_captured" };
      }

      const orderStoreId = order.activity_store_id || null;
      if (input.storeId && orderStoreId !== input.storeId) {
        return { error: "order_store_mismatch" };
      }

      const amount = Number(input.amount);
      if (!Number.isInteger(amount) || amount <= 0) return { error: "invalid_refund_amount" };

      const reason = (input.reason || "").trim();
      if (!reason) return { error: "refund_reason_required" };

      // 計算退款上限時也納入仍在使用的管理員審核流程 payment_refunds。部分退款不會變更 payment_status，若漏計這部分，
      // 同一筆訂單的管理員核准退款和商家標記退款就可能各自退到 final_amount 的上限，導致超額退款（2026-10-22 /code-review 在 adminStatisticsRepository.js 發現此問題，最先呈現為負營收）。
      const refundTotalsResult = await transaction.query(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM merchant_refund_marks WHERE order_id = $1 AND status = 'active'), 0)::integer AS active_mark_total,
          COALESCE((SELECT SUM(refund_amount) FROM payment_refunds WHERE order_id = $1 AND status IN ('refunded', 'pending')), 0)::integer AS provider_refund_total
      `, [input.orderId]);
      const activeTotalBefore = Number(refundTotalsResult.rows[0]?.active_mark_total || 0);
      const providerRefundedBefore = Number(refundTotalsResult.rows[0]?.provider_refund_total || 0);
      const remainingBefore = Number(order.final_amount) - activeTotalBefore - providerRefundedBefore;
      if (amount > remainingBefore) {
        return {
          error: "refund_amount_exceeds_remaining_amount",
          remainingRefundableAmount: Math.max(remainingBefore, 0)
        };
      }

      const inserted = await transaction.query(`
        INSERT INTO merchant_refund_marks (
          id, order_id, store_id, marked_by_user_id, amount, reason, status, idempotency_key, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $8)
        RETURNING *
      `, [markId, input.orderId, orderStoreId, input.actorUserId, amount, reason, idempotencyKey, now]);
      await insertAudit(transaction, "merchant_refund_mark_created", markId, {
        orderId: input.orderId,
        storeId: orderStoreId,
        amount,
        reason,
        remainingRefundableAmountBefore: remainingBefore
      }, input.actorUserId, now);

      return {
        refundMark: mapRefundMark(inserted.rows[0]),
        alreadyExists: false,
        remainingRefundableAmount: remainingBefore - amount
      };
    });
  } catch (error) {
    // 理由和 paymentRefundRepository.js 的 createRefundRequestPostgres 中對應的 catch 相同。用同一鍵並行重試兩次，
    // 可能在任一交易提交前，都通過上方交易內的 SELECT。真正的防護是唯一約束，此處取回由它保留的資料列。
    if (error?.code === "23505" && error?.constraint === "merchant_refund_marks_idempotency_key_unique") {
      const existing = await database.query(
        "SELECT * FROM merchant_refund_marks WHERE marked_by_user_id = $1 AND idempotency_key = $2",
        [input.actorUserId, idempotencyKey]
      );
      if (!existing.rows[0]) return { error: "idempotency_key_conflict" };
      return matchesIdempotentReplay(existing.rows[0], input)
        ? { refundMark: mapRefundMark(existing.rows[0]), alreadyExists: true }
        : { error: "idempotency_key_conflict" };
    }
    throw error;
  }
}

async function revokeRefundMarkPostgres(database, input = {}) {
  const now = input.now || new Date().toISOString();

  return database.transaction(async (transaction) => {
    const markResult = await transaction.query(
      "SELECT * FROM merchant_refund_marks WHERE id = $1 FOR UPDATE", [input.markId]
    );
    const mark = markResult.rows[0];
    // 若 markId 存在，但所屬訂單或門市和呼叫端 URL 不符，一律視為「找不到」，避免透露它其實屬於另一筆訂單。
    // 此資源隸屬於 orderId（/orders/:orderId/refund-marks/:markId）。不符可能是用戶端傳錯 orderId，也可能是有人在試探自己無權操作的 markId。
    if (!mark || (input.orderId && mark.order_id !== input.orderId)) return { error: "refund_mark_not_found" };
    if (input.storeId && mark.store_id !== input.storeId) return { error: "refund_mark_not_found" };
    if (mark.marked_by_user_id !== input.actorUserId) return { error: "not_mark_owner" };
    if (mark.status === "revoked") return { refundMark: mapRefundMark(mark), alreadyRevoked: true };

    const createdAtMs = new Date(mark.created_at).getTime();
    if (Date.parse(now) - createdAtMs > REVOKE_WINDOW_MS) {
      return { error: "revoke_window_expired", refundMark: mapRefundMark(mark) };
    }

    const updateResult = await transaction.query(`
      UPDATE merchant_refund_marks
      SET status = 'revoked', revoked_at = $1, revoked_by_user_id = $2, updated_at = $1
      WHERE id = $3 AND status = 'active'
      RETURNING *
    `, [now, input.actorUserId, mark.id]);
    if (updateResult.rowCount !== 1) {
      // 從上方 SELECT 到這次 UPDATE 之間，另一筆請求搶先撤銷了同一個標記。
      const refreshed = await transaction.query("SELECT * FROM merchant_refund_marks WHERE id = $1", [mark.id]);
      return { refundMark: mapRefundMark(refreshed.rows[0]), alreadyRevoked: true };
    }

    await insertAudit(transaction, "merchant_refund_mark_revoked", mark.id, {
      orderId: mark.order_id,
      storeId: mark.store_id,
      amount: Number(mark.amount)
    }, input.actorUserId, now);

    return { refundMark: mapRefundMark(updateResult.rows[0]) };
  });
}

async function getActiveRefundTotalForOrderPostgres(database, input = {}) {
  const result = await database.query(`
    SELECT COALESCE(SUM(amount), 0)::integer AS active_total
    FROM merchant_refund_marks
    WHERE order_id = $1 AND status = 'active'
  `, [input.orderId]);
  return Number(result.rows[0]?.active_total || 0);
}

async function listRefundMarksForStorePostgres(database, input = {}) {
  const result = input.status
    ? await database.query(
        "SELECT * FROM merchant_refund_marks WHERE store_id = $1 AND status = $2 ORDER BY created_at DESC",
        [input.storeId, input.status]
      )
    : await database.query(
        "SELECT * FROM merchant_refund_marks WHERE store_id = $1 ORDER BY created_at DESC",
        [input.storeId]
      );
  return result.rows.map(mapRefundMark);
}

async function getOrderStoreIdPostgres(database, input = {}) {
  const result = await database.query(`
    SELECT activity.store_id AS store_id
    FROM orders
    JOIN group_buy_activities activity ON activity.id = orders.activity_id
    WHERE orders.id = $1
  `, [input.orderId]);
  return result.rows[0]?.store_id || null;
}

async function insertAudit(database, actionType, resourceId, metadata, actorUserId, now) {
  await database.query(`
    INSERT INTO audit_logs (
      id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
    ) VALUES ($1, $2, $3, 'merchant_refund_mark', $4, $5::jsonb, $6)
  `, [`audit-log-${randomUUID()}`, actorUserId || null, actionType, resourceId, JSON.stringify(metadata), now]);
}

// 冪等鍵按商家分開查找（見此資料表的 migration 註解），但鍵本身仍是用戶端提供的文字。同一商家可能把同一個鍵用在自己不同的訂單，例如重試帶入舊鍵，或用戶端有程式錯誤。缺少這項檢查時，
// 第二次呼叫會回傳第一筆訂單的標記並視為「成功」，卻不會為第二次請求指定的訂單寫入任何資料。此做法沿用已封存的方案 A refundOrderAsMerchant 針對同類錯誤的修正，
// 見 docs/AI-security-review-log.md。
function matchesIdempotentReplay(existingRow, input) {
  if (existingRow.order_id !== input.orderId) return false;
  if (input.storeId && existingRow.store_id !== input.storeId) return false;
  if (Number(existingRow.amount) !== Number(input.amount)) return false;
  // existingRow.reason 在下方插入前已去除首尾空白。此檢查早於建立流程的去除空白步驟，因此這裡的 input.reason 仍是原始值。先對它做相同處理，
  // 才不會將只差首尾空白的相同理由誤判為有衝突的重送。
  if (existingRow.reason !== (input.reason || "").trim()) return false;
  return true;
}

function normalizeKey(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function mapRefundMark(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    storeId: row.store_id,
    markedByUserId: row.marked_by_user_id,
    amount: Number(row.amount),
    reason: row.reason,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    revokedAt: toIsoString(row.revoked_at),
    revokedByUserId: row.revoked_by_user_id,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at)
  };
}

function toIsoString(value) {
  return value instanceof Date ? value.toISOString() : value;
}

module.exports = {
  createMerchantRefundMarkRepository,
};
