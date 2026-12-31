import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  };
}

export const readToken = (cfg, name) => fs.readFileSync(path.join(cfg.dir, name), 'utf8').trim();
