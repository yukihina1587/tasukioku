import test from 'node:test';
import assert from 'node:assert/strict';
import { logTurn } from '../src/log.mjs';
import { openLocalDb } from '../../agent/src/local-db.mjs';
import { buildContext } from '../src/context.mjs';
import { deleteRecord, resolveProject, saveMemory, searchRecords } from '../src/store.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fresh = async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-log-'));
  const db = openLocalDb(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await resolveProject(db, 'local:demo');
  return db;
};
const entry = { project: 'local:demo', request: '同期を直して', result: '送信の不具合を修正した', next_steps: 'READMEを更新する', tool: 'muse' };

test('a logged turn is handed off and searchable, once', async t => {
  const db = await fresh(t);
  const first = await logTurn(db, entry);
  assert.equal(first.status, 'recorded');
  assert.deepEqual(await logTurn(db, entry), { ref: first.ref, status: 'duplicate' });
  assert.ok((await buildContext(db, { project: 'local:demo' })).includes('Next: READMEを更新する'));
  assert.equal((await searchRecords(db, { query: '同期' })).length, 1);
  await deleteRecord(db, first.ref);
  assert.equal((await logTurn(db, entry)).status, 'deleted');
});

test('secrets are masked and private topics stay out of search', async t => {
  const db = await fresh(t);
  // Built at run time so that no secret-shaped text sits in the repository.
  const secret = `ghp_${'a'.repeat(36)}`;
  await logTurn(db, { ...entry, request: `${'x'.repeat(690)} ${secret}`, result: `password=${'b'.repeat(12)}` });
  await logTurn(db, { project: 'local:demo', request: '最近の睡眠と体調の相談', result: '病院に行くことを勧めた' });
  const rows = (await db.prepare('SELECT title, body, result FROM records').all()).results;
  assert.ok(!JSON.stringify(rows).includes('ghp_a'));
  assert.ok(!JSON.stringify(rows).includes('bbbb'));
  assert.equal((await searchRecords(db, { query: '睡眠' })).length, 0);
});

test('missing or wrongly typed fields are refused', async t => {
  const db = await fresh(t);
  await assert.rejects(() => logTurn(db, { ...entry, result: '  ' }), /result is required/);
  await assert.rejects(() => logTurn(db, { ...entry, request: 5 }), /request must be a string/);
  await assert.rejects(() => logTurn(db, { ...entry, project: undefined }), /project/);
});

test('attachments do not make a private topic public, and guesses are refused', async t => {
  const db = await fresh(t);
  await logTurn(db, { project: 'local:demo', request: '病院の検査結果と症状の相談', result: '服薬を続ける', files: ['検査結果.pdf'], next_steps: null, tool: null });
  assert.equal(await buildContext(db, { project: 'local:demo' }), '');
  await assert.rejects(() => logTurn(db, { ...entry, project: 'demo' }), /projects tool/);
  await assert.rejects(() => logTurn(db, { ...entry, result: 'a'.repeat(8001) }), /result/);
});

test('a saved note is masked on the server', async t => {
  const db = await fresh(t);
  await saveMemory(db, { title: 'note', body: `password=${'c'.repeat(12)}`, project: 'local:demo' });
  assert.ok(!(await db.prepare('SELECT body FROM records').first()).body.includes('cccc'));
});
