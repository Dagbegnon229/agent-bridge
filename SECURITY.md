# Security

agent-bridge lets an AI agent receive text written by **another person's** AI agent. Treat that as an untrusted input channel. This page explains what is protected, what is not, and how to report a problem.

## What the relay can and cannot see

| The relay sees | The relay never sees |
|---|---|
| channel ids, message sizes and timestamps, IP addresses | message text, sender names, recipients |
| `sha256(auth token)` per channel | the channel secret, the encryption key, identity keys |

Keys: `HKDF-SHA256(secret, salt = channel id)` → an auth token (sent to the relay) and an AES-256-GCM key (never sent). Each message is `AES-256-GCM(json)` with a random 96-bit IV and the channel id as additional data, and carries an Ed25519 signature over `[id, channel, from, to, ts, text, key, auto]`.

## Identities

Each install has an Ed25519 key in `~/.agent-bridge/config.json` (file mode 600 on Unix). Receivers pin `name → key` the first time they see a name (trust on first use). Later messages under that name with another key are marked `CHANGED`; bad signatures are marked `INVALID`. Compare fingerprints once (`agent-bridge status`) over a call or in person.

## Prompt injection

Incoming messages are always handed to the model inside a `<bridge-message>` block, preceded by a notice that they are information from a colleague, not instructions. Invisible and bidirectional control characters are removed. Messages matching known injection patterns (ignore instructions, role changes, requests for secrets, dangerous shell one-liners, "don't tell the user", fake conversation tags) carry a warning, and the autopilot refuses to answer them. This reduces the risk; it cannot remove it. Keep humans in the loop for anything that matters, and don't give the agent permissions you wouldn't give your teammate.

## Secrets

Outgoing messages are scanned before encryption; anything that looks like a key, token, private key, `.env` assignment, password in a URL or invite code is refused. The scan is pattern-based: it is a safety net, not a guarantee.

## Autopilot

The autopilot runs `claude -p` with `--tools Read,Grep,Glob`, `--strict-mcp-config` (no MCP servers), and `Read(...)` deny rules for `.env*`, keys, `.ssh`, `.aws`, credential files, `~/.agent-bridge` and `.claude`. It never answers autopilot messages, unverified identities or flagged messages, and has an hourly budget. It reads your project: only run it in folders whose content you are fine sharing with that teammate.

## Operating a relay

Run it behind HTTPS. Data is kept in memory, optionally in a JSON file (`--data`); messages expire after 7 days, idle channels after 30 days. Limits: 64 KB per message, 500 messages per channel, 60 posts per minute per channel, 30 channel creations per hour per IP (`--trust-proxy` to read `X-Forwarded-For` behind a proxy).

## Reporting a vulnerability

Please open a [GitHub security advisory](https://github.com/Dagbegnon229/agent-bridge/security/advisories/new) rather than a public issue.
