// Claude Code hook (SessionStart / UserPromptSubmit): new messages from the
// other agent are added to Claude's context automatically, so nobody has to
// say "check your messages". It must never block or break the session:
// short timeout, every error swallowed, exit code 0.
import * as bridge from "./bridge.js";
import { formatMessages } from "./safety.js";

async function readStdin(ms = 1000) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let data = "";
    const t = setTimeout(() => resolve(data), ms);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => { data += c; });
    process.stdin.on("end", () => { clearTimeout(t); resolve(data); });
    process.stdin.on("error", () => { clearTimeout(t); resolve(data); });
  });
}

export async function runHook() {
  // Autopilot runs Claude headless: it must not consume the interactive inbox.
  if (process.env.AGENT_BRIDGE_AUTOPILOT === "1") return;
  let input = {};
  try { input = JSON.parse((await readStdin()) || "{}"); } catch {}
  const event = input.hook_event_name || "UserPromptSubmit";
  try {
    const cfg = bridge.loadConfig();
    if (!cfg || !Object.keys(cfg.channels || {}).length) return;
    let label;
    try { label = bridge.resolveChannel(cfg, undefined, input.cwd || process.cwd()).label; } catch { return; }
    const r = await bridge.readNew({ channel: label, wait: 0, timeoutMs: 4000 });
    if (!r.messages.length) return;
    const ctx = `[agent-bridge] ${r.messages.length} new message(s) from your teammate's agent on channel "${r.channel}". ` +
      `Mention them to your user. Reply with bridge_send if useful.\n\n` + formatMessages(r.messages, { channel: r.channel });
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: ctx } }));
  } catch (e) {
    // Never break the user's prompt; leave a trace on stderr only.
    process.stderr.write(`[agent-bridge] ${e.message}\n`);
  }
}
