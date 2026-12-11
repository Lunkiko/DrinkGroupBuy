"use strict";

const { promisify } = require("node:util");
const gzip = promisify(require("node:zlib").gzip);

// 大型公開清單用的 gzip 回應（Azure F1 每天對外流量有限）。只用在不含任何機密的公開資料上。
async function sendCompressedJson(request, response, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const acceptsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] || ""));
  const headers = {
    "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Content-Type": "application/json; charset=utf-8",
    Vary: "Accept-Encoding"
  };
  if (!acceptsGzip) {
    response.writeHead(statusCode, headers);
    response.end(body);
    return;
  }
  const compressed = await gzip(body);
  response.writeHead(statusCode, { ...headers, "Content-Encoding": "gzip" });
  response.end(compressed);
}

module.exports = { sendCompressedJson };
