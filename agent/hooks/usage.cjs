// tasukioku PostToolUse hook. Records sizes and refs only, never text or queries. Never fails the session.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
try {
  const dir = path.join(os.homedir(), ".tasukioku");
  const config = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const type = String(input.tool_name || "").split("__").pop();
  if (config.usageLog === true && (type === "get" || type === "search")) {
    const response = JSON.stringify(input.tool_response ?? "");
    const refs = type === "get" ? (input.tool_input?.refs ?? []) : [...new Set(response.match(/\b[ftn]\d+\b/g) ?? [])];
    fs.appendFileSync(path.join(dir, "usage.jsonl"), JSON.stringify({ ts: Date.now(), type, chars: response.length, refs }) + "\n");
  }
} catch {}
