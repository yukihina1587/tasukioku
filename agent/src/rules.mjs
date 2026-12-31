// Puts chosen decisions and cautions into the project's AGENTS.md. No model is called.
// The file holds instructions for agents, so nothing is written without a yes at a terminal.
import fs from 'node:fs';
import path from 'node:path';
import { findProject } from '../../recorder/src/hook.mjs';
import { categorize, PRIVATE_CATEGORIES } from '../../worker/src/classify.mjs';
import { readToken } from './config.mjs';
import { mask } from './mask.mjs';
import { serverFetch } from './server.mjs';

const START = '<!-- tasukioku:rules start -->';
const END = '<!-- tasukioku:rules end -->';
const HEADING = '## 記録から選んだ決定と注意点';
const LABELS = { decision: '決定', caution: '注意' };
const RULE_CHARS = 200;
const TIMEOUT_MS = 15000;
// A project with more than this many records of one type shows the newest ones.
const MAX_PAGES = 20;
const RULE_LINE = /<!-- ([ftn]\d+) -->\s*$/;

async function read(cfg, pathname, params) {
  const url = new URL(cfg.endpoint + pathname);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  const response = await serverFetch(cfg)(url, { headers: { authorization: `Bearer ${readToken(cfg, 'mcp-token')}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`server answered ${response.status}`);
  return response.json();
}

function projectHere(cfg, cwd) {
  const name = findProject(cwd, cfg.projects, cfg.folders);
  if (!name) throw new Error('このフォルダは記録の対象ではありません。対象のフォルダで実行してください。');
  // The configured path when there is one: a folder of the same name may sit inside it.
  let root = cfg.folders[name];
  if (!root) {
    root = path.resolve(cwd);
    while (path.basename(root).toLowerCase() !== name.toLowerCase()) root = path.dirname(root);
  }
  return { key: cfg.projects[name], file: path.join(root, 'AGENTS.md') };
}

async function listAll(cfg, project, type) {
  const items = [];
  let before = '';
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const reply = await read(cfg, '/ui/api/records', { project, type, ...(before && { before }) });
    items.push(...reply.items);
    if (!reply.next) break;
    before = reply.next;
  }
  return items;
}

// Decisions and cautions of this project that still stand, newest first.
export async function candidates(cfg, key) {
  const [decisions, cautions, resolved] = await Promise.all(['decision', 'caution', 'resolved'].map(type => listAll(cfg, key, type)));
  const settled = item => resolved.some(r => r.title === item.title && r.occurred_at >= item.occurred_at);
  return [...decisions, ...cautions.filter(item => !settled(item))].filter(item => cfg.includePrivate || !item.private);
}

// Control, format and other unseen characters could hide part of a line from the person approving it.
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}\p{Variation_Selector}]/gu;
const flat = text => String(text).replace(UNSEEN, ' ').replace(/\s+/g, ' ').trim();

// One line of plain text: a record must not be able to add headings, comments, markers or imports.
export function ruleText(title, cfg) {
  const line = mask(flat(title), cfg.redactTerms).replace(/[<>]/g, ' ').replace(/@/g, '＠').replace(/\s+/g, ' ').trim().replace(/^[#*\->\s]+/, '');
  return line.length > RULE_CHARS ? `${line.slice(0, RULE_CHARS)}…` : line;
}

async function chosen(cfg, listed, ref) {
  // Only what the list shows: a mistyped number must not bring in another project's record.
  const item = listed.find(i => i.ref === ref);
  if (!item) throw new Error(`${ref} はこのプロジェクトの決定と注意点の一覧にありません。`);
  const record = await read(cfg, '/ui/api/record', { ref });
  if (!cfg.includePrivate && PRIVATE_CATEGORIES.includes(record.category ?? categorize(record.title, record.body, record.files))) {
    throw new Error(`${ref} は私的な記録のため、書きません。`);
  }
  const source = flat(`${record.title}\n${record.body}`).toLowerCase();
  if (cfg.denyTerms.some(term => term && source.includes(flat(term).toLowerCase()))) throw new Error(`${ref} は denyTerms の言葉を含むため、書きません。`);
  return `- ${LABELS[record.type]}: ${ruleText(record.title, cfg)} <!-- ${ref} -->`;
}

// The file split around our block. A damaged block stops the work instead of being guessed at.
export function parseFile(content) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const starts = content.split(START).length - 1;
  const ends = content.split(END).length - 1;
  if (!starts && !ends) return { before: content, after: '', rules: [], extra: [], eol, found: false };
  const from = content.indexOf(START);
  const to = content.indexOf(END);
  if (starts !== 1 || ends !== 1 || to < from) throw new Error('AGENTS.md の専用の枠が壊れています。手で直してから実行してください。');
  const inside = content.slice(from + START.length, to).split(/\r?\n/);
  return {
    before: content.slice(0, from), after: content.slice(to + END.length), eol, found: true,
    rules: inside.filter(line => RULE_LINE.test(line)),
    // Whatever someone typed into the block stays there.
    extra: inside.filter(line => line.trim() && line !== HEADING && !RULE_LINE.test(line)),
  };
}

export function buildFile({ before, after, eol, found, extra }, rules) {
  const block = rules.length || extra.length ? [START, HEADING, ...rules, ...extra, END].join(eol) : '';
  if (found) return before + block + after;
  if (!block) return before;
  const gap = !before ? '' : before.endsWith(eol) ? eol : eol + eol;
  return before + gap + block + eol;
}

// Rewriting a file in another encoding would damage it, so anything but UTF-8 stops the work.
function readUtf8(file) {
  if (!fs.existsSync(file)) return '';
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file)); }
  catch { throw new Error(`UTF-8 ではないため、変更しません: ${file}`); }
}

function replaceFile(file, content) {
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, target);
}

const refOf = line => RULE_LINE.exec(line)[1];
const shown = line => line.replace(RULE_LINE, '').trimEnd();

export async function runRules(cfg, [action, ...refs], { cwd = process.cwd(), log = console.log, ask } = {}) {
  const { key, file } = projectHere(cfg, cwd);
  const content = readUtf8(file);
  const parsed = parseFile(content);
  if (!action) {
    const written = new Set(parsed.rules);
    const items = await candidates(cfg, key);
    for (const item of items) {
      const line = `- ${LABELS[item.type]}: ${ruleText(item.title, cfg)} <!-- ${item.ref} -->`;
      log(`${written.has(line) ? '*' : ' '} ${item.ref} [${LABELS[item.type]}] ${ruleText(item.title, cfg)}`);
    }
    log(items.length ? `* は ${file} に書き込み済みです。追加: rules add <番号…>` : '決定や注意点の記録がありません。');
    return;
  }
  if (!['add', 'remove'].includes(action) || !refs.length) throw new Error('usage: rules [add|remove <ref>...]');
  let rules;
  if (action === 'add') {
    const listed = await candidates(cfg, key);
    const lines = await Promise.all([...new Set(refs)].map(ref => chosen(cfg, listed, ref)));
    const numbers = new Set(lines.map(refOf));
    const replaced = parsed.rules.filter(line => numbers.has(refOf(line)) && !lines.includes(line));
    rules = [...parsed.rules.filter(line => !numbers.has(refOf(line))), ...lines];
    log(`${file} に次を書きます。AI への指示になります。内容を確かめてください。`);
    lines.forEach(line => log(shown(line)));
    if (replaced.length) log('次の行は置き換えられます。');
    replaced.forEach(line => log(flat(shown(line))));
  } else {
    const removed = parsed.rules.filter(line => refs.includes(refOf(line)));
    if (!removed.length) return log('該当する行がありません。');
    rules = parsed.rules.filter(line => !removed.includes(line));
    log(`${file} から次の行を消します。`);
    removed.forEach(line => log(flat(shown(line))));
  }
  if (!ask) return log('確認できないため、何も書いていません。端末から実行してください。');
  if ((await ask('よろしいですか？ [y/N]: ')).trim().toLowerCase() !== 'y') return log('何も書いていません。');
  // Someone may have edited the file while the question was open.
  if (readUtf8(file) !== content) throw new Error('確認中に AGENTS.md が変更されたため、何も書いていません。もう一度実行してください。');
  replaceFile(file, buildFile(parsed, rules));
  log(`書きました。このファイルを公開する場合は、内容に注意してください。Claude Code では CLAUDE.md に @AGENTS.md と書くと読み込まれます。`);
}
