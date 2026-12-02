# Contributing

Thanks for helping! The project is intentionally small: plain Node.js (ESM, no build step), two runtime dependencies (`@modelcontextprotocol/sdk`, `zod`), and a relay with zero dependencies.

```bash
git clone https://github.com/Dagbegnon229/agent-bridge && cd agent-bridge
npm install
npm test            # end-to-end tests: relay, two users, MCP over stdio, hooks, autopilot
```

Guidelines:

- Security first. Never weaken the injection guards, the secret filter, signatures or the autopilot's read-only mode without discussing it in an issue first.
- Every change comes with a test in `test/`.
- Keep the relay dependency-free and the wire format backward compatible (bump the `v` in invites / the `v1` API path if not).
- User-facing text in English; French translations in `README.fr.md` are welcome.

Good first issues: more secret patterns, more injection patterns (with false-positive tests), a Homebrew/Scoop recipe, docs for other MCP clients.
