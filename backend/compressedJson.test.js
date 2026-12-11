"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { sendCompressedJson } = require("./compressedJson");

async function send(acceptEncoding) {
  const result = {};
  await sendCompressedJson(
    { headers: acceptEncoding ? { "accept-encoding": acceptEncoding } : {} },
    {
      writeHead(status, headers) { Object.assign(result, { status, headers }); },
      end(body) { result.body = body; }
    },
    200,
    { activities: [{ title: "下午茶揪團" }] }
  );
  return result;
}

test("client 支援 gzip 時回壓縮內容", async () => {
  const result = await send("gzip, deflate, br");
  assert.equal(result.headers["Content-Encoding"], "gzip");
  assert.equal(JSON.parse(zlib.gunzipSync(result.body)).activities[0].title, "下午茶揪團");
});

test("client 沒宣告 gzip 時回原始 JSON", async () => {
  const result = await send();
  assert.equal(result.headers["Content-Encoding"], undefined);
  assert.equal(JSON.parse(result.body).activities[0].title, "下午茶揪團");
});
