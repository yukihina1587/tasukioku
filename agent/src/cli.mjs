#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COMMANDS = ['tokens', 'setup', 'preview', 'sync', 'stats', 'import', 'ui', 'switch', 'snapshot', 'rules', 'export'];

async function setup() {
  const { runSetup } = await import('./setup.mjs');
  const { createInterface } = await import('node:readline/promises');
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    // Without a terminal every answer is empty, so nothing is sent.
    const result = await runSetup({ interactive: Boolean(rl), ask: async q => (rl ? rl.question(q) : '') });
    if (!result.ok) process.exitCode = 1;
  } finally { rl?.close(); }
}

// Brings an existing claude-mem history over once. It is shown first and sent only on approval.
async function importHistory([from, ...rest]) {
  // A mistyped option must not fall back to the default database.
  const custom = rest.length === 2 && rest[0] === '--db';
  if (from !== 'claude-mem' || (rest.length && !custom)) throw new Error('usage: import claude-mem [--db <path>]');
  const db = custom ? path.resolve(rest[1]) : path.join(os.homedir(), '.claude-mem', 'claude-mem.db');
  const cfg = (await import('./config.mjs')).loadConfig();
  const { preview, runSync } = await import('./sync.mjs');
  const open = (await import('./sources/claude-mem.mjs')).openClaudeMem(db);
  if (!preview(cfg, { open }).sendable) return;
  if (!process.stdin.isTTY) return console.log('確認できないため、何も送っていません。端末から実行してください。');
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await rl.question('上の記録を取り込みますか？ [y/N]: ')).trim().toLowerCase() === 'y') await runSync(cfg, { open });
  } finally { rl.close(); }
}

async function viewer() {
  const cfg = (await import('./config.mjs')).loadConfig();
  const tokenFile = path.join(cfg.dir, 'mcp-token');
  const fromCommand = cfg.tokenCommands['mcp-token'] && !fs.existsSync(tokenFile);
  const key = fromCommand ? 'tokenCommands["mcp-token"] のコマンドが表示する値' : `${tokenFile} の中身`;
  if (!cfg.local) return console.log(`ブラウザで開いてください: ${cfg.endpoint}/ui\n鍵: ${key}`);
  const { url } = await (await import('./ui-server.mjs')).startViewer(cfg);
  console.log(`ブラウザで開いてください: ${url}\n鍵: ${key}\n終了するには Ctrl+C を押してください。`);
}

async function change([target]) {
  if (!process.stdin.isTTY) return console.log('確認できないため、何もしていません。端末から実行してください。');
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
  try { await (await import('./switch.mjs')).runSwitch(target, { ask: q => rl.question(q) }); }
  finally { rl.close(); }
}

async function rules(args) {
  const cfg = (await import('./config.mjs')).loadConfig();
  // The preview must be visible too, so output sent to a file does not count as a terminal.
  const rl = process.stdin.isTTY && process.stdout.isTTY ? (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout }) : null;
  try { await (await import('./rules.mjs')).runRules(cfg, args, { ask: rl && (q => rl.question(q)) }); }
  finally { rl?.close(); }
}

async function main(command, flags) {
  if (!COMMANDS.includes(command)) {
    console.error(`usage: node agent/src/cli.mjs <${COMMANDS.join('|')}>`);
    process.exitCode = 2;
    return;
  }
  if (command === 'tokens') return (await import('./setup.mjs')).createTokens();
  if (command === 'setup') return setup();
  if (command === 'import') return importHistory(flags);
  if (command === 'ui') return viewer();
  if (command === 'switch') return change(flags);
  if (command === 'snapshot') return (await import('./snapshot.mjs')).runSnapshot(flags[0]);
  if (command === 'rules') return rules(flags);
  if (command === 'export') return (await import('./export-md.mjs')).runExport((await import('./config.mjs')).loadConfig(), flags);
  if (command === 'stats') {
    const stats = await import('./stats.mjs');
    stats.runStats();
    const { loadConfig } = await import('./config.mjs');
    return stats.runOpenStats(loadConfig);
  }
  const cfg = (await import('./config.mjs')).loadConfig();
  const sync = await import('./sync.mjs');
  if (command === 'preview') return sync.preview(cfg);
  // Hooks stay silent; failures are recorded in alerts.log and shown by `stats`.
  return sync.runSync(cfg, flags.some(f => f.startsWith('--hook=')) ? { log: () => {} } : {});
}

main(process.argv[2], process.argv.slice(3)).catch(error => {
  console.error('error:', error.message);
  process.exitCode = 1;
});
