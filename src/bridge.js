// Client side: local config, talking to the relay, encrypting, signing and
// verifying. Used by the CLI, the MCP server and the Claude Code hook.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deriveKeys, encrypt, decrypt, makeInvite, parseInvite, randomId, newIdentity,
  signMessage, verifyMessage, fingerprint, b64u,
} from "./crypto.js";
import crypto from "node:crypto";
import { findSecrets } from "./safety.js";

export const MAX_TEXT = 32 * 1024;

export function homeDir() {
  return process.env.AGENT_BRIDGE_HOME || path.join(os.homedir(), ".agent-bridge");
}
const configPath = () => path.join(homeDir(), "config.json");

export function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw new Error(`Cannot read ${configPath()}: ${e.message}`);
  }
}

function writeConfig(cfg) {
  fs.mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  const tmp = configPath() + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, configPath());
}

// Re-read just before writing so the hook and the MCP server (separate
// processes) do not overwrite each other's changes.
export function updateConfig(fn) {
  const cfg = loadConfig();
  if (!cfg) throw new Error("Not initialised. Run: agent-bridge init --name <your name>");
  const out = fn(cfg) || cfg;
  writeConfig(out);
  return out;
}

export function requireConfig() {
  const cfg = loadConfig();
  if (!cfg) throw new Error("Not initialised. Run: agent-bridge init --name <your name>");
  return cfg;
}

export function init(name) {
  const n = String(name || "").trim();
  if (!/^[\p{L}\p{N} ._-]{1,40}$/u.test(n)) throw new Error("Name: 1 to 40 letters, digits, spaces, dots, dashes or underscores.");
  const existing = loadConfig();
  if (existing) {
    existing.name = n;
    writeConfig(existing);
    return existing;
  }
  const cfg = { version: 1, name: n, identity: newIdentity(), channels: {}, default: null };
  writeConfig(cfg);
  return cfg;
}

// Channel choice: explicit > AGENT_BRIDGE_CHANNEL > ".agent-bridge" file in the
// project (cwd or a parent) > default.
export function resolveChannel(cfg, label, cwd = process.cwd()) {
  let l = label || process.env.AGENT_BRIDGE_CHANNEL;
  if (!l) {
    let dir = path.resolve(cwd);
    for (;;) {
      const f = path.join(dir, ".agent-bridge");
      try {
        if (fs.statSync(f).isFile()) { l = fs.readFileSync(f, "utf8").trim().split(/\r?\n/)[0].trim(); break; }
      } catch {}
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  l = l || cfg.default;
  if (!l) throw new Error("No channel yet. Create one (agent-bridge create <name> --relay <url>) or join one (agent-bridge join <invite>).");
  const ch = cfg.channels[l];
  if (!ch) throw new Error(`Unknown channel "${l}". Known: ${Object.keys(cfg.channels).join(", ") || "none"}.`);
  return { label: l, ...ch, ...parseInvite(ch.invite) };
}

async function api(relay, p, { method = "GET", token, body, timeoutMs = 15000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(relay + p, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { error: text.slice(0, 200) }; }
    if (!res.ok) throw new Error(`Relay ${res.status}: ${json.error || "error"}`);
    return json;
  } catch (e) {
    if (e.name === "AbortError") throw new Error(`Relay timeout (${relay})`);
    if (e.message?.startsWith("Relay ")) throw e;
    throw new Error(`Cannot reach relay ${relay}: ${e.cause?.code || e.message}`);
  } finally {
    clearTimeout(t);
  }
}

function addChannel(label, invite, cursor) {
  return updateConfig((cfg) => {
    cfg.channels[label] = { invite, cursor, pins: cfg.channels[label]?.pins || {} };
    if (!cfg.default) cfg.default = label;
  });
}

const LABEL_RE = /^[A-Za-z0-9._-]{1,40}$/;

export async function createChannel(label, relay) {
  requireConfig();
  if (!LABEL_RE.test(label || "")) throw new Error("Channel name: 1 to 40 letters, digits, dots, dashes or underscores.");
  const r = String(relay || "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(r)) throw new Error("Relay URL must start with https:// (or http:// for local tests).");
  const channel = randomId(18);
  const secret = b64u(crypto.randomBytes(32));
  const { authToken } = deriveKeys(secret, channel);
  await api(r, `/v1/channels/${channel}`, { method: "PUT", token: authToken });
  const invite = makeInvite({ relay: r, channel, secret, label });
  addChannel(label, invite, 0);
  return { label, invite, insecure: isInsecure(r) };
}

export async function joinChannel(invite, label) {
  requireConfig();
  const inv = parseInvite(invite);
  const l = label || inv.label || "team";
  if (!LABEL_RE.test(l)) throw new Error("Channel name: 1 to 40 letters, digits, dots, dashes or underscores.");
  const { authToken } = deriveKeys(inv.secret, inv.channel);
  const r = await api(inv.relay, `/v1/channels/${inv.channel}`, { method: "PUT", token: authToken });
  // Start from the beginning so the newcomer sees what is still on the relay.
  addChannel(l, makeInvite(inv), 0);
  return { label: l, relay: inv.relay, pending: r.last, insecure: isInsecure(inv.relay) };
}

export function isInsecure(relay) {
  try {
    const u = new URL(relay);
    return u.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch { return true; }
}

export function leaveChannel(label) {
  return updateConfig((cfg) => {
    if (!cfg.channels[label]) throw new Error(`Unknown channel "${label}".`);
    delete cfg.channels[label];
    if (cfg.default === label) cfg.default = Object.keys(cfg.channels)[0] || null;
  });
}

export function setDefault(label) {
  return updateConfig((cfg) => {
    if (!cfg.channels[label]) throw new Error(`Unknown channel "${label}".`);
    cfg.default = label;
  });
}

export async function send(text, { to, channel, auto = false } = {}) {
  const cfg = requireConfig();
  const ch = resolveChannel(cfg, channel);
  const t = String(text ?? "").trim();
  if (!t) throw new Error("Empty message.");
  if (t.length > MAX_TEXT) throw new Error(`Message too long (${t.length} chars, max ${MAX_TEXT}). Summarise it.`);
  const secrets = findSecrets(t);
  if (secrets.length) {
    throw new Error(`Blocked: the message seems to contain a secret (${secrets.join(", ")}). Secrets never go through agent-bridge. Remove it and send again.`);
  }
  const { authToken, encKey } = deriveKeys(ch.secret, ch.channel);
  const m = { id: randomId(9), channel: ch.channel, from: cfg.name, to: to ? String(to).trim() : "", ts: Date.now(), text: t, key: cfg.identity.publicKey, ...(auto ? { auto: true } : {}) };
  m.sig = signMessage(cfg.identity, m);
  const r = await api(ch.relay, `/v1/channels/${ch.channel}/messages`, { method: "POST", token: authToken, body: { data: encrypt(encKey, ch.channel, m) } });
  return { channel: ch.label, seq: r.seq, id: m.id };
}

// Decrypt, verify and pin. Returns messages from others (own ones are skipped).
function open(cfg, ch, raw, pins) {
  const { encKey } = deriveKeys(ch.secret, ch.channel);
  const out = [];
  for (const r of raw) {
    let m;
    try { m = decrypt(encKey, ch.channel, r.data); } catch { continue; } // not ours / tampered
    if (!m || typeof m.text !== "string" || typeof m.from !== "string" || m.channel !== ch.channel) continue;
    if (m.key === cfg.identity.publicKey) continue; // my own message
    let identity;
    if (!verifyMessage(m)) identity = "INVALID";
    else if (!pins[m.from]) { pins[m.from] = m.key; identity = "new"; }
    else identity = pins[m.from] === m.key ? "verified" : "CHANGED";
    if (m.to && m.to.toLowerCase() !== cfg.name.toLowerCase()) continue; // addressed to someone else
    out.push({ seq: r.seq, channel: ch.label, from: String(m.from).slice(0, 40), to: m.to, ts: m.ts || r.ts, text: m.text, identity, auto: !!m.auto });
  }
  return out;
}

// cursorKey lets the autopilot keep its own read position, so the interactive
// session (hook) still sees every message.
export async function readNew({ channel, wait = 0, advance = true, timeoutMs, cursorKey = "cursor" } = {}) {
  const cfg = requireConfig();
  const ch = resolveChannel(cfg, channel);
  const { authToken } = deriveKeys(ch.secret, ch.channel);
  const deadline = Date.now() + Math.max(0, wait) * 1000;
  const start = ch[cursorKey] ?? (cursorKey === "cursor" ? 0 : ch.cursor || 0);
  let cursor = start;
  let msgs = [];
  const pins = { ...(ch.pins || {}) };
  // Long-poll in slices of up to 25 s until something arrives or time is up.
  for (;;) {
    const left = Math.ceil((deadline - Date.now()) / 1000);
    const w = Math.max(0, Math.min(25, left));
    const r = await api(ch.relay, `/v1/channels/${ch.channel}/messages?after=${cursor}&limit=100&wait=${w}`, {
      token: authToken, timeoutMs: timeoutMs ?? (w + 15) * 1000,
    });
    if (r.messages.length) {
      cursor = r.messages[r.messages.length - 1].seq;
      msgs = msgs.concat(open(cfg, ch, r.messages, pins));
      if (r.messages.length === 100) continue; // more pending
    } else if (r.last < cursor) {
      cursor = r.last; // relay was reset
    }
    if (msgs.length || Date.now() >= deadline || w === 0) break;
  }
  if (advance) {
    updateConfig((c) => {
      const cc = c.channels[ch.label];
      if (!cc) return;
      // Keep the furthest cursor (another process may have read meanwhile),
      // except when the relay was reset and sequence numbers went down.
      cc[cursorKey] = cursor < start ? cursor : Math.max(cc[cursorKey] || 0, cursor);
      cc.pins = { ...pins, ...(cc.pins || {}) };
    });
  }
  return { channel: ch.label, messages: msgs };
}

export async function history({ channel, limit = 20 } = {}) {
  const cfg = requireConfig();
  const ch = resolveChannel(cfg, channel);
  const { authToken, encKey } = deriveKeys(ch.secret, ch.channel);
  const n = Math.min(100, Math.max(1, limit | 0));
  const head = await api(ch.relay, `/v1/channels/${ch.channel}/messages?after=0&limit=1`, { token: authToken });
  const after = Math.max(0, head.last - n);
  const r = await api(ch.relay, `/v1/channels/${ch.channel}/messages?after=${after}&limit=${n}`, { token: authToken });
  const pins = { ...(ch.pins || {}) };
  const items = [];
  for (const raw of r.messages) {
    let m;
    try { m = decrypt(encKey, ch.channel, raw.data); } catch { continue; }
    if (!m || m.channel !== ch.channel || typeof m.text !== "string") continue;
    const mine = m.key === cfg.identity.publicKey;
    let identity = "me";
    if (!mine) {
      if (!verifyMessage(m)) identity = "INVALID";
      else if (!pins[m.from]) identity = "unpinned";
      else identity = pins[m.from] === m.key ? "verified" : "CHANGED";
    }
    items.push({ seq: raw.seq, channel: ch.label, from: mine ? `${m.from} (you)` : String(m.from).slice(0, 40), to: m.to, ts: m.ts, text: m.text, identity, mine, auto: !!m.auto });
  }
  return { channel: ch.label, messages: items };
}

export function members(ch) {
  return Object.entries(ch.pins || {}).map(([name, key]) => ({ name, fingerprint: fingerprint(key) }));
}

export async function status() {
  const cfg = requireConfig();
  const chans = [];
  for (const [label, c] of Object.entries(cfg.channels)) {
    const inv = parseInvite(c.invite);
    let reachable = false;
    let pending = null;
    try {
      const { authToken } = deriveKeys(inv.secret, inv.channel);
      const r = await api(inv.relay, `/v1/channels/${inv.channel}`, { method: "PUT", token: authToken, timeoutMs: 5000 });
      reachable = true;
      pending = 0;
      if (r.last > (c.cursor || 0)) {
        // Count exactly: decrypt what is pending, skip own messages and those for others.
        const ch = { label, ...c, ...inv };
        const m = await api(inv.relay, `/v1/channels/${inv.channel}/messages?after=${c.cursor || 0}&limit=200`, { token: authToken, timeoutMs: 5000 });
        pending = open(cfg, ch, m.messages, { ...(c.pins || {}) }).length;
      }
    } catch {}
    chans.push({ label, default: cfg.default === label, relay: inv.relay, reachable, unread: pending, members: members(c) });
  }
  return { name: cfg.name, fingerprint: fingerprint(cfg.identity.publicKey), channels: chans };
}

export function inviteFor(label) {
  const cfg = requireConfig();
  const l = label || cfg.default;
  if (!l || !cfg.channels[l]) throw new Error(`Unknown channel "${l || ""}".`);
  return cfg.channels[l].invite;
}
