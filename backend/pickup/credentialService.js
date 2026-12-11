const { randomInt, randomUUID } = require("node:crypto");
const { openDatabase } = require("../db");
const { calculatePickupExpirationAt } = require("./pickupWindow");
const {
  OperationLeaseError,
  withOperationLeaseSync
} = require("../reliability/operationLease");
const { notifyUsers } = require("../notifications/pushSender");

// 和 settlementService 的 buildGroupBuyQualifiedNotification 一樣，刻意使用無副作用的純函式，
// 讓通知用詞能在不用模擬資料庫或 Expo 推播的情況下做單元測試。readyOrderCustomerUserIds 中的每位顧客收到同一則訊息，因為是同一活動、同一門市，
// 整批只呼叫一次 notifyUsers。
function buildPickupReadyNotification({ customerUserIds, storeName }) {
  return {
    userIds: customerUserIds,
    title: "飲料可以領取囉！",
    body: storeName ? `你在 ${storeName} 的訂單已經可以領取` : "你的訂單已經可以領取",
    data: { type: "pickup_ready" }
  };
}

async function markGroupBuyActivityReadyForPickup(activityId, input = {}) {
  const repository = input.pickupCredentialRepository;
  if (repository?.kind === "postgres") {
    let result;
    try {
      result = await repository.withOperationLock(
        { activityId },
        () => repository.markReady({ activityId, orderId: input.orderId, actorUserId: input.actorUserId || null, now: input.now })
      );
    } catch (error) {
      if (error?.code === "operation_locked") {
        return {
          error: "operation_locked",
          lockKey: error.lock?.lockKey,
          lockedUntil: error.lock?.lockedUntil
        };
      }
      throw error;
    }

    // readyOrderCustomerUserIds/storeName 僅供此通知步驟使用，會在結果到達 HTTP 層前移除，因此不屬於 API 回應格式。
    const { readyOrderCustomerUserIds, storeName, ...publicResult } = result || {};
    // 不等待推播完成。notifyUsers 不會拋出例外（見 pushSender.js），等待 HTTP 回應的商家也不必等 Expo 往返（最長 5 秒）。
    if (readyOrderCustomerUserIds?.length) {
      notifyUsers(buildPickupReadyNotification({ customerUserIds: readyOrderCustomerUserIds, storeName }), {
        pushTokenRepository: input.pushTokenRepository,
        logger: input.logger
      }).catch((error) => {
        (input.logger || console).error?.("[push-notification] failed to notify pickup ready", {
          activityId,
          message: error.message
        });
      });
    }
    return publicResult;
  }
  try {
    return withOperationLeaseSync({
      lockKey: `pickup:activity:${activityId}:transition`,
      leaseMs: 120_000,
      now: input.now
    }, () => markGroupBuyActivityReadyForPickupUnlocked(activityId, input));
  } catch (error) {
    if (error instanceof OperationLeaseError) {
      return {
        error: "operation_locked",
        lockKey: error.lock.lockKey,
        lockedUntil: error.lock.lockedUntil
      };
    }
    throw error;
  }
}

function markGroupBuyActivityReadyForPickupUnlocked(activityId, input = {}) {
  const database = openDatabase();
  const now = input.now || new Date().toISOString();
  const actorUserId = input.actorUserId || null;
  let transactionStarted = false;

  try {
    const activity = database.prepare(`
      SELECT
        activity.*,
        EXISTS (
          -- Merchant-wide, not store-scoped -- see the same note on findMerchantCredential below;
          -- the SQLite merchant_users table has no store_id column to scope by.
          SELECT 1
          FROM stores store
          JOIN merchant_users merchant_user ON merchant_user.merchant_id = store.merchant_id
          WHERE store.id = activity.store_id
            AND merchant_user.user_id = ?
            AND merchant_user.status = 'active'
        ) AS can_manage
      FROM group_buy_activities activity
      WHERE activity.id = ?
    `).get(actorUserId, activityId);

    if (!activity) return { error: "activity_not_found" };
    if (!activity.can_manage) return { error: "activity_access_denied" };
    if (!["ordering", "ready_for_pickup"].includes(activity.status)) {
      return { error: "activity_not_readyable", activityStatus: activity.status };
    }

    const expiresAt = calculatePickupExpirationAt(activity.pickup_start_at, activity.pickup_end_at);
    if (!isBefore(now, expiresAt)) {
      return { error: "pickup_window_expired", expiresAt };
    }

    database.exec("BEGIN IMMEDIATE;");
    transactionStarted = true;

    const orders = database.prepare(`
      SELECT id, pickup_status
      FROM orders
      WHERE activity_id = ?
        AND (? IS NULL OR id = ?)
        AND payment_status = 'captured'
        AND status != 'cancelled'
        AND pickup_status IN ('not_ready', 'ready')
      ORDER BY submitted_at ASC, id ASC
    `).all(activityId, input.orderId ?? null, input.orderId ?? null);
    if (orders.length === 0) {
      database.exec("ROLLBACK;");
      transactionStarted = false;
      return { error: "no_captured_orders" };
    }

    const activityUpdate = database.prepare(`
      UPDATE group_buy_activities
      SET status = 'ready_for_pickup', updated_at = ?
      WHERE id = ? AND status IN ('ordering', 'ready_for_pickup')
    `).run(now, activityId);
    if (activityUpdate.changes !== 1) {
      database.exec("ROLLBACK;");
      transactionStarted = false;
      return { error: "activity_already_changed" };
    }

    const insertHistory = database.prepare(`
      INSERT INTO status_history (
        id, resource_type, resource_id, from_status, to_status, reason, actor_user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    if (activity.status !== "ready_for_pickup") {
      insertHistory.run(
        "status-history-" + randomUUID(),
        "activity",
        activityId,
        activity.status,
        "ready_for_pickup",
        "merchant_marked_ready_for_pickup",
        actorUserId,
        now
      );
    }

    const getCredential = database.prepare(
      "SELECT * FROM pickup_credentials WHERE order_id = ?"
    );
    const insertCredential = database.prepare(`
      INSERT INTO pickup_credentials (
        id, order_id, pickup_code, visible_after_merchant_acceptance,
        expires_at, expired_at, redeemed_at, redeemed_by_user_id, created_at
      ) VALUES (?, ?, ?, 1, ?, NULL, NULL, NULL, ?)
    `);
    const markReady = database.prepare(`
      UPDATE orders
      SET pickup_status = 'ready', updated_at = ?
      WHERE id = ?
        AND payment_status = 'captured'
        AND status != 'cancelled'
        AND pickup_status = 'not_ready'
    `);

    const credentials = [];
    let createdCredentialCount = 0;
    let readyOrderCount = 0;

    for (const order of orders) {
      const readyUpdate = markReady.run(now, order.id);
      if (readyUpdate.changes === 1) {
        readyOrderCount += 1;
        insertHistory.run(
          "status-history-" + randomUUID(),
          "pickup",
          order.id,
          order.pickup_status,
          "ready",
          "merchant_marked_ready_for_pickup",
          actorUserId,
          now
        );
      }

      let credential = getCredential.get(order.id);
      if (!credential) {
        insertCredential.run(
          "pickup-credential-" + randomUUID(),
          order.id,
          generateAvailableCode(database),
          expiresAt,
          now
        );
        credential = getCredential.get(order.id);
        createdCredentialCount += 1;
      } else if (credential.redeemed_at || credential.expired_at) {
        throw new Error("Inactive pickup credential exists for order " + order.id);
      } else {
        database.prepare(`
          UPDATE pickup_credentials
          SET expires_at = ?
          WHERE order_id = ? AND redeemed_at IS NULL AND expired_at IS NULL
        `).run(expiresAt, order.id);
        credential = getCredential.get(order.id);
      }

      credentials.push(mapCredential(credential, {
        pickup_status: "ready",
        payment_status: "captured",
        activity_status: "ready_for_pickup"
      }, now));
    }

    if (activity.status !== "ready_for_pickup"
      || createdCredentialCount > 0
      || readyOrderCount > 0) {
      database.prepare(`
        INSERT INTO audit_logs (
          id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
        ) VALUES (?, ?, 'merchant_mark_activity_ready_for_pickup', 'activity', ?, ?, ?)
      `).run(
        "audit-log-" + randomUUID(),
        actorUserId,
        activityId,
        JSON.stringify({ createdCredentialCount, readyOrderCount, expiresAt, orderId: input.orderId ?? null }),
        now
      );
    }

    database.exec("COMMIT;");
    transactionStarted = false;
    return {
      status: "ready_for_pickup",
      activityId,
      expiresAt,
      createdCredentialCount,
      readyOrderCount,
      credentials
    };
  } catch (error) {
    if (transactionStarted) database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.close();
  }
}

async function getPickupCredentialForOrder(orderId, input = {}) {
  const repository = input.pickupCredentialRepository;
  const now = input.now || new Date().toISOString();
  if (repository?.kind === "postgres") {
    return repository.getCredentialForOrder({ orderId, now });
  }
  const database = openDatabase();
  try {
    const row = database.prepare(`
      SELECT
        credential.*,
        orders.pickup_status,
        orders.payment_status,
        activity.status AS activity_status,
        store.id AS store_id,
        store.name AS store_name
      FROM pickup_credentials credential
      JOIN orders ON orders.id = credential.order_id
      JOIN group_buy_activities activity ON activity.id = orders.activity_id
      JOIN stores store ON store.id = activity.store_id
      WHERE credential.order_id = ?
    `).get(orderId);
    return row ? mapCredential(row, row, now) : null;
  } finally {
    database.close();
  }
}

async function lookupPickupCode(input = {}) {
  return accessPickupCode(input, false);
}

async function redeemPickupCode(input = {}) {
  const pickupCode = normalizeCode(input.pickupCode);
  const repository = input.pickupCredentialRepository;
  if (!pickupCode || repository?.kind === "postgres") {
    return accessPickupCode(input, true);
  }
  try {
    return withOperationLeaseSync({
      lockKey: `pickup:code:${pickupCode}:redeem`,
      leaseMs: 120_000,
      now: input.now
    }, () => accessPickupCode(input, true));
  } catch (error) {
    if (error instanceof OperationLeaseError) {
      return {
        error: "operation_locked",
        lockKey: error.lock.lockKey,
        lockedUntil: error.lock.lockedUntil
      };
    }
    throw error;
  }
}

async function accessPickupCode(input, shouldRedeem) {
  const actorUserId = input.actorUserId || null;
  const now = input.now || new Date().toISOString();

  const pickupCode = normalizeCode(input.pickupCode);
  if (!pickupCode) {
    return { error: "pickup_code_invalid" };
  }

  const repository = input.pickupCredentialRepository;
  if (repository?.kind === "postgres") {
    return accessPickupCodePostgres(
      repository,
      { pickupCode, actorUserId, now },
      shouldRedeem
    );
  }

  const database = openDatabase();
  let transactionStarted = false;
  try {
    if (shouldRedeem) {
      database.exec("BEGIN IMMEDIATE;");
      transactionStarted = true;
    }

    const row = findMerchantCredential(database, pickupCode, actorUserId);
    if (!row) {
      if (transactionStarted) database.exec("ROLLBACK;");
      transactionStarted = false;
      return { error: "credential_not_found" };
    }

    const credential = mapMerchantCredential(row, now);
    if (!shouldRedeem) return { credential };

    const stateError = getRedemptionError(credential);
    if (stateError) {
      database.exec("ROLLBACK;");
      transactionStarted = false;
      return { error: stateError, credential };
    }

    const credentialUpdate = database.prepare(`
      UPDATE pickup_credentials
      SET redeemed_at = ?, redeemed_by_user_id = ?
      WHERE id = ? AND redeemed_at IS NULL AND expired_at IS NULL
    `).run(now, actorUserId, row.id);
    if (credentialUpdate.changes !== 1) {
      database.exec("ROLLBACK;");
      transactionStarted = false;
      return { error: "credential_already_changed" };
    }

    const orderUpdate = database.prepare(`
      UPDATE orders
      SET status = 'completed', pickup_status = 'picked_up', updated_at = ?
      WHERE id = ?
        AND payment_status = 'captured'
        AND pickup_status = 'ready'
        AND status != 'cancelled'
    `).run(now, row.order_id);
    if (orderUpdate.changes !== 1) {
      throw new Error("Pickup order changed before redemption: " + row.order_id);
    }

    const insertHistory = database.prepare(`
      INSERT INTO status_history (
        id, resource_type, resource_id, from_status, to_status, reason, actor_user_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertHistory.run(
      "status-history-" + randomUUID(),
      "pickup",
      row.order_id,
      row.pickup_status,
      "picked_up",
      "merchant_redeemed_pickup_code",
      actorUserId,
      now
    );
    if (row.order_status !== "completed") {
      insertHistory.run(
        "status-history-" + randomUUID(),
        "order",
        row.order_id,
        row.order_status,
        "completed",
        "merchant_redeemed_pickup_code",
        actorUserId,
        now
      );
    }

    const remaining = database.prepare(`
      SELECT COUNT(*) AS count
      FROM orders
      WHERE activity_id = ?
        AND payment_status = 'captured'
        AND status != 'cancelled'
        AND pickup_status IN ('not_ready', 'ready')
    `).get(row.activity_id);

    let activityCompleted = false;
    if (Number(remaining.count) === 0) {
      const update = database.prepare(`
        UPDATE group_buy_activities
        SET status = 'completed', updated_at = ?
        WHERE id = ? AND status = 'ready_for_pickup'
      `).run(now, row.activity_id);
      if (update.changes === 1) {
        activityCompleted = true;
        insertHistory.run(
          "status-history-" + randomUUID(),
          "activity",
          row.activity_id,
          row.activity_status,
          "completed",
          "all_captured_orders_picked_up",
          actorUserId,
          now
        );
      }
    }

    database.prepare(`
      INSERT INTO audit_logs (
        id, actor_user_id, action_type, resource_type, resource_id, metadata_json, created_at
      ) VALUES (?, ?, 'merchant_redeem_pickup_code', 'order', ?, ?, ?)
    `).run(
      "audit-log-" + randomUUID(),
      actorUserId,
      row.order_id,
      JSON.stringify({ pickupCredentialId: row.id, activityCompleted }),
      now
    );

    database.exec("COMMIT;");
    transactionStarted = false;
    return {
      status: "redeemed",
      activityCompleted,
      credential: {
        ...credential,
        status: "redeemed",
        pickupStatus: "picked_up",
        orderStatus: "completed",
        redeemedAt: now
      }
    };
  } catch (error) {
    if (transactionStarted) database.exec("ROLLBACK;");
    throw error;
  } finally {
    database.close();
  }
}

async function accessPickupCodePostgres(
  repository,
  { pickupCode, actorUserId, now },
  shouldRedeem
) {
  const operation = () => (shouldRedeem
    ? repository.redeemCode({ pickupCode, actorUserId, now })
    : repository.lookupCode({ pickupCode, actorUserId, now }));
  try {
    return shouldRedeem
      ? await repository.withOperationLock({ pickupCode }, operation)
      : await operation();
  } catch (error) {
    if (error?.code === "operation_locked") {
      return {
        error: "operation_locked",
        lockKey: error.lock?.lockKey,
        lockedUntil: error.lock?.lockedUntil
      };
    }
    throw error;
  }
}

function findMerchantCredential(database, pickupCode, actorUserId) {
  return database.prepare(`
    SELECT
      credential.*,
      orders.status AS order_status,
      orders.pickup_status,
      orders.payment_status,
      orders.total_cups,
      orders.final_amount,
      orders.activity_id,
      activity.status AS activity_status,
      activity.title AS activity_title,
      activity.pickup_start_at,
      activity.pickup_end_at,
      store.id AS store_id,
      store.name AS store_name,
      customer.display_name AS customer_display_name,
      customer.login_name AS customer_login_name
    FROM pickup_credentials credential
    JOIN orders ON orders.id = credential.order_id
    JOIN group_buy_activities activity ON activity.id = orders.activity_id
    JOIN stores store ON store.id = activity.store_id
    JOIN users customer ON customer.id = orders.customer_user_id
    -- Merchant-wide (any store under the same merchant_id), not store-scoped, because the SQLite
    -- schema's merchant_users table (database/schema.sql) has no store_id column at all -- unlike
    -- the PostgreSQL schema's merchant_users.store_id, which findMerchantCredentialPostgres
    -- (backend/database/repositories/pickupCredentialRepository.js) correctly scopes by. This is a
    -- known, accepted gap in the SQLite path: SQLite is permanently isolated-compatibility-test-only
    -- (see AGENTS.md), never the live runtime, so this isn't worth a schema migration to fix here.
    JOIN merchant_users merchant_user ON merchant_user.merchant_id = store.merchant_id
    WHERE credential.pickup_code = ?
      AND merchant_user.user_id = ?
      AND merchant_user.status = 'active'
    ORDER BY
      CASE WHEN credential.redeemed_at IS NULL AND credential.expired_at IS NULL THEN 0 ELSE 1 END,
      credential.created_at DESC
    LIMIT 1
  `).get(pickupCode, actorUserId);
}

function generateAvailableCode(database) {
  const exists = database.prepare(`
    SELECT 1
    FROM pickup_credentials
    WHERE pickup_code = ? AND redeemed_at IS NULL AND expired_at IS NULL
    LIMIT 1
  `);

  for (let attempt = 0; attempt < 32; attempt += 1) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (!exists.get(code)) return code;
  }
  throw new Error("Unable to allocate a unique pickup code");
}

function mapCredential(row, context, now, { revealCode = false } = {}) {
  const status = getCredentialStatus({ ...row, ...context }, now);
  return {
    id: row.id,
    orderId: row.order_id,
    // 只有有效狀態時才顯示代碼，商家自己的查詢畫面（revealCode: true）除外。為核對顧客出示的代碼，商家不論狀態都需看到真正的代碼。
    pickupCode: revealCode || status === "active" ? row.pickup_code : null,
    status,
    pickupStatus: context.pickup_status,
    expiresAt: row.expires_at,
    expiredAt: row.expired_at,
    redeemedAt: row.redeemed_at,
    createdAt: row.created_at,
    store: row.store_id ? { id: row.store_id, name: row.store_name } : null
  };
}

function mapMerchantCredential(row, now) {
  return {
    ...mapCredential(row, row, now, { revealCode: true }),
    orderStatus: row.order_status,
    paymentStatus: row.payment_status,
    totalCups: row.total_cups,
    finalAmount: row.final_amount,
    activity: {
      id: row.activity_id,
      title: row.activity_title,
      status: row.activity_status,
      pickupStartAt: row.pickup_start_at,
      pickupEndAt: row.pickup_end_at
    },
    customerDisplayName: row.customer_display_name || row.customer_login_name || null,
    // PostgreSQL 路徑（pickupCredentialRepository.js）也會在此取得並附上訂單的飲品品項，讓商家在確認取餐前知道要交付什麼。
    // SQLite 永久限用於隔離相容性測試，並非正式執行路徑（見 AGENTS.md），所以未加入此功能。另外，
    // getOrderDetail 自己的 openDatabase()/close() 會在此函式已開啟的交易內另開第二條連線。
    items: []
  };
}

function getCredentialStatus(row, now) {
  if (row.redeemed_at || row.pickup_status === "picked_up") return "redeemed";
  if (row.expired_at || row.pickup_status === "expired" || !isBefore(now, row.expires_at)) {
    return "expired";
  }
  if (row.payment_status === "captured"
    && row.pickup_status === "ready"
    && row.activity_status === "ready_for_pickup") {
    return "active";
  }
  return "unavailable";
}

function getRedemptionError(credential) {
  if (credential.status === "redeemed") return "credential_already_redeemed";
  if (credential.status === "expired") return "credential_expired";
  if (credential.status !== "active") return "order_not_ready_for_pickup";
  return null;
}

function isBefore(left, right) {
  const leftTime = Date.parse(left);
  const rightTime = Date.parse(right);
  return !Number.isNaN(leftTime) && !Number.isNaN(rightTime) && leftTime < rightTime;
}

function normalizeCode(value) {
  const code = String(value || "").trim();
  return /^\d{6}$/.test(code) ? code : null;
}

module.exports = {
  getPickupCredentialForOrder,
  lookupPickupCode,
  markGroupBuyActivityReadyForPickup,
  redeemPickupCode,
  buildPickupReadyNotification
};
