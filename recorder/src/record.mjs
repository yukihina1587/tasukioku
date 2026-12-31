// Builds turn records from hook events without calling any model, so recording costs no tokens.
import { userText } from '../../spec/notice.mjs';

const PROMPT_CHARS = 700;
const ANSWER_HEAD = 1200;
const ANSWER_TAIL = 600;
const NEXT_CHARS = 600;
const ANSWER_STORED = 8000;
const MAX_FILES = 20;
const NEXT_HEADING = /^[#*\s>-]*(次の手順|次にやること|次は|残り|未対応|TODO|Next steps?)[*:：\s]*/im;

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);

export function shorten(text) {
  if (text.length <= ANSWER_HEAD + ANSWER_TAIL) return text;
  return `${text.slice(0, ANSWER_HEAD)}\n…(中略)…\n${text.slice(-ANSWER_TAIL)}`;
}

export function nextSteps(answer) {
  const found = NEXT_HEADING.exec(answer);
  // Without a heading there is nothing to call next steps; the answer itself is already kept.
  return found ? clip(answer.slice(found.index).trim(), NEXT_CHARS) : null;
}

function sessionRow(db, id, project) {
  db.prepare('INSERT OR IGNORE INTO sessions (id, project) VALUES (?, ?)').run(id, project);
  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

function endTurn(db, event, row, answer) {
  if (!answer || !row.prompt || row.denied) return false;
  // A short follow-up such as "yes" means little alone, so the session's first request goes with it.
  // The current request comes first because the server uses the start as the headline.
  const request = row.first_prompt === row.prompt ? row.prompt : `${row.prompt}\n(最初の依頼: ${clip(row.first_prompt, 200)})`;
  const last = db.prepare('SELECT answer FROM turns WHERE session = ? ORDER BY id DESC LIMIT 1').get(row.id);
  if (last?.answer === clip(answer, ANSWER_STORED)) return false;
  const { lastInsertRowid } = db.prepare(`INSERT INTO turns (session, project, tool, request, result, next_steps, answer, files, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(row.id, row.project, event.tool, request, shorten(answer), nextSteps(answer), clip(answer, ANSWER_STORED), row.files, Date.now());
  db.prepare("UPDATE sessions SET files = '[]' WHERE id = ?").run(row.id);
  return Number(lastInsertRowid);
}

function apply(db, event, project) {
  // One row per project: a session that changes folders must not carry work across.
  const id = `${event.tool}:${event.session}:${project}`;
  const row = sessionRow(db, id, project);
  const asked = event.type === 'prompt' ? userText(event.text) : '';
  if (event.type === 'prompt' && !event.denied && event.text && !asked) return false;
  if (event.type === 'prompt') {
    db.prepare("UPDATE sessions SET prompt = NULL, files = '[]', denied = ? WHERE id = ?").run(event.denied ? 1 : 0, id);
  }
  // A denied word anywhere in a turn drops all of it until the next prompt.
  if (event.denied) {
    db.prepare("UPDATE sessions SET prompt = NULL, files = '[]', denied = 1 WHERE id = ?").run(id);
    return false;
  }
  if (row.denied && event.type !== 'prompt') return false;
  if (asked) {
    const prompt = clip(asked, PROMPT_CHARS);
    db.prepare('UPDATE sessions SET prompt = ?, first_prompt = COALESCE(first_prompt, ?) WHERE id = ?').run(prompt, prompt, id);
  }
  if (event.type === 'files' && event.files.length) {
    const files = [...new Set([...JSON.parse(row.files), ...event.files])].slice(-MAX_FILES);
    db.prepare('UPDATE sessions SET files = ? WHERE id = ?').run(JSON.stringify(files), id);
  }
  return event.type === 'end' ? endTurn(db, event, row, String(event.text ?? '').trim()) : false;
}

// `event.text` must already be masked. Returns the new turn's id when one was written.
export function record(db, event, project) {
  if (!event.session) return false;
  // Tools call hooks in parallel, so read and write happen in one transaction.
  db.exec('BEGIN IMMEDIATE');
  try {
    const written = apply(db, event, project);
    db.exec('COMMIT');
    return written;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
