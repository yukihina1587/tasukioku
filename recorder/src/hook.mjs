#!/usr/bin/env node
// Entry point for every tool's hooks: `node hook.mjs <tool> <event> [--home <dir>] [--tasukioku]`. Never fails the session.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { distillerFor, loadConfig, readToken } from '../../agent/src/config.mjs';
import { mask } from '../../agent/src/mask.mjs';
import { userText } from '../../spec/notice.mjs';
import { serverFetch } from '../../agent/src/server.mjs';
import { ADAPTERS } from './adapters.mjs';
import { GUARD } from './distill.mjs';
import { relatedHint } from './related.mjs';
import { record } from './record.mjs';
import { openStore } from './store.mjs';

const TIMEOUT_MS = 3000;
const PAUSE_MS = 5 * 60 * 1000;
const NOTICE_MS = 3 * 24 * 60 * 60 * 1000;
const DISTILL = fileURLToPath(new URL('./distill.mjs', import.meta.url));
const CLI = fileURLToPath(new URL('../../agent/src/cli.mjs', import.meta.url));

const fold = text => (process.platform === 'win32' ? text.toLowerCase() : text);

function canonical(p) {
  try { return fold(fs.realpathSync.native(p)); }
  catch { return fold(path.resolve(p)); }
}

// The session may start in a subfolder, so look upwards for a configured project folder.
// When the config names the folder's full path, a same-named folder elsewhere does not count.
export function findProject(cwd, projects, folders = {}) {
  for (let at = cwd; at; at = path.dirname(at)) {
    const name = path.basename(at);
    const key = Object.keys(projects).find(k => fold(k) === fold(name));
    if (key && (!folders[key] || canonical(at) === canonical(folders[key]))) return key;
    if (path.dirname(at) === at) break;
  }
  return null;
}

async function loadContext(cfg, project) {
  const url = new URL(`${cfg.endpoint}/v1/context`);
  url.searchParams.set('project', cfg.projects[project]);
  if (cfg.includePrivate) url.searchParams.set('private', '1');
  const response = await serverFetch(cfg)(url, { headers: { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = response.ok ? await response.text() : '';
  if (!text.startsWith('<tasukioku-context>')) return '';
  if (cfg.usageLog) {
    const refs = [...text.matchAll(/^- ([ftn]\d+) /gm)].map(m => m[1]);
    fs.appendFileSync(path.join(cfg.dir, 'usage.jsonl'), `${JSON.stringify({ ts: Date.now(), type: 'inject', chars: text.length, refs })}\n`);
  }
  return text;
}

// Kept outside the records wrapper: this is an instruction from the user's own setup, not a past record.
const saveHint = key => `tasukioku: when the user states or confirms a decision, preference or pitfall worth keeping, save it with the tasukioku "save" tool (project ${JSON.stringify(key)}). Search with "search" before asking about past work. Never save secrets.`;

function distillNotice(cfg) {
  if (!cfg.distill) return '';
  try {
    const { at, note } = JSON.parse(fs.readFileSync(path.join(cfg.dir, 'distill-status.json'), 'utf8'));
    // An old problem with no newer attempt is not worth repeating in every session.
    if (!note || Date.now() - Date.parse(at) > NOTICE_MS) return '';
    return `tasukioku: ${at.slice(0, 10)} の記録の整理で問題がありました。${note} このことをユーザーに伝えてください。`;
  } catch { return ''; }
}

// Sync runs on its own so the tool does not wait for the network.
function startSync(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  spawn(process.execPath, [CLI, 'sync', '--hook=tasukioku'], { detached: true, stdio: 'ignore', env, windowsHide: true }).unref();
}

function startDistill(turnId, home) {
  spawn(process.execPath, [DISTILL, String(turnId), home], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

// After a failure, hints stay off for a while so an outage does not slow every prompt.
async function promptHint(cfg, project, session, prompt) {
  const pause = path.join(cfg.dir, 'hint-pause');
  try { if (Date.now() - fs.statSync(pause).mtimeMs < PAUSE_MS) return ''; } catch {}
  const db = openStore(cfg.dir);
  try {
    const seen = JSON.parse(db.prepare('SELECT seen FROM sessions WHERE id = ?').get(session)?.seen ?? '[]');
    const serverSession = createHash('sha256').update(session).digest('hex').slice(0, 32);
    const { text, refs } = await relatedHint(cfg, cfg.projects[project], prompt, { seen, session: serverSession });
    if (refs.length) db.prepare('UPDATE sessions SET seen = ? WHERE id = ?').run(JSON.stringify([...seen, ...refs].slice(-100)), session);
    return text;
  } catch {
    fs.writeFileSync(pause, '');
    return '';
  } finally { db.close(); }
}

export async function handle({ tool, event, input, home }) {
  const adapter = ADAPTERS[tool];
  if (!adapter) return '';
  const empty = adapter.empty ?? '';
  let data;
  // The parser's message would quote the input, which must not reach the log.
  try { data = JSON.parse(input.replace(/^\uFEFF/, '') || '{}'); }
  catch { throw new Error('hook input is not JSON'); }
  const parsed = adapter.read(event, data);
  if (!parsed || (parsed.type === 'files' && !parsed.files.length)) return empty;
  const cfg = loadConfig(home);
  const project = findProject(parsed.cwd, cfg.projects, cfg.folders);
  // Folders that were not chosen are neither recorded nor given any context.
  if (!project) return empty;
  if (parsed.type === 'start') {
    // Retries anything a previous session could not send.
    if (cfg.autoSync) startSync(home);
    // An unreachable server must not remove the hint.
    const records = await loadContext(cfg, project).catch(() => '');
    const hint = cfg.autoSync && cfg.mcpTools.includes(tool) ? saveHint(cfg.projects[project]) : '';
    const context = [records, hint, distillNotice(cfg)].filter(Boolean).join('\n');
    return context ? adapter.context(context, event) : empty;
  }
  // Judged on the raw input: masking and shortening could otherwise hide a denied term.
  const raw = [parsed.text ?? '', ...(parsed.files ?? [])].join('\n').toLowerCase();
  const denied = cfg.denyTerms.some(term => term && raw.includes(term.toLowerCase()));
  const clean = { ...parsed, tool, denied, text: parsed.text && mask(parsed.text, cfg.redactTerms), files: parsed.files?.map(f => mask(f, cfg.redactTerms)) };
  const db = openStore(cfg.dir);
  try {
    // Nothing leaves the PC unless the user agreed to automatic sending.
    const turnId = record(db, clean, project);
    // Distilling sends the summary itself when it is done.
    if (turnId && cfg.distill && distillerFor(cfg, tool)) startDistill(turnId, home);
    else if (turnId && cfg.autoSync) startSync(home);
  } finally { db.close(); }
  // Searching sends words of the prompt to the server, so it needs the same consent as sending.
  const asked = clean.type === 'prompt' ? userText(clean.text) : '';
  if (asked && !denied && cfg.autoSync && cfg.promptHints) {
    const hint = await promptHint(cfg, project, `${tool}:${clean.session}:${project}`, asked);
    if (hint) return adapter.context(hint, event);
  }
  return empty;
}

// The distilling call must never be recorded, or it would feed itself.
if (!process.env[GUARD] && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tool, event, flag, dir] = process.argv.slice(2);
  const home = flag === '--home' ? dir : os.homedir();
  let input = '';
  try { input = fs.readFileSync(0, 'utf8'); } catch {}
  // Exit as soon as the output is written: a stalled connection would otherwise keep the tool waiting.
  const finish = out => (out ? process.stdout.write(out, () => process.exit(0)) : process.exit(0));
  handle({ tool, event, input, home })
    .then(finish)
    .catch(error => {
      try { fs.appendFileSync(path.join(home, '.tasukioku', 'alerts.log'), `${new Date().toISOString()} hook ${tool} ${event}: ${error.message}\n`); } catch {}
      finish(ADAPTERS[tool]?.empty);
    });
}
