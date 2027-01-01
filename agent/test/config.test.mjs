import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { forgetToken, loadConfig, readToken } from '../src/config.mjs';
import { createTokens, runSetup } from '../src/setup.mjs';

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

test('a token is fetched again once it is forgotten', () => {
  const file = path.join(root, 'rotating.txt');
  const script = path.join(root, 'rotating.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs';\nconsole.log(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));\n`);
  fs.writeFileSync(file, 'first');
  const cfg = loadConfig(homeWith({ tokenCommands: { 'mcp-token': `"${process.execPath}" "${script}"` } }));
  assert.equal(readToken(cfg, 'mcp-token'), 'first');
  fs.writeFileSync(file, 'second');
  assert.equal(readToken(cfg, 'mcp-token'), 'first');
  forgetToken(cfg, 'mcp-token');
  assert.equal(readToken(cfg, 'mcp-token'), 'second');
});

test('a token of more than one line is refused without being shown', () => {
  const cfg = loadConfig(homeWith({ tokenCommands: { 'mcp-token': tokenScript('dummy-one\ndummy-two') } }));
  assert.throws(() => readToken(cfg, 'mcp-token'), error => !error.message.includes('dummy'));
});

test('no token file is made for a token that comes from a command', () => {
  const home = homeWith({ tokenCommands: { 'sync-token': tokenScript('from-command') } });
  createTokens({ home, log: () => {} });
  assert.equal(fs.existsSync(path.join(home, '.tasukioku', 'sync-token')), false);
  assert.equal(fs.existsSync(path.join(home, '.tasukioku', 'mcp-token')), true);
});

test('setup completes a config that holds only tokenCommands', async () => {
  const home = fs.mkdtempSync(path.join(root, 'partial-'));
  const folder = fs.mkdtempSync(path.join(root, 'work-'));
  fs.mkdirSync(path.join(home, '.tasukioku'), { recursive: true });
  const tokenCommands = { 'sync-token': tokenScript('a'), 'mcp-token': tokenScript('b') };
  // With a byte order mark, and values that the answers must replace.
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'), '\uFEFF' + JSON.stringify({ tokenCommands, endpoint: '', projects: {} }));
  const ask = async q => (q.startsWith('保存先') ? 'https://example.workers.dev' : q.startsWith('記録する') ? folder : '');
  const result = await runSetup({ home, ask, log: () => {}, sync: async () => {} });
  assert.equal(result.ok, true);
  assert.equal(loadConfig(home).endpoint, 'https://example.workers.dev');
  assert.deepEqual(loadConfig(home).tokenCommands, tokenCommands);
  assert.equal(Object.keys(loadConfig(home).projects).length, 1);
});

test('an unreadable config stops token creation and is named', () => {
  const home = homeWith({});
  fs.writeFileSync(path.join(home, '.tasukioku', 'config.json'), '{ "tokenCommands": {}, }');
  assert.throws(() => createTokens({ home, log: () => {} }), /config\.json/);
  assert.equal(fs.existsSync(path.join(home, '.tasukioku', 'sync-token')), false);
});

test('the bridge picks up a rotated token after a 401', async () => {
  let valid = 'first';
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    const ok = request.headers.authorization === `Bearer ${valid}`;
    response.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    response.end(ok ? JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) : '{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const file = path.join(root, 'bridge-token.txt');
  const script = path.join(root, 'bridge-token.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs';\nconsole.log(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));\n`);
  fs.writeFileSync(file, 'first');
  const home = homeWith({ endpoint: `http://127.0.0.1:${server.address().port}`, tokenCommands: { 'mcp-token': `"${process.execPath}" "${script}"` } });
  const bridge = spawn(process.execPath, [fileURLToPath(new URL('../src/mcp-bridge.mjs', import.meta.url)), '--home', home]);
  const replies = bridge.stdout[Symbol.asyncIterator]();
  const ask = async () => { bridge.stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n'); return JSON.parse((await replies.next()).value); };
  try {
    assert.ok((await ask()).result);
    valid = 'second';
    fs.writeFileSync(file, 'second');
    assert.ok((await ask()).result);
    assert.equal(requests, 3);
    // An unchanged token is not sent a second time.
    valid = 'third';
    assert.ok((await ask()).error);
    assert.equal(requests, 4);
  } finally { bridge.kill(); server.close(); }
});

test('the bridge hides the tool meant for apps without hooks', async () => {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'save' }, { name: 'log' }] } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const home = homeWith({ endpoint: `http://127.0.0.1:${server.address().port}` });
  fs.writeFileSync(path.join(home, '.tasukioku', 'mcp-token'), 't');
  const bridge = spawn(process.execPath, [fileURLToPath(new URL('../src/mcp-bridge.mjs', import.meta.url)), '--home', home]);
  const replies = bridge.stdout[Symbol.asyncIterator]();
  const ask = async message => { bridge.stdin.write(`${JSON.stringify(message)}\n`); return JSON.parse((await replies.next()).value); };
  try {
    assert.deepEqual((await ask({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools, [{ name: 'save' }]);
    assert.ok((await ask({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'log', arguments: {} } })).error);
    assert.equal(requests, 1);
  } finally { bridge.kill(); server.close(); }
});
