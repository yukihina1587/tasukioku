// Moves where memory is kept, between this PC and the user's Worker. The old copy stays.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configFile, isSafeEndpoint, LOCAL_URL, loadConfig, readToken } from './config.mjs';
import { serverFetch } from './server.mjs';

const TIMEOUT_MS = 30000;

async function call(cfg, pathname, body) {
  const response = await serverFetch(cfg)(cfg.endpoint + pathname, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${readToken(cfg, 'sync-token')}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 404) throw new Error('サーバーが古いままです。worker フォルダで npm run deploy を実行してください。');
  if (response.status === 401) throw new Error('sync-token がサーバーの SYNC_TOKEN と一致しません。');
  // Nothing is lost by stopping here: the settings change only after a complete copy.
  if (response.status === 429 || response.status >= 500) throw new Error('サーバーがエラーを返しました。無料プランの1日の書き込み上限の可能性があります（日本時間の午前9時に戻ります）。あとで同じコマンドを実行すると続きから進みます。');
  if (!response.ok) throw new Error(`${pathname.split('?')[0]} failed (${response.status})`);
  return response.json();
}

export async function eachPage(from, task) {
  for (let after = 0; after !== null;) {
    const { records, next } = await call(from, `/v1/export?after=${after}`);
    if (records.length) await task(records);
    after = next;
  }
}

async function count(cfg) {
  let total = 0;
  await eachPage(cfg, records => { total += records.filter(r => !r.deleted).length; });
  return total;
}

const copy = (from, to) => eachPage(from, records => call(to, '/v1/import', { records }));

const at = (cfg, endpoint) => ({ ...cfg, local: endpoint === 'local', endpoint: endpoint === 'local' ? LOCAL_URL : endpoint });

// The settings have already changed when this is pending, so it is what brings the rest across.
async function finishPending(cfg, marker, log) {
  if (!fs.existsSync(marker)) return false;
  const { from } = JSON.parse(fs.readFileSync(marker, 'utf8'));
  await copy(at(cfg, from), cfg);
  fs.rmSync(marker);
  log('前回の切り替えで残っていた記録をコピーしました。');
  return true;
}

// Search and save use the other token, so a wrong one must show up before switching.
async function checkMcpToken(cfg) {
  const response = await serverFetch(cfg)(`${cfg.endpoint}/v1/context`, {
    headers: { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (response.status === 401) throw new Error('mcp-token がサーバーの MCP_TOKEN と一致しません。');
}

export async function runSwitch(target, { home = os.homedir(), ask, log = console.log }) {
  const endpoint = target === 'local' ? 'local' : String(target ?? '').replace(/\/$/, '');
  if (endpoint !== 'local' && !isSafeEndpoint(endpoint)) throw new Error('usage: switch <local | https://...>');
  const from = loadConfig(home);
  const to = at(from, endpoint);
  const marker = path.join(from.dir, 'switch-pending.json');
  const finished = await finishPending(from, marker, log);
  if (to.endpoint === from.endpoint) {
    if (!finished) log('すでにその保存先です。');
    return { switched: finished };
  }
  // Fails here, before anything is copied, if the target cannot be reached.
  await call(to, '/v1/export?after=0');
  await checkMcpToken(to);
  const total = await count(from);
  const config = JSON.parse(fs.readFileSync(configFile(home), 'utf8'));
  // Keeping records on this PC needs no consent; sending them on stays as it was.
  const autoSync = to.local || config.autoSync === true;
  const where = to.local ? 'このPC' : `${endpoint}${autoSync ? '（以後の記録も自動で送ります）' : ''}`;
  const answer = await ask(`記録 ${total} 件を ${where} にコピーして切り替えます。移し元は消しません。よろしいですか？ [y/N]: `);
  if (answer.trim().toLowerCase() !== 'y') {
    log('何も変更していません。');
    return { switched: false };
  }
  await copy(from, to);
  fs.writeFileSync(marker, JSON.stringify({ from: from.local ? 'local' : from.endpoint }));
  fs.writeFileSync(configFile(home), JSON.stringify({ ...config, endpoint, autoSync }, null, 2));
  // Catches records written while the first copy was running.
  await finishPending(to, marker, () => {});
  log('切り替えました。記録の番号（f12 など）は、保存先ごとに異なります。');
  return { switched: true, total };
}
