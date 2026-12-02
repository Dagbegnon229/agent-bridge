# agent-bridge: notes for Claude Code

Plain Node.js ESM, no build. Run `npm test` after any change (all tests must pass).

- `src/crypto.js`: invites, HKDF keys, AES-256-GCM, Ed25519 signatures. Changing signed fields breaks compatibility.
- `src/relay.js`: zero-dependency HTTP relay (long polling). Never log or store plaintext.
- `src/bridge.js`: client (config in `~/.agent-bridge`, cursors, pins, send/read/history/status).
- `src/safety.js`: secret filter (outgoing) and injection flags + untrusted wrapper (incoming). Never weaken; add tests for new patterns, including false positives.
- `src/mcp.js`: MCP tools. `src/hook.js`: Claude Code hook (must never fail or block: exit 0, silent on errors).
- `src/autopilot.js`: headless read-only Claude Code. Keep `--tools Read,Grep,Glob`, `--strict-mcp-config`, the deny list, and the "never answer autopilot / flagged messages" rules.
- `src/setup.js`: install/uninstall into Claude Code (`claude mcp add -s user`, hooks merged into settings.json with a backup).

To try the whole flow locally: `agent-bridge relay`, then two identities with different `AGENT_BRIDGE_HOME` folders.
