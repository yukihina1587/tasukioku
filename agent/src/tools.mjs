// Installs the recorder hooks into each supported tool's own hook file.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ADAPTERS } from '../../recorder/src/adapters.mjs';

const HOOK = fileURLToPath(new URL('../../recorder/src/hook.mjs', import.meta.url));
export const MARK = '--tasukioku';
const AGY_NAME = 'tasukioku';

export const TOOLS = {
  'claude-code': { label: 'Claude Code', dir: '.claude', file: '.claude/settings.json' },
  codex: { label: 'Codex CLI', dir: '.codex', file: '.codex/hooks.json', after: 'Codex を起動し、/hooks で、コマンドに tasukioku を含むフックを信頼してください（信頼するまで動きません）。' },
  agy: { label: 'Antigravity CLI', dir: '.gemini', file: '.gemini/config/hooks.json' },
  muse: { label: 'Muse Code', dir: '.config/muse', file: '.config/muse/settings.json' },
};

export const detectTools = home => Object.keys(TOOLS).filter(name => fs.existsSync(path.join(home, TOOLS[name].dir)));

const SHELL_UNSAFE = /[\s"'`$&|<>^();%!]/;

function shortPath(file) {
  if (process.platform !== 'win32') return file;
  // chcp 65001 makes cmd write UTF-8, so non-English folder names survive.
  return execFileSync('cmd.exe', ['/d', '/s', '/c', `"chcp 65001>nul & for %I in ("${file}") do @echo %~sI"`],
    { windowsVerbatimArguments: true, encoding: 'utf8' }).trim();
}

// Muse fails on a quoted program path, so its paths must work without quotes.
export function bare(file) {
  const plain = SHELL_UNSAFE.test(file) ? shortPath(file) : file;
  if (SHELL_UNSAFE.test(plain) || !fs.existsSync(plain)) throw new Error(`Muse では使えない文字を含むパスです: ${file}`);
  return plain.replace(/\\/g, '/');
}

export function quote(file) {
  if (process.platform !== 'win32') return `'${file.replaceAll("'", "'\\''")}'`;
  if (/["`$%]/.test(file)) throw new Error(`フックに使えない文字を含むパスです: ${file}`);
  return `"${file.replace(/\\/g, '/')}"`;
}

export function command(tool, event, home) {
  const [node, hook, dir] = tool === 'muse'
    ? [process.execPath, HOOK, home].map(bare)
    : ['node', quote(HOOK), quote(home)];
  return `${node} ${hook} ${tool} ${event} --home ${dir} ${MARK}`;
}

const isOurs = h => String(h?.command ?? '').includes(MARK);

function withoutOurs(groups = []) {
  return groups.flatMap(g => {
    const hooks = (g.hooks || []).filter(h => !isOurs(h));
    if (hooks.length === (g.hooks || []).length) return [g];
    return hooks.length ? [{ ...g, hooks }] : [];
  });
}

// Only file-writing tools matter. Muse and Antigravity tool names are not documented, so all are passed there.
const MATCHERS = { 'claude-code': 'Edit|Write|MultiEdit|NotebookEdit', codex: 'apply_patch|Edit|Write' };

const LABELS = {
  SessionStart: 'tasukioku: 記憶を読み込み',
  UserPromptSubmit: 'tasukioku: 指示を記録',
  PostToolUse: 'tasukioku: 変更ファイルを記録',
  Stop: 'tasukioku: 回答を記録',
};

export function withHooks(tool, config, home) {
  // Codex lists hooks by this text; without it they show as "Unnamed hook".
  const entry = event => ({ type: 'command', command: command(tool, event, home), timeout: 20,
    ...(tool === 'codex' && { statusMessage: LABELS[event] }) });
  const { events } = ADAPTERS[tool];
  if (tool === 'agy') {
    const named = Object.fromEntries(events.map(e => [e, e === 'PostToolUse' ? [{ matcher: '.*', hooks: [entry(e)] }] : [entry(e)]]));
    return { ...config, [AGY_NAME]: named };
  }
  const current = config.hooks ?? {};
  if (typeof current !== 'object' || Array.isArray(current) || events.some(e => current[e] && !Array.isArray(current[e]))) {
    throw new Error('hooks の形式が想定と違うため変更しません。');
  }
  const group = e => ({ ...(e === 'PostToolUse' && MATCHERS[tool] && { matcher: MATCHERS[tool] }), hooks: [entry(e)] });
  const hooks = events.reduce((all, e) => ({ ...all, [e]: [...withoutOurs(all[e]), group(e)] }), current);
  return { ...config, hooks, ...(tool === 'muse' && { schema_version: config.schema_version ?? 1 }) };
}

export function readConfig(file) {
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error(`${file} を読めないため変更しません: ${error.message}`); }
}

// Returns false when nothing needed to change. A backup is made before every write.
export function installTool(tool, { home, file = path.join(home, TOOLS[tool].file) }) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const current = readConfig(target);
  const next = withHooks(tool, current, home);
  if (JSON.stringify(next) === JSON.stringify(current)) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.bak-${Date.now()}`);
  const mode = fs.existsSync(target) ? fs.statSync(target).mode : 0o600;
  fs.writeFileSync(`${target}.tmp`, JSON.stringify(next, null, 2), { mode });
  fs.renameSync(`${target}.tmp`, target);
  return true;
}
