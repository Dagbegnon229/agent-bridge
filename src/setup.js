// One-command install into Claude Code: registers the MCP server (user scope)
// and the hooks that deliver new messages automatically. Reversible with
// `agent-bridge uninstall`. settings.json is backed up before any change.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "agent-bridge.js");
const EVENTS = ["SessionStart", "UserPromptSubmit"];
const MARK = "agent-bridge.js\" hook";

export function claudeSettingsPath() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  return path.join(dir, "settings.json");
}

export function hookCommand() {
  return `node "${BIN.replace(/\\/g, "/")}" hook`;
}

function runClaude(args, dry, log) {
  log(`  $ claude ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}`);
  if (dry) return { status: 0, stdout: "", stderr: "" };
  const exe = process.env.AGENT_BRIDGE_CLAUDE || "claude";
  let r = spawnSync(exe, args, { encoding: "utf8", windowsHide: true });
  // npm-installed Claude Code on Windows is a .cmd shim: retry through the shell.
  if (r.error?.code === "ENOENT" && process.platform === "win32") {
    const q = (a) => `"${String(a).replace(/"/g, '\\"')}"`;
    r = spawnSync(`${exe} ${args.map(q).join(" ")}`, { encoding: "utf8", windowsHide: true, shell: true });
  }
  return r;
}

export function editHooks(settings, add) {
  const s = settings || {};
  s.hooks = s.hooks || {};
  for (const ev of EVENTS) {
    const list = (s.hooks[ev] || []).map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !String(h.command || "").includes(MARK)) }))
      .filter((g) => g.hooks.length);
    if (add) list.push({ hooks: [{ type: "command", command: hookCommand(), timeout: 10 }] });
    if (list.length) s.hooks[ev] = list; else delete s.hooks[ev];
  }
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}

function writeSettings(add, dry, log) {
  const p = claudeSettingsPath();
  let settings = {};
  if (fs.existsSync(p)) {
    try { settings = JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) {
      throw new Error(`${p} is not valid JSON (${e.message}). Fix it first; nothing was changed.`);
    }
  }
  const next = editHooks(JSON.parse(JSON.stringify(settings)), add);
  log(`  ${add ? "add" : "remove"} hooks ${EVENTS.join(" + ")} in ${p}`);
  if (dry) return;
  if (fs.existsSync(p)) fs.copyFileSync(p, `${p}.bak-agent-bridge`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(next, null, 2) + "\n");
}

export function install({ dry = false, log = console.log } = {}) {
  log("Installing agent-bridge into Claude Code:");
  runClaude(["mcp", "remove", "-s", "user", "agent-bridge"], dry, () => {});
  const r = runClaude(["mcp", "add", "-s", "user", "agent-bridge", "--", "node", BIN.replace(/\\/g, "/"), "mcp"], dry, log);
  if (r.error) throw new Error(`Cannot run the claude CLI (${r.error.message}). Is Claude Code installed and on your PATH?`);
  if (r.status !== 0) throw new Error(`claude mcp add failed: ${(r.stderr || r.stdout || "").trim()}`);
  writeSettings(true, dry, log);
  log("Done. Restart Claude Code (or open a new session) and type /mcp to check that agent-bridge is connected.");
}

export function uninstall({ dry = false, log = console.log } = {}) {
  log("Removing agent-bridge from Claude Code:");
  runClaude(["mcp", "remove", "-s", "user", "agent-bridge"], dry, log);
  writeSettings(false, dry, log);
  log("Done. Your identity and channels stay in ~/.agent-bridge (delete that folder to remove them).");
}
