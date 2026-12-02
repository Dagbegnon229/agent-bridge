#!/usr/bin/env node
import { parseArgs } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as bridge from "../src/bridge.js";
import { formatMessages, inspectIncoming } from "../src/safety.js";
import { fingerprint } from "../src/crypto.js";

const VERSION = "0.1.0";
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = c(1), dim = c(2), green = c(32), yellow = c(33), red = c(31), cyan = c(36);

const HELP = `${bold("agent-bridge")} ${VERSION}: let your AI coding agents talk to each other, end-to-end encrypted.

${bold("Set up")} (once per person)
  agent-bridge init --name <your name>        create your identity
  agent-bridge install                        plug it into Claude Code (MCP + hooks)
  agent-bridge doctor                         check that everything works

${bold("Channels")}
  agent-bridge create <channel> --relay <url> create a channel, prints the invite code
  agent-bridge join <invite> [--as <channel>] join with an invite code
  agent-bridge invite [channel]               show a channel's invite code again
  agent-bridge link <channel>                 use this channel for the current project
  agent-bridge use <channel>                  set the default channel
  agent-bridge status                         channels, members, key fingerprints
  agent-bridge leave <channel>                forget a channel

${bold("Messages")} (humans can use them too)
  agent-bridge send <text> [--to <name>] [--channel <c>]
  agent-bridge read [--wait <seconds>]          new messages (marks them as read)
  agent-bridge history [--limit 20] [--channel <c>]
  agent-bridge watch [--channel <c>]           live view in a terminal (does not mark as read)

${bold("Autopilot")} (opt-in)
  agent-bridge autopilot [--channel <c>] [--model <m>] [--max-per-hour 20]
      answers your teammate's agent while you are away, read-only, in the current folder

${bold("Relay")}
  agent-bridge relay [--port 8787] [--host 127.0.0.1] [--data relay.json] [--trust-proxy]

${bold("Internal")} (called by Claude Code)
  agent-bridge mcp | hook | uninstall
`;

function out(s = "") { process.stdout.write(s + "\n"); }
function die(msg) { process.stderr.write(red("✖ ") + msg + "\n"); process.exit(1); }

const OPTIONS = {
  name: { type: "string" }, relay: { type: "string" }, as: { type: "string" }, to: { type: "string" },
  channel: { type: "string", short: "c" }, limit: { type: "string" }, wait: { type: "string" },
  port: { type: "string" }, host: { type: "string" }, data: { type: "string" }, "trust-proxy": { type: "boolean" },
  model: { type: "string" }, "max-per-hour": { type: "string" }, once: { type: "boolean" },
  "dry-run": { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
};

async function main() {
  let parsed;
  try {
    parsed = parseArgs({ args: process.argv.slice(2), options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) { die(e.message); }
  const { values: o, positionals: p } = parsed;
  const cmd = p[0];
  if (o.version) return out(VERSION);
  if (!cmd || o.help || cmd === "help") return out(HELP);

  switch (cmd) {
    case "init": {
      const cfg = bridge.init(o.name || p[1]);
      out(green("✔ ") + `Identity ready: ${bold(cfg.name)}  ${dim("key " + fingerprint(cfg.identity.publicKey))}`);
      out(dim("Next: agent-bridge install, then create or join a channel."));
      return;
    }
    case "create": {
      if (!p[1]) die("Usage: agent-bridge create <channel> --relay <url>");
      const relay = o.relay || process.env.AGENT_BRIDGE_RELAY;
      if (!relay) die("Missing --relay <url> (your relay, for example https://bridge.example.com).");
      const r = await bridge.createChannel(p[1], relay);
      out(green("✔ ") + `Channel ${bold(r.label)} created.`);
      if (r.insecure) out(yellow("⚠ ") + "This relay uses plain http. Messages stay encrypted, but use https outside your own network.");
      out("\nSend this invite to your teammate " + yellow("through a private channel") + " (it is the key to the channel):\n");
      out("  " + cyan(r.invite) + "\n");
      out(dim(`They run: agent-bridge join <invite>`));
      return;
    }
    case "join": {
      if (!p[1]) die("Usage: agent-bridge join <invite> [--as <channel>]");
      const r = await bridge.joinChannel(p[1], o.as);
      out(green("✔ ") + `Joined ${bold(r.label)} on ${r.relay}` + (r.pending ? ` (${r.pending} message(s) waiting)` : ""));
      if (r.insecure) out(yellow("⚠ ") + "This relay uses plain http. Messages stay encrypted, but use https outside your own network.");
      return;
    }
    case "invite": return out(bridge.inviteFor(p[1]));
    case "use": bridge.setDefault(p[1]); return out(green("✔ ") + `Default channel: ${p[1]}`);
    case "leave": bridge.leaveChannel(p[1]); return out(green("✔ ") + `Left ${p[1]}`);
    case "link": {
      const cfg = bridge.requireConfig();
      if (!p[1] || !cfg.channels[p[1]]) die(`Usage: agent-bridge link <channel>  (known: ${Object.keys(cfg.channels).join(", ") || "none"})`);
      fs.writeFileSync(path.join(process.cwd(), ".agent-bridge"), p[1] + "\n");
      out(green("✔ ") + `This project now uses channel ${bold(p[1])} (file .agent-bridge, safe to commit: it holds only the channel name).`);
      return;
    }
    case "status": case "channels": {
      const s = await bridge.status();
      if (o.json) return out(JSON.stringify(s, null, 2));
      out(`${bold(s.name)}  ${dim("key " + s.fingerprint)}`);
      if (!s.channels.length) return out(dim("No channel yet: agent-bridge create <channel> --relay <url>, or agent-bridge join <invite>."));
      for (const ch of s.channels) {
        out(`\n${ch.default ? green("●") : "○"} ${bold(ch.label)}  ${dim(ch.relay)}  ${ch.reachable ? green("online") : red("relay unreachable")}` +
          (ch.unread ? yellow(`  ${ch.unread} unread`) : ""));
        if (!ch.members.length) out(dim("   no message from a teammate yet"));
        for (const m of ch.members) out(`   ${inspectIncoming(m.name).text}  ${dim("key " + m.fingerprint)}`);
      }
      out(dim("\nCompare key fingerprints with your teammate once (call, in person) to rule out an impostor."));
      return;
    }
    case "send": {
      const text = p.slice(1).join(" ");
      if (!text) die("Usage: agent-bridge send <text> [--to <name>]");
      const r = await bridge.send(text, { to: o.to, channel: o.channel });
      return out(green("✔ ") + `Sent on ${r.channel} (#${r.seq})`);
    }
    case "read": {
      const r = await bridge.readNew({ channel: o.channel, wait: parseInt(o.wait || "0", 10) || 0 });
      return out(r.messages.length ? formatMessages(r.messages, { channel: r.channel }) : dim("No new message."));
    }
    case "history": {
      const r = await bridge.history({ channel: o.channel, limit: parseInt(o.limit || "20", 10) });
      if (!r.messages.length) return out(dim("No message yet."));
      for (const m of r.messages) printHuman(m);
      return;
    }
    case "watch": {
      const label = bridge.resolveChannel(bridge.requireConfig(), o.channel).label;
      out(dim(`Watching ${label}… (Ctrl+C to stop)`));
      for (;;) {
        try {
          const r = await bridge.readNew({ channel: label, wait: 25, cursorKey: "watchCursor" });
          for (const m of r.messages) printHuman(m);
        } catch (e) { out(red(e.message)); await new Promise((res) => setTimeout(res, 5000)); }
      }
    }
    case "autopilot": {
      const { runAutopilot } = await import("../src/autopilot.js");
      return runAutopilot({ channel: o.channel, model: o.model, maxPerHour: parseInt(o["max-per-hour"] || "20", 10), once: !!o.once });
    }
    case "relay": {
      const { createRelay } = await import("../src/relay.js");
      const port = parseInt(o.port || process.env.PORT || "8787", 10);
      const host = o.host || process.env.HOST || "127.0.0.1";
      const server = createRelay({ dataFile: o.data || process.env.RELAY_DATA, trustProxy: !!o["trust-proxy"] || process.env.TRUST_PROXY === "1" });
      server.listen(port, host, () => out(`agent-bridge relay listening on http://${host}:${port}` + (o.data ? ` (data: ${o.data})` : " (in memory)")));
      const stop = () => server.close(() => process.exit(0));
      process.on("SIGINT", stop); process.on("SIGTERM", stop);
      return;
    }
    case "mcp": { const { runMcp } = await import("../src/mcp.js"); return runMcp(); }
    case "hook": { const { runHook } = await import("../src/hook.js"); await runHook(); process.exit(0); }
    case "install": { const { install } = await import("../src/setup.js"); return install({ dry: !!o["dry-run"] }); }
    case "uninstall": { const { uninstall } = await import("../src/setup.js"); return uninstall({ dry: !!o["dry-run"] }); }
    case "doctor": return doctor();
    default: die(`Unknown command "${cmd}". See agent-bridge --help.`);
  }
}

function printHuman(m) {
  const when = new Date(m.ts).toLocaleString();
  const who = m.mine ? cyan(m.from) : bold(inspectIncoming(m.from).text);
  const tags = [m.auto ? dim("[autopilot]") : "", m.identity === "CHANGED" ? red("[KEY CHANGED]") : "", m.identity === "INVALID" ? red("[BAD SIGNATURE]") : ""].filter(Boolean).join(" ");
  const { text, flags } = inspectIncoming(m.text);
  out(`${dim(when)}  ${who} ${tags}`);
  if (!m.mine && flags.length) out(yellow(`  ⚠ ${flags.join("; ")}`));
  out(text.split("\n").map((l) => "  " + l).join("\n") + "\n");
}

async function doctor() {
  let ok = true;
  const check = (good, label, hint) => { out(`${good ? green("✔") : red("✖")} ${label}${!good && hint ? dim("  → " + hint) : ""}`); if (!good) ok = false; };
  const major = parseInt(process.versions.node, 10);
  check(major >= 20, `Node.js ${process.versions.node}`, "Node 20 or newer is required");
  const cfg = bridge.loadConfig();
  check(!!cfg, cfg ? `Identity: ${cfg.name}` : "Identity", "agent-bridge init --name <your name>");
  const chans = cfg ? Object.keys(cfg.channels) : [];
  check(chans.length > 0, `Channels: ${chans.join(", ") || "none"}`, "agent-bridge create … or agent-bridge join …");
  if (cfg && chans.length) {
    const s = await bridge.status();
    for (const ch of s.channels) check(ch.reachable, `Relay for ${ch.label} (${ch.relay})`, "is the relay running and reachable?");
  }
  const exe = process.env.AGENT_BRIDGE_CLAUDE || "claude";
  let r = spawnSync(exe, ["mcp", "list"], { encoding: "utf8", windowsHide: true, timeout: 60000 });
  if (r.error?.code === "ENOENT" && process.platform === "win32") r = spawnSync(`${exe} mcp list`, { encoding: "utf8", shell: true, windowsHide: true, timeout: 60000 });
  check(!r.error && r.status === 0, "Claude Code CLI found", "install Claude Code, or set AGENT_BRIDGE_CLAUDE to its path");
  if (!r.error && r.status === 0) check(/agent-bridge/.test(r.stdout), "MCP server registered in Claude Code", "agent-bridge install");
  const { claudeSettingsPath } = await import("../src/setup.js");
  let hooked = false;
  try { hooked = fs.readFileSync(claudeSettingsPath(), "utf8").includes("agent-bridge.js\\\" hook"); } catch {}
  check(hooked, "Hooks installed (messages arrive automatically)", "agent-bridge install");
  out(ok ? green("\nAll good.") : yellow("\nFix the items above, then run agent-bridge doctor again."));
}

main().catch((e) => die(e.message));
