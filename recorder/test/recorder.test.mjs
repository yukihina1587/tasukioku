import { ADAPTERS } from '../src/adapters.mjs';
import { callModel, parseAgy, parseCodex, parseMuse } from '../src/distill-call.mjs';
import { distillerFor } from '../../agent/src/config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findProject, handle } from '../src/hook.mjs';
import { mask } from '../../agent/src/mask.mjs';
import { bare } from '../../agent/src/tools.mjs';
import { nextSteps } from '../src/record.mjs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildPrompt, distill, parseItems } from '../src/distill.mjs';
import { record } from '../src/record.mjs';
import { openStore } from '../src/store.mjs';
import { relatedHint, relevant, searchWords } from '../src/related.mjs';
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

test('a model that cannot be used falls back to the default once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-call-'));
  const asked = [];
  const backends = { claude: { model: cfg => cfg.distillModel, call: (p, c, cwd, model) => {
    asked.push(model);
    if (model === 'slow') throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    // The command line in a message can quote the turn, so it must not count.
    if (model === 'offline') throw Object.assign(new Error('Command failed: model x does not exist'), { stderr: 'network is unreachable' });
    if (model) throw Object.assign(new Error('Command failed'), { stderr: `model ${model} does not exist` });
    return { reply: '[]', input: 1, output: 1, cost: 0 };
  } } };
  assert.equal(callModel('x', { dir, distillWith: 'claude', distillModel: 'gone' }, backends).fellBack, 'gone');
  assert.deepEqual(asked, ['gone', null]);
  for (const bad of ['a b', '--yolo']) assert.throws(() => callModel('x', { dir, distillModel: bad }, backends), /invalid model/);
  // Anything that is not about the model is not retried.
  asked.length = 0;
  assert.throws(() => callModel('x', { dir, distillModel: 'slow' }, backends), /timed out/);
  assert.throws(() => callModel('x', { dir, distillModel: 'offline' }, backends), /Command failed/);
  assert.deepEqual(asked, ['slow', 'offline']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the reply and token counts are read from muse events', () => {
  const lines = [
    { payload_type: 'run.usage', payload: { models: [{ input_tokens: 5, output_tokens: 2 }] } },
    { payload_type: 'run.terminal.completed', payload: { text: '[]' } },
  ].map(e => JSON.stringify(e)).join('\n');
  assert.deepEqual(parseMuse(lines), { reply: '[]', input: 5, output: 2, cost: 0 });
  assert.throws(() => parseMuse(''), /did not complete/);
});

test('codex and agy distill only their own turns, and only when chosen', () => {
  const cfg = { distillWith: 'claude', distillBy: { codex: 'codex', agy: 'off', muse: 'codex' } };
  assert.equal(distillerFor(cfg, 'codex'), 'codex');
  assert.equal(distillerFor(cfg, 'claude-code'), 'claude');
  assert.equal(distillerFor(cfg, 'agy'), null);
  assert.equal(distillerFor(cfg, 'muse'), 'claude');
  assert.equal(distillerFor({ distillWith: 'none', distillBy: {} }, 'codex'), null);
});

test('replies and token counts are read from codex and agy', () => {
  const lines = [{ type: 'item.completed', item: { type: 'agent_message', text: '[]' } }, { type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 1 } }]
    .map(e => JSON.stringify(e)).join('\n');
  assert.deepEqual(parseCodex(lines), { reply: '[]', input: 3, output: 1, cost: 0 });
  assert.equal(parseAgy(JSON.stringify({ status: 'SUCCESS', response: '[]', usage: { input_tokens: 2 } })).input, 2);
  assert.throws(() => parseCodex(''), /did not complete/);
  assert.throws(() => parseAgy('{"status":"ERROR"}'), /did not complete/);
});

test('common words alone do not bring up a past record', () => {
  const items = [{ ref: 'o1', title: '設定の確認をした' }, { ref: 'o2', title: 'github の画面の確認' }, { ref: 'o3', title: '日付の表示を確認した' }];
  const refs = words => relevant(items, words, { seen: [], session: 'me' }).map(i => i.ref);
  assert.deepEqual(refs(['設定', '確認']), []);
  assert.deepEqual(refs(['git', '画面']), []);
  assert.deepEqual(refs(['日付', '確認']), ['o3']);
  assert.deepEqual(relevant([{ ref: 'o4', title: 'saveSnapshot を直した' }], ['save', 'snapshot'], { seen: [], session: 'me' }).map(i => i.ref), ['o4']);
});

test('a hint asks for titles by its distinctive words, sends the common ones apart, and judges by all of them', async t => {
  const dir = path.join(makeHome(), '.tasukioku');
  fs.writeFileSync(path.join(dir, 'mcp-token'), 't');
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push([url, JSON.parse(init.body)]);
    return Response.json({ items: [{ ref: 't1', title: '日付の確認', session: 'x' }, { ref: 't2', title: '日付', session: 'x' }, { ref: 't3', title: '日付の確認', session: 'me' }] });
  });
  const cfg = { endpoint: 'https://example.invalid', dir };
  const hint = (prompt, more) => relatedHint({ ...cfg, ...more }, 'local:demo', prompt, { seen: [], session: 'me' });
  const { text, refs } = await hint('日付の確認と修正をしてください');
  assert.deepEqual(refs, ['t1'], 'a common word counts as the second shared word');
  assert.ok(text.includes('- t1 日付の確認'));
  assert.deepEqual(sent, [['https://example.invalid/v1/related', { words: ['日付'], common: ['確認', '修正'], project: 'local:demo' }]]);
  await hint('日付の確認と修正をしてください', { includePrivate: true });
  assert.equal(sent[1][1].include_private, true);
  assert.deepEqual(await hint('設定の確認と修正をしてください'), { text: '', refs: [] });
  assert.equal(sent.length, 2, 'nothing is asked with common words alone');
  await hint('tasukioku github saveSnapshot');
  assert.ok(!('common' in sent[2][1]), 'left out when there are none');
});

test('a turn after a system notice stays under the last real request', () => {
  const db = openStore(fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-n-')));
  const put = (type, text) => record(db, { type, text, session: 's', tool: 'claude-code' }, 'p');
  put('prompt', '画面を作って');
  put('end', '作りました');
  put('prompt', '<task-notification><task-id>x</task-id></task-notification>');
  put('end', 'レビューの指摘を直しました');
  assert.deepEqual(db.prepare('SELECT request, result FROM turns ORDER BY id').all().map(t => [t.request, t.result]),
    [['画面を作って', '作りました'], ['画面を作って', 'レビューの指摘を直しました']]);
  db.close();
});

test('a settled caution is named by number and recorded without using up the limit', () => {
  const open = [{ title: 'review is still running' }];
  const turn = { request: 'r', answer: 'a', files: '[]' };
  assert.ok(buildPrompt(turn, open).includes('1. review is still running'));
  assert.ok(!buildPrompt(turn).includes('recorded earlier'));
  const changes = Array.from({ length: 4 }, (_, i) => ({ type: 'change', title: 'c' + i, body: 'b' }));
  const items = parseItems(JSON.stringify([...changes, { type: 'resolved', caution: 1 }, { type: 'resolved', caution: 9 }]), open);
  assert.equal(items.length, 4);
  assert.deepEqual(items.at(-1), { type: 'resolved', title: 'review is still running', body: 'Resolved in a later turn.' });
});

test('a request written after a notice block is kept, and settled cautions are not suggested', () => {
  const db = openStore(fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-b-')));
  record(db, { type: 'prompt', text: '<system-reminder>note</system-reminder>\nログインを直して', session: 's', tool: 'claude-code' }, 'p');
  record(db, { type: 'end', text: '直しました', session: 's', tool: 'claude-code' }, 'p');
  assert.equal(db.prepare('SELECT request FROM turns').get().request, 'ログインを直して');
  db.close();
  const items = [{ ref: 'f1', type: 'caution', title: '日付の表示がずれる' }, { ref: 'f2', type: 'resolved', title: '日付の表示がずれる' }];
  assert.deepEqual(relevant(items, ['日付', '表示'], { seen: [], session: 'me' }), []);
});

test('agy reports the edited file as Path', () => {
  const data = { conversationId: 'c', cwd: 'x', toolCall: { name: 'write_file', args: { Path: 'note.txt', Content: 'hi', Overwrite: true } } };
  assert.deepEqual(ADAPTERS.agy.read('PostToolUse', data).files, ['note.txt']);
});
