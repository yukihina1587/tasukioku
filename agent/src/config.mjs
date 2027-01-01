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

export function loadConfig(home = os.homedir()) {
  const raw = JSON.parse(fs.readFileSync(configFile(home), 'utf8'));
  const local = raw.endpoint === 'local';
  const endpoint = local ? LOCAL_URL : String(raw.endpoint || '').replace(/\/$/, '');
  if (!local && !isSafeEndpoint(endpoint)) throw new Error('config.endpoint must be "local" or start with https://');
  if (!raw.device) throw new Error('config.device is required');
  const tokenCommands = raw.tokenCommands || {};
  if (typeof tokenCommands !== 'object' || Array.isArray(tokenCommands)
    || Object.entries(tokenCommands).some(([name, command]) => !['sync-token', 'mcp-token'].includes(name) || typeof command !== 'string' || !command.trim())) {
    throw new Error('config.tokenCommands must map "sync-token" and "mcp-token" to command strings');
  }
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
const tokenCache = new Map();

export function readToken(cfg, name) {
  const file = path.join(cfg.dir, name);
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const command = cfg.tokenCommands?.[name];
  if (!command) return fs.readFileSync(file, 'utf8').trim();
  const key = `${cfg.dir}\n${name}`;
  if (tokenCache.has(key)) return tokenCache.get(key);
  let token;
  try {
    token = execFileSync(command, { shell: true, encoding: 'utf8', timeout: 10000, windowsHide: true }).trim();
  } catch {
    throw new Error(`${name} を取得するコマンドが失敗しました: tokenCommands["${name}"]`);
  }
  if (!token) throw new Error(`${name} を取得するコマンドが空の値を返しました: tokenCommands["${name}"]`);
  tokenCache.set(key, token);
  return token;
}
