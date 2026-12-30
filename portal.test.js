import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createTestHarness } from "wrangler";
import { decrypt, derive, encrypt, isKey, newKey, tidy } from "./public/crypto.js";
import { qr } from "./public/qr.js";

const me = await derive(newKey());
const other = await derive(newKey());
const server = createTestHarness({
  workers: [{ configPath: "wrangler.jsonc", vars: { TTL_MS: 3000 } }],
});
const { url } = await server.listen();
after(() => server.close());

const call = (method, { body, token = me.token, headers } = {}) =>
  server.fetch("/api/clip", { method, body, headers: { Authorization: `Bearer ${token}`, ...headers } });
const put = async (blob) => call("PUT", { body: await (await encrypt(me.key, blob)).arrayBuffer() });

test("keys: random ones pass; typos, swaps and made-up ones fail", () => {
  for (let i = 0; i < 200; i++) {
    const key = newKey();
    assert.match(key, /^(\w{4}-){3}\w{4}$/);
    assert.ok(isKey(key));
    assert.ok(isKey(key.toUpperCase().replaceAll("-", " ")));
    assert.equal(tidy(key.toUpperCase().replaceAll("-", " ")), key);
    assert.ok(!isKey((key[0] === "a" ? "b" : "a") + key.slice(1)));
    if (key[0] !== key[1]) assert.ok(!isKey(key[1] + key[0] + key.slice(2)));
  }
  for (const bad of ["", "password", "abcd-abcd-abcd-abcd", "aaaa-aaaa-aaaa-aaaa"]) assert.ok(!isKey(bad));
});

// This code was matched square for square against the npm "qrcode" library and read back by jsQR.
test("the QR code hasn't changed since it was checked with real decoders", () => {
  const squares = JSON.stringify(qr("https://twopaste.pages.dev/#kzfx-84yv-6n3q-28py"));
  assert.equal(createHash("sha256").update(squares).digest("hex"), "482ef488267a5b35a8e09a1813d8080ba5147245105f7d438327a0c9ac867ddc");
  assert.throws(() => qr("x".repeat(79)), /too long/);
});

test("serves the page with its security headers", async () => {
  const res = await server.fetch("/");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Security-Policy"), /default-src 'none'.*frame-ancestors 'none'/);
});

test("rejects missing or malformed tokens", async () => {
  for (const token of ["", "abc", "g".repeat(64)]) assert.equal((await call("GET", { token })).status, 401);
});

test("round-trips text as ciphertext, private to its key, then clears", async () => {
  const { status, headers } = await put(new Blob(["héllo\nworld"], { type: "text/plain" }));
  assert.equal(status, 204);
  const buffer = await (await call("GET")).arrayBuffer();
  assert.ok(!Buffer.from(buffer).includes("world"));
  const out = await decrypt(me.key, buffer);
  assert.equal(out.type, "text/plain");
  assert.equal(await out.text(), "héllo\nworld");
  assert.equal((await call("GET", { headers: { "If-None-Match": headers.get("ETag") } })).status, 304);

  assert.equal((await call("GET", { token: other.token })).status, 204);
  await call("DELETE", { token: other.token });
  assert.equal((await call("GET")).status, 200);
  await assert.rejects(decrypt(other.key, buffer));

  await call("DELETE");
  assert.equal((await call("GET")).status, 204);
});

test("tells only the same key's devices about newcomers and changes, and expires a multi-chunk image", async () => {
  const listen = async (token) => {
    const socket = new WebSocket(new URL("/api/clip", url), ["clip", token]);
    const seen = [];
    socket.onmessage = (e) => seen.push(e.data);
    await new Promise((done, fail) => ((socket.onopen = done), (socket.onerror = fail)));
    socket.send("ping");
    return seen;
  };
  const mine = await listen(me.token);
  const theirs = await listen(other.token);
  const second = await listen(me.token);

  const image = Buffer.alloc(9 * 1024 * 1024, "0123456789\n");
  assert.equal((await put(new Blob([image], { type: "image/png" }))).status, 204);
  const out = await decrypt(me.key, await (await call("GET")).arrayBuffer());
  assert.equal(out.type, "image/png");
  assert.ok(image.equals(Buffer.from(await out.arrayBuffer())));

  await sleep(4000);
  assert.equal((await call("GET")).status, 204);
  assert.deepEqual(mine, ["pong", "joined", "changed", "changed"]); // second device, sent, then expired
  assert.deepEqual(second, ["pong", "changed", "changed"]);
  assert.deepEqual(theirs, ["pong"]);
});

test("rejects empty and oversized items, and limits writes", async () => {
  assert.equal((await call("PUT", { body: "" })).status, 400);
  assert.equal((await call("PUT", { body: Buffer.alloc(10 * 1024 * 1024 + 1) })).status, 413);
  const statuses = [];
  for (let i = 0; i < 31; i++) statuses.push((await call("PUT", { body: "x" })).status);
  assert.ok(statuses.includes(429));
});
