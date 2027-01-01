import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, readToken } from '../src/config.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-config-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function homeWith(config) {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  fs.mkdirSync(path.join(home, '.tasukioku'), { recursive: true });
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'),
    JSON.stringify({ endpoint: 'https://example.workers.dev', device: 'test-pc', ...config }));
  return home;
}

function tokenScript(value) {
  const file = path.join(root, `print-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `console.log(${JSON.stringify(value)});\n`);
  return `"${process.execPath}" "${file}"`;
}

test('a token can come from a command instead of a file', () => {
  const home = homeWith({ tokenCommands: { 'sync-token': tokenScript('from-command') } });
  assert.equal(readToken(loadConfig(home), 'sync-token'), 'from-command');
});

test('a token file wins over the command', () => {
  const home = homeWith({ tokenCommands: { 'sync-token': tokenScript('from-command') } });
  fs.writeFileSync(path.join(home, '.tasukioku', 'sync-token'), 'from-file\n');
  assert.equal(readToken(loadConfig(home), 'sync-token'), 'from-file');
});

test('a failing token command is reported without its output', () => {
  const home = homeWith({ tokenCommands: { 'mcp-token': tokenScript('') } });
  assert.throws(() => readToken(loadConfig(home), 'mcp-token'), /tokenCommands\["mcp-token"\]/);
});

test('a missing token with no command still fails', () => {
  const home = homeWith({});
  assert.throws(() => readToken(loadConfig(home), 'sync-token'));
});

test('tokenCommands must name known tokens with command strings', () => {
  assert.throws(() => loadConfig(homeWith({ tokenCommands: { other: 'echo x' } })), /tokenCommands/);
  assert.throws(() => loadConfig(homeWith({ tokenCommands: { 'sync-token': 42 } })), /tokenCommands/);
});
