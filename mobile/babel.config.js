// 使用 Expo 的 Babel 預設設定轉譯行動 App。

module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"]
  };
};
