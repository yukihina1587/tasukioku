import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { configFile, dataDir, isSafeEndpoint, loadConfig } from './config.mjs';
import { installHook } from './settings.mjs';
import { preview, runSync, skipPending } from './sync.mjs';
import { findClaude } from '../../recorder/src/distill.mjs';
import { registerMcp } from './register.mjs';
import { detectTools, installTool, TOOLS } from './tools.mjs';

const MIN_NODE = [22, 13];
const TOKEN_NAMES = ['sync-token', 'mcp-token'];
const RETRIES = 3;

export function createTokens({ home = os.homedir(), log = console.log } = {}) {
  fs.mkdirSync(dataDir(home), { recursive: true });
  for (const name of TOKEN_NAMES) {
    const file = path.join(dataDir(home), name);
    if (fs.existsSync(file)) { log(`${file} は既にあります（変更しません）。`); continue; }
    fs.chmodSync(dataDir(home), 0o700);
    fs.writeFileSync(file, randomBytes(32).toString('base64url'), { mode: 0o600 });
    log(`${file} を作成しました。`);
  }
  log('同じ値をサーバーに登録してください: wrangler secret put SYNC_TOKEN / MCP_TOKEN（README 参照）');
}

export function checkPrerequisites({ home, nodeVersion = process.versions.node }) {
  const problems = [];
  const [major, minor] = nodeVersion.split('.').map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) problems.push(`Node ${MIN_NODE.join('.')} 以降が必要です。`);
  for (const name of TOKEN_NAMES) {
    if (!fs.existsSync(path.join(dataDir(home), name))) problems.push(`${name} がありません。cli.mjs tokens で作るか、他のPCからコピーしてください。`);
  }
  return problems;
}

async function askUntil(ask, log, question, valid, message) {
  for (let i = 0; i < RETRIES; i++) {
    const value = valid((await ask(question)).trim());
    if (value) return value;
    log(message);
  }
  throw new Error('入力を確認して、もう一度 setup を実行してください。');
}

const existingFolder = answer => (path.isAbsolute(answer) && fs.existsSync(answer) && fs.statSync(answer).isDirectory() ? fs.realpathSync.native(answer) : null);

// A config copied from another PC names folders that may not exist here.
async function fixFolders({ home, ask, log }) {
  const config = JSON.parse(fs.readFileSync(configFile(home), 'utf8'));
  const missing = Object.entries(config.folders ?? {}).filter(([, folder]) => !fs.existsSync(folder));
  for (const [name, folder] of missing) {
    const answer = existingFolder((await ask(`${name} のフォルダ ${folder} がありません。このPCでのフルパス: `)).trim());
    if (answer && path.basename(answer) === name) config.folders[name] = answer;
    else log(`${name} は、このPCでは記録されません。`);
  }
  if (missing.length) fs.writeFileSync(configFile(home), JSON.stringify(config, null, 2));
}

// Everything is validated before the file is written, so a typo never gets stuck in it.
async function ensureConfig({ home, ask, log }) {
  const file = configFile(home);
  if (fs.existsSync(file)) return log(`config.json は既存のものを使います: ${file}`);
  const endpoint = await askUntil(ask, log, 'サーバーの URL（https://...workers.dev）: ',
    a => (isSafeEndpoint(a.replace(/\/$/, '')) ? a.replace(/\/$/, '') : null), 'URL は https:// で始めてください。');
  const hostname = os.hostname().toLowerCase();
  const device = (await ask(`このPCの名前 [${hostname}]: `)).trim() || hostname;
  const folder = await askUntil(ask, log, '記録する作業フォルダ（フルパス）: ', existingFolder, '存在するフォルダのフルパスを入力してください。');
  const project = path.basename(folder);
  // The shared key comes from the folder name, so use the same name on every PC.
  const config = { endpoint, device, projects: { [project]: `local:${project.toLowerCase()}` }, folders: { [project]: folder }, denyTerms: [], redactTerms: [] };
  fs.mkdirSync(dataDir(home), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  return log(`config.json を作成しました: ${file}`);
}

function saveChoices(home, choices) {
  const config = JSON.parse(fs.readFileSync(configFile(home), 'utf8'));
  fs.writeFileSync(configFile(home), JSON.stringify({ ...config, ...choices }, null, 2));
}

async function installTools({ home, yes, log, register }) {
  const found = detectTools(home);
  const installed = [];
  const searchable = [];
  for (const tool of found) {
    if (!await yes(`${TOOLS[tool].label} に記憶（自動の記録、引き継ぎ、検索と保存）を追加しますか？`)) continue;
    // One unreadable tool config must not stop the others.
    try {
      log(installTool(tool, { home }) ? `${TOOLS[tool].label}: 追加しました。` : `${TOOLS[tool].label}: 設定済みです。`);
      if (TOOLS[tool].after) log(TOOLS[tool].after);
      installed.push(tool);
      try {
        register(tool, home);
        searchable.push(tool);
      } catch {
        log(`${TOOLS[tool].label}: 検索と保存の道具は登録できませんでした。README を見て手で登録してください。`);
      }
    } catch (error) {
      log(`${TOOLS[tool].label}: 追加できませんでした。${error.message}`);
    }
  }
  if (!found.length) log('対応するツールが見つかりませんでした。');
  return { installed, searchable };
}

function installUsageHook(home, log) {
  const source = new URL('../hooks/usage.cjs', import.meta.url);
  const target = path.join(dataDir(home), 'usage.cjs').replace(/\\/g, '/');
  fs.copyFileSync(source, target);
  installHook({
    home, log, event: 'PostToolUse', matcher: 'mcp__tasukioku__(get|search)',
    hook: { type: 'command', command: `node "${target}"`, timeout: 5 },
    isOurs: cmd => cmd.includes('.tasukioku/usage.cjs'),
  });
}

// What is already recorded is shown first, and is sent only if the user agrees.
async function sendBacklog({ cfg, yes, log, sync }) {
  if (!preview(cfg, { log }).sendable) return;
  if (!await yes('上の記録も送りますか？（n の場合は、今後の記録だけを送ります）')) return skipPending(cfg);
  try { await sync(cfg, { log }); }
  catch (error) { log(`送信できませんでした。次の機会に再送します: ${error.message}`); }
}

export async function runSetup({ home = os.homedir(), ask, log = console.log, sync = runSync, check = checkPrerequisites, register = registerMcp }) {
  const problems = check({ home });
  if (problems.length) {
    problems.forEach(p => log(`- ${p}`));
    return { ok: false, reason: 'prerequisites' };
  }
  await ensureConfig({ home, ask, log });
  await fixFolders({ home, ask, log });
  const yes = async q => (await ask(`${q} [y/N]: `)).trim().toLowerCase() === 'y';
  log('選んだフォルダでの指示、変更したファイル名、最後の返答を、このPCに記録します。');
  const { installed: tools, searchable } = await installTools({ home, yes, log, register });
  const claudePath = findClaude();
  const distill = tools.length > 0 && Boolean(claudePath)
    && await yes('回答のたびに claude の小さいモデルを1回呼び、発見や決定を整理しますか？（トークンを使います）');
  const usageLog = await yes('読み込み量を記録しますか？（本文は保存しません）');
  if (usageLog && tools.includes('claude-code')) installUsageHook(home, log);
  const autoSync = await yes('記録を自分のサーバーへ自動で送り、指示の単語で過去の記録を検索しますか？（伏せ字は一部の形式だけです）');
  // Saved off first: a hook firing during the question below must not send anything.
  saveChoices(home, { distill, ...(distill && { claudePath }), usageLog, autoSync: false, ...(searchable.length && { mcpTools: searchable }) });
  const cfg = loadConfig(home);
  if (autoSync) await sendBacklog({ cfg, yes, log, sync });
  saveChoices(home, { autoSync });
  return { ok: true, tools, autoSync };
}
