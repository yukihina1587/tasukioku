// Writes the records as Markdown files, one per project and month, to read or keep elsewhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { categorize, PRIVATE_CATEGORIES } from '../../worker/src/classify.mjs';
import { mask } from './mask.mjs';
import { eachPage } from './switch.mjs';

// Lists the files a previous run wrote, so that only those are ever replaced or removed.
const MANIFEST = '.tasukioku-export.json';

// Stored text must not embed pictures or HTML that a Markdown viewer would fetch or run.
const inert = value => String(value ?? '').replace(/</g, '‹').replace(/!\[/g, '!\\[');
const oneLine = value => inert(value).replace(/\s+/g, ' ').trim();

export function folderName(key, redactTerms = []) {
  const name = mask(String(key ?? 'no-project'), redactTerms).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 60);
  // Different keys can reduce to the same name.
  return `${name}-${createHash('sha256').update(String(key)).digest('hex').slice(0, 6)}`;
}

function entry(record, cfg) {
  const clean = value => mask(value ?? '', cfg.redactTerms);
  const meta = [new Date(record.occurred_at).toISOString(), record.kind, record.type, clean(record.tool), clean(record.device)].filter(Boolean).map(oneLine).join(' / ');
  return `## ${oneLine(clean(record.title))}\n\n${meta}\n\n${inert(clean(record.body))}\n`;
}

// Words listed after a record was stored apply to it as well.
function held(record, cfg, includePrivate) {
  const text = `${record.title}\n${record.body}`.toLowerCase();
  if (cfg.denyTerms.some(term => term && text.includes(term.toLowerCase()))) return true;
  // Records from before categories existed are judged here.
  return !includePrivate && PRIVATE_CATEGORIES.includes(record.category ?? categorize(record.title, record.body, JSON.parse(record.files || '[]')));
}

function previous(dir) {
  if (!fs.existsSync(dir)) return [];
  const manifest = path.join(dir, MANIFEST);
  if (fs.existsSync(manifest)) return JSON.parse(fs.readFileSync(manifest, 'utf8'));
  if (fs.readdirSync(dir).length) throw new Error(`空でないフォルダには書き出しません: ${dir}`);
  return [];
}

export async function runExport(cfg, flags, { log = console.log, home = os.homedir() } = {}) {
  const out = flags.indexOf('--out');
  const known = flags.every((f, i) => ['--md', '--private', '--out'].includes(f) || (out >= 0 && i === out + 1));
  if (!flags.includes('--md') || !known || (out >= 0 && (!flags[out + 1] || flags[out + 1].startsWith('--')))) throw new Error('usage: export --md [--out <folder>] [--private]');
  const dir = out >= 0 ? path.resolve(flags[out + 1]) : path.join(home, '.tasukioku', 'export-md');
  const old = previous(dir);
  const includePrivate = flags.includes('--private');
  const files = new Map();
  let count = 0;
  await eachPage(cfg, records => {
    for (const record of records) {
      if (record.deleted || held(record, cfg, includePrivate)) continue;
      const name = `${folderName(record.project, cfg.redactTerms)}/${new Date(record.occurred_at).toISOString().slice(0, 7)}.md`;
      files.set(name, [...(files.get(name) ?? []), { at: record.occurred_at, text: entry(record, cfg) }]);
      count += 1;
    }
  });
  // Everything was read, so replacing the old files cannot lose records to a failed request.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const name of old) if (!files.has(name) && /^[^\\/.][^\\/]*\/\d{4}-\d{2}\.md$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  // Written first, so that a run stopped halfway can still be repeated.
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify([...new Set([...old, ...files.keys()])]));
  for (const [name, entries] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), entries.sort((a, b) => a.at - b.at).map(e => e.text).join('\n'));
  }
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify([...files.keys()]));
  log(`${count}件を ${files.size}個のファイルに書き出しました: ${dir}`);
  if (!includePrivate) log('私的な記録は含めていません。含める場合は --private を付けてください。');
}
