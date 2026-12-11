// 檢查操作者是否具有管理員權限、角色是否允許轉換，再交由帳號 repository 處理。

"use strict";

const { PaymentServiceError } = require("../payments/linePayService");
const { getFirebaseAuth } = require("../firebaseAuth");

const ALLOWED_ACCOUNT_ROLES = new Set(["customer", "merchant"]);
const ALLOWED_ACCOUNT_STATUSES = new Set(["active", "disabled"]);

async function listAdminAccounts({ authUser, search, adminAccountRoleRepository } = {}) {
  requireAdmin(authUser);
  return adminAccountRoleRepository.listAccounts({
    search: typeof search === "string" ? search.trim().slice(0, 100) : "",
  });
}

async function setAdminAccountRole({
  authUser,
  userId,
  body,
  adminAccountRoleRepository,
  now,
} = {}) {
  requireAdmin(authUser);

  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) {
    throw new PaymentServiceError(400, { error: "userId is required" });
  }

  const targetRole = typeof body?.targetRole === "string" ? body.targetRole.trim() : "";
  if (!ALLOWED_ACCOUNT_ROLES.has(targetRole)) {
    throw new PaymentServiceError(400, { error: "targetRole must be customer or merchant" });
  }

  const result = await adminAccountRoleRepository.setActiveRole({
    actorUserId: authUser.id,
    userId: normalizedUserId,
    targetRole,
    now,
  });
  if (result.error) {
    throw new PaymentServiceError(accountRoleErrorStatus(result.error), {
      error: accountRoleErrorMessage(result.error),
      status: result.error,
    });
  }
  return result;
}

async function setAdminAccountStatus({
  authUser,
  userId,
  body,
  adminAccountRoleRepository,
  now,
} = {}) {
  requireAdmin(authUser);

  const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
  if (!normalizedUserId) {
    throw new PaymentServiceError(400, { error: "userId is required" });
  }

  const targetStatus = typeof body?.targetStatus === "string" ? body.targetStatus.trim() : "";
  if (!ALLOWED_ACCOUNT_STATUSES.has(targetStatus)) {
    throw new PaymentServiceError(400, { error: "targetStatus must be active or disabled" });
  }

  const result = await adminAccountRoleRepository.setAccountStatus({
    actorUserId: authUser.id,
    userId: normalizedUserId,
    targetStatus,
    now,
  });
  if (result.error) {
    throw new PaymentServiceError(accountStatusErrorStatus(result.error), {
      error: accountStatusErrorMessage(result.error),
      status: result.error,
    });
  }

  // 本地資料庫的 users.status 才是每個 request 都會重查的權威狀態，上面已經生效。
  // Firebase 同步只是額外防線（擋掉之後用 Firebase 重新登入），失敗也不回滾本地狀態。
  if (result.firebaseUid) {
    try {
      await getFirebaseAuth().updateUser(result.firebaseUid, { disabled: targetStatus === "disabled" });
    } catch (error) {
      result.firebaseSyncFailed = true;
      result.firebaseSyncError = error.message;
    }
  }

  return result;
}

function accountStatusErrorStatus(error) {
  const statusCodes = {
    account_not_found: 404,
    account_deleted: 409,
    admin_account_protected: 403,
  };
  return statusCodes[error] || 400;
}

function accountStatusErrorMessage(error) {
  const messages = {
    account_not_found: "Account not found",
    account_deleted: "Closed account status cannot be changed",
    admin_account_protected: "Admin account status cannot be changed here",
  };
  return messages[error] || "Account status change failed";
}

function requireAdmin(authUser) {
  if (!authUser?.roles?.includes("admin")) {
    throw new PaymentServiceError(403, { error: "Admin role required" });
  }
}

function accountRoleErrorStatus(error) {
  const statusCodes = {
    account_not_found: 404,
    account_disabled: 409,
    admin_account_protected: 403,
    merchant_profile_required: 409,
    merchant_profile_disabled: 409,
  };
  return statusCodes[error] || 400;
}

function accountRoleErrorMessage(error) {
  const messages = {
    account_not_found: "Account not found",
    account_disabled: "Disabled account role cannot be changed",
    admin_account_protected: "Admin account role cannot be changed here",
    merchant_profile_required: "Merchant application must be approved before activating merchant role",
    merchant_profile_disabled: "Merchant profile is disabled",
  };
  return messages[error] || "Account role change failed";
}

module.exports = {
  listAdminAccounts,
  setAdminAccountRole,
  setAdminAccountStatus,
};
