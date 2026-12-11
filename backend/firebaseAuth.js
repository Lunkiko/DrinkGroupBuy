// 依需要初始化 Firebase Admin，並驗證從用戶端收到的 ID 權杖。

const { applicationDefault, cert, getApps, initializeApp } = require("firebase-admin");
const { getAuth } = require("firebase-admin/auth");

function verifyFirebaseIdToken(idToken) {
  if (!idToken || typeof idToken !== "string") {
    throw new Error("Firebase ID token is required");
  }

  // checkRevoked=true 多一次向 Firebase 查詢，換到兩個本來不會擋的情況：
  // 帳號被 admin 停用後，使用者手機上已登入的舊 token 立刻失效，不用等它自然過期；
  // 使用者自己登出或換裝置登入時舊 token 也會一併失效。
  return getFirebaseAuth().verifyIdToken(idToken, true);
}

function getFirebaseAuth() {
  if (getApps().length === 0) {
    initializeApp(getFirebaseAdminOptions());
  }

  return getAuth();
}

function getFirebaseAdminOptions() {
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const projectId = process.env.FIREBASE_PROJECT_ID;

  if (serviceAccountJson) {
    return {
      credential: cert(JSON.parse(serviceAccountJson)),
      projectId
    };
  }

  return {
    credential: applicationDefault(),
    projectId
  };
}

module.exports = {
  verifyFirebaseIdToken,
  getFirebaseAuth
};
