import { DurableObject } from "cloudflare:workers";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DEVICES = 10;
const CHUNK = 1024 * 1024; // Durable Object values are capped at 2 MB
const TTL_MS = 10 * 60 * 1000;
const HEADERS = { "Cache-Control": "no-store, no-transform", "Content-Type": "application/octet-stream" };

const fail = (status, text) => new Response(text, { status });

export default {
  async fetch(req, env) {
    if (new URL(req.url).pathname !== "/api/clip") return fail(404, "Not found");

    const ip = req.headers.get("CF-Connecting-IP") ?? "unknown";
    if (!(await env.REQUESTS.limit({ key: ip })).success) return fail(429, "Too many requests");
    if (req.method === "PUT" && !(await env.WRITES.limit({ key: ip })).success) return fail(429, "Too many requests");

    // Browsers can't set headers on a WebSocket, so there the token travels as a subprotocol, never in the URL.
    const token =
      req.headers.get("Authorization")?.replace(/^Bearer /, "") ??
      req.headers.get("Sec-WebSocket-Protocol")?.split(/,\s*/)[1] ??
      "";
    if (!/^[0-9a-f]{64}$/.test(token)) return fail(401, "Unauthorized");

    // The token is 256 bits derived from a random key, so knowing it is the permission: each opens only its own clipboard.
    return env.CLIP.getByName(token).fetch(req);
  },
};

export class Clip extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Answered without waking the object, so idle tabs cost almost nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req) {
    const { storage } = this.ctx;

    if (req.headers.get("Upgrade") === "websocket") {
      if (this.ctx.getWebSockets().length >= MAX_DEVICES) return fail(429, "Too many devices");
      this.announce("joined"); // before accepting, so the newcomer isn't told about itself
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "clip" } });
    }

    if (req.method === "GET") {
      const meta = await storage.get("meta");
      if (!meta || meta.expires <= Date.now()) return new Response(null, { status: 204, headers: HEADERS });
      const headers = { ...HEADERS, ETag: meta.etag };
      if (req.headers.get("If-None-Match") === meta.etag) return new Response(null, { status: 304, headers });
      const parts = await storage.get(meta.keys);
      return new Response(new Blob(meta.keys.map((k) => parts.get(k))), { headers });
    }

    if (req.method === "PUT") {
      // Count while reading: Content-Length can be missing, and buffering first would let a huge upload fill the memory.
      const parts = [];
      let size = 0;
      for await (const part of req.body ?? []) {
        size += part.length;
        if (size > MAX_BYTES) return fail(413, "Too large");
        parts.push(part);
      }
      if (!size) return fail(400, "Empty");
      const body = new Uint8Array(await new Blob(parts).arrayBuffer());
      const chunks = {};
      for (let i = 0; i < body.length; i += CHUNK) chunks["c" + i] = body.slice(i, i + CHUNK);
      const etag = `"${crypto.randomUUID()}"`;
      const expires = Date.now() + (this.env.TTL_MS ?? TTL_MS);
      const old = await storage.get("meta");
      if (old) storage.delete(old.keys); // not awaited, so it lands together with the put
      await storage.put({ ...chunks, meta: { etag, expires, keys: Object.keys(chunks) } });
      await storage.setAlarm(expires);
      this.announce("changed");
      return new Response(null, { status: 204, headers: { ...HEADERS, ETag: etag } });
    }

    if (req.method === "DELETE") {
      await this.alarm();
      return new Response(null, { status: 204, headers: HEADERS });
    }

    return fail(405, "Method not allowed");
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
    this.announce("changed");
  }

  announce(what) {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(what);
      } catch {} // this one is closing; the others still need to hear it
    }
  }
}
