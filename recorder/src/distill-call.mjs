// Calls a tool's own command line for one reply, with no tools available to the model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const GUARD = 'TASUKIOKU_DISTILL';
const CALL_TIMEOUT_MS = 90000;
const SYSTEM = 'You extract memory records and answer with a JSON array only.';
// Must not start with a dash, or it would be read as an option.
export const MODEL_NAME = /^\w[\w.-]*$/;
// What claude and muse say about a model that cannot be used. Nothing else is retried.
const MODEL_ERROR = /unrecognized_model|selected model|model [^\n]{0,100}(does not exist|not found|lack access|not available|not supported|deprecated|retired)/i;

// Executables are located by absolute PATH entries only, never in the current folder.
function find(names, env, extra = []) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(dir => path.isAbsolute(dir));
  return [...dirs, ...extra].flatMap(dir => names.map(name => path.join(dir, name))).find(file => fs.existsSync(file)) ?? null;
}

export const findClaude = (env = process.env) => find([process.platform === 'win32' ? 'claude.exe' : 'claude'], env);

export const findMuse = (env = process.env) => (process.platform === 'win32'
  ? find(['muse.cmd', 'muse.exe'], env, [path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'muse')])
  : find(['muse'], env));

// npm puts a script in front of the program on Windows; the program is called directly so that a
// timeout really stops it.
export function findCodex(env = process.env) {
  if (process.platform !== 'win32') return find(['codex'], env);
  const exe = find(['codex.exe'], env);
  if (exe) return exe;
  const script = find(['codex.cmd'], env);
  const arch = process.arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'x86_64'];
  const binary = script && path.join(path.dirname(script), 'node_modules', '@openai', 'codex', 'node_modules', '@openai', `codex-win32-${arch[0]}`,
    'vendor', `${arch[1]}-pc-windows-msvc`, 'bin', 'codex.exe');
  return binary && fs.existsSync(binary) ? binary : null;
}

export const findAgy = (env = process.env) => (process.platform === 'win32'
  ? find(['agy.exe'], env, [path.join(env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'agy', 'bin')])
  : find(['agy'], env));

const options = (cfg, cwd, input) => ({ cwd, input, encoding: 'utf8', timeout: CALL_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, [GUARD]: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

// No tools, settings, hooks or saved session: the call can only return text.
function claude(prompt, cfg, cwd, model) {
  const file = cfg.claudePath || findClaude();
  if (!file) throw new Error('claude was not found');
  const args = ['-p', ...(model ? ['--model', model] : []), '--setting-sources', '', '--strict-mcp-config', '--tools', '',
    '--no-session-persistence', '--output-format', 'json', '--system-prompt', SYSTEM];
  const out = JSON.parse(execFileSync(file, args, options(cfg, cwd, prompt)));
  if (out.is_error) throw new Error('claude reported an error');
  const u = out.usage ?? {};
  return {
    reply: out.result,
    input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    output: u.output_tokens ?? 0,
    cost: out.total_cost_usd ?? 0,
  };
}

export function parseMuse(stdout) {
  const events = stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  const end = events.find(e => e.payload_type === 'run.terminal.completed');
  if (!end) throw new Error('muse did not complete');
  const used = events.filter(e => e.payload_type === 'run.usage').flatMap(e => e.payload.models ?? []);
  const sum = name => used.reduce((total, m) => total + (m[name] ?? 0), 0);
  // Muse reports no price.
  return { reply: String(end.payload.text ?? ''), input: sum('input_tokens'), output: sum('output_tokens'), cost: 0 };
}

// The Windows launcher runs through cmd and PowerShell, where a timeout would leave the real
// program running. The program it would start is called directly instead.
function museBinary(file) {
  if (!file.endsWith('.cmd')) return file;
  const dir = path.dirname(file);
  const version = fs.readFileSync(path.join(dir, '.muse-version'), 'utf8').trim();
  const binary = path.join(dir, `muse-bin-${version}.exe`);
  if (!/^[\w.-]+$/.test(version) || !fs.existsSync(binary)) throw new Error('muse program was not found');
  return binary;
}

// The "empty" preset gives the model no tools. The prompt goes through a file, never the command line.
function muse(prompt, cfg, cwd, model) {
  const file = cfg.musePath || findMuse();
  if (!file) throw new Error('muse was not found');
  const promptFile = `prompt-${process.pid}.txt`;
  fs.writeFileSync(path.join(cwd, promptFile), `${SYSTEM}\n\n${prompt}`, { mode: 0o600 });
  const args = ['exec', '--preset', 'empty', '--json', '--disable-web-tools', '--disable-reminders', '--disable-request-user-input',
    // Personal rules stay out of the call, and no copy of the turn is kept by Muse.
    '--no-foreign-personal-context', '--no-session-log',
    '--reasoning-effort', 'low', ...(model ? ['--model', model] : []), '--prompt-file', promptFile];
  try { return parseMuse(execFileSync(museBinary(file), args, options(cfg, cwd, ''))); }
  finally { fs.rmSync(path.join(cwd, promptFile), { force: true }); }
}

// Optional capabilities that give codex tools or reach. Some tools remain, which setup says.
const CODEX_OFF = ['shell_tool', 'unified_exec', 'hooks', 'apps', 'plugins', 'browser_use', 'browser_use_external', 'browser_use_full_cdp_access',
  'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'view_image', 'goals', 'sleep_tool', 'tool_suggest', 'skill_mcp_dependency_install'];

// Codex refuses a name it no longer knows, so only the ones this version lists are passed.
function codexDisable(file, cfg, cwd) {
  const known = new Set(execFileSync(file, ['features', 'list'], options(cfg, cwd, '')).split('\n').map(line => line.split(/\s+/)[0]));
  if (!known.has('shell_tool')) throw new Error('codex features could not be read');
  return CODEX_OFF.filter(name => known.has(name)).flatMap(name => ['--disable', name]);
}

export function parseCodex(stdout) {
  const events = stdout.split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
  const message = events.filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message').at(-1);
  const end = events.find(e => e.type === 'turn.completed');
  if (!message || !end) throw new Error('codex did not complete');
  return { reply: String(message.item.text ?? ''), input: end.usage?.input_tokens ?? 0, output: end.usage?.output_tokens ?? 0, cost: 0 };
}

function codex(prompt, cfg, cwd, model) {
  const file = cfg.codexPath || findCodex();
  if (!file) throw new Error('codex was not found');
  const args = ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--json',
    '--web-search', 'disabled', '--no-subagents', '--no-read-memories', '--effort', 'low', ...codexDisable(file, cfg, cwd),
    ...(model ? ['--model', model] : []), '-'];
  return parseCodex(execFileSync(file, args, options(cfg, cwd, `${SYSTEM}\n\n${prompt}`)));
}

// Denied by rule: reading, writing, commands, the network and MCP servers.
const AGY_DENY = JSON.stringify({ permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'mcp(*)'] } });
// agy takes the prompt as an argument, and Windows limits the length of a command line.
const AGY_PROMPT_CHARS = 24000;

export function parseAgy(stdout) {
  const out = JSON.parse(stdout);
  if (out.status !== 'SUCCESS' || !out.response) throw new Error('agy did not complete');
  return { reply: out.response, input: out.usage?.input_tokens ?? 0, output: out.usage?.output_tokens ?? 0, cost: 0 };
}

function agy(prompt, cfg, cwd, model) {
  const file = cfg.agyPath || findAgy();
  if (!file) throw new Error('agy was not found');
  // Without --no-server the call could join a running agy, which would not see the recursion guard.
  const args = ['--no-server', '--disable-slash-commands', '--effort', 'low', '--output-format', 'json', '--settings', AGY_DENY,
    '--print-timeout', '80s', ...(model ? ['--model', model] : []), '-p', `${SYSTEM}\n\n${prompt}`.slice(0, AGY_PROMPT_CHARS)];
  return parseAgy(execFileSync(file, args, options(cfg, cwd, '')));
}

const BACKENDS = {
  claude: { call: claude, model: cfg => cfg.distillModel },
  muse: { call: muse, model: cfg => cfg.museModel },
  codex: { call: codex, model: cfg => cfg.codexModel },
  agy: { call: agy, model: cfg => cfg.agyModel },
};

// A model that has been withdrawn must not stop distilling: the tool's default is tried once.
export function callModel(prompt, cfg, backends = BACKENDS) {
  const backend = backends[cfg.distillWith] ?? backends.claude;
  const model = backend.model(cfg);
  if (model && !MODEL_NAME.test(model)) throw new Error('invalid model name');
  const cwd = path.join(cfg.dir, 'distill-cwd');
  fs.mkdirSync(cwd, { recursive: true });
  try { return backend.call(prompt, cfg, cwd, model); }
  catch (error) {
    // Only what the program said: the error message repeats the command line, which may hold the turn.
    const said = `${error.stdout ?? ''}\n${error.stderr ?? ''}`;
    if (!model || error.code === 'ETIMEDOUT' || !MODEL_ERROR.test(said)) throw error;
    return { ...backend.call(prompt, cfg, cwd, null), fellBack: model };
  }
}
