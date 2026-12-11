"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { readTextBody } = require("./requestBody");

const createTooLargeError = () => new Error("too_large");

test("reads a body up to the limit", async () => {
  const body = await readTextBody(Readable.from([Buffer.from("12345")]), { maxBytes: 5, createTooLargeError });
  assert.equal(body, "12345");
});

test("rejects a body that exceeds the limit across chunks", async () => {
  const request = Readable.from([Buffer.from("123"), Buffer.from("456")]);
  await assert.rejects(readTextBody(request, { maxBytes: 5, createTooLargeError }), /too_large/);
});

test("counts bytes, not characters", async () => {
  const request = Readable.from([Buffer.from("茶茶")]);
  await assert.rejects(readTextBody(request, { maxBytes: 5, createTooLargeError }), /too_large/);
});

test("keeps a multi-byte character split between chunks", async () => {
  const bytes = Buffer.from("紅茶");
  const request = Readable.from([bytes.subarray(0, 2), bytes.subarray(2)]);
  assert.equal(await readTextBody(request, { maxBytes: 100, createTooLargeError }), "紅茶");
});
