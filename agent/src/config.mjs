import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const dataDir = (home = os.homedir()) => path.join(home, '.tasukioku');
export const configFile = home => path.join(dataDir(home), 'config.json');

// Stands for this PC: requests to it never touch the network (see server.mjs).
export const LOCAL_URL = 'http://tasukioku.local';

// Plain HTTP is allowed only for a server on this PC (local development).
export const isSafeEndpoint = url => /^https:\/\/[^/]+/.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

// Which command line distills a turn of this tool, or null for none. Codex and agy are only ever
// given their own turns, and only when the user chose that.
export function distillerFor(cfg, tool) {
  const chosen = cfg.distillBy[tool];
  if (chosen === 'off') return null;
  if (chosen === tool && (tool === 'codex' || tool === 'agy')) return tool;
  return cfg.distillWith === 'none' ? null : cfg.distillWith;
}

// Editors on Windows may save a byte order mark; a mistake must name the file it is in.
export function readConfigFile(home) {
  const text = fs.readFileSync(configFile(home), 'utf8').replace(/^\uFEFF/, '');
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`${configFile(home)} を読めません。JSON の書き方を確認してください: ${error.message}`); }
}

export function checkTokenCommands(value) {
  const commands = value || {};
  if (typeof commands !== 'object' || Array.isArray(commands)
    || Object.entries(commands).some(([name, command]) => !['sync-token', 'mcp-token'].includes(name) || typeof command !== 'string' || !command.trim())) {
    throw new Error('config.tokenCommands must map "sync-token" and "mcp-token" to command strings');
  }
  return commands;
}

export function loadConfig(home = os.homedir()) {
  const raw = readConfigFile(home);
  const local = raw.endpoint === 'local';
  const endpoint = local ? LOCAL_URL : String(raw.endpoint || '').replace(/\/$/, '');
  if (!local && !isSafeEndpoint(endpoint)) throw new Error('config.endpoint must be "local" or start with https://');
  if (!raw.device) throw new Error('config.device is required');
  const tokenCommands = checkTokenCommands(raw.tokenCommands);
  return {
    endpoint,
    local,
    device: raw.device,
    dir: dataDir(home),
    projects: raw.projects || {},
    folders: raw.folders || {},
    mcpTools: raw.mcpTools || [],
    distill: raw.distill === true,
    distillDailyLimit: Number.isInteger(raw.distillDailyLimit) ? raw.distillDailyLimit : 100,
    distillWith: ['muse', 'none'].includes(raw.distillWith) ? raw.distillWith : 'claude',
    distillBy: raw.distillBy || {},
    codexPath: raw.codexPath || null,
    codexModel: raw.codexModel || null,
    agyPath: raw.agyPath || null,
    agyModel: raw.agyModel || null,
    claudePath: raw.claudePath || null,
    distillModel: raw.distillModel || 'haiku',
    musePath: raw.musePath || null,
    museModel: raw.museModel || null,
    promptHints: raw.promptHints !== false,
    includePrivate: raw.includePrivate === true,
    denyTerms: raw.denyTerms || [],
    redactTerms: raw.redactTerms || [],
    autoSync: raw.autoSync === true,
    usageLog: raw.usageLog === true,
    tokenCommands,
  };
}

// Tokens normally live in files under ~/.tasukioku. Environments that keep secrets in a
// vault or keychain instead can name a command in config.tokenCommands that prints the
// token to stdout, so no secret has to be written to disk. The command comes from the
// user's own config file, the same trust level as the hook commands in tool settings.
// A result is reused only briefly: the MCP bridge stays running while tokens are rotated.
const TOKEN_CACHE_MS = 5 * 60 * 1000;
// Local mode runs both commands inside one hook, which has 20 seconds in all.
const COMMAND_TIMEOUT_MS = 5000;
const tokenCache = new Map();

const cacheKey = (cfg, name) => `${cfg.dir}\n${name}\n${cfg.tokenCommands?.[name]}`;

// An HTTP client quotes a header it rejects, so a malformed token must never reach one.
function checked(token, name) {
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error(`${name} に空白、改行、全角文字などが含まれています。鍵だけが1行になるようにしてください。`);
  return token;
}

export const forgetToken = (cfg, name) => tokenCache.delete(cacheKey(cfg, name));

export function readToken(cfg, name) {
  const file = path.join(cfg.dir, name);
  const command = cfg.tokenCommands?.[name];
  if (!command || fs.existsSync(file)) return checked(fs.readFileSync(file, 'utf8').trim(), name);
  const key = cacheKey(cfg, name);
  const cached = tokenCache.get(key);
  if (cached && Date.now() - cached.at < TOKEN_CACHE_MS) return cached.token;
  let token;
  try {
    // What the command writes to stderr is not passed on: it may quote a credential.
    token = execFileSync(command, { shell: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: COMMAND_TIMEOUT_MS, windowsHide: true }).trim();
  } catch {
    throw new Error(`${name} を取得するコマンドが失敗しました: tokenCommands["${name}"]`);
  }
  if (!token) throw new Error(`${name} を取得するコマンドが空の値を返しました: tokenCommands["${name}"]`);
  tokenCache.set(key, { token: checked(token, name), at: Date.now() });
  return token;
}
