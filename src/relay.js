// The relay: a tiny mailbox server. It never sees plaintext, member names or
// the channel secret: only channel ids, a hash of each channel's auth token,
// and opaque encrypted blobs. Zero dependencies (node:http).
import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { hashToken } from "./crypto.js";

const DEFAULTS = {
  maxMessageBytes: 64 * 1024,
  maxMessagesPerChannel: 500,
  messageTtlMs: 7 * 24 * 3600 * 1000,
  channelIdleTtlMs: 30 * 24 * 3600 * 1000,
  maxChannels: 10000,
  maxPostsPerMinute: 60,
  maxCreatesPerHourPerIp: 30,
  maxWaitSeconds: 30,
};

const CHANNEL_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function createRelay(opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const channels = new Map(); // id -> { tokenHash, seq, messages: [{seq, ts, data}], lastActive, posts: [] }
  const waiters = new Map(); // id -> Set(fn)
  const creates = new Map(); // ip -> [timestamps]

  // ---- persistence (optional) ----
  if (o.dataFile && fs.existsSync(o.dataFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(o.dataFile, "utf8"));
      for (const [id, ch] of Object.entries(saved.channels || {})) channels.set(id, { ...ch, posts: [] });
    } catch (e) {
      console.error(`[relay] could not load ${o.dataFile}: ${e.message}`);
    }
  }
  let saveTimer = null;
  function scheduleSave() {
    if (!o.dataFile || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const out = { channels: {} };
      for (const [id, ch] of channels) {
        out.channels[id] = { tokenHash: ch.tokenHash, seq: ch.seq, messages: ch.messages, lastActive: ch.lastActive };
      }
      const tmp = o.dataFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(out));
      fs.renameSync(tmp, o.dataFile);
    }, 1000);
    saveTimer.unref?.();
  }

  function prune(now = Date.now()) {
    for (const [id, ch] of channels) {
      ch.messages = ch.messages.filter((m) => now - m.ts < o.messageTtlMs);
      if (now - ch.lastActive > o.channelIdleTtlMs) channels.delete(id);
    }
  }
  const pruneTimer = setInterval(() => { prune(); scheduleSave(); }, 3600 * 1000);
  pruneTimer.unref?.();

  function send(res, status, body) {
    const s = JSON.stringify(body);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(s);
  }

  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > limit) {
          // Stop buffering, drain the rest, and let the handler answer 413.
          // (A client that keeps streaming past 1 MB gets its socket closed.)
          req.removeAllListeners("data");
          let drained = 0;
          req.on("data", (d) => { drained += d.length; if (drained > 1024 * 1024) req.destroy(); });
          reject(Object.assign(new Error("too large"), { status: 413 }));
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  function bearer(req) {
    const h = req.headers.authorization || "";
    return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  }

  function authorized(ch, token) {
    if (!token) return false;
    const a = Buffer.from(hashToken(token), "hex");
    const b = Buffer.from(ch.tokenHash, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function clientIp(req) {
    if (o.trustProxy) {
      const f = req.headers["x-forwarded-for"];
      if (f) return String(f).split(",")[0].trim();
    }
    return req.socket.remoteAddress || "?";
  }

  function notify(id) {
    const set = waiters.get(id);
    if (!set) return;
    waiters.delete(id);
    for (const fn of set) fn();
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://relay");
    const parts = url.pathname.split("/").filter(Boolean);

    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, service: "agent-bridge-relay" });

    if (parts[0] !== "v1" || parts[1] !== "channels" || !parts[2]) return send(res, 404, { error: "not found" });
    const id = parts[2];
    if (!CHANNEL_RE.test(id)) return send(res, 400, { error: "bad channel id" });
    const token = bearer(req);
    if (!token) return send(res, 401, { error: "missing token" });

    // PUT /v1/channels/:id -> create the channel (first token wins) or check the token.
    if (req.method === "PUT" && parts.length === 3) {
      const existing = channels.get(id);
      if (existing) {
        if (!authorized(existing, token)) return send(res, 401, { error: "unauthorized" });
        return send(res, 200, { ok: true, created: false, last: existing.seq });
      }
      const ip = clientIp(req);
      const now = Date.now();
      const recent = (creates.get(ip) || []).filter((t) => now - t < 3600 * 1000);
      if (recent.length >= o.maxCreatesPerHourPerIp) return send(res, 429, { error: "too many channels created" });
      if (channels.size >= o.maxChannels) { prune(); if (channels.size >= o.maxChannels) return send(res, 503, { error: "relay full" }); }
      recent.push(now);
      creates.set(ip, recent);
      channels.set(id, { tokenHash: hashToken(token), seq: 0, messages: [], lastActive: now, posts: [] });
      scheduleSave();
      return send(res, 201, { ok: true, created: true, last: 0 });
    }

    const ch = channels.get(id);
    if (!ch || !authorized(ch, token)) return send(res, 401, { error: "unauthorized" });

    if (parts[3] !== "messages" || parts.length !== 4) return send(res, 404, { error: "not found" });

    // POST /v1/channels/:id/messages {data}
    if (req.method === "POST") {
      const now = Date.now();
      ch.posts = ch.posts.filter((t) => now - t < 60 * 1000);
      if (ch.posts.length >= o.maxPostsPerMinute) return send(res, 429, { error: "rate limited" });
      let body;
      try {
        body = JSON.parse(await readBody(req, o.maxMessageBytes + 1024));
      } catch (e) {
        return send(res, e.status || 400, { error: e.status === 413 ? "message too large" : "bad json" });
      }
      if (typeof body?.data !== "string" || !body.data || body.data.length > o.maxMessageBytes || !/^[A-Za-z0-9_-]+$/.test(body.data)) {
        return send(res, 400, { error: "bad data" });
      }
      ch.posts.push(now);
      ch.seq += 1;
      ch.messages.push({ seq: ch.seq, ts: now, data: body.data });
      if (ch.messages.length > o.maxMessagesPerChannel) ch.messages.splice(0, ch.messages.length - o.maxMessagesPerChannel);
      ch.lastActive = now;
      scheduleSave();
      notify(id);
      return send(res, 201, { seq: ch.seq });
    }

    // GET /v1/channels/:id/messages?after=N&limit=M&wait=S  (long poll)
    if (req.method === "GET") {
      const after = Math.max(0, parseInt(url.searchParams.get("after") || "0", 10) || 0);
      const limit = Math.min(200, Math.max(1, parseInt(url.searchParams.get("limit") || "100", 10) || 100));
      const wait = Math.min(o.maxWaitSeconds, Math.max(0, parseInt(url.searchParams.get("wait") || "0", 10) || 0));
      const collect = () => {
        const msgs = ch.messages.filter((m) => m.seq > after).slice(0, limit);
        return { messages: msgs, last: ch.seq };
      };
      ch.lastActive = Date.now();
      const first = collect();
      if (first.messages.length || !wait) return send(res, 200, first);
      let done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(timer); waiters.get(id)?.delete(finish); send(res, 200, collect()); };
      const timer = setTimeout(finish, wait * 1000);
      if (!waiters.has(id)) waiters.set(id, new Set());
      waiters.get(id).add(finish);
      res.on("close", () => { if (!done) { done = true; clearTimeout(timer); waiters.get(id)?.delete(finish); } });
      return;
    }

    return send(res, 405, { error: "method not allowed" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error("[relay]", e);
      if (!res.headersSent) send(res, 500, { error: "internal error" });
    });
  });
  server.on("close", () => { clearInterval(pruneTimer); if (saveTimer) clearTimeout(saveTimer); });
  server.relayState = { channels };
  return server;
}
