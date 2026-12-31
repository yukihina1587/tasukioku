import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const dataDir = (home = os.homedir()) => path.join(home, '.tasukioku');
export const configFile = home => path.join(dataDir(home), 'config.json');

// Stands for this PC: requests to it never touch the network (see server.mjs).
export const LOCAL_URL = 'http://tasukioku.local';

// Plain HTTP is allowed only for a server on this PC (local development).
export const isSafeEndpoint = url => /^https:\/\/[^/]+/.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);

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
    claudePath: raw.claudePath || null,
    distillModel: raw.distillModel || 'haiku',
    promptHints: raw.promptHints !== false,
    denyTerms: raw.denyTerms || [],
    redactTerms: raw.redactTerms || [],
    autoSync: raw.autoSync === true,
    usageLog: raw.usageLog === true,
  };
}

export const readToken = (cfg, name) => fs.readFileSync(path.join(cfg.dir, name), 'utf8').trim();
