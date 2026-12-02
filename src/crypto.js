// End-to-end crypto for agent-bridge. Only Node's built-in crypto is used.
//
// An invite code carries: relay URL, channel id and a 32-byte channel secret.
// From the secret we derive (HKDF-SHA256):
//   - an auth token, shown to the relay (which only stores its SHA-256 hash),
//   - an encryption key (AES-256-GCM), never shown to the relay.
// Each member also has an Ed25519 identity key; every message is signed so
// receivers can pin "name -> key" (trust on first use) and detect impostors.
import crypto from "node:crypto";

const INVITE_PREFIX = "ab1_";

export const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const unb64u = (s) => Buffer.from(String(s), "base64url");

export function randomId(bytes = 16) {
  return b64u(crypto.randomBytes(bytes));
}

export function makeInvite({ relay, channel, secret, label }) {
  const payload = { v: 1, r: relay, c: channel, k: secret, n: label || "" };
  return INVITE_PREFIX + b64u(JSON.stringify(payload));
}

export function parseInvite(code) {
  const s = String(code || "").trim();
  if (!s.startsWith(INVITE_PREFIX)) throw new Error("Invalid invite code (it should start with ab1_).");
  let p;
  try {
    p = JSON.parse(unb64u(s.slice(INVITE_PREFIX.length)).toString("utf8"));
  } catch {
    throw new Error("Invalid invite code (cannot be decoded).");
  }
  if (p.v !== 1 || typeof p.r !== "string" || typeof p.c !== "string" || typeof p.k !== "string") {
    throw new Error("Invalid invite code (missing fields).");
  }
  if (!/^https?:\/\//.test(p.r)) throw new Error("Invalid invite code (bad relay URL).");
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(p.c)) throw new Error("Invalid invite code (bad channel id).");
  if (unb64u(p.k).length !== 32) throw new Error("Invalid invite code (bad secret).");
  return { relay: p.r.replace(/\/+$/, ""), channel: p.c, secret: p.k, label: p.n || "" };
}

export function deriveKeys(secret, channel) {
  const ikm = unb64u(secret);
  const salt = Buffer.from(channel, "utf8");
  const auth = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, "agent-bridge auth v1", 32));
  const enc = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, "agent-bridge enc v1", 32));
  return { authToken: b64u(auth), encKey: enc };
}

export function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

export function encrypt(encKey, channel, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey, iv);
  c.setAAD(Buffer.from(channel, "utf8"));
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return b64u(Buffer.concat([iv, c.getAuthTag(), ct]));
}

export function decrypt(encKey, channel, data) {
  const buf = unb64u(data);
  if (buf.length < 29) throw new Error("ciphertext too short");
  const d = crypto.createDecipheriv("aes-256-gcm", encKey, buf.subarray(0, 12));
  d.setAAD(Buffer.from(channel, "utf8"));
  d.setAuthTag(buf.subarray(12, 28));
  const pt = Buffer.concat([d.update(buf.subarray(28)), d.final()]);
  return JSON.parse(pt.toString("utf8"));
}

// ---- identity (Ed25519) ----
export function newIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicKey: b64u(publicKey.export({ type: "spki", format: "der" })),
    privateKey: b64u(privateKey.export({ type: "pkcs8", format: "der" })),
  };
}

function signedBytes(m) {
  // Canonical, order-fixed representation of the signed fields.
  return Buffer.from(JSON.stringify([m.id, m.channel, m.from, m.to || "", m.ts, m.text, m.key, m.auto ? 1 : 0]), "utf8");
}

export function signMessage(identity, m) {
  const key = crypto.createPrivateKey({ key: unb64u(identity.privateKey), format: "der", type: "pkcs8" });
  return b64u(crypto.sign(null, signedBytes(m), key));
}

export function verifyMessage(m) {
  try {
    const key = crypto.createPublicKey({ key: unb64u(m.key), format: "der", type: "spki" });
    return crypto.verify(null, signedBytes(m), key, unb64u(m.sig));
  } catch {
    return false;
  }
}

export function fingerprint(publicKey) {
  return crypto.createHash("sha256").update(unb64u(publicKey)).digest("hex").slice(0, 16).replace(/(.{4})(?!$)/g, "$1-");
}
