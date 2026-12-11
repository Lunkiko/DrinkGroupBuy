"use strict";

// 判斷 DATABASE_URL 是否指向本機。所有會寫入資料庫的指令碼（seed-demo-data、import-demo-menus、localize-menu-categories、
// with-temp-schema）共用這項檢查。集中防止誤寫其他資料庫，修正時也會一次套用到所有指令碼。

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function describeTarget(databaseUrl) {
  const url = new URL(databaseUrl);
  // pg 允許用 ?host= 或 ?hostaddr= 查詢參數覆寫網址中的主機。因此即使網址寫的是「localhost」，仍可能連到別處。只要有這類覆寫，一律視為遠端連線。
  const hostOverridden = url.searchParams.has("host") || url.searchParams.has("hostaddr");
  return {
    host: hostOverridden ? `${url.hostname}（連線參數改指定了其他主機）` : url.hostname,
    database: url.pathname.replace(/^\//, ""),
    isLocal: LOCAL_HOSTS.has(url.hostname) && !hostOverridden,
  };
}

module.exports = { LOCAL_HOSTS, describeTarget };
