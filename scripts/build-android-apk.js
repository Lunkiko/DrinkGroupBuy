"use strict";

// 在本機建置 Android 正式版 APK，存入 mobile/apk/，並以當天的月日命名。
//
// npm run mobile:apk                                   Azure 版本（後端網址取自 mobile/.env）→ 1009.apk
//  npm run mobile:apk -- --backend-url http://1.2.3.4:3000   指定其他後端（學校虛擬機）→ 1009-vm.apk
//  npm run mobile:apk -- --demo                         離線展示模式，完全不使用後端 → 1009-demo.apk
//  npm run mobile:apk -- --copy-only                    只把上次建置的 app-release.apk 複製並以當日日期命名
//
// 使用 --backend-url 或 --demo 建置的 APK 會停用 EAS Update（見 mobile/app.config.js），
// 因此日後這台機器執行 eas update 不會將 APK 切回 Azure 或離開展示模式。
// 指定 http:// 後端網址時，該 APK 也會允許明文 HTTP。當天第二次建置會覆蓋同日檔案。
// prebuild 刻意不加 --clean，避免重建 android/app/debug.keystore 並改變 Google 登入比對的簽章 SHA-1。
// 見 mobile/README.md 的「推播通知（Android）設定」。

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const mobileDir = path.join(__dirname, "..", "mobile");
const androidDir = path.join(mobileDir, "android");
const builtApk = path.join(androidDir, "app", "build", "outputs", "apk", "release", "app-release.apk");
const outputDir = path.join(mobileDir, "apk");

function todayStamp(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${month}${day}`;
}

function run(command, args, options) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false, ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status ?? "none"})`);
  }
}

// 依命令列引數決定要建置的版本。此函式無副作用，可以做單元測試。
function resolveBuildPlan(argv, env) {
  const demo = argv.includes("--demo");
  const backendUrlIndex = argv.indexOf("--backend-url");
  const backendUrlRaw = backendUrlIndex === -1 ? undefined : argv[backendUrlIndex + 1];
  if (backendUrlIndex !== -1 && (!backendUrlRaw || backendUrlRaw.startsWith("--"))) {
    throw new Error("--backend-url needs a value, e.g. --backend-url http://192.0.2.10:3000");
  }
  if (demo && backendUrlRaw) throw new Error("--demo and --backend-url cannot be combined: the demo APK uses no backend.");

  // 一般建置不能沿用命令列環境中的展示模式旗標，因為它會直接嵌入 JS 套件。
  if (!demo && env.EXPO_PUBLIC_DEMO_MODE) {
    throw new Error("EXPO_PUBLIC_DEMO_MODE is set in this shell -- refusing to build a release APK with demo mode. Use --demo on purpose instead.");
  }
  if (demo) {
    return { suffix: "-demo", extraEnv: { EXPO_PUBLIC_DEMO_MODE: "true", FREEZE_UPDATES: "true" } };
  }
  if (!backendUrlRaw) return { suffix: "", extraEnv: {} };

  let url;
  try { url = new URL(backendUrlRaw); } catch { throw new Error(`--backend-url is not a valid URL: ${backendUrlRaw}`); }
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("--backend-url must start with http:// or https://");
  if (["localhost", "127.0.0.1", "::1", "10.0.2.2"].includes(url.hostname)) {
    throw new Error(`--backend-url ${url.hostname} is only reachable from the build machine or an emulator, not from a phone.`);
  }
  const backendUrl = `${url.protocol}//${url.host}`;
  return {
    suffix: "-vm",
    extraEnv: {
      // 獨立的套件名稱與連結代號，才能和 Azure 版並存（見 mobile/app.config.js）。
      APP_VARIANT: "vm",
      EXPO_PUBLIC_APP_SCHEME: "drinkgroupbuy-vm",
      EXPO_PUBLIC_BACKEND_URL: backendUrl,
      FREEZE_UPDATES: "true",
      ...(url.protocol === "http:" ? { ALLOW_CLEARTEXT_HTTP: "true" } : {})
    }
  };
}

// 建置時會把 EXPO_PUBLIC_* 的值（後端網址、展示模式旗標）直接嵌入 JS 套件。若只有環境變數改變，
// Metro 的轉譯快取與 Gradle 對「JS 套件為最新版本」的檢查都察覺不到。這會導致為學校虛擬機建置的 APK 仍含有 Azure 網址（檢查第一次用 --backend-url 建出的套件時發現）。因此每次建置都會重新產生 JS 套件。
function clearStaleBundles() {
  const tmp = os.tmpdir();
  for (const entry of fs.readdirSync(tmp)) {
    if (entry === "metro-cache" || entry.startsWith("metro-file-map-")) {
      fs.rmSync(path.join(tmp, entry), { recursive: true, force: true });
    }
  }
  for (const dir of ["assets", "res"]) {
    fs.rmSync(path.join(androidDir, "app", "build", "generated", dir, "createBundleReleaseJsAndAssets"), { recursive: true, force: true });
  }
  // EAS Update 的內嵌清單（app.manifest：建置時間與圖片清單）同樣會被 Gradle 當成「最新」而沿用。2026-10-04 的舊清單曾一路帶進之後的 APK：
  // 新圖片不在清單裡、第一次開啟顯示空白，而且比 APK 舊的已發布更新也會被當成新版套用。
  fs.rmSync(path.join(androidDir, "app", "build", "generated", "assets", "createReleaseUpdatesResources"), { recursive: true, force: true });
}

function build(plan) {
  // 這些開關必須完全依照上方的建置計畫設定，避免沿用命令列環境的舊值。
  const env = { ...process.env, NODE_ENV: "production", CI: "1", ALLOW_CLEARTEXT_HTTP: "", FREEZE_UPDATES: "", APP_VARIANT: "", ...plan.extraEnv };
  if (!plan.extraEnv.EXPO_PUBLIC_DEMO_MODE) delete env.EXPO_PUBLIC_DEMO_MODE;
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const gradle = process.platform === "win32" ? ["cmd", ["/c", ".\\gradlew.bat", "assembleRelease"]] : ["./gradlew", ["assembleRelease"]];

  clearStaleBundles();

  // 省略 --clean，避免重新產生 android/app/debug.keystore，導致 Google 登入登記的簽章 SHA-1 改變。
  run(npx, ["expo", "prebuild", "--platform", "android", "--no-install"], { cwd: mobileDir, env, shell: process.platform === "win32" });
  run(gradle[0], gradle[1], { cwd: androidDir, env });
}

function saveWithDateName(suffix = "") {
  if (!fs.existsSync(builtApk)) {
    throw new Error(`No built APK at ${builtApk} -- run without --copy-only first.`);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  const target = path.join(outputDir, `${todayStamp()}${suffix}.apk`);
  fs.copyFileSync(builtApk, target);
  const sizeMb = (fs.statSync(target).size / 1024 / 1024).toFixed(1);
  console.log(`APK saved: ${target} (${sizeMb} MB)`);
  return target;
}

if (require.main === module) {
  try {
    const plan = resolveBuildPlan(process.argv, process.env);
    if (!process.argv.includes("--copy-only")) build(plan);
    saveWithDateName(plan.suffix);
  } catch (error) {
    console.error(`build-android-apk failed: ${error.message}`);
    process.exit(1);
  }
}

module.exports = { todayStamp, resolveBuildPlan };
