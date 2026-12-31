import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findProject, handle } from '../src/hook.mjs';
import { mask } from '../../agent/src/mask.mjs';
import { bare } from '../../agent/src/tools.mjs';
import { nextSteps } from '../src/record.mjs';
import { openStore } from '../src/store.mjs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { distill, parseItems } from '../src/distill.mjs';
import { relevant, searchWords } from '../src/related.mjs';
import { collect } from '../../agent/src/sync.mjs';
import { loadConfig } from '../../agent/src/config.mjs';

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-rec-'));
  fs.mkdirSync(path.join(home, '.tasukioku'));
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'), JSON.stringify({ endpoint: 'https://example.invalid', device: 'pc', projects: { Demo: 'local:demo' } }));
  return home;
}
const cwd = path.join('C:', 'work', 'Demo');
const send = (home, tool, event, data) => handle({ tool, event, home, input: JSON.stringify(data) });
const turns = home => {
  const db = openStore(path.join(home, '.tasukioku'));
  const rows = db.prepare('SELECT * FROM turns ORDER BY id').all();
  db.close();
  return rows;
};

// startSync is exercised elsewhere; here an unreachable server only writes to alerts.log.
for (const tool of ['claude-code', 'codex', 'muse']) {
  test(`${tool}: a turn becomes a masked summary`, async () => {
    const home = makeHome();
    const base = { session_id: 's1', cwd };
    await send(home, tool, 'UserPromptSubmit', { ...base, prompt: 'password=hunter2 で同期を作って' });
    await send(home, tool, 'PostToolUse', { ...base, tool_name: 'Write', tool_input: { file_path: 'sync.mjs' } });
    await send(home, tool, 'PostToolUse', { ...base, tool_name: 'Read', tool_input: { file_path: 'other.mjs' } });
    await send(home, tool, 'Stop', { ...base, last_assistant_message: '実装しました。\n\n## 次の手順\nREADME を書く' });
    const [row] = turns(home);
    assert.ok(!row.request.includes('hunter2'));
    assert.match(row.next_steps, /README を書く/);
    assert.equal(row.files, '["sync.mjs"]');
    assert.equal(collect(loadConfig(home))[0].entries.length, 1);
  });
}

test('agy: the answer comes from the transcript and output is always JSON', async () => {
  const home = makeHome();
  const transcript = path.join(home, 't.jsonl');
  fs.writeFileSync(transcript, `${JSON.stringify({ type: 'USER_INPUT', content: 'q' })}\n${JSON.stringify({ type: 'PLANNER_RESPONSE', content: '完了しました' })}\n`);
  const base = { conversationId: 'c1', cwd };
  assert.equal(await send(home, 'agy', 'PreInvocation', { ...base, invocationNum: 0, lastUserInput: '直して' }), '{}');
  await send(home, 'agy', 'Stop', { ...base, transcriptPath: transcript });
  assert.equal(turns(home)[0].result, '完了しました');
});

test('a folder that was not chosen records nothing', async () => {
  const home = makeHome();
  await send(home, 'codex', 'UserPromptSubmit', { session_id: 's', cwd: path.join('C:', 'work', 'Other'), prompt: 'x' });
  assert.ok(!fs.existsSync(path.join(home, '.tasukioku', 'recorder.db')));
});

test('next steps are only what the answer states as such', () => {
  assert.equal(nextSteps('青い鳥です'), null);
  assert.equal(nextSteps('完了。\n次の手順: 公開する'), '次の手順: 公開する');
});

test('long unbroken text is masked quickly', () => {
  const started = Date.now();
  mask('a'.repeat(200000));
  assert.ok(Date.now() - started < 2000);
});

test('denied terms drop the whole turn, even beyond the shortened part', async () => {
  const home = makeHome();
  const file = path.join(home, '.tasukioku', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), denyTerms: ['Acme'] }));
  const base = { session_id: 's', cwd };
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'x '.repeat(600) + 'acme' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  assert.equal(turns(home).length, 0);
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'safe' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  assert.equal(turns(home).length, 1);
});

test('hook commands survive spaces and Japanese folder names', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-')), '山田 太郎 data');
  fs.mkdirSync(dir);
  try {
    const short = bare(dir);
    assert.ok(!short.includes(' ') && fs.existsSync(short));
  } catch (error) {
    // Drives without 8.3 names must be refused, never written as a broken command.
    assert.match(error.message, /使えない文字/);
  }
});

test('a same-named folder elsewhere is not recorded', () => {
  const projects = { Demo: 'local:demo' };
  const folders = { Demo: path.resolve('one', 'Demo') };
  assert.equal(findProject(path.resolve('one', 'Demo', 'sub'), projects, folders), 'Demo');
  assert.equal(findProject(path.resolve('two', 'Demo'), projects, folders), null);
});

test('a denied word in a file name or answer drops the whole turn', async () => {
  const home = makeHome();
  const file = path.join(home, '.tasukioku', 'config.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), denyTerms: ['acme'] }));
  const base = { session_id: 's', cwd };
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'safe' });
  await send(home, 'codex', 'PostToolUse', { ...base, tool_name: 'Write', tool_input: { file_path: 'acme.txt' } });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'safe' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'acme' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'acme' });
  await send(home, 'codex', 'PostToolUse', { ...base, tool_name: 'Write', tool_input: { file_path: 'hidden.txt' } });
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: 'safe' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: 'done' });
  assert.deepEqual(turns(home).map(r => r.files), ['[]']);
});

test('distilling stores typed observations, masked, and ignores junk', async () => {
  const home = makeHome();
  const base = { session_id: 's', cwd };
  await send(home, 'codex', 'UserPromptSubmit', { ...base, prompt: '日付の表示を直して' });
  await send(home, 'codex', 'Stop', { ...base, last_assistant_message: '原因はUTC表示でした'.repeat(20) });
  const reply = 'ok [{"type":"bugfix","title":"UTC表示を修正","body":"password=hunter2"},{"type":"nope","title":"x"}]';
  assert.equal(distill(loadConfig(home), 1, () => ({ reply, input: 1, output: 1, cost: 0 })), 1);
  const [item] = collect(loadConfig(home)).find(g => g.kind === 'finding').entries;
  assert.equal(item.item.type, 'bugfix');
  assert.equal(item.item.tool, 'codex');
  assert.ok(!item.item.body.includes('hunter2'));
});

test('search words drop particles and single characters', () => {
  assert.equal(searchWords('日付の表示を直して'), '日付 表示 直し');
});

test('a reply with other brackets still yields its records', () => {
  assert.equal(parseItems('see [REDACTED:term] then [{"type":"change","title":"t","body":"b"}]').length, 1);
});

test('hints need two shared words and skip this session and repeats', () => {
  const items = [{ ref: 'o1', title: '日付 表示', session: 'me' }, { ref: 'o2', title: '日付', session: 'x' },
    { ref: 'o3', title: '日付の表示を修正', session: 'x' }, { ref: 'o4', title: '日付の表示', session: 'x' }];
  assert.deepEqual(relevant(items, ['日付', '表示'], { seen: ['o4'], session: 'me' }).map(i => i.ref), ['o3']);
});

test('the hook exits promptly when the server never answers', async () => {
  const home = makeHome();
  const server = net.createServer(socket => socket.on('error', () => {}));
  await new Promise(done => server.listen(0, done));
  fs.writeFileSync(path.join(home, '.tasukioku', 'mcp-token'), 't');
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'), JSON.stringify({ endpoint: 'https://127.0.0.1:' + server.address().port, device: 'pc', autoSync: true, projects: { Demo: 'local:demo' } }));
  const hook = fileURLToPath(new URL('../src/hook.mjs', import.meta.url));
  const child = spawn(process.execPath, [hook, 'claude-code', 'UserPromptSubmit', '--home', home]);
  child.stdin.end(JSON.stringify({ session_id: 's', cwd, prompt: '日付の表示の不具合を直してください' }));
  const started = Date.now();
  await new Promise(done => child.on('exit', done));
  server.close();
  assert.ok(Date.now() - started < 5000);
});
