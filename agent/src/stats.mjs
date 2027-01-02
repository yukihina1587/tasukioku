import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readToken } from './config.mjs';
import { serverFetch } from './server.mjs';

const DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10000;

export function summarize(lines, now = Date.now()) {
  const entries = lines.flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }).filter(e => now - e.ts <= DAYS * DAY_MS);
  const of = type => {
    const list = entries.filter(e => e.type === type);
    const total = list.reduce((sum, e) => sum + e.chars, 0);
    return { count: list.length, average: list.length ? Math.round(total / list.length) : 0 };
  };
  const injected = new Set(entries.filter(e => e.type === 'inject').flatMap(e => e.refs));
  const opened = new Set(entries.filter(e => e.type === 'get').flatMap(e => e.refs));
  return {
    inject: of('inject'), get: of('get'), search: of('search'),
    injectedRefs: injected.size,
    distill: entries.filter(e => e.type === 'distill').reduce((sum, e) => ({
      count: sum.count + 1, input: sum.input + e.input, output: sum.output + e.output, cost: sum.cost + e.cost,
    }), { count: 0, input: 0, output: 0, cost: 0 }),
    neverOpened: [...injected].filter(ref => !opened.has(ref)).length,
  };
}

// Counted on the server across all tools, so it is asked for separately; without an answer it is left out.
export async function runOpenStats(load, { log = console.log } = {}) {
  try {
    const cfg = load();
    const response = await serverFetch(cfg)(`${cfg.endpoint}/ui/api/opened`, { headers: { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`server answered ${response.status}`);
    const { opened } = await response.json();
    if (!opened) return;
    log(`AI が本文を開いた記憶（このサーバーでの全期間、全ツール）  ${opened.records}件、のべ ${opened.total}回`);
    for (const item of opened.top) log(`  ${item.count}回  ${item.ref} ${String(item.title).replace(/[\p{C}\s]+/gu, ' ').slice(0, 60)}`);
  } catch (error) {
    log(`開いた回数は表示できません: ${error.message}`);
  }
}

export function runStats({ home = os.homedir(), log = console.log } = {}) {
  const file = path.join(home, '.tasukioku', 'usage.jsonl');
  const s = summarize(fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : []);
  log(`直近${DAYS}日`);
  log(`開始時の読み込み  ${s.inject.count}回  平均 ${s.inject.average}文字`);
  log(`本文の取得        ${s.get.count}回  平均 ${s.get.average}文字`);
  log(`検索              ${s.search.count}回  平均 ${s.search.average}文字`);
  log(`一度も開かれていない記憶  ${s.injectedRefs}件中 ${s.neverOpened}件`);
  const status = path.join(home, '.tasukioku', 'sync-status.json');
  const runs = s.distill;
  if (runs.count) log(`AI整理  ${runs.count}回  入力 ${runs.input}トークン  出力 ${runs.output}トークン  参考価格 $${runs.cost.toFixed(4)}`);
  const distillStatus = path.join(home, '.tasukioku', 'distill-status.json');
  const configPath = path.join(home, '.tasukioku', 'config.json');
  const distilling = fs.existsSync(configPath) && JSON.parse(fs.readFileSync(configPath, 'utf8')).distill === true;
  if (distilling && fs.existsSync(distillStatus)) {
    const { at, note } = JSON.parse(fs.readFileSync(distillStatus, 'utf8'));
    if (note) log(`AI整理の注意  ${at} ${note}`);
  }
  if (fs.existsSync(status)) {
    const { at, ok, error } = JSON.parse(fs.readFileSync(status, 'utf8'));
    log(`最後の送信  ${at} ${ok ? '成功' : `失敗: ${error}`}`);
  }
  return s;
}
