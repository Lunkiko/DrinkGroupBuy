"use strict";

// 讀取 HTTP 請求內容並限制大小。沒有上限時，任何人（包含未登入的請求）都能送超大內容吃光記憶體。

// 超過上限後不再累積內容，但仍讓串流讀完，伺服器才能正常回應錯誤給用戶端。
function readTextBody(request, { maxBytes, createTooLargeError }) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let receivedBytes = 0;
    let tooLarge = false;
    request.on("data", (chunk) => {
      if (tooLarge) return;
      const buffer = Buffer.from(chunk);
      receivedBytes += buffer.length;
      if (receivedBytes > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        reject(createTooLargeError());
        return;
      }
      chunks.push(buffer);
    });
    // 整段一次解碼，避免多位元組的中文字剛好被分在兩個區塊時變成亂碼。
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

module.exports = { readTextBody };
