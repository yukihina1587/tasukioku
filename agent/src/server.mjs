// Where requests go: the user's Worker over the network, or the same Worker code run in this process.
import { readToken } from './config.mjs';

const databases = new Map();

export async function localRequest(cfg, request) {
  const [{ default: worker }, { openLocalDb }] = await Promise.all([import('../../worker/src/index.mjs'), import('./local-db.mjs')]);
  if (!databases.has(cfg.dir)) databases.set(cfg.dir, openLocalDb(cfg.dir));
  const env = { DB: databases.get(cfg.dir), SYNC_TOKEN: readToken(cfg, 'sync-token'), MCP_TOKEN: readToken(cfg, 'mcp-token') };
  return worker.fetch(request, env);
}

export const serverFetch = cfg => (cfg.local
  ? (url, init) => localRequest(cfg, new Request(url, init))
  : fetch);

export function closeLocal() {
  for (const db of databases.values()) db.close();
  databases.clear();
}
