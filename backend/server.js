const http = require("node:http");
const crypto = require("node:crypto");
const path = require("node:path");
const { promises: fs } = require("node:fs");
const { connectAndRunMigrations } = require("../database/migrate");
const {
  cancelGroupBuyActivity,
  cancelCustomerOrderInDatabase,
  cancelMerchantOrderInDatabase,
  getMerchantGroupBuyActivityForCancellation,
  listEligibleOrdersForMerchantCancellation,
  cancelPendingLinePayAuthorizationInDatabase,
  createGroupBuyActivity,
  createOrder,
  createOrderRevision,
  getCustomerOrderCancellationEligibility,
  getOrderDetail,
  getOrderPaymentContext,
  getOrderRevisionById,
  getOrderRevisionPaymentContext,
  getLatestLinePayAuthorizationForOrder,
  getLatestLinePayAuthorizationForOrderRevision,
  createPendingLinePayAuthorization,
  getLinePayAuthorizationContext,
  authorizeLinePayPaymentInDatabase,
  getUserAuthProfileByFirebaseUid: getSqliteUserAuthProfileByFirebaseUid,
  getUserAuthProfileById: getSqliteUserAuthProfileById,
  listDevAuthUsers: listSqliteDevAuthUsers,
  listCustomerOrders,
  listGroupBuyActivities,
  listPaymentReliabilityAlerts,
  listMerchantStoreOrders,
  listPublicStores,
  listRefundRequestsForAdmin,
  listRefundRequestsForStore,
  listStoreMenu,
  recordLinePayVoidFailureInDatabase,
  saveMerchantMenuItem,
  updatePendingOrder,
  voidLinePayAuthorizationInDatabase,
  captureLinePayAuthorizationInDatabase,
  claimPaymentReliabilityJobs,
  completeGroupBuySettlement,
  completePaymentReliabilityJob,
  createGroupBuySettlementPlan,
  enqueuePaymentReliabilityJob,
  getLinePayCaptureRetryState,
  listDueGroupBuyActivitiesForSettlement,
  recordLinePayCaptureFailureInDatabase,
  recordOrderRuleConsentInDatabase,
  reschedulePaymentReliabilityJob,
  expireGroupBuyPickupWindow,
  listDueGroupBuyActivitiesForPickupExpiration,
  completeLinePayRefundInDatabase,
  createPendingLinePayRefundInDatabase,
  failLinePayRefundInDatabase,
  getLatestPaymentProviderEventPayload,
  getOrderStoreId,
  approveRefundRequestInDatabase,
  createRefundRequestInDatabase,
  getRefundRequestById,
  rejectRefundRequestInDatabase,
  getManualLinePayRepaymentContext,
  completeManualLinePayRepaymentInDatabase,
  listPendingLinePayAuthorizations
} = require("./db");
const { createAuthToken, getBearerToken, safeEqual, verifyAuthToken } = require("./auth");
const { verifyFirebaseIdToken } = require("./firebaseAuth");
const { isDirectLoopbackRequest: isLoopbackRequest, shouldBlockAdminSurface } = require("./adminSurfaceGuard");
const { resolveClientAddress } = require("./clientAddress");
const { applySecurityHeaders } = require("./securityHeaders");
const { isDevAuthModeEnabled, devAuthModeBlockedReason } = require("./devAuthMode");
// formatLockoutMinutes 不從這裡匯入：server.js 自己已有同名、邏輯相同的函式（見下方 admin 登入鎖定），直接沿用它即可。
const { createIpRateLimiter } = require("./rateLimit");
const { readTextBody } = require("./requestBody");
const { sendPaymentMismatchAlert } = require("./payments/alertNotifier");
const {
  PaymentServiceError,
  cancelLinePayAuthorization,
  clearPendingLinePayAuthorizationsForOrderUpdate,
  confirmLinePayAuthorization,
  requestManualLinePayRepayment,
  requestLinePayAuthorization,
  refundLinePayPayment,
  voidLinePayAuthorization
} = require("./payments/linePayService");
const { getPickupOverdueRule } = require("./payments/orderRuleConsent");
const {
  approveRefundRequest,
  createMerchantRefundRequest,
  rejectRefundRequest
} = require("./payments/refundRequestService");
const {
  markOrderRefundedByMerchant,
  revokeMerchantRefundMark
} = require("./payments/merchantRefundMarkService");
const {
  approveMerchantApplication,
  rejectMerchantApplication,
  submitMerchantApplication
} = require("./merchants/merchantApplicationService");
const {
  listAdminAccounts,
  setAdminAccountRole,
  setAdminAccountStatus
} = require("./accounts/adminAccountRoleService");
const {
  settleGroupBuyActivity,
  startDeadlineSettlementScheduler
} = require("./payments/settlementService");
const {
  cancelMerchantGroupBuyActivity
} = require("./payments/merchantActivityCancelService");
const {
  startLinePayReconciliationScheduler
} = require("./payments/reliabilityService");
const {
  OperationLeaseError,
  withOperationLease
} = require("./reliability/operationLease");
const {
  getPickupCredentialForOrder,
  lookupPickupCode,
  markGroupBuyActivityReadyForPickup,
  redeemPickupCode
} = require("./pickup/credentialService");
const { startPickupExpirationScheduler } = require("./pickup/expirationService");
const { startMarketSimulationScheduler } = require("./simulation/marketSimulator");
const { sendCompressedJson } = require("./compressedJson");
const { createRuntimeDatabaseAdapter: createSimulationDatabaseAdapter } = require("./database");
const {
  loadDevConsoleState,
  getDevConsoleState,
  getCustomerConfig: getDevConsoleCustomerConfig,
  updateCustomerConfig: updateDevConsoleCustomerConfig,
  resetCustomerConfig: resetDevConsoleCustomerConfig,
  recordAppReport: recordDevConsoleAppReport,
  recordBusinessTimeUpdate: recordDevConsoleBusinessTimeUpdate,
  toConsoleAccount,
  normalizeCustomerId: normalizeDevConsoleCustomerId
} = require("./devConsole/devConsoleState");
const {
  createStoreMenuReadRepository
} = require("./database/repositories/storeMenuReadRepository");
const {
  createStoreDirectoryReadRepository
} = require("./database/repositories/storeDirectoryReadRepository");
const {
  createGroupBuyActivityReadRepository
} = require("./database/repositories/groupBuyActivityReadRepository");
const {
  createAuthProfileReadRepository
} = require("./database/repositories/authProfileReadRepository");
const {
  createGroupBuyActivityWriteRepository
} = require("./database/repositories/groupBuyActivityWriteRepository");
const {
  createMerchantMenuRepository
} = require("./database/repositories/merchantMenuRepository");
const {
  createCustomerOrderWriteRepository
} = require("./database/repositories/customerOrderWriteRepository");
const {
  createCustomerOrderReadRepository
} = require("./database/repositories/customerOrderReadRepository");
const {
  createPaymentAuthorizationRequestRepository
} = require("./database/repositories/paymentAuthorizationRequestRepository");
const {
  createPaymentAuthorizationConfirmRepository
} = require("./database/repositories/paymentAuthorizationConfirmRepository");
const {
  createPaymentAuthorizationCancelRepository
} = require("./database/repositories/paymentAuthorizationCancelRepository");
const {
  createCustomerOrderCancelRepository
} = require("./database/repositories/customerOrderCancelRepository");
const {
  createMerchantGroupBuyActivityCancelRepository
} = require("./database/repositories/merchantGroupBuyActivityCancelRepository");
const {
  createPaymentCaptureRepository
} = require("./database/repositories/paymentCaptureRepository");
const {
  createGroupBuySettlementRepository
} = require("./database/repositories/groupBuySettlementRepository");
const {
  createPickupCredentialRepository
} = require("./database/repositories/pickupCredentialRepository");
const {
  createPaymentRefundRepository
} = require("./database/repositories/paymentRefundRepository");
const {
  createMerchantRefundMarkRepository
} = require("./database/repositories/merchantRefundMarkRepository");
const {
  createStorePaymentAccountRepository
} = require("./database/repositories/storePaymentAccountRepository");
const {
  createMerchantApplicationRepository
} = require("./database/repositories/merchantApplicationRepository");
const {
  createMerchantMenuImportRepository
} = require("./database/repositories/merchantMenuImportRepository");
const {
  createCustomerRegistrationRepository,
  EMAIL_REGISTRATION_DISABLED_ERROR
} = require("./database/repositories/customerRegistrationRepository");
const {
  createAdminAccountRoleRepository
} = require("./database/repositories/adminAccountRoleRepository");
const {
  createAdminStatisticsRepository
} = require("./database/repositories/adminStatisticsRepository");
const {
  createCustomerSavingsRepository
} = require("./database/repositories/customerSavingsRepository");
const {
  createMerchantStatisticsRepository
} = require("./database/repositories/merchantStatisticsRepository");
const {
  createOrderRevisionRepository
} = require("./database/repositories/orderRevisionRepository");
const {
  createManualLinePayRepaymentRepository
} = require("./database/repositories/manualLinePayRepaymentRepository");
const {
  createPaymentReliabilityJobRepository
} = require("./database/repositories/paymentReliabilityJobRepository");
const {
  createPushTokenRepository
} = require("./database/repositories/pushTokenRepository");
const { notifyUsers } = require("./notifications/pushSender");
const {
  createNotificationPreferenceRepository
} = require("./database/repositories/notificationPreferenceRepository");
const {
  createUserPublicProfileRepository
} = require("./database/repositories/userPublicProfileRepository");
const {
  createAccountClosureRepository
} = require("./database/repositories/accountClosureRepository");
const {
  createStoreSettingsRepository
} = require("./database/repositories/storeSettingsRepository");
const { businessClock } = require("./time/businessClock");

// 頭像選項數量少且常增加（見 mobile/src/components/DrinkAvatarArt.jsx 的 AVATAR_OPTIONS）。兩端以人工維持同步，
// 因此新增頭像時要兩邊改程式。驗證在此處完成，無須新增資料庫 CHECK 約束或執行 migration。
const KNOWN_AVATAR_KEYS = [
  "bubble_tea", "pudding_milk_tea", "milk_foam_black_tea", "lemon_black_tea",
  "mango_smoothie", "honey_lemon", "white_peach_oolong", "pomelo_qing_tea",
  "jasmine_green_tea", "high_mountain_tea", "matcha_latte", "strawberry_milk",
  "hibiscus_tea", "taro_milk", "grape_fruit_tea", "blueberry_fruit_tea"
];

const port = Number(process.env.PORT ?? 3000);
const storeMenuReadRepository = createStoreMenuReadRepository({ sqliteReader: listStoreMenu });
const storeDirectoryReadRepository = createStoreDirectoryReadRepository({
  sqliteReader: listPublicStores,
});
const groupBuyActivityReadRepository = createGroupBuyActivityReadRepository({
  sqliteReader: listGroupBuyActivities,
});
const authProfileReadRepository = createAuthProfileReadRepository({
  sqliteReaders: {
    getByFirebaseUid: getSqliteUserAuthProfileByFirebaseUid,
    getById: getSqliteUserAuthProfileById,
    listDevUsers: listSqliteDevAuthUsers,
  },
});
const groupBuyActivityWriteRepository = createGroupBuyActivityWriteRepository({
  sqliteWriter: createGroupBuyActivity,
});
const merchantMenuRepository = createMerchantMenuRepository({
  sqliteReader: listStoreMenu,
  sqliteWriter: saveMerchantMenuItem,
});
const customerOrderWriteRepository = createCustomerOrderWriteRepository({
  sqliteWriter: createOrder,
  sqliteUpdater: updatePendingOrder,
});
const customerOrderReadRepository = createCustomerOrderReadRepository({
  sqliteReaders: {
    getOrderDetail,
    getOrderPaymentContext,
    listCustomerOrders,
    listMerchantStoreOrders,
  },
});
const paymentAuthorizationRequestRepository = createPaymentAuthorizationRequestRepository({
  sqliteGateway: {
    getOrderPaymentContext,
    getLatestAuthorizationForOrder: getLatestLinePayAuthorizationForOrder,
    getLatestAuthorizationForOrderRevision: getLatestLinePayAuthorizationForOrderRevision,
    recordRuleConsent: recordOrderRuleConsentInDatabase,
    createPendingAuthorization: createPendingLinePayAuthorization,
  },
});
const paymentAuthorizationConfirmRepository = createPaymentAuthorizationConfirmRepository({
  sqliteGateway: {
    getAuthorizationContext: getLinePayAuthorizationContext,
    confirmAuthorization: authorizeLinePayPaymentInDatabase,
  },
});
const paymentAuthorizationCancelRepository = createPaymentAuthorizationCancelRepository({
  sqliteGateway: {
    getAuthorizationContext: getLinePayAuthorizationContext,
    cancelPendingAuthorization: cancelPendingLinePayAuthorizationInDatabase,
    voidAuthorization: voidLinePayAuthorizationInDatabase,
    recordVoidFailure: recordLinePayVoidFailureInDatabase,
  },
});
const customerOrderCancelRepository = createCustomerOrderCancelRepository({
  sqliteGateway: {
    getEligibility: getCustomerOrderCancellationEligibility,
    cancelOrder: cancelCustomerOrderInDatabase,
  },
});
const merchantGroupBuyActivityCancelRepository = createMerchantGroupBuyActivityCancelRepository({
  sqliteGateway: {
    getActivityForCancellation: getMerchantGroupBuyActivityForCancellation,
    listEligibleOrders: listEligibleOrdersForMerchantCancellation,
    cancelOrder: cancelMerchantOrderInDatabase,
    cancelActivityStatus: cancelGroupBuyActivity,
  },
});
const paymentCaptureRepository = createPaymentCaptureRepository({
  sqliteGateway: {
    getAuthorizationContext: getLinePayAuthorizationContext,
    captureAuthorization: captureLinePayAuthorizationInDatabase,
    recordCaptureFailure: recordLinePayCaptureFailureInDatabase,
  },
});
const groupBuySettlementRepository = createGroupBuySettlementRepository({
  sqliteGateway: {
    createPlan: (value) => createGroupBuySettlementPlan(value.activityId, value),
    getCaptureRetryState: getLinePayCaptureRetryState,
    completeSettlement: (value) => completeGroupBuySettlement(value.activityId, value),
    listDueActivities: listDueGroupBuyActivitiesForSettlement,
    enqueueJob: enqueuePaymentReliabilityJob,
    claimJobs: claimPaymentReliabilityJobs,
    completeJob: completePaymentReliabilityJob,
    rescheduleJob: reschedulePaymentReliabilityJob,
  },
});
const pickupCredentialRepository = createPickupCredentialRepository({
  sqliteGateway: {
    markReady: (value) => markGroupBuyActivityReadyForPickup(value.activityId, value),
    getCredentialForOrder: (value) => getPickupCredentialForOrder(value.orderId, value),
    lookupCode: (value) => lookupPickupCode(value),
    redeemCode: (value) => redeemPickupCode(value),
    listDueActivities: (value) => listDueGroupBuyActivitiesForPickupExpiration(value),
    expireWindow: (value) => expireGroupBuyPickupWindow(value.activityId, value),
  },
});
const paymentRefundRepository = createPaymentRefundRepository({
  sqliteGateway: {
    createPendingRefund: (value) => createPendingLinePayRefundInDatabase(value),
    completeRefund: (value) => completeLinePayRefundInDatabase(value),
    failRefund: (value) => failLinePayRefundInDatabase(value),
    createRefundRequest: (value) => createRefundRequestInDatabase(value),
    approveRefundRequest: (value) => approveRefundRequestInDatabase(value),
    rejectRefundRequest: (value) => rejectRefundRequestInDatabase(value),
    getRefundRequestById: (value) => getRefundRequestById(value.requestId),
    listRefundRequestsForStore: (value) => listRefundRequestsForStore(value.storeId, { status: value.status }),
    listRefundRequestsForAdmin: (value) => listRefundRequestsForAdmin({ status: value.status }),
    getOrderStoreId: (value) => getOrderStoreId(value.orderId),
    getLatestAuthorizationForOrder: (value) => getLatestLinePayAuthorizationForOrder(value.orderId),
    getLatestProviderEventPayload: (value) => getLatestPaymentProviderEventPayload(value),
  },
});
// 僅支援 PostgreSQL，無 sqliteGateway。原因見 merchantRefundMarkRepository.js 的模組註解。
const merchantRefundMarkRepository = createMerchantRefundMarkRepository({});
const storePaymentAccountRepository = createStorePaymentAccountRepository({});
const storeSettingsRepository = createStoreSettingsRepository({});
// 僅支援 PostgreSQL，無 sqliteGateway。原因見 merchantApplicationRepository.js 的模組註解。
const merchantApplicationRepository = createMerchantApplicationRepository({});
// 僅支援 PostgreSQL，無 sqliteGateway。原因見 merchantMenuImportRepository.js 的模組註解。
const merchantMenuImportRepository = createMerchantMenuImportRepository({});
// 僅支援 PostgreSQL，無 sqliteGateway。原因見 customerRegistrationRepository.js 的模組註解。
const customerRegistrationRepository = createCustomerRegistrationRepository({});
// 僅支援 PostgreSQL。部署環境以這裡的角色資料為準，角色變更必須具原子性。
const adminAccountRoleRepository = createAdminAccountRoleRepository({});
// 僅支援 PostgreSQL。報表是唯讀的，無須維護 SQLite 備用實作。
const adminStatisticsRepository = createAdminStatisticsRepository({});
// 僅支援 PostgreSQL。依顧客查詢的唯讀摘要，理由與上面的管理統計相同。
const customerSavingsRepository = createCustomerSavingsRepository({});
// 僅支援 PostgreSQL。為商家統計畫面提供依門市查詢的唯讀數字。
const merchantStatisticsRepository = createMerchantStatisticsRepository({});
// 僅支援 PostgreSQL。SQLite 安裝環境從未需要推播通知。
const pushTokenRepository = createPushTokenRepository({});
// 僅支援 PostgreSQL。此偏好跟隨帳號，套用到所有已登記裝置。
const notificationPreferenceRepository = createNotificationPreferenceRepository({});
const userPublicProfileRepository = createUserPublicProfileRepository({});
const accountClosureRepository = createAccountClosureRepository({});
// 取消通知需要各訂單的 customer_user_id，只有 PostgreSQL 的 listEligibleOrders 會回傳，因此接線方式沿用其他推播呼叫處。
const activityCancelPushTokenRepository = merchantGroupBuyActivityCancelRepository.kind === "postgres"
  ? pushTokenRepository
  : undefined;
const orderRevisionRepository = createOrderRevisionRepository({
  sqliteGateway: {
    createRevision: (value) => createOrderRevision(value),
    getRevisionById: (value) => getOrderRevisionById(value.orderRevisionId),
    getRevisionPaymentContext: (value) => getOrderRevisionPaymentContext(value.orderRevisionId),
  },
});
const manualRepaymentRepository = createManualLinePayRepaymentRepository({
  sqliteGateway: {
    getRepaymentContext: (orderId, query) => getManualLinePayRepaymentContext(orderId, query),
    completeRepayment: (value) => completeManualLinePayRepaymentInDatabase(value),
  },
});
const reliabilityJobRepository = createPaymentReliabilityJobRepository({
  sqliteGateway: {
    enqueueJob: (value) => enqueuePaymentReliabilityJob(value),
    claimJobs: (value) => claimPaymentReliabilityJobs(value),
    completeJob: (value) => completePaymentReliabilityJob(value),
    rescheduleJob: (value) => reschedulePaymentReliabilityJob(value),
    listPendingLinePayAuthorizations: (value) => listPendingLinePayAuthorizations(value),
    listAlerts: (value) => listPaymentReliabilityAlerts(value),
  },
});
if (
  groupBuyActivityWriteRepository.kind === "postgres"
  || merchantMenuRepository.kind === "postgres"
  || customerOrderWriteRepository.kind === "postgres"
  || customerOrderReadRepository.kind === "postgres"
  || paymentAuthorizationRequestRepository.kind === "postgres"
  || paymentAuthorizationConfirmRepository.kind === "postgres"
  || paymentAuthorizationCancelRepository.kind === "postgres"
  || customerOrderCancelRepository.kind === "postgres"
  || merchantGroupBuyActivityCancelRepository.kind === "postgres"
) {
  const requiredPostgresRepositories = [
    authProfileReadRepository,
    storeMenuReadRepository,
    groupBuyActivityReadRepository,
    groupBuyActivityWriteRepository,
    merchantMenuRepository,
    customerOrderWriteRepository,
    customerOrderReadRepository,
    paymentAuthorizationRequestRepository,
    paymentAuthorizationConfirmRepository,
    paymentAuthorizationCancelRepository,
    customerOrderCancelRepository,
    merchantGroupBuyActivityCancelRepository,
  ];
  if (requiredPostgresRepositories.some((repository) => repository.kind !== "postgres")) {
    throw new Error(
      "PostgreSQL write slices require AUTH_PROFILE_READ_RUNTIME, "
      + "STORE_MENU_READ_RUNTIME, GROUP_BUY_ACTIVITY_READ_RUNTIME, "
      + "GROUP_BUY_ACTIVITY_WRITE_RUNTIME, MERCHANT_MENU_RUNTIME, "
      + "CUSTOMER_ORDER_WRITE_RUNTIME, CUSTOMER_ORDER_READ_RUNTIME, "
      + "PAYMENT_AUTHORIZATION_REQUEST_RUNTIME, PAYMENT_AUTHORIZATION_CONFIRM_RUNTIME, "
      + "PAYMENT_AUTHORIZATION_CANCEL_RUNTIME, CUSTOMER_ORDER_CANCEL_RUNTIME, "
      + "and MERCHANT_ACTIVITY_CANCEL_RUNTIME to be postgres"
    );
  }
}

// PostgreSQL 請款和結算是在上方訂單寫入層之後加上的獨立層。它們讀寫同一批 orders/authorizations 資料列，只有整個訂單寫入層都已用 postgres 時才能使用。
// 保留獨立檢查，未併入 requiredPostgresRepositories，避免早於請款與結算支援的 PostgreSQL 訂單寫入部署在啟動時開始報錯。
const settlementPostgresReady = paymentCaptureRepository.kind === "postgres"
  && groupBuySettlementRepository.kind === "postgres";
if (paymentCaptureRepository.kind === "postgres" || groupBuySettlementRepository.kind === "postgres") {
  if (!settlementPostgresReady) {
    throw new Error(
      "PAYMENT_CAPTURE_RUNTIME and GROUP_BUY_SETTLEMENT_RUNTIME must both be postgres "
      + "together, or both left as sqlite."
    );
  }
  if (customerOrderWriteRepository.kind !== "postgres") {
    throw new Error(
      "PostgreSQL capture/settlement requires the full PostgreSQL order-write stack "
      + "(CUSTOMER_ORDER_WRITE_RUNTIME and its dependent *_RUNTIME flags) to be postgres too, "
      + "since settlement reads and writes the same orders/authorizations rows."
    );
  }
  // 正式環境自動請款刻意保留獨立的人工核准步驟。啟用沙盒驗證不會同時啟用正式環境自動請款（見 docs/AI-current-progress.md）。
  const linePayEnv = String(process.env.LINE_PAY_ENV || "sandbox").toLowerCase();
  const allowPostgresCaptureInProduction = readBooleanEnv(
    process.env.PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION,
    false
  );
  if (linePayEnv === "production" && !allowPostgresCaptureInProduction) {
    throw new Error(
      "PostgreSQL capture/settlement in production requires an explicit, separate opt-in: "
      + "set PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION=true."
    );
  }
}

// 理由與上方結算相同。取餐讀寫同一批 orders/activities 資料列，因此必須等訂單寫入層也已使用 PostgreSQL，才能切換到 postgres。取餐碼核銷不會移動款項，
// 因此不需像請款和結算另設正式環境門檻。
const pickupPostgresReady = pickupCredentialRepository.kind === "postgres";
if (pickupPostgresReady && customerOrderWriteRepository.kind !== "postgres") {
  throw new Error(
    "PostgreSQL pickup credentials require the full PostgreSQL order-write stack "
    + "(CUSTOMER_ORDER_WRITE_RUNTIME and its dependent *_RUNTIME flags) to be postgres too, "
    + "since pickup reads and writes the same orders/activities rows."
  );
}

// 退款直接讀寫 payment_captures 資料列，以檢查剩餘可退款金額。因此請款必須先寫入同一張 PostgreSQL 表，
// 否則 PostgreSQL 的退款流程看不到 SQLite 建立的請款。這是單向依賴，請款使用 postgres 並不要求退款也使用 postgres，
// 因此刻意不併入上方雙向配對的 settlementPostgresReady。
const refundPostgresReady = paymentRefundRepository.kind === "postgres";
if (refundPostgresReady) {
  if (paymentCaptureRepository.kind !== "postgres") {
    throw new Error(
      "PostgreSQL refunds require PAYMENT_CAPTURE_RUNTIME to be postgres too, since refunds "
      + "read and write the same payment_captures rows captures are recorded in."
    );
  }
  if (customerOrderWriteRepository.kind !== "postgres") {
    throw new Error(
      "PostgreSQL refunds require the full PostgreSQL order-write stack "
      + "(CUSTOMER_ORDER_WRITE_RUNTIME and its dependent *_RUNTIME flags) to be postgres too, "
      + "since refunds read and write the same orders rows."
    );
  }
  // 退款和請款都會移動款項，因此沿用請款的正式環境明確啟用旗標。上方已規定退款切至 postgres 前，請款就必須切至 postgres，而後者已要求同一旗標。
  const linePayEnv = String(process.env.LINE_PAY_ENV || "sandbox").toLowerCase();
  const allowPostgresCaptureInProduction = readBooleanEnv(
    process.env.PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION,
    false
  );
  if (linePayEnv === "production" && !allowPostgresCaptureInProduction) {
    throw new Error(
      "PostgreSQL refunds in production requires an explicit, separate opt-in: "
      + "set PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION=true."
    );
  }
}

// 訂單修改直接讀寫 orders/order_items，並透過上方的授權確認與取消流程套用。因此和取餐一樣，只依賴訂單寫入層。
// requiredPostgresRepositories 已確保請求、確認和取消都使用 postgres。建立或套用修改本身不會移動款項，因此無須另設正式環境門檻。後續授權的請款會移動款項，已在上方獨立限制。
const orderRevisionPostgresReady = orderRevisionRepository.kind === "postgres";
if (orderRevisionPostgresReady && customerOrderWriteRepository.kind !== "postgres") {
  throw new Error(
    "PostgreSQL order revisions require the full PostgreSQL order-write stack "
    + "(CUSTOMER_ORDER_WRITE_RUNTIME and its dependent *_RUNTIME flags) to be postgres too, "
    + "since revisions read and write the same orders/order_items rows."
  );
}

// LINE Pay 手動補繳會直接請款，寫入 payment_captures/orders，與 PAYMENT_CAPTURE_RUNTIME 使用的資料列相同。因此需要相同的訂單寫入層，
// 以及和上方請款／結算相同的正式環境明確啟用旗標。
const manualRepaymentPostgresReady = manualRepaymentRepository.kind === "postgres";
if (manualRepaymentPostgresReady) {
  if (customerOrderWriteRepository.kind !== "postgres") {
    throw new Error(
      "PostgreSQL manual LINE Pay repayment requires the full PostgreSQL order-write stack "
      + "(CUSTOMER_ORDER_WRITE_RUNTIME and its dependent *_RUNTIME flags) to be postgres too, "
      + "since manual repayment reads and writes the same orders/payment_authorizations rows."
    );
  }
  const manualRepaymentLinePayEnv = String(process.env.LINE_PAY_ENV || "sandbox").toLowerCase();
  const allowPostgresManualRepaymentInProduction = readBooleanEnv(
    process.env.PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION,
    false
  );
  if (manualRepaymentLinePayEnv === "production" && !allowPostgresManualRepaymentInProduction) {
    throw new Error(
      "PostgreSQL manual LINE Pay repayment in production requires an explicit, separate opt-in: "
      + "set PAYMENT_CAPTURE_RUNTIME_ALLOW_PRODUCTION=true."
    );
  }
}

// LINE Pay 背景對帳排程會讀寫授權、取消過期授權並完成手動補繳。只有所有用到的 repository 都切到 PostgreSQL 時才能用它執行，否則可能從一個執行環境讀取，
// 再寫到另一個。兩種方向都檢查，一是 reliabilityJobRepository=postgres 但仍有依賴使用 sqlite，二是有依賴使用 postgres，
// 但 reliabilityJobRepository 仍使用 sqlite。後者本身不會拋錯，只會默默停用排程，因此切換其他旗標時容易漏掉 PAYMENT_RELIABILITY_JOB_RUNTIME。
const reconciliationRepositoriesAnyPostgres = reliabilityJobRepository.kind === "postgres"
  || paymentAuthorizationConfirmRepository.kind === "postgres"
  || paymentAuthorizationCancelRepository.kind === "postgres"
  || manualRepaymentPostgresReady;
const reconciliationPostgresReady = reliabilityJobRepository.kind === "postgres"
  && paymentAuthorizationConfirmRepository.kind === "postgres"
  && paymentAuthorizationCancelRepository.kind === "postgres"
  && manualRepaymentPostgresReady;
if (reconciliationRepositoriesAnyPostgres && !reconciliationPostgresReady) {
  throw new Error(
    "PostgreSQL payment reliability jobs require PAYMENT_RELIABILITY_JOB_RUNTIME, "
    + "PAYMENT_AUTHORIZATION_CONFIRM_RUNTIME, PAYMENT_AUTHORIZATION_CANCEL_RUNTIME, and "
    + "MANUAL_LINE_PAY_REPAYMENT_RUNTIME to all be postgres too, since reconciliation reads and "
    + "writes the same payment_authorizations rows."
  );
}

// 上面幾個檢查只抓「部分 *_RUNTIME 切到 postgres、其他還留在預設值」的不一致狀態；如果全部都忘記設定，
// 20 個旗標會一致地全部預設回 sqlite，不會觸發任何上述檢查，伺服器仍會正常啟動並悄悄改讀寫本機 SQLite（見
// docs/AI-security-review-log.md 對應那筆記錄）。正式環境額外要求這份清單全部明確設定為 postgres，不接受預設值；
// 本機開發與 npm run *:smoke 系列相容性測試刻意只設定當次需要的旗標，因此只在 NODE_ENV=production 時生效。
const PRODUCTION_REQUIRED_POSTGRES_RUNTIME_ENV_VARS = [
  "AUTH_PROFILE_READ_RUNTIME",
  "STORE_MENU_READ_RUNTIME",
  "STORE_DIRECTORY_READ_RUNTIME",
  "GROUP_BUY_ACTIVITY_READ_RUNTIME",
  "GROUP_BUY_ACTIVITY_WRITE_RUNTIME",
  "MERCHANT_MENU_RUNTIME",
  "CUSTOMER_ORDER_WRITE_RUNTIME",
  "CUSTOMER_ORDER_READ_RUNTIME",
  "CUSTOMER_ORDER_CANCEL_RUNTIME",
  "PAYMENT_AUTHORIZATION_REQUEST_RUNTIME",
  "PAYMENT_AUTHORIZATION_CONFIRM_RUNTIME",
  "PAYMENT_AUTHORIZATION_CANCEL_RUNTIME",
  "MERCHANT_ACTIVITY_CANCEL_RUNTIME",
  "MANUAL_LINE_PAY_REPAYMENT_RUNTIME",
  "PAYMENT_RELIABILITY_JOB_RUNTIME",
  "PAYMENT_CAPTURE_RUNTIME",
  "GROUP_BUY_SETTLEMENT_RUNTIME",
  "PICKUP_CREDENTIAL_RUNTIME",
  "PAYMENT_REFUND_RUNTIME",
  "ORDER_REVISION_RUNTIME"
];
if (process.env.NODE_ENV === "production") {
  const invalidRuntimeEnvVars = PRODUCTION_REQUIRED_POSTGRES_RUNTIME_ENV_VARS.filter((name) => {
    const normalized = String(process.env[name] ?? "").trim().toLowerCase();
    return normalized !== "postgres" && normalized !== "postgresql";
  });
  if (invalidRuntimeEnvVars.length > 0) {
    throw new Error(
      "Production startup (NODE_ENV=production) requires every *_RUNTIME environment variable "
      + "to be explicitly set to postgres — no silent default to sqlite. Missing or non-postgres: "
      + invalidRuntimeEnvVars.join(", ")
    );
  }
}

// 與下方 admin 登入鎖定（ADMIN_LOGIN_MAX_ATTEMPTS 等）同樣的記憶體內節流，另外套用在兩個會被重複呼叫的入口：
// 顧客登入（以 IP 為 key，請求還沒驗證身分）、建立 LINE Pay 預授權（以已驗證的 authUser.id 為 key，防止單一帳號洗出大量請款請求）。
const FIREBASE_SESSION_RATE_LIMIT = createIpRateLimiter({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000
});
const LINE_PAY_REQUEST_RATE_LIMIT = createIpRateLimiter({
  maxAttempts: 20,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000
});

// 取餐碼是短碼，限制同一商家帳號連續猜錯的次數。只計猜錯的請求，尖峰時段正常核銷不會被擋。
const PICKUP_CODE_FAILURE_RATE_LIMIT = createIpRateLimiter({
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000,
  lockoutMs: 15 * 60 * 1000
});
const PICKUP_CODE_GUESS_ERRORS = new Set(["credential_not_found", "pickup_code_invalid"]);
// 失敗次數要等查詢結束才記得到。不限制同時處理數的話，一次併發送出大量猜測就能全部通過鎖定檢查。
const PICKUP_CODE_MAX_CONCURRENT = 3;
const pickupCodeRequestsInFlight = new Map();

async function handlePickupCodeRequest(response, merchantUserId, runPickupCodeAction) {
  const lockoutMs = PICKUP_CODE_FAILURE_RATE_LIMIT.getLockoutRemainingMs(merchantUserId);
  const inFlight = pickupCodeRequestsInFlight.get(merchantUserId) || 0;
  if (lockoutMs > 0 || inFlight >= PICKUP_CODE_MAX_CONCURRENT) {
    sendJson(response, 429, { error: "too_many_attempts", retryAfterMinutes: formatLockoutMinutes(lockoutMs) });
    return;
  }
  pickupCodeRequestsInFlight.set(merchantUserId, inFlight + 1);
  try {
    const result = await runPickupCodeAction();
    if (PICKUP_CODE_GUESS_ERRORS.has(result.error)) PICKUP_CODE_FAILURE_RATE_LIMIT.recordAttempt(merchantUserId);
    sendPickupServiceResult(response, result);
  } finally {
    const remaining = pickupCodeRequestsInFlight.get(merchantUserId) - 1;
    if (remaining > 0) pickupCodeRequestsInFlight.set(merchantUserId, remaining);
    else pickupCodeRequestsInFlight.delete(merchantUserId);
  }
}

// 商家申請不需要先登入 App，以來源位址限制送件次數，避免被大量灌入申請。上限放寬到同一個校園網路的多人仍可申請。
const MERCHANT_APPLICATION_RATE_LIMIT = createIpRateLimiter({
  maxAttempts: 10,
  windowMs: 60 * 60 * 1000,
  lockoutMs: 60 * 60 * 1000
});

const server = http.createServer(async (request, response) => {
  try {
    applySecurityHeaders(response, request);
    if (request.method === "OPTIONS") {
      sendJson(response, 204, null);
      return;
    }

    const url = new URL(request.url, `http://${request.headers.host}`);

    // ADMIN_WEB_LOOPBACK_ONLY=true 適用於使用公開 IP 與明文 HTTP 的學校虛擬機。
    // 管理後台、開發控制台與管理 API 只回應本機請求，其他請求一律視為「找不到」。詳見 adminSurfaceGuard.js。
    if (shouldBlockAdminSurface({
      pathname: url.pathname,
      loopbackOnly: readBooleanEnv(process.env.ADMIN_WEB_LOOPBACK_ONLY, false),
      isLoopback: isLoopbackRequest(request)
    })) {
      sendJson(response, 404, { error: "not_found" });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/payment-rules/pickup-overdue") {
      sendJson(response, 200, { rule: getPickupOverdueRule() });
      return;
    }

    if (
      customerOrderWriteRepository.kind === "postgres"
      && isSqliteOrderDependentRoute(request.method, url.pathname)
      && !isSettlementRouteReadyForPostgres(request.method, url.pathname)
    ) {
      // /admin/* 是瀏覽器導覽用的伺服器渲染網頁主控台，因此此處必須回傳 HTML。若改用下方的 JSON 錯誤，整頁會變成無樣式的資料，無法顯示主控台的正常錯誤橫幅。
      // 和其他 /admin 路由一樣仍要求管理員登入，requireAdminWebUser 會自行重新導向 /admin/login。
      if (url.pathname.startsWith("/admin")) {
        const adminUser = await requireAdminWebUser(request, response);
        if (!adminUser) return;
        sendHtml(response, 503, renderAdminPage({
          title: "系統維護中",
          bodyHtml: renderAdminNotice({ type: "error", text: "後端資料庫遷移尚未完成，這個功能暫時無法使用，請稍後再試。" }),
          activeNav: null
        }));
        return;
      }
      sendJson(response, 503, {
        error: "customer_order_runtime_mismatch",
        message: "This order follow-up route still requires the SQLite order runtime."
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/health") {
      sendJson(response, 200, { ok: true, service: "drink-group-buy-backend" });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/firebase-session") {
      const clientIp = resolveClientAddress({ headers: request.headers, socketAddress: request.socket?.remoteAddress });
      const lockoutRemainingMs = FIREBASE_SESSION_RATE_LIMIT.getLockoutRemainingMs(clientIp);
      if (lockoutRemainingMs > 0) {
        sendJson(response, 429, { error: "too_many_attempts", retryAfterMinutes: formatLockoutMinutes(lockoutRemainingMs) });
        return;
      }

      const body = await readJsonBody(request);
      if (!body.idToken) {
        sendJson(response, 400, { error: "idToken is required" });
        return;
      }

      let firebaseUser;
      try {
        firebaseUser = await verifyFirebaseIdToken(body.idToken);
      } catch (error) {
        FIREBASE_SESSION_RATE_LIMIT.recordAttempt(clientIp);
        console.error("Firebase ID token verification failed:", {
          code: error.code,
          message: error.message,
          stack: error.stack
        });
        sendJson(response, 401, {
          error: "Invalid Firebase ID token",
          ...(process.env.NODE_ENV !== "production"
            ? { debug: { code: error.code, message: error.message } }
            : {})
        });
        return;
      }
      FIREBASE_SESSION_RATE_LIMIT.clear(clientIp);

      const user = await authProfileReadRepository.getByFirebaseUid(firebaseUser.uid);
      if (user) {
        const token = createAuthToken(user);
        sendJson(response, 200, { token, user: toPublicUserResponse(user) });
        return;
      }

      // 此 Firebase 帳號首次登入，將它註冊為顧客。身分欄位只取自上方已驗證的權杖，不採用請求主體。email_verified 由 Firebase 提供，
      // Google 登入一律帶 true，不能由用戶端自行宣稱。先檢查再呼叫 resolveOrRegisterCustomer，讓未驗證地址一律先因這項原因被拒絕，
      // 與總是驗證 email_verified 的管理員登入路由（POST /admin/login/firebase）一致。
      if (!firebaseUser.email_verified) {
        sendJson(response, 403, { error: "email_not_verified" });
        return;
      }

      // 僅限 Google 自行註冊的規則放在 resolveOrRegisterCustomer（見 customerRegistrationRepository.js），
      // 因此每個呼叫端都會自動沿用同一套規則。這條路由只傳遞實際使用的登入服務商。
      const registration = await customerRegistrationRepository.resolveOrRegisterCustomer({
        firebaseUid: firebaseUser.uid,
        email: firebaseUser.email || null,
        displayName: deriveDisplayNameFromFirebaseUser(firebaseUser),
        signInProvider: firebaseUser.firebase?.sign_in_provider,
        now: businessClock.nowIso()
      });
      if (registration.error === "account_disabled") {
        sendJson(response, 403, { error: "This account is disabled" });
        return;
      }
      if (registration.error === "email_already_registered") {
        sendJson(response, 409, {
          error: "This email is already linked to another account. Please contact the administrator."
        });
        return;
      }
      if (registration.error === EMAIL_REGISTRATION_DISABLED_ERROR) {
        sendJson(response, 403, { error: EMAIL_REGISTRATION_DISABLED_ERROR });
        return;
      }

      const registeredUser = await authProfileReadRepository.getById(registration.userId);
      const token = createAuthToken(registeredUser);
      sendJson(response, 200, { token, user: toPublicUserResponse(registeredUser) });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/merchant-applications") {
      const applicantIp = resolveClientAddress({ headers: request.headers, socketAddress: request.socket?.remoteAddress });
      const applicationLockoutMs = MERCHANT_APPLICATION_RATE_LIMIT.getLockoutRemainingMs(applicantIp);
      if (applicationLockoutMs > 0) {
        sendJson(response, 429, { error: "too_many_attempts", retryAfterMinutes: formatLockoutMinutes(applicationLockoutMs) });
        return;
      }
      MERCHANT_APPLICATION_RATE_LIMIT.recordAttempt(applicantIp);

      const body = await readJsonBody(request);
      const result = await submitMerchantApplication({
        idToken: body.idToken,
        body,
        merchantApplicationRepository,
        now: businessClock.nowIso()
      });
      sendJson(response, 201, result);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/auth/dev-users") {
      if (!isDevAuthModeEnabled()) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }

      sendJson(response, 200, { users: await authProfileReadRepository.listDevUsers() });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/auth/dev-session") {
      if (!isDevAuthModeEnabled()) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }

      const body = await readJsonBody(request);
      if (!body.userId) {
        sendJson(response, 400, { error: "userId is required" });
        return;
      }

      const user = await authProfileReadRepository.getById(body.userId);
      if (!user) {
        sendJson(response, 404, { error: "Dev user not found" });
        return;
      }

      const token = createAuthToken(user);
      sendJson(response, 200, { token, user: toPublicUserResponse(user) });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/dev/business-time") {
      if (!isDevAuthModeEnabled()) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }

      sendJson(response, 200, { businessTime: businessClock.getSnapshot() });
      return;
    }

    if (request.method === "PUT" && url.pathname === "/api/dev/business-time") {
      if (!isDevAuthModeEnabled()) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }
      if (!isLoopbackRequest(request)) {
        sendJson(response, 403, { error: "Business time can only be changed from the backend host." });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const businessTime = businessClock.configure(body, { nodeEnv: process.env.NODE_ENV });
        console.warn("[dev-business-time] setting changed", {
          mode: businessTime.mode,
          offsetMinutes: businessTime.offsetMinutes,
          fixedNow: businessTime.fixedNow,
          effectiveNow: businessTime.effectiveNow,
          realNow: businessTime.realNow,
        });
        sendJson(response, 200, { businessTime });
      } catch (error) {
        sendJson(response, 400, { error: error.code || "business_time_invalid", message: error.message });
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/auth/session") {
      // 行動 App 啟動時會呼叫一次，驗證從本機儲存空間還原的權杖是否仍有效（見 mobile/src/utils/authSession.js），避免從第一個無關 API 的錯誤格式猜測。
      // 刻意回傳與登入相同的目前使用者資料，讓用戶端能以剛登入時相同的方式判定角色與路由，無須依賴舊的快取個人資料欄位。
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      sendJson(response, 200, { user: toPublicUserResponse(authUser) });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/group-buy-activities") {
      await sendCompressedJson(request, response, 200, {
        activities: await groupBuyActivityReadRepository.listActivities(),
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/stores") {
      sendJson(response, 200, { stores: await storeDirectoryReadRepository.listPublicStores() });
      return;
    }


    const publicStoreMenuMatch = url.pathname.match(/^\/api\/stores\/([^/]+)\/menu$/);
    if (request.method === "GET" && publicStoreMenuMatch) {
      const menu = await storeMenuReadRepository.getPublicStoreMenu(publicStoreMenuMatch[1]);
      if (!menu) {
        sendJson(response, 404, { error: "Store not found" });
        return;
      }
      sendJson(response, 200, menu);
      return;
    }

    const merchantStoreMenuMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/menu$/);
    if (request.method === "GET" && merchantStoreMenuMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantStoreMenuMatch[1])) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      const menu = await merchantMenuRepository.getStoreMenu(merchantStoreMenuMatch[1]);
      sendJson(response, 200, menu);
      return;
    }

    const merchantMenuItemsMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/menu-items$/);
    if (request.method === "POST" && merchantMenuItemsMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantMenuItemsMatch[1])) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      const body = await readJsonBody(request);
      const validationError = validateMenuItemInput(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }
      const result = await merchantMenuRepository.saveMenuItem({
        ...body,
        storeId: merchantMenuItemsMatch[1],
        actorUserId: authUser.id
      });
      if (result.error === "store_not_found") {
        sendJson(response, 404, result);
        return;
      }
      if (result.error === "store_access_denied") {
        sendJson(response, 403, result);
        return;
      }
      if (result.error) {
        sendJson(response, 409, result);
        return;
      }
      sendJson(response, 201, result);
      return;
    }

    const merchantMenuItemMatch = url.pathname.match(
      /^\/api\/merchant\/stores\/([^/]+)\/menu-items\/([^/]+)$/
    );
    if (request.method === "PATCH" && merchantMenuItemMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantMenuItemMatch[1])) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      const body = await readJsonBody(request);
      const validationError = validateMenuItemInput(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }
      const result = await merchantMenuRepository.saveMenuItem({
        ...body,
        storeId: merchantMenuItemMatch[1],
        menuItemId: merchantMenuItemMatch[2],
        actorUserId: authUser.id
      });
      if (result.error === "menu_item_not_found") {
        sendJson(response, 404, result);
        return;
      }
      if (result.error === "store_access_denied") {
        sendJson(response, 403, result);
        return;
      }
      if (result.error) {
        sendJson(response, 409, result);
        return;
      }
      sendJson(response, 200, result);
      return;
    }

    const merchantStoreSettingsMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/settings$/);
    if (request.method === "GET" && merchantStoreSettingsMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantStoreSettingsMatch[1])) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      const settings = await storeSettingsRepository.getSettings({ storeId: merchantStoreSettingsMatch[1] });
      if (!settings) {
        sendJson(response, 404, { error: "Store not found" });
        return;
      }
      sendJson(response, 200, settings);
      return;
    }
    if (request.method === "PATCH" && merchantStoreSettingsMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantStoreSettingsMatch[1])) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      const body = await readJsonBody(request);
      const validationError = validateStoreSettingsInput(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }
      const result = await storeSettingsRepository.updatePickupClosingTime({
        storeId: merchantStoreSettingsMatch[1],
        actorUserId: authUser.id,
        pickupClosingTime: body.pickupClosingTime,
      });
      if (result.error === "store_not_found") {
        sendJson(response, 404, result);
        return;
      }
      if (result.error === "store_access_denied") {
        sendJson(response, 403, result);
        return;
      }
      sendJson(response, 200, result);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/merchant/group-buy-activities") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const body = await readJsonBody(request);
      const validationError = validateCreateActivity(body, businessClock.nowIso());
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }
      if (!canManageStore(authUser, body.storeId)) {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }

      const activity = await groupBuyActivityWriteRepository.createActivity({
        ...body,
        pickupEndAt: computeActivityPickupEndAt(body.pickupStartAt),
        createdByUserId: authUser.id,
        now: businessClock.nowIso()
      });
      if (activity?.error === "store_access_denied") {
        sendJson(response, 403, { error: "Store access denied" });
        return;
      }
      if (activity?.error) {
        sendJson(response, 409, activity);
        return;
      }
      // 和取餐／結算中的 notifyUsers 一樣，呼叫後不等待。notifyNearbyCustomers 不會拋出例外，等待回應的商家也不必等地理位置查詢及 Expo 推播往返。
      // 冪等重送時會略過，因為原始請求已為這個活動發過一次通知。
      if (!activity.isIdempotentReplay && NOTIFY_RADIUS_KM_OPTIONS.includes(body.notifyRadiusKm)) {
        notifyNearbyCustomers(activity, body.notifyRadiusKm).catch((error) => {
          console.error?.("[push-notification] failed to notify nearby customers", {
            activityId: activity.id,
            message: error.message
          });
        });
      }
      const { isIdempotentReplay, ...activityForResponse } = activity;
      sendJson(response, 201, { activity: activityForResponse });
      return;
    }

    const merchantReadyForPickupMatch = url.pathname.match(
      /^\/api\/merchant\/group-buy-activities\/([^/]+)(?:\/orders\/([^/]+))?\/ready-for-pickup$/
    );
    if (request.method === "POST" && merchantReadyForPickupMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const body = await readJsonBody(request);
      if (!body || Array.isArray(body) || typeof body !== "object"
        || (Object.hasOwn(body, "orderId")
          && (typeof body.orderId !== "string" || !body.orderId.trim()))) {
        sendJson(response, 400, { error: "invalid_order_id" });
        return;
      }

      const result = await markGroupBuyActivityReadyForPickup(
        merchantReadyForPickupMatch[1],
        {
          orderId: merchantReadyForPickupMatch[2] ?? body.orderId,
          actorUserId: authUser.id,
          now: businessClock.nowIso(),
          pickupCredentialRepository: pickupPostgresReady ? pickupCredentialRepository : undefined,
          pushTokenRepository: pickupPostgresReady ? pushTokenRepository : undefined
        }
      );
      sendPickupServiceResult(response, result);
      return;
    }

    const merchantCancelActivityMatch = url.pathname.match(
      /^\/api\/merchant\/group-buy-activities\/([^/]+)\/cancel$/
    );
    if (request.method === "POST" && merchantCancelActivityMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const body = await readJsonBody(request);
      if (!String(body.reason || "").trim()) {
        sendJson(response, 400, { error: "reason is required" });
        return;
      }

      try {
        const result = await cancelMerchantGroupBuyActivity({
          activityId: merchantCancelActivityMatch[1],
          reason: String(body.reason).trim(),
          actorUserId: authUser.id,
          now: businessClock.nowIso(),
          canManageStore: (storeId) => canManageStore(authUser, storeId),
          merchantGroupBuyActivityCancelRepository,
          paymentAuthorizationCancelRepository,
          storePaymentAccountRepository,
          pushTokenRepository: activityCancelPushTokenRepository
        });
        if (result.error) {
          const statusByError = {
            activity_not_found: 404,
            store_access_denied: 403,
            activity_locked_by_deadline: 409,
            activity_not_cancellable: 409
          };
          sendJson(response, statusByError[result.error] || 409, result);
          return;
        }
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    const merchantSettleEarlyMatch = url.pathname.match(
      /^\/api\/merchant\/group-buy-activities\/([^/]+)\/settle-early$/
    );
    if (request.method === "POST" && merchantSettleEarlyMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const activityId = merchantSettleEarlyMatch[1];
      const activities = await groupBuyActivityReadRepository.listActivities();
      const activity = activities.find((candidate) => candidate.id === activityId);
      if (!activity) {
        sendJson(response, 404, { error: "activity_not_found" });
        return;
      }
      if (!canManageStore(authUser, activity.storeId)) {
        sendJson(response, 403, { error: "store_access_denied" });
        return;
      }
      // "confirmed" 是讀取 repository 為已達第一個折扣級距、仍在招募的活動提供的顯示狀態。顧客端進度畫面也使用同一訊號。此處沿用作為門檻，避免商家在尚未取得任何折扣時就鎖定結算。
      if (activity.status !== "confirmed") {
        sendJson(response, 409, {
          error: "tier_not_reached",
          status: activity.rawStatus,
          currentCups: activity.currentCups,
          targetCups: activity.targetCups
        });
        return;
      }

      try {
        const result = await settleGroupBuyActivity({
          activityId,
          actorUserId: authUser.id,
          force: true,
          now: businessClock.nowIso(),
          settlementRepository: settlementPostgresReady ? groupBuySettlementRepository : undefined,
          paymentCaptureRepository: settlementPostgresReady ? paymentCaptureRepository : undefined,
          authorizationCancelRepository: settlementPostgresReady ? paymentAuthorizationCancelRepository : undefined,
          pushTokenRepository: settlementPostgresReady ? pushTokenRepository : undefined
        });
        if (!result) {
          sendJson(response, 404, { error: "activity_not_found" });
          return;
        }
        sendSettlementResult(response, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "POST"
      && url.pathname === "/api/merchant/pickup-credentials/lookup") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const body = await readJsonBody(request);
      await handlePickupCodeRequest(response, authUser.id, () => lookupPickupCode({
        actorUserId: authUser.id,
        pickupCode: body.pickupCode,
        now: businessClock.nowIso(),
        pickupCredentialRepository: pickupPostgresReady ? pickupCredentialRepository : undefined
      }));
      return;
    }

    if (request.method === "POST"
      && url.pathname === "/api/merchant/pickup-credentials/redeem") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("merchant")) {
        sendJson(response, 403, { error: "Merchant role required" });
        return;
      }

      const body = await readJsonBody(request);
      await handlePickupCodeRequest(response, authUser.id, () => redeemPickupCode({
        actorUserId: authUser.id,
        pickupCode: body.pickupCode,
        now: businessClock.nowIso(),
        pickupCredentialRepository: pickupPostgresReady ? pickupCredentialRepository : undefined
      }));
      return;
    }

    const orderPickupCredentialMatch = url.pathname.match(
      /^\/api\/orders\/([^/]+)\/pickup-credential$/
    );
    if (request.method === "GET" && orderPickupCredentialMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const order = await customerOrderReadRepository.getOrderDetail(
        orderPickupCredentialMatch[1],
        { now: businessClock.nowIso() }
      );
      if (!order) {
        sendJson(response, 404, { error: "Order not found" });
        return;
      }
      if (!canAccessOrder(authUser, order)) {
        sendJson(response, 403, { error: "Order access denied" });
        return;
      }

      const credential = await getPickupCredentialForOrder(order.id, {
        now: businessClock.nowIso(),
        pickupCredentialRepository: pickupPostgresReady ? pickupCredentialRepository : undefined
      });
      sendJson(response, 200, { credential });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/customers/me/orders") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("customer")) return sendJson(response, 403, { error: "Customer role required" });
      sendJson(
        response,
        200,
        await customerOrderReadRepository.listCustomerOrders(
          authUser.id,
          { ...readOrderListQuery(url), now: businessClock.nowIso() }
        )
      );
      return;
    }

    // 顧客 ID 一律取自已驗證的權杖，不從 URL 或查詢字串讀取，因此顧客只能查到自己的統計總額。
    if (request.method === "GET" && url.pathname === "/api/customers/me/savings") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("customer")) return sendJson(response, 403, { error: "Customer role required" });
      sendJson(response, 200, {
        savings: await customerSavingsRepository.getSavingsSummary(authUser.id)
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/notification-preferences") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const preference = await notificationPreferenceRepository.getOrderNotificationPreference(authUser.id);
      if (!preference) return sendJson(response, 404, { error: "user_not_found" });
      sendJson(response, 200, preference);
      return;
    }

    if (request.method === "PATCH" && url.pathname === "/api/notification-preferences") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const body = await readJsonBody(request);
      if (!body || Array.isArray(body) || typeof body.orderNotificationsEnabled !== "boolean") {
        return sendJson(response, 400, { error: "invalid_order_notifications_enabled" });
      }
      const preference = await notificationPreferenceRepository.updateOrderNotificationPreference(
        authUser.id,
        body.orderNotificationsEnabled
      );
      if (!preference) return sendJson(response, 404, { error: "user_not_found" });
      sendJson(response, 200, preference);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/profile") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const profile = await userPublicProfileRepository.getUserPublicProfile(authUser.id, authUser.displayName);
      sendJson(response, 200, profile);
      return;
    }

    if (request.method === "PATCH" && url.pathname === "/api/profile") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const body = await readJsonBody(request);
      const displayAlias = typeof body?.displayAlias === "string" ? body.displayAlias.trim() : "";
      if (!displayAlias || displayAlias.length > 20) {
        return sendJson(response, 400, { error: "invalid_display_alias" });
      }
      const avatarKey = body?.avatarKey ?? null;
      if (avatarKey !== null && !KNOWN_AVATAR_KEYS.includes(avatarKey)) {
        return sendJson(response, 400, { error: "invalid_avatar_key" });
      }
      const profile = await userPublicProfileRepository.updateUserPublicProfile(authUser.id, { displayAlias, avatarKey });
      sendJson(response, 200, profile);
      return;
    }

    if (request.method === "DELETE" && url.pathname === "/api/profile") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const result = await accountClosureRepository.closeAccount({
        userId: authUser.id,
        now: businessClock.nowIso()
      });
      if (result.error) {
        sendJson(response, 404, { error: result.error });
        return;
      }
      sendJson(response, 200, { closed: true });
      return;
    }

    // 將此裝置的 Expo 推播權杖登記或重新指向目前登入的使用者。任何已驗證角色都可登記，包括顧客、商家與管理員。userId 一律取自已驗證的權杖，不採用請求主體。
    if (request.method === "POST" && url.pathname === "/api/push-tokens") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });

      const body = await readJsonBody(request);
      const expoPushToken = typeof body.expoPushToken === "string" ? body.expoPushToken.trim() : "";
      if (!expoPushToken || expoPushToken.length > 512) {
        return sendJson(response, 400, { error: "invalid_expo_push_token" });
      }
      if (!["ios", "android"].includes(body.platform)) {
        return sendJson(response, 400, { error: "invalid_platform" });
      }
      // 選填。App 會在可取得時盡力傳送目前位置（見 registerForPushNotifications），只用於開啟 notify-nearby-customers 活動選項時尋找附近顧客。
      // 超出範圍的值會丟棄，不會拒絕整筆請求，只是這次不會把該裝置算為「附近」。兩個座標軸一起驗證，因為 upsert 的 COALESCE 會對省略的座標保留原值。若只傳新的一軸，
      // 就會和另一軸的舊值配對，還把整列標記為最新，因此一律一起丟棄。
      const hasValidLatitude = typeof body.latitude === "number" && body.latitude >= -90 && body.latitude <= 90;
      const hasValidLongitude = typeof body.longitude === "number" && body.longitude >= -180 && body.longitude <= 180;
      const latitude = hasValidLatitude && hasValidLongitude ? body.latitude : undefined;
      const longitude = hasValidLatitude && hasValidLongitude ? body.longitude : undefined;

      await pushTokenRepository.upsertPushToken({
        userId: authUser.id,
        expoPushToken,
        platform: body.platform,
        latitude,
        longitude
      });
      sendJson(response, 200, { success: true });
      return;
    }

    const merchantOrdersMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/orders$/);
    if (request.method === "GET" && merchantOrdersMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantOrdersMatch[1])) {
        return sendJson(response, 403, { error: "Store access denied" });
      }
      sendJson(
        response,
        200,
        await customerOrderReadRepository.listMerchantStoreOrders(
          merchantOrdersMatch[1],
          { ...readOrderListQuery(url), now: businessClock.nowIso() }
        )
      );
      return;
    }

    // 和上方門市訂單路由使用相同的防護。URL 指定的門市必須由已驗證權杖所屬的商家帳號管理，所以商家只能讀取自己門市的統計。
    const merchantStatisticsMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/statistics$/);
    if (request.method === "GET" && merchantStatisticsMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantStatisticsMatch[1])) {
        return sendJson(response, 403, { error: "Store access denied" });
      }
      // getStoreStatistics 是此端點的主要統計，getStoreWeeklyTrend 則是後加的趨勢圖。只有趨勢查詢暫時失敗時，原本端點依賴的主要統計仍應成功。
      // 此時只標記趨勢無法取得，行動端的 normalizeMerchantStatistics 會設定 weeklyTrendUnavailable，
      // MerchantStatisticsScreen 會顯示個別提示，其他資料仍能回傳。
      const [statistics, weeklyTrend] = await Promise.all([
        merchantStatisticsRepository.getStoreStatistics(merchantStatisticsMatch[1]),
        // 失敗時回傳 null。getStoreWeeklyTrend 成功時一律回傳包含所有週次的陣列，沒訂單的週次也會填零。若在此將失敗轉成 []，就難以區分查詢失敗與門市確實沒有訂單。
        // 行動用戶端（mobile/src/utils/merchantStatistics.js）將 null 視為「無法載入趨勢」並單獨提示，同時照常顯示其他門市統計。
        merchantStatisticsRepository.getStoreWeeklyTrend(merchantStatisticsMatch[1]).catch((error) => {
          console.error("getStoreWeeklyTrend failed:", error.message);
          return null;
        }),
      ]);
      sendJson(response, 200, { statistics: { ...statistics, weeklyTrend } });
      return;
    }

    const merchantRefundRequestsMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/refund-requests$/);
    if (request.method === "GET" && merchantRefundRequestsMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantRefundRequestsMatch[1])) {
        return sendJson(response, 403, { error: "Store access denied" });
      }
      const listInput = {
        storeId: merchantRefundRequestsMatch[1],
        status: url.searchParams.get("status") || undefined
      };
      const refundRequests = refundPostgresReady
        ? await paymentRefundRepository.listRefundRequestsForStore(listInput)
        : listRefundRequestsForStore(listInput.storeId, { status: listInput.status });
      sendJson(response, 200, { refundRequests });
      return;
    }

    const merchantRefundMarksListMatch = url.pathname.match(/^\/api\/merchant\/stores\/([^/]+)\/refund-marks$/);
    if (request.method === "GET" && merchantRefundMarksListMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("merchant") || !canManageStore(authUser, merchantRefundMarksListMatch[1])) {
        return sendJson(response, 403, { error: "Store access denied" });
      }
      const refundMarks = await merchantRefundMarkRepository.listRefundMarksForStore({
        storeId: merchantRefundMarksListMatch[1],
        status: url.searchParams.get("status") || undefined
      });
      sendJson(response, 200, { refundMarks });
      return;
    }

    const createMerchantRefundRequestMatch = url.pathname.match(/^\/api\/merchant\/orders\/([^/]+)\/refund-requests$/);
    if (request.method === "POST" && createMerchantRefundRequestMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await createMerchantRefundRequest({
          authUser,
          orderId: createMerchantRefundRequestMatch[1],
          body,
          paymentRefundRepository: refundPostgresReady ? paymentRefundRepository : undefined
        });
        sendJson(response, 201, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    // 方案 B 自行回報退款（2026-10-21）。商家與顧客自行處理退款。此處只記錄商家回報的結果，不呼叫金流服務商。權限、門市歸屬和金額檢查都在 merchantRefundMarkService。
    const markOrderRefundedMatch = url.pathname.match(/^\/api\/merchant\/orders\/([^/]+)\/refund-marks$/);
    if (request.method === "POST" && markOrderRefundedMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await markOrderRefundedByMerchant({
          authUser,
          orderId: markOrderRefundedMatch[1],
          body,
          merchantRefundMarkRepository
        });
        sendJson(response, result.idempotent ? 200 : 201, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    // 在 24 小時期限內撤銷退款標記。規則見 docs/payment-rules-and-flow.md 的「退款」一節。
    const revokeRefundMarkMatch = url.pathname.match(/^\/api\/merchant\/orders\/([^/]+)\/refund-marks\/([^/]+)\/revoke$/);
    if (request.method === "POST" && revokeRefundMarkMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      try {
        const result = await revokeMerchantRefundMark({
          authUser,
          orderId: revokeRefundMarkMatch[1],
          markId: revokeRefundMarkMatch[2],
          merchantRefundMarkRepository
        });
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/orders") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("customer")) {
        sendJson(response, 403, { error: "Customer role required" });
        return;
      }

      const body = await readJsonBody(request);
      const validationError = validateCreateOrder(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }

      const result = await customerOrderWriteRepository.createOrder({
        ...body,
        customerUserId: authUser.id,
        now: businessClock.nowIso()
      });
      if (sendOrderItemValidationError(response, result)) return;
      if (result?.error === "activity_not_found") {
        sendJson(response, 404, { error: "Group-buy activity not found" });
        return;
      }
      if (result?.error === "customer_not_found") {
        sendJson(response, 404, { error: "Customer not found" });
        return;
      }
      if (result?.error === "order_already_exists") {
        sendJson(response, 409, {
          error: "Customer already has an active order for this group-buy activity",
          orderId: result.orderId
        });
        return;
      }
      if (result?.error === "activity_not_joinable") {
        sendJson(response, 409, { error: "Group-buy activity is not joinable", status: result.status });
        return;
      }
      if (result?.error === "capacity_exceeded") {
        sendJson(response, 409, {
          error: "Group-buy activity capacity exceeded",
          maximumCups: result.maximumCups,
          authorizedCups: result.authorizedCups,
          requestedCups: result.requestedCups
        });
        return;
      }

      sendJson(response, 201, { order: result.order });
      return;
    }

    const orderRevisionMatch = url.pathname.match(/^\/api\/orders\/([^/]+)\/revisions$/);
    if (request.method === "POST" && orderRevisionMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("customer")) {
        sendJson(response, 403, { error: "Customer role required" });
        return;
      }

      const body = await readJsonBody(request);
      const validationError = validateUpdateOrder(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }

      const revisionInput = {
        ...body,
        orderId: orderRevisionMatch[1],
        customerUserId: authUser.id,
        now: businessClock.nowIso()
      };
      const result = orderRevisionPostgresReady
        ? await orderRevisionRepository.createRevision(revisionInput)
        : createOrderRevision(revisionInput);
      if (sendOrderItemValidationError(response, result)) return;
      if (result?.error === "order_not_found") {
        sendJson(response, 404, { error: "Order not found" });
        return;
      }
      if (result?.error === "order_access_denied") {
        sendJson(response, 403, { error: "Order access denied" });
        return;
      }
      if (result?.error === "order_not_revisable") {
        sendJson(response, 409, {
          error: "Order is not revisable after authorization",
          status: result.status,
          paymentStatus: result.paymentStatus,
          authorizationStatus: result.authorizationStatus
        });
        return;
      }
      if (result?.error === "activity_not_joinable") {
        sendJson(response, 409, { error: "Group-buy activity is not joinable", status: result.status });
        return;
      }
      if (result?.error === "order_locked_by_deadline") {
        sendJson(response, 409, {
          error: "Order is locked by deadline",
          deadlineAt: result.deadlineAt,
          lockMinutes: result.lockMinutes
        });
        return;
      }
      if (result?.error === "order_revision_already_pending") {
        sendJson(response, 409, {
          error: "Order already has a pending revision",
          orderRevisionId: result.orderRevisionId
        });
        return;
      }
      if (result?.error === "order_authorization_missing") {
        sendJson(response, 409, { error: "Order authorization is missing" });
        return;
      }
      if (result?.error === "capacity_exceeded") {
        sendJson(response, 409, {
          error: "Group-buy activity capacity exceeded",
          maximumCups: result.maximumCups,
          authorizedCups: result.authorizedCups,
          requestedCups: result.requestedCups
        });
        return;
      }

      sendJson(response, 201, { revision: result.revision });
      return;
    }

    const orderCancelMatch = url.pathname.match(/^\/api\/orders\/([^/]+)\/cancel$/);
    if (request.method === "POST" && orderCancelMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("customer")) return sendJson(response, 403, { error: "Customer role required" });
      const body = await readJsonBody(request);
      if (!String(body.idempotencyKey || "").trim()) {
        return sendJson(response, 400, { error: "idempotencyKey is required" });
      }
      const order = await customerOrderReadRepository.getOrderDetail(
        orderCancelMatch[1],
        { now: businessClock.nowIso() }
      );
      if (!order) return sendJson(response, 404, { error: "Order not found" });
      if (!canAccessOrder(authUser, order)) return sendJson(response, 403, { error: "Order access denied" });
      const requestedAt = businessClock.nowIso();
      const cancelOperation = async () => {
        const lockedOrder = await customerOrderReadRepository.getOrderDetail(
          order.id,
          { now: requestedAt }
        );
        if (!lockedOrder) return sendJson(response, 404, { error: "Order not found" });
        const eligibility = await customerOrderCancelRepository.getEligibility({
          orderId: lockedOrder.id,
          customerUserId: authUser.id,
          now: requestedAt
        });
        if (eligibility.error) {
          return sendJson(response, eligibility.error === "order_not_found" ? 404 : 409, eligibility);
        }
        const customerVoidInput = {
          orderId: lockedOrder.id,
          provider: lockedOrder.latestLinePayAuthorization?.provider || "line_pay",
          reason: "customer_cancelled_order",
          authorizationCancelRepository: paymentAuthorizationCancelRepository,
          storePaymentAccountRepository,
          operationLockHeld: paymentAuthorizationCancelRepository.kind === "postgres"
        };
        if (lockedOrder.paymentStatus === "authorized") {
          try {
            await voidLinePayAuthorization(customerVoidInput);
          } catch (error) {
            if (error instanceof PaymentServiceError) return sendJson(response, error.statusCode, error.payload);
            throw error;
          }
        } else if (lockedOrder.paymentStatus === "failed"
          && lockedOrder.latestLinePayAuthorization?.status === "authorized") {
          // 提前結算後請款失敗的訂單，LINE Pay 上的圈存還在，退出時一併解除。解除失敗不擋退出（款項沒被扣），改發警報。
          try {
            await voidLinePayAuthorization(customerVoidInput);
          } catch (error) {
            await sendPaymentMismatchAlert({
              orderId: lockedOrder.id, providerTransactionId: null, amount: null,
              reason: `customer_cancel_leftover_hold_void_failed: ${error.message}`
            });
          }
        }
        const result = await customerOrderCancelRepository.cancelOrder({
          orderId: lockedOrder.id,
          customerUserId: authUser.id,
          idempotencyKey: String(body.idempotencyKey),
          reason: body.reason || "customer_withdrawal",
          now: requestedAt
        });
        if (result.error) return sendJson(response, result.error === "order_not_found" ? 404 : 409, result);
        result.order = await customerOrderReadRepository.getOrderDetail(
          lockedOrder.id,
          { now: requestedAt }
        );
        sendJson(response, 200, result);
      };
      try {
        if (paymentAuthorizationCancelRepository.kind === "postgres") {
          await paymentAuthorizationCancelRepository.withOperationLock({
            orderId: order.id,
            leaseMs: 300_000
          }, cancelOperation);
        } else {
          await withOperationLease({
            lockKey: `order:${order.id}:payment-lifecycle`,
            leaseMs: 300_000
          }, cancelOperation);
        }
      } catch (error) {
        if (error instanceof OperationLeaseError || error?.code === "operation_locked") {
          sendJson(response, 409, {
            error: "operation_locked",
            status: "retry_later",
            lockKey: error.lock.lockKey,
            lockedUntil: error.lock.lockedUntil
          });
          return;
        }
        throw error;
      }
      return;
    }

    const orderMatch = url.pathname.match(/^\/api\/orders\/([^/]+)$/);
    if (request.method === "PATCH" && orderMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("customer")) {
        sendJson(response, 403, { error: "Customer role required" });
        return;
      }

      const body = await readJsonBody(request);
      const validationError = validateUpdateOrder(body);
      if (validationError) {
        sendJson(response, 400, { error: validationError });
        return;
      }

      const result = await customerOrderWriteRepository.updateOrder({
        ...body,
        orderId: orderMatch[1],
        customerUserId: authUser.id,
        now: businessClock.nowIso()
      });
      if (sendOrderItemValidationError(response, result)) return;
      if (result?.error === "order_not_found") {
        sendJson(response, 404, { error: "Order not found" });
        return;
      }
      if (result?.error === "order_access_denied") {
        sendJson(response, 403, { error: "Order access denied" });
        return;
      }
      if (result?.error === "order_not_editable") {
        sendJson(response, 409, {
          error: "Order is not editable before authorization",
          status: result.status,
          paymentStatus: result.paymentStatus
        });
        return;
      }
      if (result?.error === "customer_not_found") {
        sendJson(response, 404, { error: "Customer not found" });
        return;
      }
      if (result?.error === "activity_not_found") {
        sendJson(response, 404, { error: "Group-buy activity not found" });
        return;
      }
      if (result?.error === "activity_not_joinable") {
        sendJson(response, 409, { error: "Group-buy activity is not joinable", status: result.status });
        return;
      }
      if (result?.error === "capacity_exceeded") {
        sendJson(response, 409, {
          error: "Group-buy activity capacity exceeded",
          maximumCups: result.maximumCups,
          authorizedCups: result.authorizedCups,
          requestedCups: result.requestedCups
        });
        return;
      }

      clearPendingLinePayAuthorizationsForOrderUpdate(
        orderMatch[1],
        result.failedAuthorizations || []
      );

      sendJson(response, 200, { order: result.order });
      return;
    }

    if (request.method === "GET" && orderMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const order = await customerOrderReadRepository.getOrderDetail(
        orderMatch[1],
        { now: businessClock.nowIso() }
      );
      if (!order) {
        sendJson(response, 404, { error: "Order not found" });
        return;
      }
      if (!canAccessOrder(authUser, order)) {
        sendJson(response, 403, { error: "Order access denied" });
        return;
      }

      sendJson(response, 200, { order });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/payments/line-pay/request") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      const lineRequestLockoutMs = LINE_PAY_REQUEST_RATE_LIMIT.getLockoutRemainingMs(authUser.id);
      if (lineRequestLockoutMs > 0) {
        sendJson(response, 429, { error: "too_many_attempts", retryAfterMinutes: formatLockoutMinutes(lineRequestLockoutMs) });
        return;
      }
      LINE_PAY_REQUEST_RATE_LIMIT.recordAttempt(authUser.id);

      const body = await readJsonBody(request);
      try {
        const result = await requestLinePayAuthorization({
          authUser,
          body,
          now: businessClock.nowIso(),
          authorizationRequestRepository: paymentAuthorizationRequestRepository,
          authorizationCancelRepository: paymentAuthorizationCancelRepository,
          orderRevisionRepository,
          reliabilityJobRepository,
          storePaymentAccountRepository
        });
        sendJson(response, 201, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/payments/line-pay/repay") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await requestManualLinePayRepayment({
          authUser,
          body,
          now: businessClock.nowIso(),
          manualRepaymentRepository,
          paymentCaptureRepository,
          authorizationCancelRepository: paymentAuthorizationCancelRepository,
          authorizationRequestRepository: paymentAuthorizationRequestRepository,
          reliabilityJobRepository,
          storePaymentAccountRepository
        });
        sendJson(response, 201, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/payments/line-pay/refund") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await refundLinePayPayment({
          authUser,
          body,
          paymentRefundRepository: refundPostgresReady ? paymentRefundRepository : undefined,
          storePaymentAccountRepository
        });
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/payments/line-pay/confirm") {
      const transactionId = url.searchParams.get("transactionId");
      const orderId = url.searchParams.get("orderId");
      let result;
      try {
        result = await confirmLinePayAuthorization({
          transactionId,
          orderId,
          now: businessClock.nowIso(),
          authorizationConfirmRepository: paymentAuthorizationConfirmRepository,
          authorizationCancelRepository: paymentAuthorizationCancelRepository,
          manualRepaymentRepository,
          storePaymentAccountRepository
        });
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          // 此路由其他分支都會建立 HTML 結果頁和 App 深層連結。顧客只能透過這次瀏覽器重新導向回到 App，
          // 因此 PaymentServiceError（例如對帳排程同時查同一筆交易造成的 409 payment_operation_locked）不得落入一般 JSON 錯誤處理。
          sendHtml(response, error.statusCode, buildLinePayResultPage({
            title: "LINE Pay 預授權無法完成",
            message: error.statusCode === 409
              ? "這筆付款正在處理中，請稍後回到 App 查看結果。"
              : "處理這筆付款時發生錯誤，請回到 App 重新確認訂單狀態。",
            detail: error.payload?.error,
            appReturnUrl: buildLinePayAppReturnUrl({
              orderId,
              transactionId,
              status: "failed",
              error: error.payload?.error
            })
          }));
          return;
        }
        throw error;
      }

      if (result?.error === "capacity_exceeded") {
        const voidStatus = result.voidResult?.status
          || (result.voidError ? `void_failed: ${result.voidError.message}` : "void_not_attempted");
        sendHtml(response, 409, buildLinePayResultPage({
          title: "LINE Pay 預授權無法完成",
          message: "團購已達杯數上限，這筆訂單沒有加入團購。",
          detail: `Maximum cups: ${result.maximumCups} / Authorized cups: ${result.authorizedCups} / Requested cups: ${result.requestedCups} / Void: ${voidStatus}`,
          appReturnUrl: buildLinePayAppReturnUrl({
            orderId: result.pendingPayment?.orderId || orderId,
            transactionId,
            status: "failed",
            paymentFlow: result.paymentFlow,
            error: result.error
          })
        }));
        return;
      }

      if (result?.error) {
        sendHtml(response, 409, buildLinePayResultPage({
          title: result.paymentFlow === "direct_repayment"
            ? "LINE Pay 重新付款無法完成"
            : "LINE Pay 預授權無法完成",
          message: result.error,
          detail: result.authorization ? `Authorization status: ${result.authorization.status}` : undefined,
          appReturnUrl: buildLinePayAppReturnUrl({
            orderId: result.pendingPayment?.orderId || orderId,
            transactionId,
            status: "failed",
            paymentFlow: result.paymentFlow,
            error: result.error
          })
        }));
        return;
      }

      if (!result) {
        sendHtml(response, 409, buildLinePayResultPage({
          title: "LINE Pay 預授權無法完成",
          message: "找不到待確認的付款資料。請回到 App 重新發起預授權。",
          appReturnUrl: buildLinePayAppReturnUrl({
            orderId,
            transactionId,
            status: "failed",
            error: "pending_payment_not_found"
          })
        }));
        return;
      }

      sendHtml(response, 200, buildLinePayResultPage({
        title: result.paymentFlow === "direct_repayment"
          ? "LINE Pay 重新付款完成"
          : "LINE Pay 預授權完成",
        message: result.paymentFlow === "direct_repayment"
          ? "付款已完成，訂單已進入製作流程。請回到 App 查看訂單。"
          : "目前僅完成授權，尚未正式請款。請回到 App 查看團購進度。",
        detail: `Order ID: ${result.pendingPayment.orderId}${result.authorization ? ` / Authorization: ${result.authorization.status}` : ""}`,
        rawCode: result.payload.returnCode,
        appReturnUrl: buildLinePayAppReturnUrl({
          orderId: result.pendingPayment.orderId,
          transactionId,
          status: result.paymentFlow === "direct_repayment" ? "captured" : "authorized",
          paymentFlow: result.paymentFlow
        })
      }));
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/payments/line-pay/cancel") {
      const transactionId = url.searchParams.get("transactionId");
      const orderId = url.searchParams.get("orderId");
      let cancelled;
      try {
        cancelled = await cancelLinePayAuthorization({
          transactionId,
          orderId,
          authorizationCancelRepository: paymentAuthorizationCancelRepository
        });
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendHtml(response, error.statusCode, buildLinePayResultPage({
            title: "LINE Pay 預授權取消失敗",
            message: error.statusCode === 409
              ? "這筆付款正在處理中，請稍後回到 App 查看結果。"
              : "處理這筆取消時發生錯誤，請回到 App 重新確認訂單狀態。",
            detail: error.payload?.error,
            appReturnUrl: buildLinePayAppReturnUrl({
              orderId,
              transactionId,
              status: "failed",
              error: error.payload?.error
            })
          }));
          return;
        }
        throw error;
      }
      const directRepayment = cancelled.authorization?.paymentFlow === "direct_repayment"
        || cancelled.pendingPayment?.paymentFlow === "direct_repayment";

      sendHtml(response, 200, buildLinePayResultPage({
        title: directRepayment ? "LINE Pay 重新付款已取消" : "LINE Pay 預授權已取消",
        message: directRepayment
          ? "你可以在付款期限前回到 App 再次付款。"
          : "你可以回到 App 重新發起預授權。",
        appReturnUrl: buildLinePayAppReturnUrl({
          orderId: cancelled.orderId || orderId,
          transactionId: cancelled.transactionId || transactionId,
          status: "cancelled",
          paymentFlow: directRepayment ? "direct_repayment" : "authorization"
        })
      }));
      return;
    }

    const adminSettleActivityMatch = url.pathname.match(/^\/api\/admin\/group-buy-activities\/([^/]+)\/settle$/);
    if (request.method === "GET" && url.pathname === "/api/admin/payment-reliability/alerts") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("admin")) {
        sendJson(response, 403, { error: "Admin role required" });
        return;
      }
      const jobType = url.searchParams.get("jobType") || null;
      const status = url.searchParams.get("status") || null;
      const limit = Number(url.searchParams.get("limit") || 50);
      const validJobTypes = new Set(["reconcile_line_pay_request", "settle_group_buy_activity"]);
      const validStatuses = new Set(["failed"]);
      if (jobType && !validJobTypes.has(jobType)) {
        sendJson(response, 400, { error: "Invalid jobType filter" });
        return;
      }
      if ((status && !validStatuses.has(status)) || !Number.isInteger(limit) || limit <= 0) {
        sendJson(response, 400, { error: "Invalid status or limit filter" });
        return;
      }
      const alerts = await reliabilityJobRepository.listAlerts({
        jobType,
        status,
        limit
      });
      sendJson(response, 200, {
        alerts,
        count: alerts.length,
        filters: {
          jobType,
          status
        }
      });
      return;
    }

    if (request.method === "POST" && adminSettleActivityMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("admin")) {
        sendJson(response, 403, { error: "Admin role required" });
        return;
      }

      const body = await readJsonBody(request);
      const result = await settleGroupBuyActivity({
        activityId: adminSettleActivityMatch[1],
        actorUserId: authUser.id,
        force: Boolean(body.force),
        now: businessClock.nowIso(),
        settlementRepository: settlementPostgresReady ? groupBuySettlementRepository : undefined,
        paymentCaptureRepository: settlementPostgresReady ? paymentCaptureRepository : undefined,
        authorizationCancelRepository: settlementPostgresReady ? paymentAuthorizationCancelRepository : undefined,
        pushTokenRepository: settlementPostgresReady ? pushTokenRepository : undefined
      });

      if (!result) {
        sendJson(response, 404, { error: "Group-buy activity not found" });
        return;
      }
      sendSettlementResult(response, result);
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/admin/refund-requests") {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) return sendJson(response, 401, { error: "Authentication required" });
      if (!authUser.roles.includes("admin")) {
        return sendJson(response, 403, { error: "Admin role required" });
      }
      const listInput = { status: url.searchParams.get("status") || undefined };
      const refundRequests = refundPostgresReady
        ? await paymentRefundRepository.listRefundRequestsForAdmin(listInput)
        : listRefundRequestsForAdmin(listInput);
      sendJson(response, 200, { refundRequests });
      return;
    }

    const approveRefundRequestMatch = url.pathname.match(/^\/api\/admin\/refund-requests\/([^/]+)\/approve$/);
    if (request.method === "POST" && approveRefundRequestMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await approveRefundRequest({
          authUser,
          requestId: approveRefundRequestMatch[1],
          body,
          paymentRefundRepository: refundPostgresReady ? paymentRefundRepository : undefined,
          storePaymentAccountRepository
        });
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    const rejectRefundRequestMatch = url.pathname.match(/^\/api\/admin\/refund-requests\/([^/]+)\/reject$/);
    if (request.method === "POST" && rejectRefundRequestMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }

      const body = await readJsonBody(request);
      try {
        const result = await rejectRefundRequest({
          authUser,
          requestId: rejectRefundRequestMatch[1],
          body,
          paymentRefundRepository: refundPostgresReady ? paymentRefundRepository : undefined
        });
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    const adminActivityMatch = url.pathname.match(/^\/api\/admin\/group-buy-activities\/([^/]+)$/);
    if (request.method === "DELETE" && adminActivityMatch) {
      const authUser = await getAuthenticatedUser(request);
      if (!authUser) {
        sendJson(response, 401, { error: "Authentication required" });
        return;
      }
      if (!authUser.roles.includes("admin")) {
        sendJson(response, 403, { error: "Admin role required" });
        return;
      }

      const body = await readJsonBody(request);
      // 沿用商家自行取消時同一套已驗證的連帶取消邏輯（2026-08-20）。先前直接呼叫 cancelGroupBuyActivity() 只會改活動狀態，留下未處理的訂單及付款授權。
      // 此資料一致性問題已於 2026-08-17 記在 docs/AI-security-review-log.md。canManageStore 一律回傳 true，管理員可取消任何門市的活動。
      // 傳入 actionType，以保留此路由原有且獨立的稽核動作類型。
      try {
        const result = await cancelMerchantGroupBuyActivity({
          activityId: adminActivityMatch[1],
          reason: (body.reason && String(body.reason).trim()) || "Cancelled by admin action.",
          actorUserId: authUser.id,
          now: businessClock.nowIso(),
          canManageStore: () => true,
          actionType: "admin_cancel_group_buy_activity",
          unconditional: true,
          merchantGroupBuyActivityCancelRepository,
          paymentAuthorizationCancelRepository,
          storePaymentAccountRepository,
          pushTokenRepository: activityCancelPushTokenRepository
        });
        if (result.error) {
          const statusByError = {
            activity_not_found: 404,
            activity_locked_by_deadline: 409,
            activity_not_cancellable: 409
          };
          sendJson(response, statusByError[result.error] || 409, result);
          return;
        }
        // 回傳完整的連帶取消結果。即使部分失敗，例如一筆訂單的服務商解除授權失敗，活動本身仍已取消。管理員需要 cancelledOrderCount/failedOrderIds 才知道後續要處理什麼，單回傳 { activity } 會讓這個 200 回應看起來像完全成功。
        sendJson(response, 200, result);
      } catch (error) {
        if (error instanceof PaymentServiceError) {
          sendJson(response, error.statusCode, error.payload);
          return;
        }
        throw error;
      }
      return;
    }

    // 僅供開發使用的測試主控台。原先是 local-dev-console/ 的獨立程序，使用連接埠 3100，於 2026-08-23 併入成同一個工具。
    // 供本機測試模擬顧客 GPS 和全域營業時鐘，不會改帳號、角色或門市權限。必須同時通過 isDevAuthModeEnabled()（帳號清單本身就需要 AUTH_DEV_MODE）與 isLoopbackRequest。原本程序只繫結 127.0.0.1，因此沿用相同的連線範圍。網頁預覽與 Android 模擬器能使用，因為模擬器會將 10.0.2.2 對應到主機迴路介面。區域網路中的實體手機仍無法連線。
    // 自 2026-08-24 起，這個主控台納入 /admin 後端，共用導覽和工作階段。人員操作的頁面與控制 API 除了限定迴路連線，也要求同一套 /admin 登入。
    // 下方兩條給 App 使用的路由例外。行動 App 在開發測試時直接呼叫它們模擬位置，不經瀏覽器，也沒有管理員工作階段，因此只檢查迴路連線與開發模式。
    if (url.pathname === "/dev-console" || url.pathname.startsWith("/dev-console/") || url.pathname === "/admin/dev-console") {
      if (!isDevAuthModeEnabled() || !isLoopbackRequest(request)) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }

      const isAppFacingDevConsoleRoute = (request.method === "GET" && url.pathname === "/dev-console/api/app/config")
        || (request.method === "POST" && url.pathname === "/dev-console/api/app/report");
      if (!isAppFacingDevConsoleRoute) {
        const adminUser = await requireAdminWebUser(request, response);
        if (!adminUser) return;
      }

      // 這是主控台唯一實際渲染的頁面，放在管理側欄的共用版面內。點選側欄連結時和其他管理頁一樣，只換右側內容，側欄會保留。內容包在 "shell" div 中，
      // 讓 devConsole/public/styles.css 的頁面範圍規則（.shell a、.shell h1 等）能套用到此處，同時避免影響同份文件裡管理版面的側欄和頁面標題。
      if (request.method === "GET" && url.pathname === "/admin/dev-console") {
        sendHtml(response, 200, renderAdminPage({
          title: "本機測試控制台",
          bodyHtml: `<div class="shell">${renderDevConsoleBody()}</div>`,
          activeNav: "devConsole",
        }));
        return;
      }

      // /dev-console 原本是完整的獨立頁面，有自己的 <html>，沒有管理側欄。兩條路由現在要求完全相同的登入，繼續各自維護頁面外框容易不同步，因此改用單純重新導向。舊書籤或直接連結仍會抵達唯一實際頁面。
      if (request.method === "GET" && (url.pathname === "/dev-console" || url.pathname === "/dev-console/")) {
        response.writeHead(302, { Location: "/admin/dev-console" });
        response.end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/dev-console/styles.css") {
        const content = await fs.readFile(path.join(__dirname, "devConsole", "public", "styles.css"));
        response.writeHead(200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-store" });
        response.end(content);
        return;
      }
      if (request.method === "GET" && url.pathname === "/dev-console/app.js") {
        const content = await fs.readFile(path.join(__dirname, "devConsole", "public", "app.js"));
        response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" });
        response.end(content);
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/status") {
        const devConsoleState = getDevConsoleState();
        sendJson(response, 200, {
          console: { ok: true, localOnly: true },
          backend: { ok: true, statusCode: 200, service: "drink-group-buy-backend", error: null },
          configVersion: getDevConsoleCustomerConfig(normalizeDevConsoleCustomerId(devConsoleState.appReport?.user?.id)).version,
          appReport: devConsoleState.appReport
        });
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/accounts") {
        try {
          const users = await authProfileReadRepository.listDevUsers();
          sendJson(response, 200, { ok: true, statusCode: 200, error: null, accounts: users.map(toConsoleAccount) });
        } catch (error) {
          sendJson(response, 200, { ok: false, accounts: [], statusCode: null, error: error.message });
        }
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/business-time") {
        sendJson(response, 200, { businessTime: businessClock.getSnapshot() });
        return;
      }

      if (request.method === "PUT" && url.pathname === "/dev-console/api/business-time") {
        try {
          const body = await readJsonBody(request);
          const businessTime = businessClock.configure(body, { nodeEnv: process.env.NODE_ENV });
          await recordDevConsoleBusinessTimeUpdate(businessTime);
          sendJson(response, 200, { businessTime });
        } catch (error) {
          sendJson(response, 400, { error: error.code || "business_time_invalid", message: error.message });
        }
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/config") {
        const devConsoleState = getDevConsoleState();
        sendJson(response, 200, { config: devConsoleState.config, customerConfigs: devConsoleState.customerConfigs });
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/app/config") {
        const userId = normalizeDevConsoleCustomerId(url.searchParams.get("userId"));
        sendJson(response, 200, { userId, config: getDevConsoleCustomerConfig(userId) });
        return;
      }

      if (request.method === "PUT" && url.pathname === "/dev-console/api/config") {
        try {
          const body = await readJsonBody(request);
          sendJson(response, 200, await updateDevConsoleCustomerConfig(body));
        } catch (error) {
          if (error instanceof PaymentServiceError) {
            sendJson(response, error.statusCode, error.payload);
            return;
          }
          throw error;
        }
        return;
      }

      if (request.method === "POST" && url.pathname === "/dev-console/api/config/reset") {
        try {
          const body = await readJsonBody(request);
          sendJson(response, 200, await resetDevConsoleCustomerConfig(body));
        } catch (error) {
          if (error instanceof PaymentServiceError) {
            sendJson(response, error.statusCode, error.payload);
            return;
          }
          throw error;
        }
        return;
      }

      if (request.method === "GET" && url.pathname === "/dev-console/api/events") {
        sendJson(response, 200, { events: getDevConsoleState().events });
        return;
      }

      if (request.method === "POST" && url.pathname === "/dev-console/api/app/report") {
        try {
          const body = await readJsonBody(request);
          sendJson(response, 200, { appReport: await recordDevConsoleAppReport(body) });
        } catch (error) {
          if (error instanceof PaymentServiceError) {
            sendJson(response, error.statusCode, error.payload);
            return;
          }
          throw error;
        }
        return;
      }

      sendJson(response, 404, { error: "Not found" });
      return;
    }

    // 伺服器渲染的管理網頁主控台。使用純 HTML 與表單，無須建置。為何取代行動 App 僅供開發用的管理畫面，見 docs/AI-architecture.md。
    // 工作階段以 Cookie 保存 createAuthToken() 為行動 API 簽發的同一種權杖，因此下方每項寫入都沿用 JSON 管理 API 的 service 函式，以及相同的稽核、冪等性和角色檢查。
    if (request.method === "GET" && url.pathname === "/admin/login") {
      const existingAdminUser = await getAdminWebUser(request);
      if (existingAdminUser) {
        response.writeHead(302, { Location: "/admin" });
        response.end();
        return;
      }

      const lockoutRemainingMs = getAdminLoginLockoutRemainingMs(request);
      const loginError = lockoutRemainingMs > 0
        ? `登入失敗次數過多，請於 ${formatLockoutMinutes(lockoutRemainingMs)} 分鐘後再試。`
        : url.searchParams.get("error") === "1" ? "密碼錯誤，請再試一次。" : null;
      sendHtml(response, 200, renderAdminLoginPage({
        error: loginError,
        showLocalDevAutoLogin: isDevAuthModeEnabled() && isLoopbackRequest(request)
      }));
      return;
    }

    // 本機開發便利功能。沿用 /dev-console 的迴路連線加開發模式限制（見下方 isDevAuthModeEnabled/isLoopbackRequest）。
    // 確定只能來自這台主機的請求可省略重新輸入 ADMIN_WEB_PASSWORDS，因為密碼已存在該機器的 .env。刻意使用必須由使用者按鈕觸發的 POST。
    // 若由 GET /admin/login 自動觸發，沒有使用者動作的普通 GET 也可能被跨來源資源觸發，例如 <img> 或開發者恰好開著的另一頁背景 fetch，
    // 導致瀏覽器在未經要求的情況下登入。要求按按鈕後，攻擊頁面需在同一來源執行指令碼才能觸發，而同源政策會阻止這種做法。
    if (request.method === "POST" && url.pathname === "/admin/login/local-dev") {
      if (!isDevAuthModeEnabled() || !isLoopbackRequest(request)) {
        sendJson(response, 404, { error: "Not found" });
        return;
      }
      const session = await resolveAdminWebSessionCookie();
      if (!session.cookie) {
        sendJson(response, 500, { error: session.error || "local_dev_login_failed" });
        return;
      }
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": session.cookie
      });
      response.end(JSON.stringify({ redirectTo: "/admin" }));
      return;
    }

    if (request.method === "POST" && url.pathname === "/admin/login") {
      const lockoutRemainingMs = getAdminLoginLockoutRemainingMs(request);
      if (lockoutRemainingMs > 0) {
        sendHtml(response, 429, renderAdminLoginPage({
          error: `登入失敗次數過多，請於 ${formatLockoutMinutes(lockoutRemainingMs)} 分鐘後再試。`
        }));
        return;
      }

      const body = await readFormBody(request);
      if (!verifyAdminWebPassword(body.password)) {
        recordAdminLoginFailure(request);
        response.writeHead(302, { Location: "/admin/login?error=1" });
        response.end();
        return;
      }
      clearAdminLoginFailures(request);

      const session = await resolveAdminWebSessionCookie();
      if (session.error) {
        sendHtml(response, 500, renderAdminLoginPage({ error: session.error }));
        return;
      }

      response.writeHead(302, {
        "Set-Cookie": session.cookie,
        Location: "/admin"
      });
      response.end();
      return;
    }

    // 以 Firebase 支援各管理員用電子郵件和密碼登入，上方共用的 ADMIN_WEB_PASSWORDS 作為備用。
    // 沿用 /api/auth/firebase-session 的 Firebase 驗證和顧客自動註冊流程。首次登入只會成為一般顧客，建立身分本身不授予權限。
    // 只有 user_roles 已含有效 "admin" 資料列的帳號才能繼續。此角色須另外透過 scripts/grant-admin-role.js 授予，無法自行申請。
    if (request.method === "POST" && url.pathname === "/admin/login/firebase") {
      const lockoutRemainingMs = getAdminLoginLockoutRemainingMs(request);
      if (lockoutRemainingMs > 0) {
        sendJson(response, 429, { error: "locked" });
        return;
      }

      const body = await readJsonBody(request);
      if (!body.idToken || typeof body.idToken !== "string") {
        sendJson(response, 400, { error: "idToken is required" });
        return;
      }

      let firebaseUser;
      try {
        firebaseUser = await verifyFirebaseIdToken(body.idToken);
      } catch {
        recordAdminLoginFailure(request);
        sendJson(response, 401, { error: "invalid_token" });
        return;
      }

      // email_verified 來自 Firebase 已驗證 ID 權杖的宣告。未驗證地址可能屬於填寫者以外的人，因此不採用用戶端自行聲稱的結果。
      // 顧客／商家 Firebase 登入（POST /api/auth/firebase-session）也基於相同理由檢查。兩條路由的請求路徑不同，所以各自檢查。
      if (!firebaseUser.email_verified) {
        recordAdminLoginFailure(request);
        sendJson(response, 403, { error: "email_not_verified" });
        return;
      }

      let user = await authProfileReadRepository.getByFirebaseUid(firebaseUser.uid);
      if (!user) {
        // 僅限 Google 自行註冊的規則在 resolveOrRegisterCustomer（見 customerRegistrationRepository.js），
        // 此處和 POST /api/auth/firebase-session 同樣會套用。管理員首次登入前會先用 scripts/bind-seed-firebase-account.js 或 scripts/grant-admin-role.js 綁定，所以不會走到此分支。這只用來阻止新的電子郵件與密碼登入意外建立顧客資料列。
        const registration = await customerRegistrationRepository.resolveOrRegisterCustomer({
          firebaseUid: firebaseUser.uid,
          email: firebaseUser.email || null,
          displayName: deriveDisplayNameFromFirebaseUser(firebaseUser),
          signInProvider: firebaseUser.firebase?.sign_in_provider,
          now: businessClock.nowIso()
        });
        if (registration.error) {
          recordAdminLoginFailure(request);
          sendJson(response, 403, { error: registration.error });
          return;
        }
        user = await authProfileReadRepository.getById(registration.userId);
      }

      if (!user.roles.includes("admin")) {
        recordAdminLoginFailure(request);
        sendJson(response, 403, { error: "not_admin" });
        return;
      }

      clearAdminLoginFailures(request);
      const token = createAuthToken(user);
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": buildAdminSessionCookie(token)
      });
      response.end(JSON.stringify({ redirectTo: "/admin" }));
      return;
    }

    if (request.method === "POST" && url.pathname === "/admin/logout") {
      response.writeHead(302, {
        "Set-Cookie": buildAdminSessionClearCookie(),
        Location: "/admin/login"
      });
      response.end();
      return;
    }

    if (request.method === "GET" && url.pathname === "/admin") {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const activities = await groupBuyActivityReadRepository.listActivities();
      const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
      const bodyHtml = renderAdminDashboardBody({
        activities,
        notice: readAdminNoticeFromQuery(url),
        csrfToken
      });
      sendHtml(response, 200, renderAdminPage({ title: "全平台團購", bodyHtml, activeNav: "dashboard" }));
      return;
    }

    if (request.method === "GET" && url.pathname === "/admin/statistics") {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      // getBasicStatistics 是頁面的主要內容，失敗時仍使整個請求失敗。其餘三個查詢各對應頁面下方的一個區塊，
      // 單一查詢出錯（例如回購率的 CTE）時，其他區塊和基本統計仍可顯示。
      // 備援資料的形狀與真正「無資料」時相同，因此各 catch 會另外記錄失敗的查詢，
      // 讓 renderAdminStatisticsBody 顯示「查詢失敗」，避免看起來像平台沒有任何活動。
      // 這與商家端 getStoreWeeklyTrend 用 weeklyTrendUnavailable 隔離錯誤的方式相同。
      const failedQueries = [];
      const [statistics, weeklyTrend, peakHours, retention] = await Promise.all([
        adminStatisticsRepository.getBasicStatistics(),
        adminStatisticsRepository.getWeeklyTrend().catch((error) => {
          console.error("admin getWeeklyTrend failed:", error.message);
          failedQueries.push("weeklyTrend");
          return [];
        }),
        adminStatisticsRepository.getPeakHours().catch((error) => {
          console.error("admin getPeakHours failed:", error.message);
          failedQueries.push("peakHours");
          return Array.from({ length: 24 }, (_, hour) => ({ hour, orderCount: 0 }));
        }),
        adminStatisticsRepository.getCustomerRetention().catch((error) => {
          console.error("admin getCustomerRetention failed:", error.message);
          failedQueries.push("retention");
          return { repeatPurchaseRate: null, totalCustomers: 0, repeatCustomers: 0, weeklyReturning: [] };
        }),
      ]);
      const bodyHtml = renderAdminStatisticsBody({
        ...statistics, weeklyTrend, peakHours, retention,
        weeklyTrendFailed: failedQueries.includes("weeklyTrend"),
        peakHoursFailed: failedQueries.includes("peakHours"),
        retentionFailed: failedQueries.includes("retention"),
      });
      sendHtml(response, 200, renderAdminPage({ title: "數據統計", bodyHtml, activeNav: "statistics" }));
      return;
    }

    const adminStoreStatisticsMatch = url.pathname.match(/^\/admin\/stores\/([^/]+)\/statistics$/);
    if (request.method === "GET" && adminStoreStatisticsMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const storeId = adminStoreStatisticsMatch[1];
      const store = await storeDirectoryReadRepository.getStoreById(storeId);
      if (!store) {
        sendHtml(response, 404, renderAdminPage({
          title: "店家不存在",
          bodyHtml: `<section class="empty">找不到這間店家。<a href="/admin/statistics">返回數據統計</a></section>`,
          activeNav: "statistics"
        }));
        return;
      }
      const [statistics, weeklyTrend] = await Promise.all([
        merchantStatisticsRepository.getStoreStatistics(storeId),
        merchantStatisticsRepository.getStoreWeeklyTrend(storeId),
      ]);
      const bodyHtml = renderAdminStoreStatisticsBody({ store, statistics, weeklyTrend });
      sendHtml(response, 200, renderAdminPage({ title: `${store.name} 數據統計`, bodyHtml, activeNav: "statistics" }));
      return;
    }

    const adminWebCancelActivityMatch = url.pathname.match(/^\/admin\/group-buy-activities\/([^/]+)\/cancel$/);
    if (request.method === "POST" && adminWebCancelActivityMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      try {
        // 完整沿用上方 JSON DELETE /api/admin/group-buy-activities/:id 路由。使用相同的連帶取消 service、
        // 相同的 canManageStore: () => true（管理員可取消任何門市的活動），以及相同的稽核紀錄 actionType。
        const result = await cancelMerchantGroupBuyActivity({
          activityId: adminWebCancelActivityMatch[1],
          reason: (body.reason && String(body.reason).trim()) || "Cancelled by admin web console.",
          actorUserId: adminUser.id,
          now: businessClock.nowIso(),
          canManageStore: () => true,
          actionType: "admin_cancel_group_buy_activity",
          unconditional: true,
          merchantGroupBuyActivityCancelRepository,
          paymentAuthorizationCancelRepository,
          storePaymentAccountRepository,
          pushTokenRepository: activityCancelPushTokenRepository
        });
        // failedOrderIds 非空表示活動本身已取消，但部分訂單的 LINE Pay 解除授權失敗。這時結果沒有最上層的 `.error`。不能顯示一般成功訊息，否則管理員無從得知仍有有效付款需要人工追蹤。
        const redirectNotice = result.error
          ? { type: "error", text: describeAdminCancelActivityError(result.error) }
          : result.failedOrderIds?.length > 0
            ? {
                type: "warning",
                text: `團購已取消，但有 ${result.failedOrderIds.length} 筆訂單的付款作廢失敗，需要人工檢查：${result.failedOrderIds.join("、")}`
              }
            : { type: "success", text: "已取消團購。" };
        response.writeHead(302, { Location: buildAdminRedirectLocation("/admin", redirectNotice) });
        response.end();
      } catch (error) {
        response.writeHead(302, {
          Location: buildAdminRedirectLocation("/admin", { type: "error", text: `取消失敗：${error.message}` })
        });
        response.end();
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/admin/refund-requests") {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const refundRequests = refundPostgresReady
        ? await paymentRefundRepository.listRefundRequestsForAdmin({})
        : listRefundRequestsForAdmin({});
      const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
      const bodyHtml = renderAdminRefundRequestsBody({
        pendingRequests: refundRequests.filter((item) => item.status === "pending"),
        reviewedRequests: refundRequests.filter((item) => item.status !== "pending"),
        notice: readAdminNoticeFromQuery(url),
        csrfToken
      });
      sendHtml(response, 200, renderAdminPage({ title: "退款審核", bodyHtml, activeNav: "refunds" }));
      return;
    }

    const adminWebApproveRefundMatch = url.pathname.match(/^\/admin\/refund-requests\/([^/]+)\/approve$/);
    if (request.method === "POST" && adminWebApproveRefundMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      await handleAdminRefundDecision(response, {
        serviceFn: approveRefundRequest,
        adminUser,
        requestId: adminWebApproveRefundMatch[1],
        serviceBody: {},
        successText: "已核准並執行退款。"
      });
      return;
    }

    const adminWebRejectRefundMatch = url.pathname.match(/^\/admin\/refund-requests\/([^/]+)\/reject$/);
    if (request.method === "POST" && adminWebRejectRefundMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      await handleAdminRefundDecision(response, {
        serviceFn: rejectRefundRequest,
        adminUser,
        requestId: adminWebRejectRefundMatch[1],
        serviceBody: { reason: body.reason },
        successText: "已駁回這筆退款申請。"
      });
      return;
    }

    if (request.method === "GET" && url.pathname === "/admin/accounts") {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const search = url.searchParams.get("q") || "";
      const category = ADMIN_ACCOUNT_CATEGORIES.has(url.searchParams.get("category"))
        ? url.searchParams.get("category")
        : "all";
      const accounts = await listAdminAccounts({
        authUser: adminUser,
        search,
        adminAccountRoleRepository,
      });
      const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
      const bodyHtml = renderAdminAccountsBody({
        accounts,
        search,
        category,
        notice: readAdminNoticeFromQuery(url),
        csrfToken,
      });
      sendHtml(response, 200, renderAdminPage({
        title: "帳號角色",
        bodyHtml,
        activeNav: "accounts",
      }));
      return;
    }

    const adminWebAccountRoleMatch = url.pathname.match(/^\/admin\/accounts\/([^/]+)\/role$/);
    if (request.method === "POST" && adminWebAccountRoleMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      try {
        const result = await setAdminAccountRole({
          authUser: adminUser,
          userId: decodeURIComponent(adminWebAccountRoleMatch[1]),
          body,
          adminAccountRoleRepository,
          now: businessClock.nowIso(),
        });
        const roleLabel = result.activeRole === "merchant" ? "商家" : "顧客";
        const text = result.changed
          ? `已切換為${roleLabel}介面；原帳號與歷史資料均保留。`
          : `這個帳號目前已經是${roleLabel}介面。`;
        response.writeHead(302, {
          Location: buildAdminRedirectLocation("/admin/accounts", { type: "success", text }),
        });
        response.end();
      } catch (error) {
        response.writeHead(302, {
          Location: buildAdminRedirectLocation("/admin/accounts", {
            type: "error",
            text: extractAdminWebErrorMessage(error),
          }),
        });
        response.end();
      }
      return;
    }

    const adminWebAccountStatusMatch = url.pathname.match(/^\/admin\/accounts\/([^/]+)\/status$/);
    if (request.method === "POST" && adminWebAccountStatusMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      try {
        const result = await setAdminAccountStatus({
          authUser: adminUser,
          userId: decodeURIComponent(adminWebAccountStatusMatch[1]),
          body,
          adminAccountRoleRepository,
          now: businessClock.nowIso(),
        });
        const statusLabel = result.status === "disabled" ? "停用" : "啟用";
        const text = result.changed
          ? `已${statusLabel}這個帳號${result.firebaseSyncFailed ? "；但 Firebase 端同步失敗，請確認 Firebase 連線" : ""}。`
          : `這個帳號目前已經是${statusLabel}狀態。`;
        response.writeHead(302, {
          Location: buildAdminRedirectLocation("/admin/accounts", { type: "success", text }),
        });
        response.end();
      } catch (error) {
        response.writeHead(302, {
          Location: buildAdminRedirectLocation("/admin/accounts", {
            type: "error",
            text: extractAdminWebErrorMessage(error),
          }),
        });
        response.end();
      }
      return;
    }

    if (request.method === "GET" && url.pathname === "/admin/merchant-applications") {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const applications = await merchantApplicationRepository.listApplicationsForAdmin({});
      const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
      const bodyHtml = renderAdminMerchantApplicationsBody({
        pendingApplications: applications.filter((item) => item.status === "pending"),
        reviewedApplications: applications.filter((item) => item.status !== "pending"),
        notice: readAdminNoticeFromQuery(url),
        csrfToken
      });
      sendHtml(response, 200, renderAdminPage({ title: "商家申請審核", bodyHtml, activeNav: "merchantApplications" }));
      return;
    }

    const adminWebApproveMerchantApplicationMatch = url.pathname.match(/^\/admin\/merchant-applications\/([^/]+)\/approve$/);
    if (request.method === "POST" && adminWebApproveMerchantApplicationMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      await handleAdminMerchantApplicationDecision(response, {
        serviceFn: approveMerchantApplication,
        adminUser,
        applicationId: adminWebApproveMerchantApplicationMatch[1],
        serviceBody: { latitude: body.latitude, longitude: body.longitude },
        successText: "已核准這筆商家申請。"
      });
      return;
    }

    const adminWebRejectMerchantApplicationMatch = url.pathname.match(/^\/admin\/merchant-applications\/([^/]+)\/reject$/);
    if (request.method === "POST" && adminWebRejectMerchantApplicationMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      await handleAdminMerchantApplicationDecision(response, {
        serviceFn: rejectMerchantApplication,
        adminUser,
        applicationId: adminWebRejectMerchantApplicationMatch[1],
        serviceBody: { reason: body.reason },
        successText: "已駁回這筆商家申請。"
      });
      return;
    }

    // 為全新門市首次批次匯入菜單（見 merchantMenuImportRepository.js，門市已有任何品項就刻意拒絕）。預期只在剛審核通過的門市需一次輸入 50–60 個品項時使用。
    // 日常編輯仍由商家在自己的 /api/merchant/stores/:storeId/menu-items 自助畫面操作。
    const adminMenuImportMatch = url.pathname.match(/^\/admin\/stores\/([^/]+)\/import-menu$/);
    if (request.method === "GET" && adminMenuImportMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const storeId = adminMenuImportMatch[1];
      const existingMenu = await merchantMenuRepository.getStoreMenu(storeId);
      if (!existingMenu) {
        sendHtml(response, 404, renderAdminPage({
          title: "匯入菜單",
          activeNav: "merchantApplications",
          bodyHtml: `<section class="empty">找不到這間店，請確認網址裡的店家 ID（${escapeHtml(storeId)}）正確。</section>`
        }));
        return;
      }
      const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
      const allStores = await storeDirectoryReadRepository.listAllStoresForAdmin();
      sendHtml(response, 200, renderAdminPage({
        title: "匯入菜單",
        activeNav: "merchantApplications",
        bodyHtml: renderAdminMenuImportBody({
          storeId,
          allStores,
          existingItemCount: existingMenu.menuItems.length,
          csrfToken,
          notice: readAdminNoticeFromQuery(url),
          errors: [],
          prefill: { menuItemsCsv: "", optionsCsv: "" }
        })
      }));
      return;
    }

    if (request.method === "POST" && adminMenuImportMatch) {
      const adminUser = await requireAdminWebUser(request, response);
      if (!adminUser) return;

      const storeId = adminMenuImportMatch[1];
      const body = await readCsrfVerifiedAdminFormBody(request, response);
      if (!body) return;

      const existingMenu = await merchantMenuRepository.getStoreMenu(storeId);
      if (!existingMenu) {
        sendHtml(response, 404, renderAdminPage({
          title: "匯入菜單",
          activeNav: "merchantApplications",
          bodyHtml: `<section class="empty">找不到這間店，請確認網址裡的店家 ID（${escapeHtml(storeId)}）正確。</section>`
        }));
        return;
      }
      const existingItemCount = existingMenu.menuItems.length;
      const prefill = { menuItemsCsv: body.menuItemsCsv || "", optionsCsv: body.optionsCsv || "" };
      const allStores = await storeDirectoryReadRepository.listAllStoresForAdmin();

      function rerenderWithErrors(errors) {
        const csrfToken = buildAdminCsrfToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
        sendHtml(response, 200, renderAdminPage({
          title: "匯入菜單",
          activeNav: "merchantApplications",
          bodyHtml: renderAdminMenuImportBody({ storeId, allStores, existingItemCount, csrfToken, notice: null, errors, prefill })
        }));
      }

      if (existingItemCount > 0 && body.confirmReplace !== "on") {
        rerenderWithErrors([`這間店目前已經有 ${existingItemCount} 項菜單品項，請勾選下面的確認框後再送出，避免不小心取代到還在使用中的菜單。`]);
        return;
      }

      const parsed = buildMenuImportItemsFromCsv(prefill.menuItemsCsv, prefill.optionsCsv);
      if (parsed.errors) {
        rerenderWithErrors(parsed.errors);
        return;
      }

      const result = await merchantMenuImportRepository.importMenuItems({
        storeId,
        actorUserId: adminUser.id,
        items: parsed.items,
        now: businessClock.nowIso()
      });

      if (result.error) {
        const errorText = result.error === "store_not_found"
          ? "找不到這間店，請確認網址裡的店家 ID 正確。"
          : result.error === "menu_discount_conflict"
            ? "這次的價格會讓這間店目前正在進行的團購優惠級距失效（例如新價格低於某個折扣後的最低售價），請調整價格或先處理該團購後再匯入。"
            : "匯入失敗，請稍後再試。";
        rerenderWithErrors([errorText]);
        return;
      }

      const successText = result.retiredCount > 0
        ? `已成功匯入 ${result.menuItemIds.length} 筆菜單品項，並下架原本的 ${result.retiredCount} 筆舊品項。`
        : `已成功匯入 ${result.menuItemIds.length} 筆菜單品項。`;
      response.writeHead(302, {
        Location: buildAdminRedirectLocation(`/admin/stores/${encodeURIComponent(storeId)}/import-menu`, {
          type: "success",
          text: successText
        })
      });
      response.end();
      return;
    }

    sendJson(response, 404, { error: "Not found" });
  } catch (error) {
    if (error instanceof PaymentServiceError) {
      sendJson(response, error.statusCode, error.payload);
      return;
    }
    // 記錄失敗內容時省略查詢字串，因為回呼的交易 ID 在其中。原本只在回應中帶 error.message，沒有寫日誌，導致資料庫錯誤藏了兩週，SQL 文字也送到了用戶端。
    // 現在只有本機開發模式顯示錯誤訊息。日誌只記 code、message 和 stack，因為整個 PostgreSQL 錯誤物件的 detail 欄位可能重述造成問題的值，例如唯一約束衝突時的電子郵件地址。
    console.error(`[request-error] ${request.method} ${String(request.url || "").split("?")[0]}`, {
      code: error?.code, message: error?.message, stack: error?.stack
    });
    sendJson(response, 500, { error: isDevAuthModeEnabled() ? error?.message : "internal_error" });
  }
});

let deadlineSettlementScheduler;
let linePayReconciliationScheduler;
let pickupExpirationScheduler;
let marketSimulationScheduler;
let simulationDatabase;
// LINE Pay 對帳尚無 PostgreSQL 路徑，與下方的結算、請款及取餐不同，因此只依訂單寫入執行環境判定，與 PostgreSQL 其他層已準備好多少無關。
const controlledPostgresOrderRuntime = customerOrderWriteRepository.kind === "postgres";
const schedulerEnvironment = {
  ...process.env,
  SETTLEMENT_SCHEDULER_ENABLED: controlledPostgresOrderRuntime && !settlementPostgresReady
    ? "false"
    : process.env.SETTLEMENT_SCHEDULER_ENABLED,
  PICKUP_EXPIRATION_SCHEDULER_ENABLED: controlledPostgresOrderRuntime && !pickupPostgresReady
    ? "false"
    : process.env.PICKUP_EXPIRATION_SCHEDULER_ENABLED
};

// 部署應用程式程式碼只會替換執行中的程式，例如推送 main 後由 GitHub Actions 部署，並不會自動套用新的資料庫 migration。若部署帶了新的 migration 檔，
// 卻沒另對真實資料庫執行，應用程式會繼續在不相符的 schema 上處理請求。2026-10-22 Azure 展示環境曾發生此事。程式碼包含 migration 011/012，
// 但資料庫未套用，所有存取新表的端點都失敗。在伺服器接受請求前於此執行待套用 migration，讓每次程序啟動（含部署觸發的啟動）都先將 schema 更新到即將提供服務的程式碼版本。
// 只有此程序實際設定連線 PostgreSQL 時才執行。SQLite 開發與測試環境採用不同的 migration 追蹤方式，因此不會對它嘗試執行。
async function applyPendingMigrationsIfPostgres() {
  // 專案已固定使用 PostgreSQL（見 AGENTS.md）。各資料存取模組使用各自的 *_RUNTIME 設定，
  // 並無共用的 DATABASE_RUNTIME，因此此處以是否設定 DATABASE_URL 作為遷移的判斷依據。
  if (!process.env.DATABASE_URL) return;
  // 敏感部署可先停用啟動時自動遷移，讓操作人員在備份與審查後手動套用。
  // 依 AGENTS.md，資料庫變更前要備份，完成後要檢查完整性與外鍵。
  // 先設定此旗標再部署，手動完成後移除旗標並重新啟動。
  if (readBooleanEnv(process.env.DISABLE_STARTUP_MIGRATIONS, false)) {
    console.warn("[migrate] DISABLE_STARTUP_MIGRATIONS is set -- skipping the startup migration check.");
    return;
  }

  const result = await connectAndRunMigrations();
  if (result.appliedCount > 0) {
    console.log(`[migrate] Applied ${result.appliedCount} migration(s) on startup. Now at version ${result.latestVersion}.`);
  }
}

async function startServer() {
  try {
    await loadDevConsoleState();
  } catch (error) {
    console.error("Failed to load dev console state:", error.message);
    process.exit(1);
  }

  try {
    await applyPendingMigrationsIfPostgres();
  } catch (error) {
    console.error("Failed to apply startup database migrations:", error.message);
    process.exit(1);
  }

server.listen(port, () => {
  console.log(`DrinkGroupBuy backend listening on http://localhost:${port}`);
  const devModeBlockedReason = devAuthModeBlockedReason();
  if (devModeBlockedReason && readBooleanEnv(process.env.AUTH_DEV_MODE, false)) {
    console.warn(`[dev-auth] AUTH_DEV_MODE is set but ignored: ${devModeBlockedReason}. Dev login stays off.`);
  }
  linePayReconciliationScheduler = startLinePayReconciliationScheduler({
    enabled: controlledPostgresOrderRuntime && !reconciliationPostgresReady ? false : undefined,
    reliabilityJobRepository,
    authorizationConfirmRepository: paymentAuthorizationConfirmRepository,
    authorizationCancelRepository: paymentAuthorizationCancelRepository,
    manualRepaymentRepository,
    storePaymentAccountRepository
  });
  if (linePayReconciliationScheduler.enabled) {
    console.log(
      `LINE Pay reconciliation scheduler enabled (${linePayReconciliationScheduler.intervalMs}ms interval)`
    );
  } else {
    console.log(
      `LINE Pay reconciliation scheduler disabled: ${linePayReconciliationScheduler.reason}`
    );
  }


  deadlineSettlementScheduler = startDeadlineSettlementScheduler({
    env: schedulerEnvironment,
    nowProvider: () => businessClock.nowIso(),
    settlementRepository: settlementPostgresReady ? groupBuySettlementRepository : undefined,
    paymentCaptureRepository: settlementPostgresReady ? paymentCaptureRepository : undefined,
    authorizationCancelRepository: settlementPostgresReady ? paymentAuthorizationCancelRepository : undefined,
    storePaymentAccountRepository: settlementPostgresReady ? storePaymentAccountRepository : undefined,
    pushTokenRepository: settlementPostgresReady ? pushTokenRepository : undefined
  });
  if (deadlineSettlementScheduler.enabled) {
    console.log(`Deadline settlement scheduler enabled (${deadlineSettlementScheduler.intervalMs}ms interval)`);
  } else {
    console.log(`Deadline settlement scheduler disabled: ${deadlineSettlementScheduler.reason}`);
  }

  pickupExpirationScheduler = startPickupExpirationScheduler({
    env: schedulerEnvironment,
    nowProvider: () => businessClock.nowIso(),
    pickupCredentialRepository: pickupPostgresReady ? pickupCredentialRepository : undefined,
    pushTokenRepository: pickupPostgresReady ? pushTokenRepository : undefined,
    authorizationCancelRepository: pickupPostgresReady ? paymentAuthorizationCancelRepository : undefined,
    storePaymentAccountRepository
  });
  if (pickupExpirationScheduler.enabled) {
    console.log(`Pickup expiration scheduler enabled (${pickupExpirationScheduler.intervalMs}ms interval)`);
  } else {
    console.log(`Pickup expiration scheduler disabled: ${pickupExpirationScheduler.reason}`);
  }

  // 商家自動開團＋模擬顧客加入。預設關閉；LINE_PAY_ENV=production 一律拒絕，細節見 backend/simulation/marketSimulator.js。
  // 只有 PostgreSQL 訂單寫入層才啟用，因為模擬器直接使用同一批 repository 與 SQL。
  marketSimulationScheduler = startMarketSimulationScheduler({
    env: controlledPostgresOrderRuntime ? process.env : { ...process.env, MARKET_SIMULATION_ENABLED: "false" },
    nowProvider: () => businessClock.nowIso(),
    get database() { return simulationDatabase ??= createSimulationDatabaseAdapter({ runtime: "postgres" }); },
    activityRepository: groupBuyActivityWriteRepository,
    orderRepository: customerOrderWriteRepository,
    authorizationRequestRepository: paymentAuthorizationRequestRepository,
    authorizationConfirmRepository: paymentAuthorizationConfirmRepository
  });
  console.log(marketSimulationScheduler.enabled
    ? `Market simulation enabled (${marketSimulationScheduler.intervalMs}ms interval)`
    : `Market simulation disabled: ${marketSimulationScheduler.reason}`);
});
}

startServer();

function sendPickupServiceResult(response, result) {
  if (!result?.error) {
    sendJson(response, 200, result);
    return;
  }

  const statusByError = {
    activity_not_found: 404,
    credential_not_found: 404,
    activity_access_denied: 403,
    pickup_code_invalid: 400
  };
  sendJson(response, statusByError[result.error] || 409, result);
}

function sendSettlementResult(response, result) {
  if (!result?.error) {
    sendJson(response, 200, result);
    return;
  }
  if (result.error === "settlement_not_due") {
    sendJson(response, 409, {
      error: "Group-buy activity deadline has not passed",
      deadlineAt: result.deadlineAt,
      now: result.now
    });
    return;
  }
  if (result.error === "activity_already_settled") {
    sendJson(response, 200, result);
    return;
  }

  const statusByError = {
    settlement_retry_pending: 202,
    settlement_payment_failures: 409
  };
  sendJson(response, statusByError[result.error] || 409, result);
}

// Access-Control-Allow-Origin 不在這裡寫死，由 applySecurityHeaders() 依白名單逐請求設定（見 securityHeaders.js）；
// writeHead() 的標頭物件不含這個鍵，才會保留 setHeader() 設的值。
function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json; charset=utf-8"
  });

  if (statusCode === 204) {
    response.end();
    return;
  }

  response.end(JSON.stringify(payload));
}

function sendHtml(response, statusCode, html) {
  response.writeHead(statusCode, {
    "Content-Type": "text/html; charset=utf-8"
  });
  response.end(html);
}

function sendText(response, statusCode, text) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8"
  });
  response.end(text);
}

// 一般 API 請求遠小於 1 MB；管理後台的菜單匯入表單經 URL 編碼後中文會膨脹約三倍，所以表單上限放寬。
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_FORM_BODY_BYTES = 2 * 1024 * 1024;

function createBodyTooLargeError() {
  return new PaymentServiceError(413, { error: "request_body_too_large" });
}

async function readJsonBody(request) {
  const rawBody = await readTextBody(request, { maxBytes: MAX_JSON_BODY_BYTES, createTooLargeError: createBodyTooLargeError });
  try {
    return rawBody ? JSON.parse(rawBody) : {};
  } catch {
    throw new Error("Invalid JSON body");
  }
}

// /admin 網頁主控台的表單以 application/x-www-form-urlencoded 送出。
async function readFormBody(request) {
  const rawBody = await readTextBody(request, { maxBytes: MAX_FORM_BODY_BYTES, createTooLargeError: createBodyTooLargeError });
  return Object.fromEntries(new URLSearchParams(rawBody));
}

const ADMIN_SESSION_COOKIE_NAME = "admin_session";
const ADMIN_SESSION_MAX_AGE_SECONDS = 60 * 60 * 12; // 與 auth.js 的 TOKEN_TTL_SECONDS 一致。
// POST /admin/login 會將 ADMIN_WEB_PASSWORDS 對應到種子資料中唯一的操作與故障處理帳號（database/seed-dev.sql、
// database/migrations/002_seed_dev_postgres.sql）。
const ADMIN_WEB_USER_ID = "user-admin-001";

function parseCookies(request) {
  const header = request.headers.cookie;
  if (!header) return {};
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => {
        const separatorIndex = part.indexOf("=");
        if (separatorIndex === -1) return null;
        const name = part.slice(0, separatorIndex).trim();
        if (!name) return null;
        return [name, decodeURIComponent(part.slice(separatorIndex + 1).trim())];
      })
      .filter(Boolean)
  );
}

// 此 Cookie 帶有完整 JSON 管理 API 可當 Bearer 權杖接受的同一份已簽署權杖。若可攔截流量的攻擊者取得它，就能取得完整管理權限。
// 正式環境在 TLS 連線上設定 Secure，避免權杖以明文傳送。沿用本檔其他地方依 NODE_ENV 決定的做法，因為本機開發的後端前方沒有 TLS。
function adminCookieSecureAttribute() {
  return process.env.NODE_ENV === "production" ? "; Secure" : "";
}

// Cookie 使用 Path=/，讓同一個管理員登入工作階段也涵蓋 /dev-console。
// 該頁已屬於管理後台，會由 /dev-console 的路由守衛檢查登入。
function buildAdminSessionCookie(token) {
  return `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${ADMIN_SESSION_MAX_AGE_SECONDS}${adminCookieSecureAttribute()}`;
}

function buildAdminSessionClearCookie() {
  return `${ADMIN_SESSION_COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${adminCookieSecureAttribute()}`;
}

async function getAdminWebUser(request) {
  const user = await getUserFromToken(parseCookies(request)[ADMIN_SESSION_COOKIE_NAME]);
  return user?.roles.includes("admin") ? user : null;
}

// 真正的密碼登入（POST /admin/login）與下方的本機開發自動登入共用此處。兩者都為種子資料中的同一個管理帳號簽發完全相同的工作階段 Cookie，
// 只有判斷呼叫端是否有資格取得 Cookie 的方式不同。
async function resolveAdminWebSessionCookie() {
  const adminUser = await authProfileReadRepository.getById(ADMIN_WEB_USER_ID);
  if (!adminUser || !adminUser.roles.includes("admin")) {
    return { error: `系統找不到管理員身份（${ADMIN_WEB_USER_ID}），請確認資料庫已正確 seed。` };
  }
  const token = createAuthToken(adminUser);
  return { cookie: buildAdminSessionCookie(token) };
}

// 所有受保護 /admin/* 路由的前置檢查。失敗時重新導向登入頁並回傳 null，讓呼叫端能立即執行 `if (!adminUser) return;`。
async function requireAdminWebUser(request, response) {
  const adminUser = await getAdminWebUser(request);
  if (adminUser) return adminUser;
  response.writeHead(302, { Location: "/admin/login" });
  response.end();
  return null;
}

function getAdminWebPasswords() {
  return (process.env.ADMIN_WEB_PASSWORDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function verifyAdminWebPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const candidates = getAdminWebPasswords();
  // 逐一與所有設定的密碼比較，即使找到相符項目也會繼續，避免從比較耗時推知是否匹配及匹配哪一組密碼。
  return candidates.reduce((matched, candidate) => safeEqual(password, candidate) || matched, false);
}

// /admin/login 在記憶體中保存登入鎖定狀態，符合專案目前的規模（一個 App Service 執行個體、少量課堂使用者，沒有現成的頻率限制設施）。程序重新啟動時會重設，
// 以此規模而言是可接受的取捨，無須增加資料表和 migration。ADMIN_WEB_PASSWORDS 沒有個別管理員身分可用來區分，因此以用戶端 IP 為鍵。
const ADMIN_LOGIN_MAX_ATTEMPTS = 5;
const ADMIN_LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const adminLoginAttemptsByIp = new Map();

function getAdminLoginClientIp(request) {
  // 見 clientAddress.js。位於 Azure 前端之後時，只有 X-Forwarded-For 的最後一筆是自身設施加入。第一筆可由呼叫端任意填寫，若採用它，
  // 每次嘗試都能假裝成新用戶端。其他環境一律忽略該標頭，採用連線本身的位址。
  return resolveClientAddress({ headers: request.headers, socketAddress: request.socket?.remoteAddress });
}

function getAdminLoginLockoutRemainingMs(request) {
  const ip = getAdminLoginClientIp(request);
  const record = adminLoginAttemptsByIp.get(ip);
  if (!record?.lockedUntil) return 0;
  const remaining = record.lockedUntil - Date.now();
  if (remaining <= 0) {
    adminLoginAttemptsByIp.delete(ip);
    return 0;
  }
  return remaining;
}

function recordAdminLoginFailure(request) {
  const ip = getAdminLoginClientIp(request);
  const now = Date.now();
  const existing = adminLoginAttemptsByIp.get(ip);
  const withinWindow = existing && now - existing.firstAttemptAt < ADMIN_LOGIN_FAILURE_WINDOW_MS;
  const record = withinWindow
    ? { ...existing, count: existing.count + 1 }
    : { count: 1, firstAttemptAt: now, lockedUntil: null };
  if (record.count >= ADMIN_LOGIN_MAX_ATTEMPTS) {
    record.lockedUntil = now + ADMIN_LOGIN_LOCKOUT_MS;
  }
  adminLoginAttemptsByIp.set(ip, record);
}

function clearAdminLoginFailures(request) {
  adminLoginAttemptsByIp.delete(getAdminLoginClientIp(request));
}

function formatLockoutMinutes(remainingMs) {
  return Math.max(1, Math.ceil(remainingMs / 60000));
}

// 直接從工作階段權杖衍生，使用 createAuthToken() 的相同密鑰計算 HMAC，無須另一套伺服器端工作階段儲存。尚未取得工作階段 Cookie 的攻擊者無法算出此值，
// Cookie 的 SameSite=Lax 也會阻止它隨跨站 POST 傳送。這為寫入路由提供多一層防護。
function buildAdminCsrfToken(sessionToken) {
  if (!sessionToken) return null;
  return crypto.createHmac("sha256", process.env.AUTH_SESSION_SECRET).update(sessionToken).digest("base64url");
}

function verifyAdminCsrfToken(cookies, formBody) {
  const expected = buildAdminCsrfToken(cookies[ADMIN_SESSION_COOKIE_NAME]);
  const provided = typeof formBody.csrfToken === "string" ? formBody.csrfToken : "";
  if (!expected || !provided) return false;
  return safeEqual(provided, expected);
}

// 讀取已用管理員工作階段 CSRF 權杖驗證的表單主體。失敗時回應 403 並回傳 null。所有會寫入的 /admin/* POST 路由共用此處，檢查只需定義一次。
async function readCsrfVerifiedAdminFormBody(request, response) {
  const body = await readFormBody(request);
  if (!verifyAdminCsrfToken(parseCookies(request), body)) {
    sendText(response, 403, "CSRF token 驗證失敗，請重新整理頁面再試一次。");
    return null;
  }
  return body;
}

function readAdminNoticeFromQuery(url) {
  const message = url.searchParams.get("message");
  if (!message) return null;
  return { text: message, type: url.searchParams.get("type") === "error" ? "error" : "success" };
}

function buildAdminRedirectLocation(path, notice) {
  if (!notice) return path;
  return `${path}?${new URLSearchParams({ message: notice.text, type: notice.type }).toString()}`;
}

function formatAdminCurrency(amount) {
  const value = Number(amount) || 0;
  // 扣除退款後的營收可能合理地為負（例如 adminStatisticsRepository.js）。toLocaleString 會把正負號留在數字上，若無此處處理，
  // 負號會出現在 "NT$" 後面（例如 "NT$-1,234"）。
  const sign = value < 0 ? "-" : "";
  return `${sign}NT$${Math.abs(value).toLocaleString("zh-TW")}`;
}

// weekStart 已是一般的 "YYYY-MM-DD" 字串（見 getWeeklyTrendPostgres）。直接擷取字串的一部分，避免經 Date 解析後因時區而差一天。
function formatAdminWeekLabel(weekStart) {
  return weekStart.slice(5).replace("-", "/");
}

function renderAdminNotice(notice) {
  if (!notice) return "";
  const noticeClass = ["success", "error", "warning"].includes(notice.type) ? notice.type : "success";
  return `<div class="notice ${noticeClass}">${escapeHtml(notice.text)}</div>`;
}

const ADMIN_CANCEL_ACTIVITY_ERROR_LABELS = {
  activity_not_found: "找不到這個團購活動。",
  activity_locked_by_deadline: "已進入截止前 30 分鐘鎖定窗口，無法取消。",
  activity_not_cancellable: "這個團購目前的狀態無法取消。"
};

function describeAdminCancelActivityError(errorCode) {
  return ADMIN_CANCEL_ACTIVITY_ERROR_LABELS[errorCode] || `取消失敗：${errorCode}`;
}

// 核准和拒絕退款失敗時都會拋出 PaymentServiceError。需要特別轉成友善訊息的是同時重複審核的競態（409，
// "Refund request is already approved/rejected"）。沿用已刪除的 AdminRefundRequestsScreen.jsx 先前顯示的友善訊息。
function extractAdminWebErrorMessage(error) {
  if (!(error instanceof PaymentServiceError)) return error.message;
  const accountRoleErrorLabels = {
    account_not_found: "找不到這個帳號。",
    account_disabled: "停用中的帳號不能切換角色。",
    account_deleted: "已關閉的帳號不能再停用或啟用。",
    admin_account_protected: "管理員帳號不能在這個頁面變更角色或狀態。",
    merchant_profile_required: "這個帳號尚未建立商家與門市資料，請先完成商家申請審核。",
    merchant_profile_disabled: "這個帳號所屬的商家資料已停用，不能切換到商家介面。",
  };
  if (accountRoleErrorLabels[error.payload?.status]) {
    return accountRoleErrorLabels[error.payload.status];
  }
  const code = error.payload?.error;
  if (typeof code === "string" && (
    code.startsWith("Refund request is already") || code.startsWith("Merchant application is already")
  )) {
    return "這筆申請已經被其他人審核過了，請重新整理。";
  }
  return code || "審核失敗";
}

// 下方核准和拒絕路由共用此處。兩者的防護與 CSRF 流程、service 參數（{authUser, requestId, body, paymentRefundRepository}），
// 以及成功或失敗時的重新導向方式都相同。取消活動路由呼叫的 service 介面不同，失敗時透過 `result.error` 回報，不拋出例外。因此將它分開，避免為了共用此函式另加分支。
async function handleAdminRefundDecision(response, { serviceFn, adminUser, requestId, serviceBody, successText }) {
  try {
    await serviceFn({
      authUser: adminUser,
      requestId,
      body: serviceBody,
      paymentRefundRepository: refundPostgresReady ? paymentRefundRepository : undefined,
      storePaymentAccountRepository
    });
    response.writeHead(302, {
      Location: buildAdminRedirectLocation("/admin/refund-requests", { type: "success", text: successText })
    });
    response.end();
  } catch (error) {
    response.writeHead(302, {
      Location: buildAdminRedirectLocation("/admin/refund-requests", { type: "error", text: extractAdminWebErrorMessage(error) })
    });
    response.end();
  }
}

// 沿用 handleAdminRefundDecision 的做法，供商家申請核准與拒絕路由使用。
async function handleAdminMerchantApplicationDecision(response, { serviceFn, adminUser, applicationId, serviceBody, successText }) {
  try {
    await serviceFn({
      authUser: adminUser,
      applicationId,
      body: serviceBody,
      merchantApplicationRepository
    });
    response.writeHead(302, {
      Location: buildAdminRedirectLocation("/admin/merchant-applications", { type: "success", text: successText })
    });
    response.end();
  } catch (error) {
    response.writeHead(302, {
      Location: buildAdminRedirectLocation("/admin/merchant-applications", { type: "error", text: extractAdminWebErrorMessage(error) })
    });
    response.end();
  }
}

// 也是 backend/devConsole/public/styles.css 的顏色來源（見該檔註解）。該樣式表刻意不定義自己的 :root，
// 因為只由 /admin/dev-console 載入，而該頁會先渲染這個區塊。/admin 與開發主控台已整合為同一個工具，共用一份定義可避免主題分歧。
const ADMIN_THEME_VARIABLES = `
  :root {
    color-scheme: dark;
    --background: #050505;
    --surface: #0b0b0b;
    --surface-strong: #111111;
    --text: #f5f5f5;
    --muted: #a6a6a6;
    --line: #3a3a3a;
    --line-strong: #eeeeee;
    --success: #8ef0b0;
    --warning: #ffd479;
    --error: #ff8c8c;
    --radius: 12px;
    --radius-sm: 8px;
    font-family: "Microsoft JhengHei", "Noto Sans TC", Arial, sans-serif;
  }
`;

// 管理側欄使用單線條的行內 SVG 圖示，不用圖示字型也不發外部請求，延續這些頁面不引入依賴的做法。圖示都是 20x20，使用 currentColor，可直接繼承周圍連結的文字顏色（含啟用與滑鼠移入狀態）。
const ADMIN_SIDEBAR_ICON_ATTRS = 'width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const ADMIN_ICON_DASHBOARD = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect></svg>`;
const ADMIN_ICON_CHART = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><rect x="3" y="10" width="4" height="10"></rect><rect x="10" y="4" width="4" height="16"></rect><rect x="17" y="13" width="4" height="7"></rect></svg>`;
const ADMIN_ICON_REFUND = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><polyline points="9 14 4 9 9 4"></polyline><path d="M4 9h9a6 6 0 0 1 0 12h-1"></path></svg>`;
const ADMIN_ICON_STORE = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><path d="M3 9l1-5h16l1 5"></path><path d="M4 9v10h16V9"></path><path d="M9 19v-6h6v6"></path></svg>`;
const ADMIN_ICON_ACCOUNTS = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><circle cx="12" cy="8" r="4"></circle><path d="M4 20c0-4.4 3.6-8 8-8s8 3.6 8 8"></path></svg>`;
const ADMIN_ICON_CONSOLE = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><rect x="3" y="4" width="18" height="16" rx="2"></rect><polyline points="7 9 11 12 7 15"></polyline><line x1="13" y1="15" x2="17" y2="15"></line></svg>`;
const ADMIN_ICON_LOGOUT = `<svg ${ADMIN_SIDEBAR_ICON_ATTRS}><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>`;

function renderAdminPage({ title, bodyHtml, activeNav }) {
  const sidebarLinkClass = (key) => (key === activeNav ? "sidebar-link active" : "sidebar-link");
  const sidebarLinks = [
    { key: "dashboard", href: "/admin", label: "全平台團購", icon: ADMIN_ICON_DASHBOARD },
    { key: "statistics", href: "/admin/statistics", label: "數據統計", icon: ADMIN_ICON_CHART },
    { key: "refunds", href: "/admin/refund-requests", label: "退款審核", icon: ADMIN_ICON_REFUND },
    { key: "merchantApplications", href: "/admin/merchant-applications", label: "商家申請審核", icon: ADMIN_ICON_STORE },
    { key: "accounts", href: "/admin/accounts", label: "帳號角色", icon: ADMIN_ICON_ACCOUNTS },
    // 沿用頁尾連結原先的 isDevAuthModeEnabled() 門檻。/dev-console 僅供開發，迴路連線限制由該路由另外檢查。因此實際部署時，側欄完全不顯示此項目，避免連到會拒絕請求的頁面。
    ...(isDevAuthModeEnabled()
      ? [{ key: "devConsole", href: "/admin/dev-console", label: "本機測試控制台", icon: ADMIN_ICON_CONSOLE }]
      : []),
  ].map((link) => `
    <a class="${sidebarLinkClass(link.key)}" href="${link.href}">${link.icon}<span>${link.label}</span></a>`).join("\n");

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} · 揪飲 JOIN 管理後台</title>
<style>
${ADMIN_THEME_VARIABLES}
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--background); color: var(--text); }
  .admin-shell { display: flex; height: 100vh; }
  .admin-sidebar { width: 240px; flex-shrink: 0; background: var(--surface); border-right: 1px solid var(--line); display: flex; flex-direction: column; padding: 18px 12px; overflow-y: auto; }
  .sidebar-brand { padding: 4px 8px 18px; }
  .brand-title { font-size: 14px; font-weight: 700; line-height: 1.3; }
  .brand-subtitle { font-size: 11px; color: var(--muted); }
  .sidebar-nav { display: flex; flex-direction: column; gap: 2px; }
  .sidebar-link, .sidebar-footer button { display: flex; align-items: center; gap: 12px; padding: 10px 10px; border-radius: var(--radius-sm); color: var(--muted); text-decoration: none; font-size: 13px; font-weight: 700; width: 100%; border: none; background: none; cursor: pointer; text-align: left; font-family: inherit; }
  .sidebar-link:hover, .sidebar-footer button:hover { background: var(--surface-strong); color: var(--text); }
  .sidebar-link.active { background: var(--surface-strong); color: var(--text); }
  .sidebar-link svg, .sidebar-footer svg { flex-shrink: 0; }
  .sidebar-footer { margin-top: auto; display: flex; flex-direction: column; gap: 2px; padding-top: 10px; border-top: 1px solid var(--line); }
  .sidebar-footer form { margin: 0; }
  .admin-main { flex: 1; min-width: 0; overflow-y: auto; }
  .admin-content { max-width: 1100px; margin: 0 auto; padding: 28px 32px; }
  .page-title { font-size: 24px; margin: 0 0 20px; letter-spacing: -0.01em; }
  .notice { border: 1px solid; background: transparent; border-radius: var(--radius); padding: 10px 14px; margin-bottom: 16px; font-size: 13px; font-weight: 700; }
  .notice.success { border-color: var(--success); color: var(--success); }
  .notice.error { border-color: var(--error); color: var(--error); }
  .notice.warning { border-color: var(--warning); color: var(--warning); }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; margin-bottom: 12px; }
  .card h2 { margin: 0 0 6px; font-size: 15px; }
  .meta { color: var(--muted); font-size: 12px; margin: 2px 0; }
  .meta a { color: var(--muted); }
  .meta a:hover { color: var(--text); }
  .badge { display: inline-block; border: 1px solid var(--text); border-radius: 999px; padding: 2px 10px; font-size: 11px; font-weight: 700; vertical-align: middle; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; align-items: center; }
  button, .btn { border: 1px solid var(--text); border-radius: 999px; padding: 8px 16px; font-size: 13px; font-weight: 700; cursor: pointer; background: transparent; color: var(--text); }
  button:hover:not(:disabled), .btn:hover { filter: invert(1); }
  .btn-danger { border-color: var(--error); color: var(--error); }
  .btn-primary { background: var(--text); color: var(--background); }
  .btn-secondary { background: transparent; color: var(--text); }
  input[type="text"], input[type="search"] { border: 1px solid #666666; border-radius: var(--radius-sm); background: var(--background); color: var(--text); padding: 8px 10px; font-size: 13px; font-family: inherit; }
  input[type="text"]:focus, input[type="search"]:focus { outline: none; border-color: var(--line-strong); box-shadow: 0 0 0 1px var(--line-strong); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  section.empty { color: var(--muted); font-size: 13px; padding: 10px 0; }
  h3.section-title { font-size: 13px; color: var(--muted); margin: 22px 0 8px; }
  h3.section-title.chart-title { font-size: 16px; color: var(--text); font-weight: 700; }
  .two-col-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; align-items: start; }
  .two-col-grid h3.section-title { margin-top: 0; }
  @media (max-width: 720px) { .two-col-grid { grid-template-columns: 1fr; } }
  .stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 24px; }
  .stat-card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; }
  .stat-card .stat-value { font-size: 24px; font-weight: 700; }
  .stat-card .stat-label { font-size: 12px; color: var(--muted); margin-top: 4px; }
  table.stats-table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  table.stats-table th, table.stats-table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); font-size: 13px; }
  table.stats-table th { color: var(--muted); font-weight: 700; position: sticky; top: 0; background: var(--background); z-index: 1; }
  table.stats-table td a { color: var(--text); font-weight: 700; text-decoration: none; }
  table.stats-table td a:hover { text-decoration: underline; }
  table.stats-table tbody tr:nth-child(even) { background: var(--surface); }
  table.stats-table tbody tr:hover { background: var(--surface-strong); }
  .bar-chart { display: flex; align-items: flex-end; gap: 4px; height: 140px; margin: 10px 0 20px; }
  .bar-chart .bar-col { flex: 1; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; }
  .bar-chart .bar { width: 100%; background: var(--text); min-height: 1px; border-radius: 3px 3px 0 0; }
  .bar-chart .bar-value { font-size: 10px; color: var(--muted); margin-bottom: 3px; }
  .bar-chart .bar-label { font-size: 10px; color: var(--muted); margin-top: 4px; white-space: nowrap; }
  .line-chart { position: relative; height: 140px; }
  .line-chart svg { width: 100%; height: 100%; display: block; }
  .line-chart-dot { position: absolute; width: 6px; height: 6px; border-radius: 999px; background: var(--text); transform: translate(-50%, -50%); }
  .line-chart-row { display: flex; }
  .line-chart-row > div { flex: 1; min-width: 0; text-align: center; font-size: 10px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .line-chart-row:first-of-type { margin-bottom: 4px; }
  .line-chart-row:last-of-type { margin-top: 20px; }
  .tabs { display: flex; gap: 18px; flex-wrap: wrap; margin-bottom: 14px; border-bottom: 1px solid var(--line); }
  .tab { border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: 6px 2px 10px; font-size: 13px; font-weight: 700; color: var(--muted); text-decoration: none; background: none; }
  .tab:hover { color: var(--text); }
  .tab.active { background: none; color: var(--text); border-bottom-color: var(--text); }
  @media (max-width: 720px) {
    .admin-sidebar { width: 64px; padding: 18px 8px; }
    .sidebar-brand { display: none; }
    .sidebar-link span, .sidebar-footer span { display: none; }
    .sidebar-link, .sidebar-footer button { justify-content: center; }
    .admin-content { padding: 20px 16px; }
  }
</style>
</head>
<body>
<div class="admin-shell">
  <aside class="admin-sidebar">
    <div class="sidebar-brand">
      <div class="brand-title">揪飲 JOIN</div>
      <div class="brand-subtitle">管理後台</div>
    </div>
    <nav class="sidebar-nav">
      ${sidebarLinks}
    </nav>
    <div class="sidebar-footer">
      <form method="POST" action="/admin/logout">
        <button type="submit">${ADMIN_ICON_LOGOUT}<span>登出</span></button>
      </form>
    </div>
  </aside>
  <main class="admin-main">
    <div class="admin-content">
      <h1 class="page-title">${escapeHtml(title)}</h1>
      ${bodyHtml}
    </div>
  </main>
</div>
</body>
</html>`;
}

// 此頁原先是 backend/devConsole/public/index.html 靜態檔。移入本檔的樣板字串後，結構與其他管理頁的產生方式一致。
// 舊做法從磁碟讀取 HTML，再用正規表示式切出嵌入版，若單獨修改標記可能讓管理路由失效。現在共用一份頁面結構。
// styles.css 與 app.js 仍由 devConsole/public/ 提供，兩者原本就沒有重複來源，也避免將約 300 行客戶端 JavaScript 塞入樣板。
// 樣板不插入使用者控制的資料。帳號名稱、業務時間和事件日誌都由 app.js 載入後自行請求，這裡無須 escapeHtml。
// 此片段只在 /admin/dev-console 的管理外殼內渲染。/dev-console 會重新導向，不再有獨立版。
// renderAdminPage 已顯示「本機測試控制台」，側欄也已有回到 /admin 的入口，因此此片段省略兩者。
function renderDevConsoleBody() {
  return `
    <link rel="stylesheet" href="/dev-console/styles.css" />
    <header class="hero">
      <div></div>
      <div class="header-actions">
        <button id="refreshButton" class="button button-secondary" type="button">重新檢查</button>
      </div>
    </header>

    <section class="status-grid" aria-label="系統狀態">
      <article class="status-card">
        <div class="status-label">控制伺服器</div>
        <div id="consoleStatus" class="status-value">檢查中</div>
        <div id="consoleMeta" class="status-meta">—</div>
      </article>
      <article class="status-card">
        <div class="status-label">主 Backend</div>
        <div id="backendStatus" class="status-value">檢查中</div>
        <div id="backendMeta" class="status-meta">—</div>
      </article>
      <article class="status-card">
        <div class="status-label">App 同步</div>
        <div id="appStatus" class="status-value">尚未串接</div>
        <div id="appMeta" class="status-meta">等待 Mobile 回報</div>
      </article>
    </section>

    <div id="message" class="message" role="status" aria-live="polite" hidden></div>

    <section class="panel">
      <div class="panel-heading">
        <div>
          <div class="section-number">01</div>
          <h2>所有測試帳號</h2>
        </div>
        <span id="accountCount" class="version-badge">— 個帳號</span>
      </div>
      <p class="panel-description">資料來自主 Backend 的 dev-only 帳號清單。顧客可各自設定定位；角色與店家權限維持唯讀。</p>
      <div id="accountsMessage" class="empty-state">正在讀取測試帳號</div>
      <div id="accountsTableWrap" class="table-wrap" hidden>
        <table class="accounts-table">
          <thead>
            <tr>
              <th>模擬帳號名稱</th>
              <th>帳號資料</th>
              <th>權限</th>
              <th>商家店家</th>
              <th>顧客定位方式</th>
            </tr>
          </thead>
          <tbody id="accountsTableBody"></tbody>
        </table>
      </div>
    </section>

    <section class="panel">
      <div class="panel-heading">
        <div>
          <div class="section-number">02</div>
          <h2>全域業務時間</h2>
        </div>
        <span id="businessTimeBadge" class="version-badge">讀取中</span>
      </div>
      <p class="panel-description">所有測試帳號共用，後端用它判斷訂單截止、取消與取餐時限。只限開發模式；不改電腦時間、Firebase 或金流簽章時間。</p>
      <form id="businessTimeForm" class="business-time-form">
        <fieldset class="mode-selector business-time-modes">
          <legend>時間方式</legend>
          <label class="mode-option">
            <input type="radio" name="businessTimeMode" value="real" checked />
            <span><strong>真實時間</strong><small>與後端主機現在時間一致</small></span>
          </label>
          <label class="mode-option">
            <input type="radio" name="businessTimeMode" value="offset" />
            <span><strong>快轉／倒退</strong><small>跟著真實時間走，最多前後 7 天</small></span>
          </label>
          <label class="mode-option">
            <input type="radio" name="businessTimeMode" value="fixed" />
            <span><strong>固定時間</strong><small>停在指定時刻，最多前後 7 天</small></span>
          </label>
        </fieldset>
        <div class="business-time-fields">
          <label id="offsetField" class="field" hidden>
            <span>位移分鐘（正數快轉、負數倒退）</span>
            <input id="offsetMinutes" type="number" min="-10080" max="10080" step="1" value="60" />
          </label>
          <label id="fixedField" class="field" hidden>
            <span>固定日期時間（台灣本機時間）</span>
            <input id="fixedNow" type="datetime-local" />
          </label>
        </div>
        <div class="business-time-summary">
          <div><span>後端業務時間</span><strong id="effectiveBusinessTime">—</strong></div>
          <div><span>真實伺服器時間</span><strong id="realBusinessTime">—</strong></div>
        </div>
        <div class="actions">
          <button class="button button-primary" type="submit">套用時間設定</button>
          <button id="resetBusinessTimeButton" class="button button-secondary" type="button">恢復真實時間</button>
        </div>
      </form>
    </section>

    <section class="panel">
      <div class="panel-heading">
        <div>
          <div class="section-number">03</div>
          <h2>操作紀錄</h2>
        </div>
      </div>
      <ol id="eventList" class="event-list">
        <li class="empty-state">讀取中</li>
      </ol>
    </section>

    <footer>
      <strong>本機限定：</strong>目前只監聽 127.0.0.1。尚未加入 Mobile 配對驗證前，不開放區域網路存取。
    </footer>
    <script src="/dev-console/app.js" defer></script>`;
}

function getFirebaseWebConfig() {
  const apiKey = process.env.FIREBASE_WEB_API_KEY;
  const authDomain = process.env.FIREBASE_WEB_AUTH_DOMAIN;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const appId = process.env.FIREBASE_WEB_APP_ID;
  if (!apiKey || !authDomain || !projectId || !appId) return null;
  return { apiKey, authDomain, projectId, appId };
}

// 跳脫 "</"，避免插入 <script> 時把受信任的伺服器端設定物件誤讀成結束標籤。這些值來自伺服器環境變數，仍可直接採用安全的嵌入方式。
function toInlineScriptJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function renderAdminLoginPage({ error, showLocalDevAutoLogin = false } = {}) {
  const firebaseWebConfig = getFirebaseWebConfig();
  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>管理後台登入 · 揪飲 JOIN</title>
<style>
${ADMIN_THEME_VARIABLES}
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: var(--background); }
  .loginCard { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 28px 26px; width: 300px; }
  h1 { font-size: 16px; margin: 0 0 18px; color: var(--text); }
  h2 { font-size: 13px; margin: 0 0 10px; color: var(--muted); font-weight: 700; }
  input { width: 100%; border: 1px solid #666666; border-radius: var(--radius-sm); background: var(--background); color: var(--text); padding: 10px 12px; font-size: 14px; margin-bottom: 12px; box-sizing: border-box; }
  input:focus { outline: none; border-color: var(--line-strong); box-shadow: 0 0 0 1px var(--line-strong); }
  button { width: 100%; border: 1px solid var(--text); border-radius: 999px; padding: 10px; font-size: 14px; font-weight: 700; background: var(--text); color: var(--background); cursor: pointer; }
  button:hover { filter: invert(1); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  p.error { color: var(--error); font-size: 12px; font-weight: 700; margin: 0 0 12px; }
  .divider { display: flex; align-items: center; gap: 10px; margin: 22px 0; color: var(--muted); font-size: 12px; }
  .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .textLink { width: 100%; background: none; border: none; color: var(--text); text-decoration: underline; font-size: 12px; font-weight: 700; padding: 8px 0 0; cursor: pointer; }
  .textLink:hover { filter: none; opacity: 0.75; }
  p.status { font-size: 12px; font-weight: 700; margin: 0 0 12px; min-height: 15px; color: var(--muted); }
</style>
</head>
<body>
<div class="loginCard">
  <h1>揪飲 JOIN 管理後台</h1>
  <form method="POST" action="/admin/login">
    ${error ? `<p class="error">${escapeHtml(error)}</p>` : ""}
    <input type="password" name="password" placeholder="密碼" ${firebaseWebConfig ? "" : "autofocus"} required />
    <button type="submit">登入</button>
  </form>
  ${showLocalDevAutoLogin ? `
  <p class="status" id="localDevLoginStatus"></p>
  <button type="button" id="localDevLoginButton">本機開發模式：一鍵登入</button>
  <script>
    document.getElementById("localDevLoginButton").addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const statusEl = document.getElementById("localDevLoginStatus");
      button.disabled = true;
      try {
        const response = await fetch("/admin/login/local-dev", { method: "POST" });
        if (!response.ok) {
          statusEl.textContent = "本機自動登入失敗，請改用密碼登入。";
          button.disabled = false;
          return;
        }
        window.location.href = "/admin";
      } catch (error) {
        statusEl.textContent = "本機自動登入失敗，請改用密碼登入。";
        button.disabled = false;
      }
    });
  </script>
  ` : ""}
  ${firebaseWebConfig ? `
  <div class="divider">或</div>
  <h2 id="firebaseLoginHeading">用信箱登入</h2>
  <form id="firebaseLoginForm">
    <p class="status" id="firebaseLoginStatus"></p>
    <input type="email" id="firebaseLoginEmail" placeholder="信箱" autocomplete="username" autofocus required />
    <input type="password" id="firebaseLoginPassword" placeholder="密碼" autocomplete="current-password" required minlength="6" />
    <button type="submit" id="firebaseLoginSubmit">登入</button>
    <button type="button" class="textLink" id="firebaseLoginToggle">第一次使用，建立帳號</button>
  </form>
  <script type="module">
    import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
    import {
      getAuth,
      signInWithEmailAndPassword,
      createUserWithEmailAndPassword,
      sendEmailVerification
    } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";

    const firebaseConfig = ${toInlineScriptJson(firebaseWebConfig)};
    const app = initializeApp(firebaseConfig);
    const auth = getAuth(app);

    const formEl = document.getElementById("firebaseLoginForm");
    const statusEl = document.getElementById("firebaseLoginStatus");
    const emailEl = document.getElementById("firebaseLoginEmail");
    const passwordEl = document.getElementById("firebaseLoginPassword");
    const submitEl = document.getElementById("firebaseLoginSubmit");
    const toggleEl = document.getElementById("firebaseLoginToggle");
    const headingEl = document.getElementById("firebaseLoginHeading");
    let mode = "signin";

    toggleEl.addEventListener("click", () => {
      mode = mode === "signin" ? "signup" : "signin";
      headingEl.textContent = mode === "signin" ? "用信箱登入" : "建立信箱帳號";
      submitEl.textContent = mode === "signin" ? "登入" : "建立帳號";
      toggleEl.textContent = mode === "signin" ? "第一次使用，建立帳號" : "已經有帳號，改用登入";
      statusEl.textContent = "";
    });

    formEl.addEventListener("submit", async (event) => {
      event.preventDefault();
      statusEl.textContent = "";
      submitEl.disabled = true;
      const email = emailEl.value.trim();
      const password = passwordEl.value;
      try {
        if (mode === "signup") {
          const credential = await createUserWithEmailAndPassword(auth, email, password);
          await sendEmailVerification(credential.user);
          statusEl.textContent = "帳號已建立，請到信箱點擊驗證連結；驗證後請聯絡系統管理員開通管理員權限，再回來登入。";
          return;
        }
        const credential = await signInWithEmailAndPassword(auth, email, password);
        const idToken = await credential.user.getIdToken(true);
        const response = await fetch("/admin/login/firebase", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken })
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          statusEl.textContent = describeBackendError(payload.error);
          return;
        }
        window.location.href = "/admin";
      } catch (error) {
        statusEl.textContent = describeFirebaseError(error);
      } finally {
        submitEl.disabled = false;
      }
    });

    // 要跟 mobile/src/screens/RoleSelectScreen.jsx 的 getLoginErrorMessage 保持同步——
    // 兩邊處理同一組 Firebase/backend 錯誤碼，但各自獨立翻譯：這裡是 server-rendered HTML
    // 頁面裡的純 script，那邊是打包進 React Native bundle 的程式碼，兩個 runtime 之間
    // 沒有共用模組機制。
    function describeBackendError(code) {
      if (code === "email_not_verified") return "信箱尚未驗證，請先點擊驗證信裡的連結。";
      if (code === "${EMAIL_REGISTRATION_DISABLED_ERROR}") return "這個信箱密碼帳號尚未被授予管理員權限，請聯絡已有權限的管理員用 scripts/grant-admin-role.js 綁定。";
      if (code === "not_admin") return "這個帳號目前沒有管理員權限，請聯絡系統管理員開通。";
      if (code === "account_disabled") return "這個帳號已被停用。";
      if (code === "locked") return "登入失敗次數過多，請稍後再試。";
      return "登入失敗，請確認帳號密碼是否正確。";
    }

    function describeFirebaseError(error) {
      const code = error && error.code;
      if (code === "auth/email-already-in-use") return "這個信箱已經註冊過，請改用登入。";
      if (code === "auth/weak-password") return "密碼至少需要 6 碼。";
      if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
        return "帳號或密碼不正確。";
      }
      if (code === "auth/too-many-requests") return "嘗試次數過多，請稍後再試。";
      if (code === "auth/invalid-email") return "信箱格式不正確。";
      return "發生錯誤，請稍後再試。";
    }
  </script>
  ` : ""}
</div>
</body>
</html>`;
}

// 與 docs/AI-status-candidates.md 的 group_buy_activity 狀態機一致。completed/failed/cancelled 是終止狀態，不再轉出。
// 其他狀態（draft/recruiting/confirmed/ordering/ready_for_pickup）仍屬進行中。
const HISTORICAL_ACTIVITY_STATUSES = new Set(["completed", "failed", "cancelled"]);

function renderAdminActivityCard(activity, csrfToken) {
  const isCancelled = activity.status === "cancelled";
  const cancelForm = isCancelled ? "" : `
    <form class="row" method="POST" action="/admin/group-buy-activities/${encodeURIComponent(activity.id)}/cancel" onsubmit="return confirm('確定要取消這個團購嗎？此動作會取消尚未請款的訂單並撤銷付款授權；已完成請款的訂單不受影響，如需退款請至退款審核處理。');">
      <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
      <input type="text" name="reason" placeholder="取消原因（選填）" style="flex:1; min-width:160px;" />
      <button type="submit" class="btn-danger">取消團購</button>
    </form>`;
  return `
    <div class="card">
      <h2>${escapeHtml(activity.title)} <span class="badge">${escapeHtml(activity.status)}</span></h2>
      <p class="meta">店家：${escapeHtml(activity.store?.name || activity.storeId)}</p>
      <p class="meta">杯數：${activity.currentCups} / ${activity.targetCups} 杯・參加人數：${activity.participantCount}</p>
      ${activity.cancellationReason ? `<p class="meta" style="color:#b91c1c;">取消原因：${escapeHtml(activity.cancellationReason)}</p>` : ""}
      ${cancelForm}
    </div>`;
}

function renderAdminDashboardBody({ activities, notice, csrfToken }) {
  const noticeHtml = renderAdminNotice(notice);
  if (activities.length === 0) {
    return `${noticeHtml}<section class="empty">目前沒有團購。</section>`;
  }

  const inProgressActivities = activities.filter((activity) => !HISTORICAL_ACTIVITY_STATUSES.has(activity.status));
  const historicalActivities = activities.filter((activity) => HISTORICAL_ACTIVITY_STATUSES.has(activity.status));

  const inProgressHtml = inProgressActivities.length === 0
    ? `<section class="empty">目前沒有進行中的團購。</section>`
    : inProgressActivities.map((activity) => renderAdminActivityCard(activity, csrfToken)).join("\n");
  const historicalHtml = historicalActivities.length === 0
    ? `<section class="empty">目前沒有歷史團購。</section>`
    : historicalActivities.map((activity) => renderAdminActivityCard(activity, csrfToken)).join("\n");

  return `${noticeHtml}
  <div class="two-col-grid">
    <div>
      <h3 class="section-title">進行中團購（${inProgressActivities.length} 筆）</h3>
      ${inProgressHtml}
    </div>
    <div>
      <h3 class="section-title">歷史團購（${historicalActivities.length} 筆）</h3>
      ${historicalHtml}
    </div>
  </div>`;
}

// 下方所有管理統計長條圖共用此處。`items` 格式為 [{ value, valueLabel, label }]。長條高度以這組資料的最大值為基準，讓每張圖無論實際數值大小都能用滿自身高度。
function renderBarChart(items) {
  const maxValue = Math.max(1, ...items.map((item) => item.value));
  const barsHtml = items.map((item) => `
      <div class="bar-col">
        <div class="bar-value">${escapeHtml(item.valueLabel ?? String(item.value))}</div>
        <div class="bar" style="height:${Math.round((item.value / maxValue) * 100)}%"></div>
        <div class="bar-label">${escapeHtml(item.label)}</div>
      </div>`).join("\n");
  return `<div class="bar-chart">${barsHtml}\n    </div>`;
}

// `items` 與 renderBarChart 同樣格式，供較適合以連線呈現的趨勢使用。線條是 0-100 viewBox 內的單一 SVG polyline，拉伸到填滿容器。
// 細線可接受拉伸造成的些微不均勻變形。資料點以各自絕對定位的 HTML 圓點呈現，若在拉伸的 viewBox 用 SVG 圓形繪製，會變成橢圓。
// 數值和標籤列沿用與圓點 left% 計算式 (index+0.5)/n 相同的 N 欄 flex 版面，讓文字對齊各點。
// 格線在 pointFor() 繪圖使用的同一段 10-90 垂直範圍內等距分布，因此無論這次的 maxValue 為多少，格線都會對齊相應比例的資料點位置。
const LINE_CHART_GRID_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

function renderLineChart(items) {
  const maxValue = Math.max(1, ...items.map((item) => item.value));
  const count = items.length;
  const pointFor = (item, index) => ({
    xPercent: ((index + 0.5) / count) * 100,
    yPercent: 10 + (1 - item.value / maxValue) * 80,
  });
  const points = items.map(pointFor);
  const polylinePoints = points.map((point) => `${point.xPercent},${point.yPercent}`).join(" ");
  const gridLinesHtml = LINE_CHART_GRID_FRACTIONS.map((fraction) => {
    const yPercent = 10 + (1 - fraction) * 80;
    return `<line x1="0" y1="${yPercent}" x2="100" y2="${yPercent}" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"></line>`;
  }).join("\n");
  const dotsHtml = points.map((point) => `
      <div class="line-chart-dot" style="left:${point.xPercent}%; top:${point.yPercent}%"></div>`).join("\n");
  const valuesHtml = items.map((item) => `<div>${escapeHtml(item.valueLabel ?? String(item.value))}</div>`).join("\n");
  const labelsHtml = items.map((item) => `<div>${escapeHtml(item.label)}</div>`).join("\n");
  return `
    <div class="line-chart-row">${valuesHtml}</div>
    <div class="line-chart">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        ${gridLinesHtml}
        <polyline points="${polylinePoints}" fill="none" stroke="var(--text)" stroke-width="1.5" vector-effect="non-scaling-stroke"></polyline>
      </svg>
      ${dotsHtml}
    </div>
    <div class="line-chart-row">${labelsHtml}</div>`;
}

// renderLineChart 的 .line-chart-row 依賴 <style> 中的 :first-of-type 與 :last-of-type 設定間距。
// 這些選擇器只在每張圖表各有父容器時獨立生效。各自加一層 div，讓同一區塊堆疊多張圖表時
// （例如下方 renderAdminStoreStatisticsBody 的訂單數與營收），前一張圖表的標籤列仍保有應有的外距。
function renderWeeklyTrendLineChart(weeklyTrend, valueKey, formatValue) {
  return `<div>${renderLineChart(weeklyTrend.map((week) => ({
    value: week[valueKey],
    valueLabel: formatValue(week[valueKey]),
    label: formatAdminWeekLabel(week.weekStart),
  })))}</div>`;
}

function renderAdminStatisticsBody({
  activities, orders, topStores, weeklyTrend, peakHours, retention,
  weeklyTrendFailed = false, peakHoursFailed = false, retentionFailed = false,
}) {
  const successRateText = activities.successRate == null
    ? "尚無資料"
    : `${Math.round(activities.successRate * 100)}%`;
  // 須檢查 retentionFailed。即使查詢成功，沒有符合資格的顧客時 repeatPurchaseRate 也會是 null。
  // 用失敗旗標區分，才不會在查詢故障時顯示「尚無資料」。
  const repeatPurchaseRateText = retentionFailed
    ? "查詢失敗"
    : retention.repeatPurchaseRate == null
      ? "尚無資料"
      : `${Math.round(retention.repeatPurchaseRate * 100)}%`;
  const repeatPurchaseLabel = retention.totalCustomers > 0
    ? `顧客回購率（${retention.repeatCustomers} / ${retention.totalCustomers} 位有 2 筆以上有效訂單）`
    : "顧客回購率";

  const statCardsHtml = [
    { label: "團購總場次", value: activities.totalCount },
    { label: "已有結果的團購中，成功比例", value: successRateText },
    { label: "訂單總數", value: orders.totalOrders },
    { label: "已請款訂單數", value: orders.capturedOrders },
    { label: "總營收（已請款，已扣退款）", value: formatAdminCurrency(orders.totalRevenue) },
    { label: "平均客單價（已請款）", value: formatAdminCurrency(orders.averageOrderValue) },
    { label: repeatPurchaseLabel, value: repeatPurchaseRateText },
  ].map((card) => `
    <div class="stat-card">
      <div class="stat-value">${escapeHtml(String(card.value))}</div>
      <div class="stat-label">${escapeHtml(card.label)}</div>
    </div>`).join("\n");

  const topStoresHtml = topStores.length === 0
    ? `<section class="empty">目前沒有店家有團購資料。</section>`
    : `
    <table class="stats-table">
      <thead>
        <tr>
          <th>店家</th>
          <th>團購場次</th>
          <th>已請款訂單數</th>
          <th>營收（已扣退款）</th>
        </tr>
      </thead>
      <tbody>
        ${topStores.map((store) => `
        <tr>
          <td><a href="/admin/stores/${encodeURIComponent(store.id)}/statistics">${escapeHtml(store.name)}</a></td>
          <td>${store.activityCount}</td>
          <td>${store.capturedOrderCount}</td>
          <td>${formatAdminCurrency(store.revenue)}</td>
        </tr>`).join("\n")}
      </tbody>
    </table>`;

  const weeklyTrendHtml = weeklyTrendFailed
    ? `<section class="notice error">查詢失敗，請稍後再試。</section>`
    : weeklyTrend.length === 0
    ? `<section class="empty">近期沒有訂單資料。</section>`
    : `
    ${renderLineChart(weeklyTrend.map((week) => ({
      value: week.orderCount,
      valueLabel: String(week.orderCount),
      label: formatAdminWeekLabel(week.weekStart),
    })))}
    <table class="stats-table">
      <thead>
        <tr>
          <th>週別（一為週首）</th>
          <th>已請款訂單數</th>
          <th>營收（未扣退款）</th>
          <th>折扣金額</th>
          <th>折扣佔原價比例</th>
        </tr>
      </thead>
      <tbody>
        ${weeklyTrend.map((week) => {
          const originalTotal = week.revenue + week.discountAmount;
          const discountRateText = originalTotal > 0
            ? `${Math.round((week.discountAmount / originalTotal) * 100)}%`
            : "—";
          return `
        <tr>
          <td>${formatAdminWeekLabel(week.weekStart)}</td>
          <td>${week.orderCount}</td>
          <td>${formatAdminCurrency(week.revenue)}</td>
          <td>${formatAdminCurrency(week.discountAmount)}</td>
          <td>${discountRateText}</td>
        </tr>`;
        }).join("\n")}
      </tbody>
    </table>`;

  const peakHoursHtml = peakHoursFailed
    ? `<section class="notice error">查詢失敗，請稍後再試。</section>`
    : peakHours.every((hour) => hour.orderCount === 0)
    ? `<section class="empty">目前沒有訂單資料。</section>`
    : renderBarChart(peakHours.map((hour) => ({
      value: hour.orderCount,
      valueLabel: String(hour.orderCount),
      label: String(hour.hour).padStart(2, "0"),
    })));

  const returningRateHtml = retentionFailed
    ? `<section class="notice error">查詢失敗，請稍後再試。</section>`
    : retention.weeklyReturning.length === 0
    ? `<section class="empty">近期沒有顧客下單資料。</section>`
    : renderLineChart(retention.weeklyReturning.map((week) => ({
      value: week.returningRate,
      valueLabel: `${Math.round(week.returningRate * 100)}%`,
      label: formatAdminWeekLabel(week.weekStart),
    })));

  return `
    <div class="stat-grid">${statCardsHtml}</div>
    <div class="two-col-grid">
      <div>
        <h3 class="section-title chart-title">熱門店家排行（依營收排序，最多 10 間）</h3>
        ${topStoresHtml}
      </div>
      <div>
        <h3 class="section-title chart-title">訂單與營收趨勢（近 8 週，已請款訂單）</h3>
        ${weeklyTrendHtml}
      </div>
    </div>
    <div class="two-col-grid">
      <div>
        <h3 class="section-title chart-title">顧客下單活躍時段（依小時統計，全部歷史訂單，台灣時間）</h3>
        ${peakHoursHtml}
      </div>
      <div>
        <h3 class="section-title chart-title">每週回頭客佔比趨勢（近 8 週，回頭客＝更早之前就下過有效訂單）</h3>
        ${returningRateHtml}
      </div>
    </div>`;
}

// 點選 renderAdminStatisticsBody 熱門門市表格中的一列，進入單店詳細資料。
// 沿用 merchantStatisticsRepository 的 getStoreStatistics/getStoreWeeklyTrend，
// 數字和「哪些訂單計入」的定義與商家自己的 MerchantStatisticsScreen 相同，讓管理員和商家看同一間門市時，兩邊的統計數字一致。
function renderAdminStoreStatisticsBody({ store, statistics, weeklyTrend }) {
  const qualifiedRateText = statistics.qualifiedRate == null
    ? "尚無資料"
    : `${Math.round(statistics.qualifiedRate * 100)}%`;

  const statCardsHtml = [
    { label: "已請款訂單數", value: statistics.orderCount },
    { label: "總營收（已扣退款）", value: formatAdminCurrency(statistics.totalRevenue) },
    { label: "折扣金額", value: formatAdminCurrency(statistics.discountGivenTotal) },
    { label: "已結算團購中，成團比例", value: qualifiedRateText },
  ].map((card) => `
    <div class="stat-card">
      <div class="stat-value">${escapeHtml(String(card.value))}</div>
      <div class="stat-label">${escapeHtml(card.label)}</div>
    </div>`).join("\n");

  const weeklyTrendHtml = weeklyTrend.length === 0
    ? `<section class="empty">近期沒有訂單資料。</section>`
    : `
    <p class="meta">每週訂單數</p>
    ${renderWeeklyTrendLineChart(weeklyTrend, "orderCount", String)}
    <p class="meta">每週營收</p>
    ${renderWeeklyTrendLineChart(weeklyTrend, "revenue", formatAdminCurrency)}
    <table class="stats-table">
      <thead>
        <tr>
          <th>週別（一為週首）</th>
          <th>訂單數</th>
          <th>營收</th>
          <th>折扣金額</th>
        </tr>
      </thead>
      <tbody>
        ${weeklyTrend.map((week) => `
        <tr>
          <td>${formatAdminWeekLabel(week.weekStart)}</td>
          <td>${week.orderCount}</td>
          <td>${formatAdminCurrency(week.revenue)}</td>
          <td>${formatAdminCurrency(week.discountAmount)}</td>
        </tr>`).join("\n")}
      </tbody>
    </table>`;

  const topDrinksHtml = statistics.topDrinks.length === 0
    ? `<section class="empty">目前沒有飲品銷售資料。</section>`
    : `
    <table class="stats-table">
      <thead>
        <tr>
          <th>飲品</th>
          <th>銷售杯數</th>
        </tr>
      </thead>
      <tbody>
        ${statistics.topDrinks.map((drink) => `
        <tr>
          <td>${escapeHtml(drink.name)}</td>
          <td>${drink.cups}</td>
        </tr>`).join("\n")}
      </tbody>
    </table>`;

  return `
    <p class="meta"><a href="/admin/statistics">← 返回數據統計總覽</a></p>
    <p class="meta">店家 ID：${escapeHtml(store.id)}・${escapeHtml(ADMIN_STORE_STATUS_LABELS[store.businessStatus] || store.businessStatus)}</p>
    <div class="stat-grid">${statCardsHtml}</div>
    <h3 class="section-title chart-title">訂單與營收趨勢（近 2 個月）</h3>
    ${weeklyTrendHtml}
    <h3 class="section-title chart-title">熱賣飲品（累計銷售杯數前 3 名）</h3>
    ${topDrinksHtml}`;
}

function renderAdminRefundRequestsBody({ pendingRequests, reviewedRequests, notice, csrfToken }) {
  const noticeHtml = renderAdminNotice(notice);

  const pendingHtml = pendingRequests.length === 0
    ? `<section class="empty">目前沒有待審核的退款申請。</section>`
    : pendingRequests.map((request) => `
    <div class="card">
      <h2>${formatAdminCurrency(request.requestedAmount)} <span class="badge">${escapeHtml(request.status)}</span></h2>
      <p class="meta">店家：${escapeHtml(request.storeId)}・訂單：${escapeHtml(request.orderId)}</p>
      <p class="meta">申請原因：${escapeHtml(request.reason || "")}</p>
      <div class="row">
        <form method="POST" action="/admin/refund-requests/${encodeURIComponent(request.id)}/approve" onsubmit="return confirm('確定要核准並執行退款嗎？');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <button type="submit" class="btn-primary">核准並退款</button>
        </form>
        <form class="row" method="POST" action="/admin/refund-requests/${encodeURIComponent(request.id)}/reject" style="flex:1;">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="text" name="reason" placeholder="駁回原因" required style="flex:1; min-width:120px;" />
          <button type="submit" class="btn-secondary">駁回</button>
        </form>
      </div>
    </div>`).join("\n");

  const reviewedHtml = reviewedRequests.length === 0
    ? `<section class="empty">目前沒有已審核的退款申請。</section>`
    : reviewedRequests.map((request) => `
    <div class="card">
      <h2>${formatAdminCurrency(request.requestedAmount)} <span class="badge">${escapeHtml(request.status)}</span></h2>
      <p class="meta">店家：${escapeHtml(request.storeId)}・訂單：${escapeHtml(request.orderId)}</p>
      ${request.status === "rejected" && request.rejectionReason ? `<p class="meta" style="color:#b91c1c;">駁回原因：${escapeHtml(request.rejectionReason)}</p>` : ""}
    </div>`).join("\n");

  return `${noticeHtml}
  <h3 class="section-title">待審核（${pendingRequests.length} 筆）</h3>
  ${pendingHtml}
  <h3 class="section-title">審核紀錄（${reviewedRequests.length} 筆）</h3>
  ${reviewedHtml}`;
}

// ?category= 接受的鍵為 "all"，以及 renderAdminAccountsBody 能顯示的各群組鍵。
const ADMIN_ACCOUNT_CATEGORIES = new Set(["all", "merchant", "customer", "admin", "test", "other"]);
const ADMIN_ACCOUNT_CATEGORY_LABELS = {
  all: "全部分類",
  merchant: "商家帳號",
  customer: "顧客帳號",
  admin: "管理員帳號",
  test: "測試帳號（seed／開發測試用，非真實使用者）",
  other: "其他帳號（目前沒有啟用中的角色）",
};
// 分頁列使用簡短標籤。各區自己的標題有足夠空間，保留完整說明來區分「測試帳號」與「其他帳號」。
const ADMIN_ACCOUNT_CATEGORY_TAB_LABELS = {
  all: "全部",
  merchant: "商家",
  customer: "顧客",
  admin: "管理員",
  test: "測試帳號",
  other: "其他",
};

function renderAdminAccountsBody({ accounts, search, category, notice, csrfToken }) {
  const noticeHtml = renderAdminNotice(notice);
  const tabsHtml = `
    <div class="tabs">
      ${[...ADMIN_ACCOUNT_CATEGORIES].map((value) => {
        const href = `/admin/accounts?${new URLSearchParams({ ...(search ? { q: search } : {}), category: value }).toString()}`;
        return `<a class="tab ${value === category ? "active" : ""}" href="${escapeHtml(href)}">${escapeHtml(ADMIN_ACCOUNT_CATEGORY_TAB_LABELS[value])}</a>`;
      }).join("")}
    </div>`;
  const searchHtml = `
    <form class="row" method="GET" action="/admin/accounts" style="margin-bottom:18px;">
      <input
        type="search"
        name="q"
        value="${escapeHtml(search)}"
        placeholder="搜尋姓名、Email、帳號 ID 或店名"
        maxlength="100"
        style="flex:1; min-width:240px;"
      />
      <input type="hidden" name="category" value="${escapeHtml(category)}" />
      <button type="submit" class="btn-secondary">搜尋</button>
      ${search || category !== "all" ? '<a class="btn" href="/admin/accounts">清除</a>' : ""}
    </form>`;

  const testAccounts = accounts.filter(isTestSeedAccount);
  const realAccounts = accounts.filter((account) => !isTestSeedAccount(account));
  const groupsByCategory = {
    merchant: () => renderAdminAccountGroup(ADMIN_ACCOUNT_CATEGORY_LABELS.merchant, realAccounts.filter((account) => account.activeRole === "merchant"), csrfToken),
    customer: () => renderAdminAccountGroup(ADMIN_ACCOUNT_CATEGORY_LABELS.customer, realAccounts.filter((account) => account.activeRole === "customer"), csrfToken),
    admin: () => renderAdminAccountGroup(ADMIN_ACCOUNT_CATEGORY_LABELS.admin, realAccounts.filter((account) => account.activeRole === "admin"), csrfToken),
    other: () => renderAdminAccountGroup(
      ADMIN_ACCOUNT_CATEGORY_LABELS.other,
      realAccounts.filter((account) => !["merchant", "customer", "admin"].includes(account.activeRole)),
      csrfToken
    ),
    test: () => renderAdminAccountGroup(ADMIN_ACCOUNT_CATEGORY_LABELS.test, testAccounts, csrfToken),
  };
  const categoriesToRender = category === "all" ? Object.keys(groupsByCategory) : [category];
  const renderedGroupsHtml = categoriesToRender.map((key) => groupsByCategory[key]()).join("\n");
  const groupsHtml = accounts.length === 0
    ? `<section class="empty">${search ? "找不到符合條件的帳號。" : "目前沒有可管理的顧客或商家帳號。"}</section>`
    : renderedGroupsHtml.trim() === ""
      ? `<section class="empty">這個分類目前沒有符合的帳號。</section>`
      : renderedGroupsHtml;

  return `${noticeHtml}
  <div class="card">
    <h2>帳號角色管理</h2>
    <p class="meta">此頁列出資料庫保留的所有已註冊帳號，包含啟用、停用、已刪除及管理員身份。只有啟用中的一般帳號可切換顧客／商家角色；管理員與非啟用帳號只供查看。</p>
    <p class="meta">切換只改變目前可使用的介面與權限，不會刪除顧客資料、訂單、商家、門市或歷史紀錄。後端權限立即生效；使用者登出重登，或完全關閉 App 後重新開啟，即會進入新角色介面。</p>
  </div>
  ${tabsHtml}
  ${searchHtml}
  ${groupsHtml}`;
}

// 區分實際流程建立的帳號，以及開發期間一次性匯入的 SQL 種子資料和臨時測試註冊，例如 7 個展示商家、種子管理員和數個 "@a.test" 顧客測試帳號。兩個判定依據都已用專案真實資料確認。
// 由執行路徑建立的帳號（customerRegistrationRepository.js、merchantApplicationRepository.js）都使用 `user-${randomUUID()}`，種子帳號則手動指定容易辨識的 ID，如 "user-merchant-001"。RFC 2606 保留 .test/example.com 作為不路由的佔位網域，專案的種子資料正採用這些網域。
const REAL_ACCOUNT_ID_PATTERN = /^user-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEST_EMAIL_DOMAIN_PATTERN = /@([a-z0-9-]+\.)*(test|example\.(com|org|net))$/i;

function isTestSeedAccount(account) {
  if (!REAL_ACCOUNT_ID_PATTERN.test(account.id)) return true;
  if (account.email && TEST_EMAIL_DOMAIN_PATTERN.test(account.email)) return true;
  return false;
}

function renderAdminAccountGroup(title, groupAccounts, csrfToken) {
  if (groupAccounts.length === 0) return "";
  return `
  <h3 class="section-title">${escapeHtml(title)}（${groupAccounts.length} 筆）</h3>
  ${groupAccounts.map((account) => renderAdminAccountCard(account, csrfToken)).join("\n")}`;
}

function renderAdminAccountCard(account, csrfToken) {
  const roleLabel = account.activeRole === "admin"
    ? "管理員"
    : account.activeRole === "merchant"
      ? "商家"
      : account.activeRole === "customer"
        ? "顧客"
        : "未設定";
  const statusLabels = { active: "啟用", disabled: "停用", deleted: "已刪除" };
  const statusLabel = statusLabels[account.status] || account.status;
  const accountInactive = account.status !== "active";
  const accountProtected = account.protectedAdmin;
  const merchantUnavailable = !account.merchantProfileAvailable;
  const action = `/admin/accounts/${encodeURIComponent(account.id)}/role`;
  const statusAction = `/admin/accounts/${encodeURIComponent(account.id)}/status`;
  const statusToggleHtml = accountProtected || account.status === "deleted"
    ? ""
    : account.status === "active"
      ? `<form method="POST" action="${statusAction}" onsubmit="return confirm('確定停用這個帳號嗎？會立即擋掉這個人目前的登入與之後的重新登入。');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="hidden" name="targetStatus" value="disabled" />
          <button type="submit" class="btn-secondary">停用帳號</button>
        </form>`
      : `<form method="POST" action="${statusAction}" onsubmit="return confirm('確定重新啟用這個帳號嗎？');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="hidden" name="targetStatus" value="active" />
          <button type="submit" class="btn-secondary">啟用帳號</button>
        </form>`;
  return `
    <div class="card">
      <h2>${escapeHtml(account.displayName || account.email || account.id)}
        <span class="badge">目前：${escapeHtml(roleLabel)}</span>
      </h2>
      <p class="meta">Email：${escapeHtml(account.email || "未提供")}</p>
      <p class="meta">帳號 ID：${escapeHtml(account.id)}</p>
      <p class="meta">帳號狀態：${escapeHtml(statusLabel)}</p>
      ${accountProtected
        ? '<p class="meta" style="color:var(--warning);">管理員是受保護身份：可以在清單查看，但不能在一般角色頁改成顧客或商家。</p>'
        : account.merchantStore
        ? `<p class="meta">保留的商家資料：${escapeHtml(account.merchantStore.name || account.merchantStore.id)}（${escapeHtml(account.merchantStore.id)}）
          ・<a href="/admin/stores/${encodeURIComponent(account.merchantStore.id)}/import-menu">匯入菜單</a></p>`
        : '<p class="meta">尚無商家／門市資料；必須先完成商家申請審核，才能切換到商家介面。</p>'}
      ${accountInactive && !accountProtected ? '<p class="meta" style="color:var(--warning);">非啟用帳號只能查看，不能切換角色。</p>' : ""}
      <div class="row">
        <form method="POST" action="${action}" onsubmit="return confirm('確定切換為顧客介面嗎？商家與門市資料會保留，但這個帳號將暫時不能使用商家功能。');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="hidden" name="targetRole" value="customer" />
          <button type="submit" class="btn-secondary" ${accountProtected || accountInactive || account.activeRole === "customer" ? "disabled" : ""}>切換為顧客</button>
        </form>
        <form method="POST" action="${action}" onsubmit="return confirm('確定切換為商家介面嗎？顧客資料與訂單歷史會保留，但這個帳號將暫時看不到顧客介面。');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="hidden" name="targetRole" value="merchant" />
          <button type="submit" class="btn-primary" ${accountProtected || accountInactive || merchantUnavailable || account.activeRole === "merchant" ? "disabled" : ""}>切換為商家</button>
        </form>
        ${statusToggleHtml}
      </div>
    </div>`;
}

// v1 在核准時將 storeName/address/contactPhone 設為唯讀，管理員只提供程式中無法自行推得的兩個欄位（latitude/longitude）。
// 若日後確實需要在核准時更正錯字，再加入可覆寫的介面。
function renderAdminMerchantApplicationsBody({ pendingApplications, reviewedApplications, notice, csrfToken }) {
  const noticeHtml = renderAdminNotice(notice);

  const pendingHtml = pendingApplications.length === 0
    ? `<section class="empty">目前沒有待審核的商家申請。</section>`
    : pendingApplications.map((application) => `
    <div class="card">
      <h2>${escapeHtml(application.storeName)} <span class="badge">${escapeHtml(application.status)}</span></h2>
      <p class="meta">地址：${escapeHtml(application.address)}</p>
      <p class="meta">聯絡電話：${escapeHtml(application.contactPhone)}</p>
      <p class="meta">申請人：${escapeHtml(application.applicantDisplayName || application.applicantEmail || application.applicantFirebaseUid)}</p>
      <div class="row">
        <form class="row" method="POST" action="/admin/merchant-applications/${encodeURIComponent(application.id)}/approve" style="flex:1;" onsubmit="return confirm('確定要核准這筆商家申請嗎？請先確認緯度／經度已正確填寫。');">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="text" name="latitude" placeholder="緯度，例如 24.1505" required style="width:140px;" />
          <input type="text" name="longitude" placeholder="經度，例如 120.6839" required style="width:140px;" />
          <button type="submit" class="btn-primary">核准並建立商家</button>
        </form>
      </div>
      <div class="row">
        <form class="row" method="POST" action="/admin/merchant-applications/${encodeURIComponent(application.id)}/reject" style="flex:1;">
          <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
          <input type="text" name="reason" placeholder="駁回原因" required style="flex:1; min-width:120px;" />
          <button type="submit" class="btn-secondary">駁回</button>
        </form>
      </div>
    </div>`).join("\n");

  const reviewedHtml = reviewedApplications.length === 0
    ? `<section class="empty">目前沒有已審核的商家申請。</section>`
    : reviewedApplications.map((application) => `
    <div class="card">
      <h2>${escapeHtml(application.storeName)} <span class="badge">${escapeHtml(application.status)}</span></h2>
      <p class="meta">地址：${escapeHtml(application.address)}</p>
      ${application.status === "rejected" && application.rejectionReason ? `<p class="meta" style="color:#b91c1c;">駁回原因：${escapeHtml(application.rejectionReason)}</p>` : ""}
      ${application.status === "approved" ? `<p class="meta">已建立商家：${escapeHtml(application.resultingMerchantId)}・門市：${escapeHtml(application.resultingStoreId)}
        ・<a href="/admin/stores/${encodeURIComponent(application.resultingStoreId)}/import-menu">匯入菜單</a></p>` : ""}
    </div>`).join("\n");

  return `${noticeHtml}
  <h3 class="section-title">待審核（${pendingApplications.length} 筆）</h3>
  ${pendingHtml}
  <h3 class="section-title">審核紀錄（${reviewedApplications.length} 筆）</h3>
  ${reviewedHtml}`;
}

// 管理員可直接從試算表輸入中文欄名，此處對應到 App 內部的選項類型識別字。database/schema.sql 中 customization_options.option_type 的 CHECK 約束只允許這四個英文值。
const MENU_IMPORT_OPTION_TYPE_LABELS = { "甜度": "sweetness", "冰量": "ice", "尺寸": "size", "加料": "topping" };
// 沿用 MerchantMenuManagementScreen.jsx 裡商家手動逐項建立資料的規則。sweetness/ice/size 只要有選項，就必須選且僅選一項。
// topping 可選任意數量，上限為列出的選項數。CSV 沒有另外的上限欄，因此以匯入清單的長度為上限。目前只有商家自助畫面能設定更小的上限。
const MENU_IMPORT_SINGLE_CHOICE_TYPES = new Set(["sweetness", "ice", "size"]);

const ADMIN_STORE_STATUS_LABELS = { open: "營業中", closed: "已關閉", temporarily_closed: "暫停營業" };

function renderAdminMenuImportBody({ storeId, allStores, existingItemCount, csrfToken, notice, errors, prefill }) {
  const noticeHtml = renderAdminNotice(notice);
  const storeSwitcherHtml = `
    <label>切換店家</label>
    <select onchange="if (this.value) location.href = '/admin/stores/' + this.value + '/import-menu';" style="width:100%; margin-bottom:10px;">
      ${allStores.map((store) => `<option value="${escapeHtml(store.id)}" ${store.id === storeId ? "selected" : ""}>${escapeHtml(store.name)}（${escapeHtml(store.id)}・${escapeHtml(ADMIN_STORE_STATUS_LABELS[store.businessStatus] || store.businessStatus)}）</option>`).join("")}
    </select>`;
  const errorsHtml = errors.length > 0 ? `
    <div class="notice error">
      <p>匯入前發現 ${errors.length} 個問題，請修正後重新送出（下面已保留你剛才貼的內容）：</p>
      <ul>${errors.map((message) => `<li>${escapeHtml(message)}</li>`).join("\n")}</ul>
    </div>` : "";
  const replaceWarningHtml = existingItemCount > 0 ? `
    <div class="notice warning">
      <p>這間店目前已經有 ${existingItemCount} 項菜單品項。匯入後，這些現有品項會被下架（不會刪除，避免影響已經下單過的歷史訂單），顧客之後只看得到你這次貼上的新清單。</p>
      <label style="display:flex; align-items:center; gap:8px; font-weight:400;">
        <input type="checkbox" name="confirmReplace" form="menu-import-form" />
        我了解，繼續匯入並取代目前的菜單
      </label>
    </div>` : "";

  return `${noticeHtml}
  ${errorsHtml}
  ${replaceWarningHtml}
  <section class="card">
    <h2>店家 ID：${escapeHtml(storeId)}</h2>
    ${storeSwitcherHtml}
    <p class="meta">用在幫店家一次貼上整份菜單：全新店家可以直接匯入；已經有菜單的店家再次匯入，會把舊菜單整批換成這次貼上的新清單（舊品項下架，不刪除）。</p>
    <p class="meta">
      表一「菜單品項」欄位：品名、分類、價格、說明（選填）、是否上架（選填，預設是）。<br />
      表二「客製化選項」欄位：品名（需對應表一）、選項類型（甜度／冰量／尺寸／加料其中之一）、選項名稱、加價。<br />
      甜度／冰量／尺寸只要有列出來，顧客就必須從裡面選一個；加料則是可選 0 個到全部都選。<br />
      從 Excel／Google 試算表整段選取複製，直接貼進下面對應的欄位即可（欄位用逗號或 Tab 都可以）。
    </p>
    <form id="menu-import-form" method="POST" action="/admin/stores/${encodeURIComponent(storeId)}/import-menu">
      <input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}" />
      <label>表一：菜單品項</label>
      <textarea name="menuItemsCsv" rows="10" style="width:100%; font-family:monospace;">${escapeHtml(prefill.menuItemsCsv)}</textarea>
      <p class="meta" style="font-family:monospace; white-space:pre;">範例（第一列是標題，貼上時連標題一起貼）：
品名,分類,價格,說明,是否上架
珍珠奶茶,奶茶類,55,,</p>
      <label>表二：客製化選項</label>
      <textarea name="optionsCsv" rows="10" style="width:100%; font-family:monospace;">${escapeHtml(prefill.optionsCsv)}</textarea>
      <p class="meta" style="font-family:monospace; white-space:pre;">範例（第一列是標題，貼上時連標題一起貼）：
品名,選項類型,選項名稱,加價
珍珠奶茶,甜度,正常糖,0</p>
      <button type="submit" class="btn-primary">開始匯入</button>
    </form>
  </section>`;
}

// 自行實作精簡的 CSV 讀取程式，支援加引號欄位中的逗號、換行與成對的跳脫引號。專案其他地方沒有使用 CSV 或檔案上傳函式庫，完整的解析程式也只有一個畫面長度，為單一管理表單新增依賴並不划算。
function parseCsvRows(text) {
  const normalized = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < normalized.length; i += 1) {
    const char = normalized[i];
    if (inQuotes) {
      if (char === "\"") {
        if (normalized[i + 1] === "\"") {
          field += "\"";
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === "\"") {
      inQuotes = true;
    } else if (char === "," || char === "\t") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseCsvTable(text) {
  const rows = parseCsvRows(text).filter((row) => row.some((cell) => cell.trim() !== ""));
  if (rows.length === 0) return [];
  const headers = rows[0].map((header) => header.trim());
  return rows.slice(1).map((row) => Object.fromEntries(headers.map((header, index) => [header, (row[index] || "").trim()])));
}

function isMenuImportFalseValue(text) {
  return ["否", "no", "false", "0", "n"].includes(text.trim().toLowerCase());
}

// 將貼上的兩個 CSV 表格解析成 validateMenuItemInput 已檢查的資料格式。它是本檔既有的單品項驗證函式，與商家自助 API 共用。在此直接沿用，
// 確保批次匯入的品項與商家手動輸入的品項採用同一套規則。
function buildMenuImportItemsFromCsv(menuItemsCsvText, optionsCsvText) {
  const errors = [];
  const itemRecords = parseCsvTable(menuItemsCsvText);
  if (itemRecords.length === 0) {
    return { errors: ["菜單品項表沒有任何資料列，請確認第一列是標題（品名、分類、價格...），下面至少要有一列真的資料。"] };
  }

  const itemsByName = new Map();
  const orderedItems = [];
  itemRecords.forEach((record, index) => {
    const rowNumber = index + 2;
    const name = record["品名"] || "";
    if (!name) { errors.push(`菜單品項表第 ${rowNumber} 列：品名不能空白`); return; }
    if (itemsByName.has(name)) { errors.push(`菜單品項表第 ${rowNumber} 列：品名「${name}」重複出現`); return; }
    const category = record["分類"] || "";
    if (!category) { errors.push(`菜單品項表第 ${rowNumber} 列（${name}）：分類不能空白`); return; }
    const basePrice = Number(record["價格"]);
    if (!Number.isInteger(basePrice) || basePrice < 0) {
      errors.push(`菜單品項表第 ${rowNumber} 列（${name}）：價格必須是不小於 0 的整數，目前是「${record["價格"] || ""}」`);
      return;
    }
    const item = {
      name,
      category,
      basePrice,
      description: record["說明"] || null,
      isAvailable: !isMenuImportFalseValue(record["是否上架"] || ""),
      optionsByType: { sweetness: [], ice: [], size: [], topping: [] }
    };
    itemsByName.set(name, item);
    orderedItems.push(item);
  });

  const optionRecords = parseCsvTable(optionsCsvText);
  optionRecords.forEach((record, index) => {
    const rowNumber = index + 2;
    const name = record["品名"] || "";
    const item = itemsByName.get(name);
    if (!item) {
      errors.push(`客製化選項表第 ${rowNumber} 列：品名「${name}」在菜單品項表裡找不到，請確認兩份表的品名完全一致`);
      return;
    }
    const optionTypeZh = record["選項類型"] || "";
    const optionType = MENU_IMPORT_OPTION_TYPE_LABELS[optionTypeZh];
    if (!optionType) {
      errors.push(`客製化選項表第 ${rowNumber} 列（${name}）：選項類型「${optionTypeZh}」必須是甜度、冰量、尺寸或加料其中之一`);
      return;
    }
    const label = record["選項名稱"] || "";
    if (!label) { errors.push(`客製化選項表第 ${rowNumber} 列（${name}）：選項名稱不能空白`); return; }
    if (item.optionsByType[optionType].some((option) => option.label === label)) {
      errors.push(`客製化選項表第 ${rowNumber} 列（${name}）：${optionTypeZh}裡「${label}」重複出現`);
      return;
    }
    const priceDeltaText = record["加價"] || "0";
    const priceDelta = Number(priceDeltaText || "0");
    if (!Number.isInteger(priceDelta) || priceDelta < 0) {
      errors.push(`客製化選項表第 ${rowNumber} 列（${name}）：加價必須是不小於 0 的整數，目前是「${priceDeltaText}」`);
      return;
    }
    item.optionsByType[optionType].push({ label, priceDelta, isAvailable: true });
  });

  if (errors.length > 0) return { errors };

  const items = orderedItems.map((item) => ({
    name: item.name,
    category: item.category,
    basePrice: item.basePrice,
    description: item.description,
    isAvailable: item.isAvailable,
    customizationGroups: Object.entries(item.optionsByType)
      .filter(([, options]) => options.length > 0)
      .map(([optionType, options]) => ({
        optionType,
        minSelections: MENU_IMPORT_SINGLE_CHOICE_TYPES.has(optionType) ? 1 : 0,
        maxSelections: MENU_IMPORT_SINGLE_CHOICE_TYPES.has(optionType) ? 1 : options.length,
        options
      }))
  }));

  const shapeErrors = items
    .map((item) => ({ name: item.name, message: validateMenuItemInput(item) }))
    .filter((entry) => entry.message)
    .map((entry) => `「${entry.name}」：${entry.message}`);
  if (shapeErrors.length > 0) return { errors: shapeErrors };

  return { items };
}

const MINIMUM_ACTIVITY_DURATION_MS = 30 * 60 * 1000;
const ACTIVITY_START_AT_PAST_TOLERANCE_MS = 60 * 1000;
const NOTIFY_RADIUS_KM_OPTIONS = [1, 2, 3];
// 位置資料超過這個時間，即使在範圍內也不算「附近」，因為顧客在上次打開 App 後可能早已離開。使用 `|| 3` 會悄悄把刻意設定的 "0"（停用附近配對）改回 3，因此明確檢查是否為有限數值。
const parsedNearbyPushLocationMaxAgeDays = Number(process.env.NEARBY_PUSH_LOCATION_MAX_AGE_DAYS);
const NEARBY_PUSH_LOCATION_MAX_AGE_DAYS = Number.isFinite(parsedNearbyPushLocationMaxAgeDays)
  ? parsedNearbyPushLocationMaxAgeDays
  : 3;

function validateCreateActivity(body, now) {
  const requiredFields = [
    "storeId",
    "title",
    "startAt",
    "deadlineAt",
    "pickupStartAt"
  ];
  const missingField = requiredFields.find((field) => !body[field]);
  if (missingField) return `Missing required field: ${missingField}`;

  const startTime = Date.parse(body.startAt);
  const deadlineTime = Date.parse(body.deadlineAt);
  const pickupStartTime = Date.parse(body.pickupStartAt);
  if (Number.isNaN(startTime)) return "startAt must be a valid datetime";
  if (Number.isNaN(deadlineTime)) return "deadlineAt must be a valid datetime";
  if (Number.isNaN(pickupStartTime)) return "pickupStartAt must be a valid datetime";
  // 行動端建立活動畫面一律以目前時間當 startAt，沒有選未來時間的排程介面。此處主要防止有人直接呼叫 API 傳入任意過去時間。小幅容許區間涵蓋 App 取得「目前時間」到請求實際送達之間的正常延遲。
  const nowTime = Date.parse(now);
  if (!Number.isNaN(nowTime) && startTime < nowTime - ACTIVITY_START_AT_PAST_TOLERANCE_MS) {
    return "startAt must not be in the past";
  }
  if (deadlineTime <= startTime) return "deadlineAt must be after startAt";
  if (deadlineTime - startTime < MINIMUM_ACTIVITY_DURATION_MS) {
    return "deadlineAt must be at least 30 minutes after startAt";
  }
  if (deadlineTime - startTime > 24 * 60 * 60 * 1000) {
    return "deadlineAt must be within 24 hours of startAt";
  }
  if (pickupStartTime - deadlineTime < 30 * 60 * 1000) {
    return "pickupStartAt must be at least 30 minutes after deadlineAt";
  }

  if (body.tiers != null && !Array.isArray(body.tiers)) {
    return "tiers must be an array";
  }

  if (body.notifyRadiusKm != null && !NOTIFY_RADIUS_KM_OPTIONS.includes(body.notifyRadiusKm)) {
    return "notifyRadiusKm must be 1, 2, 3, or omitted";
  }

  return null;
}

// 商家不能自訂取餐結束時間，固定為開始取餐後 3 小時，與取餐憑證有效期間一致（backend/pickup/pickupWindow.js 的 calculatePickupExpirationAt）。
// TODO: schema 有門市營業時間後，也應以門市打烊時間為上限。見 docs/open-questions.md 的取餐憑證到期項目。這半條規則已決定，但從前沒有資料可用，因此尚未實際執行。
function computeActivityPickupEndAt(pickupStartAt) {
  return new Date(Date.parse(pickupStartAt) + 3 * 60 * 60 * 1000).toISOString();
}

// 和 credentialService 的 buildPickupReadyNotification 一樣，刻意使用無副作用的純函式，讓通知用詞能在不用模擬資料庫或 Expo 推播的情況下做單元測試。
function buildNearbyActivityNotification(activity, nearbyUserIds) {
  const firstTier = activity.tiers?.[0];
  const discountText = firstTier
    ? `滿 ${firstTier.targetCups} 杯享 ${firstTier.discountPercent}% off`
    : "快來揪團";
  return {
    userIds: nearbyUserIds,
    title: `${activity.store?.name ?? "附近店家"}開新團囉！`,
    body: `${activity.title}：${discountText}`,
    data: { type: "nearby_activity", activityId: activity.id }
  };
}

async function notifyNearbyCustomers(activity, notifyRadiusKm) {
  const storeLatitude = activity.store?.latitude;
  const storeLongitude = activity.store?.longitude;
  if (typeof storeLatitude !== "number" || typeof storeLongitude !== "number") return;

  const nearbyUserIds = await pushTokenRepository.findNearbyCustomerUserIds({
    latitude: storeLatitude,
    longitude: storeLongitude,
    radiusKm: notifyRadiusKm,
    maxAgeDays: NEARBY_PUSH_LOCATION_MAX_AGE_DAYS
  });
  if (nearbyUserIds.length === 0) return;

  await notifyUsers(buildNearbyActivityNotification(activity, nearbyUserIds), {
    pushTokenRepository
  });
}

function validateCreateOrder(body) {
  if (!body.activityId) return "Missing required field: activityId";
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return "items must be a non-empty array";
  }
  if (
    body.fallbackPurchasePreference != null
    && !["decline_original_price", "accept_original_price"].includes(body.fallbackPurchasePreference)
  ) {
    return "fallbackPurchasePreference is invalid";
  }
  return null;
}

function validateUpdateOrder(body) {
  if (!Array.isArray(body.items) || body.items.length === 0) {
    return "items must be a non-empty array";
  }
  if (
    body.fallbackPurchasePreference != null
    && !["decline_original_price", "accept_original_price"].includes(body.fallbackPurchasePreference)
  ) {
    return "fallbackPurchasePreference is invalid";
  }
  return null;
}

// 格式比照 database/migrations/006_store_pickup_closing_time_postgres.sql 的 CHECK 約束（00-23:00-59），
// 在這裡先擋掉，避免交易中途才被資料庫的 CHECK 約束拒絕。
function validateStoreSettingsInput(body) {
  if (body.pickupClosingTime === null) return null;
  if (typeof body.pickupClosingTime !== "string" || !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.pickupClosingTime)) {
    return "pickupClosingTime must be HH:MM (24-hour) or null";
  }
  return null;
}

function validateMenuItemInput(body) {
  if (!String(body.name || "").trim()) return "name is required";
  if (!String(body.category || "").trim()) return "category is required";
  if (!Number.isInteger(Number(body.basePrice)) || Number(body.basePrice) < 0) {
    return "basePrice must be a non-negative integer";
  }
  if (typeof body.isAvailable !== "boolean") return "isAvailable must be a boolean";
  if (!Array.isArray(body.customizationGroups)) return "customizationGroups must be an array";

  const allowedTypes = new Set(["sweetness", "ice", "topping", "size"]);
  const seenTypes = new Set();
  for (const group of body.customizationGroups) {
    if (!allowedTypes.has(group.optionType)) return "customization group optionType is invalid";
    if (seenTypes.has(group.optionType)) return "customization group optionType must be unique";
    seenTypes.add(group.optionType);
    const minSelections = Number(group.minSelections);
    const maxSelections = Number(group.maxSelections);
    if (!Number.isInteger(minSelections) || minSelections < 0) {
      return "customization group minSelections must be a non-negative integer";
    }

    if (!Number.isInteger(maxSelections) || maxSelections < minSelections) {
      return "customization group maxSelections must be an integer greater than or equal to minSelections";
    }
    if (!Array.isArray(group.options)) return "customization group options must be an array";
    if (maxSelections > group.options.filter((option) => option.isAvailable !== false).length) {
      return "customization group maxSelections cannot exceed available option count";
    }
    const labels = new Set();
    for (const option of group.options) {
      const label = String(option.label || "").trim();
      if (!label) return "customization option label is required";
      if (labels.has(label)) return "customization option labels must be unique within a group";
      labels.add(label);
      if (!Number.isInteger(Number(option.priceDelta)) || Number(option.priceDelta) < 0) {
        return "customization option priceDelta must be a non-negative integer";
      }
      if (typeof option.isAvailable !== "boolean") return "customization option isAvailable must be a boolean";
    }
  }
  return null;
}

function sendOrderItemValidationError(response, result) {
  if (result?.error === "order_items_invalid") {
    sendJson(response, 409, result);
    return true;
  }
  if (result?.error === "order_price_changed" || result?.error === "order_discount_conflict") {
    sendJson(response, 409, result);
    return true;
  }
  return false;
}

function readOrderListQuery(url) {
  const limit = Number(url.searchParams.get("limit") || 20);
  return {
    scope: url.searchParams.get("scope") === "history" ? "history" : "active",
    activityId: url.searchParams.get("activityId") || undefined,
    cursor: url.searchParams.get("cursor") || undefined,
    limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20
  };
}

// 行動 JSON API 的 Authorization 標頭工作階段（getAuthenticatedUser）和管理網頁主控台的 Cookie 工作階段（getAdminWebUser）共用此處。兩者取得權杖的來源不同，驗證權杖和對應使用者的方式相同。
async function getUserFromToken(token) {
  const payload = verifyAuthToken(token);
  if (!payload?.sub) return null;
  return authProfileReadRepository.getById(payload.sub);
}

async function getAuthenticatedUser(request) {
  return getUserFromToken(getBearerToken(request));
}

function canAccessOrder(user, order) {
  if (user.roles.includes("admin")) return true;
  return order.customerUserId === user.id;
}

function canManageStore(user, storeId) {
  if (!storeId) return false;
  return user.merchantStores.some((store) => store.id === storeId);
}


function isSqliteOrderDependentRoute(method, pathname) {
  if (method === "POST" && pathname === "/api/orders") return false;
  if (method === "PATCH" && /^\/api\/orders\/[^/]+$/.test(pathname)) return false;
  if (method === "GET" && pathname === "/api/customers/me/orders") return false;
  if (method === "GET" && /^\/api\/merchant\/stores\/[^/]+\/orders$/.test(pathname)) return false;
  if (method === "GET" && /^\/api\/orders\/[^/]+$/.test(pathname)) return false;
  if (method === "POST" && pathname === "/api/payments/line-pay/request") return false;
  if (method === "GET" && pathname === "/api/payments/line-pay/confirm") return false;
  if (method === "GET" && pathname === "/api/payments/line-pay/cancel") return false;
  if (method === "POST" && /^\/api\/orders\/[^/]+\/cancel$/.test(pathname)) return false;
  return pathname.startsWith("/api/orders/")
    || pathname.startsWith("/api/payments/")
    || pathname.startsWith("/api/pickup-credentials/")
    || pathname.startsWith("/api/merchant/pickup-credentials/")
    || /^\/api\/merchant\/group-buy-activities\/[^/]+(?:\/orders\/[^/]+)?\/ready-for-pickup$/.test(pathname)
    || /^\/api\/admin\/group-buy-activities\/[^/]+\/settle$/.test(pathname)
    || /^\/api\/merchant\/orders\/[^/]+\/refund-requests$/.test(pathname)
    || /^\/api\/merchant\/orders\/[^/]+\/refund-marks$/.test(pathname)
    || /^\/api\/merchant\/orders\/[^/]+\/refund-marks\/[^/]+\/revoke$/.test(pathname)
    || /^\/api\/merchant\/stores\/[^/]+\/refund-marks$/.test(pathname)
    || /^\/api\/merchant\/stores\/[^/]+\/refund-requests$/.test(pathname)
    || pathname === "/api/admin/refund-requests"
    || /^\/api\/admin\/refund-requests\/[^/]+\/(approve|reject)$/.test(pathname)
    || pathname === "/admin/refund-requests"
    || /^\/admin\/refund-requests\/[^/]+\/(approve|reject)$/.test(pathname);
}

// 注意，這個函式雖然名稱提到結算，也涵蓋所有受 postgres 限制的後續領域（結算、取餐、退款）。請求處理函式只需要一個布林值，且各分支都已標示自己排除的領域，因此保留在同一函式。
function isSettlementRouteReadyForPostgres(method, pathname) {
  if (
    method === "POST"
    && groupBuySettlementRepository.kind === "postgres"
    && /^\/api\/admin\/group-buy-activities\/[^/]+\/settle$/.test(pathname)
  ) {
    return true;
  }
  if (
    pickupCredentialRepository.kind === "postgres"
    && (
      pathname.startsWith("/api/pickup-credentials/")
      || pathname.startsWith("/api/merchant/pickup-credentials/")
      || (method === "GET" && /^\/api\/orders\/[^/]+\/pickup-credential$/.test(pathname))
      || (method === "POST" && /^\/api\/merchant\/group-buy-activities\/[^/]+(?:\/orders\/[^/]+)?\/ready-for-pickup$/.test(pathname))
    )
  ) {
    return true;
  }
  if (
    paymentRefundRepository.kind === "postgres"
    && (
      (method === "POST" && pathname === "/api/payments/line-pay/refund")
      || (method === "POST" && /^\/api\/merchant\/orders\/[^/]+\/refund-requests$/.test(pathname))
      || (method === "GET" && /^\/api\/merchant\/stores\/[^/]+\/refund-requests$/.test(pathname))
      || (method === "GET" && pathname === "/api/admin/refund-requests")
      || (method === "POST" && /^\/api\/admin\/refund-requests\/[^/]+\/(approve|reject)$/.test(pathname))
      // 底層動作和上方 JSON 路由相同，由伺服器渲染的 /admin 網頁主控台進入（見請求處理函式底部）。它們會讀取或呼叫相同的 repository 和 service，
      // 因此必須通過相同的 PostgreSQL 就緒檢查。
      || (method === "GET" && pathname === "/admin/refund-requests")
      || (method === "POST" && /^\/admin\/refund-requests\/[^/]+\/(approve|reject)$/.test(pathname))
    )
  ) {
    return true;
  }
  if (
    orderRevisionRepository.kind === "postgres"
    && method === "POST"
    && /^\/api\/orders\/[^/]+\/revisions$/.test(pathname)
  ) {
    return true;
  }
  if (
    method === "POST"
    && merchantRefundMarkRepository.kind === "postgres"
    && (
      /^\/api\/merchant\/orders\/[^/]+\/refund-marks$/.test(pathname)
      || /^\/api\/merchant\/orders\/[^/]+\/refund-marks\/[^/]+\/revoke$/.test(pathname)
    )
  ) {
    return true;
  }
  if (
    method === "GET"
    && merchantRefundMarkRepository.kind === "postgres"
    && /^\/api\/merchant\/stores\/[^/]+\/refund-marks$/.test(pathname)
  ) {
    return true;
  }
  if (
    method === "POST"
    && pathname === "/api/payments/line-pay/repay"
    && manualRepaymentRepository.kind === "postgres"
    && paymentCaptureRepository.kind === "postgres"
    && paymentAuthorizationCancelRepository.kind === "postgres"
    && paymentAuthorizationRequestRepository.kind === "postgres"
    && reliabilityJobRepository.kind === "postgres"
  ) {
    return true;
  }
  return false;
}

function readBooleanEnv(value, fallback = false) {
  if (value == null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}

function deriveDisplayNameFromFirebaseUser(firebaseUser) {
  const name = typeof firebaseUser.name === "string" ? firebaseUser.name.trim() : "";
  if (name) return name;

  const email = typeof firebaseUser.email === "string" ? firebaseUser.email : "";
  const localPart = email.split("@")[0]?.trim();
  return localPart || "Google 使用者";
}

function toPublicUserResponse(user) {
  return {
    id: user.id,
    loginName: user.loginName,
    phoneNumber: user.phoneNumber,
    email: user.email,
    displayName: user.displayName,
    surname: user.surname,
    roles: user.roles,
    merchantStores: user.merchantStores
  };
}

function buildLinePayResultPage({ title, message, detail, rawCode, providerCodeLabel = "LINE Pay returnCode", appReturnUrl }) {
  const autoReturnScript = appReturnUrl
    ? `<script>
  window.setTimeout(function () {
    window.location.href = ${toSafeScriptString(appReturnUrl)};
  }, 900);
</script>`
    : "";

  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #f1f5f9;
      color: #0f172a;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    main {
      width: min(420px, calc(100vw - 32px));
      border-radius: 24px;
      background: white;
      box-shadow: 0 24px 80px rgba(15, 23, 42, 0.16);
      padding: 28px;
    }
    h1 { margin: 0 0 12px; font-size: 24px; }
    p { margin: 8px 0; line-height: 1.6; color: #334155; }
    .code { color: #2563eb; font-weight: 800; }
    .button {
      display: block;
      margin-top: 18px;
      border-radius: 14px;
      background: #2563eb;
      color: white;
      font-weight: 900;
      padding: 14px 16px;
      text-align: center;
      text-decoration: none;
    }
    .hint { font-size: 13px; color: #64748b; }
  </style>
</head>
<body>
  <main>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    ${detail ? `<p class="code">${escapeHtml(detail)}</p>` : ""}
    ${rawCode ? `<p>${escapeHtml(providerCodeLabel)}: ${escapeHtml(rawCode)}</p>` : ""}
    ${appReturnUrl ? `<a class="button" href="${escapeHtml(appReturnUrl)}">返回 App 查看訂單</a>` : ""}
    ${appReturnUrl ? '<p class="hint">若沒有自動返回 App，請點選上方按鈕。</p>' : ""}
  </main>
  ${autoReturnScript}
</body>
</html>`;
}

function buildLinePayAppReturnUrl({ orderId, transactionId, status, paymentFlow, error, source = "line_pay" }) {
  const baseUrl = process.env.LINE_PAY_APP_RETURN_URL || "drinkgroupbuy://payment/result";
  try {
    const appUrl = new URL(baseUrl);
    appUrl.searchParams.set("source", source);
    if (orderId) appUrl.searchParams.set("orderId", orderId);
    if (transactionId) appUrl.searchParams.set("transactionId", transactionId);
    if (status) appUrl.searchParams.set("status", status);
    if (paymentFlow) appUrl.searchParams.set("paymentFlow", paymentFlow);
    if (error) appUrl.searchParams.set("error", error);
    return appUrl.toString();
  } catch {
    return null;
  }
}

function toSafeScriptString(value) {
  return JSON.stringify(String(value)).replaceAll("<", "\\u003c");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
