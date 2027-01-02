import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openLocalDb } from '../../agent/src/local-db.mjs';
import { createAccessCheck } from '../src/access.mjs';
import worker from '../src/index.mjs';

const TEAM = 'example-team.cloudflareaccess.com';
const AUD = 'a'.repeat(64);
const EMAIL = 'reader@example.com';
const HOST = 'https://memory.example.com';
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const ACCESS = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ALLOWED_EMAILS: ` other@example.com, ${EMAIL.toUpperCase()} ` };

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function createSigner(kid = 'key-1') {
  const pair = await crypto.subtle.generateKey(RSA, true, ['sign', 'verify']);
  return {
    jwk: { ...await crypto.subtle.exportKey('jwk', pair.publicKey), kid },
    // A claim set to undefined is left out.
    async sign(claims = {}, header = {}) {
      const now = Math.floor(Date.now() / 1000);
      const signed = `${encode({ alg: 'RS256', kid, ...header })}.${encode({ iss: `https://${TEAM}`, aud: [AUD], email: EMAIL, iat: now - 10, nbf: now - 10, exp: now + 600, ...claims })}`;
      return `${signed}.${Buffer.from(await crypto.subtle.sign(RSA.name, pair.privateKey, Buffer.from(signed))).toString('base64url')}`;
    },
  };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasukioku-access-'));
const realFetch = globalThis.fetch;
const realWarn = console.warn;
let signer;
let db;
let env;

before(async () => {
  signer = await createSigner();
  db = openLocalDb(dir);
  // Nothing here may reach the network: the Worker only ever asks for the signing keys.
  globalThis.fetch = async url => {
    assert.equal(String(url), `https://${TEAM}/cdn-cgi/access/certs`);
    return Response.json({ keys: [signer.jwk] });
  };
  console.warn = () => {};
});
beforeEach(() => { env = { DB: db, SYNC_TOKEN: 'sync-t', MCP_TOKEN: 'mcp-t', ...ACCESS }; });
after(() => {
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const call = (pathname, { jwt, token, body, headers } = {}, settings = env) => worker.fetch(new Request(HOST + pathname, {
  method: body ? 'POST' : 'GET',
  headers: { ...(jwt && { 'cf-access-jwt-assertion': jwt }), ...(token && { authorization: `Bearer ${token}` }), ...headers },
  body: body && JSON.stringify(body),
}), settings);
const status = async (...args) => (await call(...args)).status;
const session = async (...args) => {
  const response = await call('/ui/api/session', ...args);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
};

test('a valid sign-in opens the viewer API without the token', async () => {
  const jwt = await signer.sign();
  assert.equal(await status('/ui/api/records', { jwt }), 200);
  assert.equal(await status('/ui/api/stats', { jwt }), 200);
  assert.equal(await status('/ui/api/records', { jwt: await signer.sign({ email: 'Other@Example.com' }) }), 200, 'case does not matter');
  assert.deepEqual(await session({ jwt }), { authenticated: true });
});

test('a sign-in that is not valid leaves only the token', async () => {
  const now = Math.floor(Date.now() / 1000);
  const stranger = await createSigner();
  const good = await signer.sign();
  const [header, , signature] = good.split('.');
  const cases = {
    'no sign-in': undefined,
    'not a token': 'abc',
    'not decodable': '!!.!!.!!',
    'another audience': await signer.sign({ aud: ['b'.repeat(64)] }),
    'no audience': await signer.sign({ aud: undefined }),
    expired: await signer.sign({ exp: now - 60 }),
    'no expiry': await signer.sign({ exp: undefined }),
    'not valid yet': await signer.sign({ nbf: now + 600 }),
    'another issuer': await signer.sign({ iss: 'https://other.cloudflareaccess.com' }),
    'an address that is not allowed': await signer.sign({ email: 'stranger@example.com' }),
    'no address': await signer.sign({ email: undefined }),
    'another key': await stranger.sign(),
    'an unknown key': await signer.sign({}, { kid: 'unknown' }),
    'another algorithm': await signer.sign({}, { alg: 'none' }),
    'changed claims': `${header}.${encode({ iss: `https://${TEAM}`, aud: [AUD], email: EMAIL, iat: now, exp: now + 9999 })}.${signature}`,
  };
  for (const [name, jwt] of Object.entries(cases)) {
    assert.equal(await status('/ui/api/records', { jwt }), 401, name);
    assert.deepEqual(await session({ jwt }), { authenticated: false }, name);
    assert.equal(await status('/ui/api/records', { jwt, token: 'mcp-t' }), 200, `${name}: the token still works`);
  }
});

test('without the settings, or with wrong ones, the token is needed as before', async () => {
  const jwt = await signer.sign();
  const unset = { DB: db, SYNC_TOKEN: 'sync-t', MCP_TOKEN: 'mcp-t' };
  const settings = [unset];
  for (const name of Object.keys(ACCESS)) settings.push({ ...env, [name]: undefined }, { ...env, [name]: ' ' });
  settings.push({ ...env, ACCESS_TEAM_DOMAIN: 'evil.example.com' }, { ...env, ACCESS_TEAM_DOMAIN: `${TEAM}/x` }, { ...env, ACCESS_AUD: 'wrong' }, { ...env, ALLOWED_EMAILS: ' , ' });
  for (const [i, setting] of settings.entries()) {
    assert.equal(await status('/ui/api/records', { jwt }, setting), 401, `setting ${i}`);
    assert.equal(await status('/ui/api/records', { jwt, token: 'mcp-t' }, setting), 200, `setting ${i}`);
    assert.deepEqual(await session({ jwt }, setting), { authenticated: false }, `setting ${i}`);
  }
  assert.equal(await status('/ui/api/records', { jwt }, { ...unset, MCP_TOKEN: undefined }), 503, 'an unset secret still lets nobody in');
});

test('a sign-in opens nothing but the viewer API', async () => {
  const jwt = await signer.sign();
  const headers = { origin: HOST };
  assert.equal(await status('/mcp', { jwt, headers, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }), 401);
  assert.equal(await status('/v1/context', { jwt }), 401);
  assert.equal(await status('/v1/export', { jwt }), 401);
  for (const name of ['/v1/projects/resolve', '/v1/sync/batch', '/v1/import']) assert.equal(await status(name, { jwt, headers, body: {} }), 401, name);
});

test('another site cannot use the sign-in of the browser to change records', async () => {
  const jwt = await signer.sign();
  const change = (headers, extra) => status('/ui/api/reindex', { jwt, headers, body: {}, ...extra });
  assert.equal(await change({ origin: HOST }), 200);
  assert.equal(await change({ 'sec-fetch-site': 'same-origin' }), 200);
  for (const headers of [{}, { origin: 'null' }, { origin: 'https://evil.example.com' }, { origin: 'https://evil.example.com', 'sec-fetch-site': 'same-site' }]) {
    assert.equal(await change(headers), 401, JSON.stringify(headers));
  }
  assert.equal(await change({}, { token: 'mcp-t' }), 200, 'the token is never sent by itself');
});

test('a valid token does not wait for the signing keys', async () => {
  const jwt = await signer.sign();
  const stubbed = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('offline'); };
  // No other test uses this team, so its keys are never in the shared cache.
  try { assert.equal(await status('/ui/api/records', { jwt, token: 'mcp-t' }, { ...env, ACCESS_TEAM_DOMAIN: 'unreachable-team.cloudflareaccess.com' }), 200); }
  finally { globalThis.fetch = stubbed; }
  assert.equal(calls, 0);
});

test('a sign-in still counts when the token does not', async () => {
  const jwt = await signer.sign();
  const noSecret = { ...env, MCP_TOKEN: undefined };
  assert.equal(await status('/ui/api/records', { jwt, token: 'wrong' }), 200);
  assert.equal(await status('/ui/api/records', { jwt }, noSecret), 200);
  assert.equal(await status('/ui/api/records', { jwt, token: 'mcp-t' }, noSecret), 200);
  assert.equal(await status('/ui/api/records', { jwt: 'abc', token: 'wrong' }), 401);
  assert.equal(await status('/ui/api/records', { jwt: 'abc', token: 'mcp-t' }, noSecret), 503);
});

// The check on its own, with a clock and keys that the test controls.
function setup(answer = () => Response.json({ keys: [signer.jwk] })) {
  const state = { answer, calls: 0, now: Date.now(), logs: [] };
  const check = createAccessCheck({ fetchImpl: async () => { state.calls += 1; return state.answer(); }, now: () => state.now, log: line => state.logs.push(line) });
  state.check = (jwt, settings = ACCESS) => check(new Request(`${HOST}/ui/api/stats`, { headers: { 'cf-access-jwt-assertion': jwt } }), settings);
  return state;
}

test('signing keys are kept, and made-up key names do not cause a fetch each time', async () => {
  const state = setup();
  const good = await signer.sign({ exp: Math.floor(Date.now() / 1000) + 86400 });
  const unknown = await signer.sign({}, { kid: 'unknown' });
  assert.deepEqual([await state.check(good), await state.check(good), await state.check(unknown), state.calls], [true, true, false, 1]);
  state.now += 61 * 1000;
  assert.deepEqual([await state.check(unknown), await state.check(unknown), state.calls], [false, false, 2]);
  state.now += 61 * 60 * 1000;
  assert.deepEqual([await state.check(good), state.calls], [true, 3]);
  state.now += 61 * 60 * 1000;
  state.answer = () => new Response('', { status: 500 });
  assert.equal(await state.check(good), false, 'old keys are not used once they cannot be renewed');
});

test('without usable signing keys nobody is signed in, until they are back', async () => {
  const jwt = await signer.sign();
  const keys = (...list) => () => Response.json({ keys: list });
  for (const answer of [() => { throw new Error('offline'); }, () => new Response('', { status: 500 }), () => new Response('x'), () => Response.json({}),
    keys(), keys(null), keys({ kty: 'RSA', kid: 'key-1' }), keys({ kty: 'EC', kid: 'key-1' })]) {
    assert.equal(await setup(answer).check(jwt), false, String(answer));
  }
  const state = setup(() => { throw new Error('offline'); });
  assert.equal(await state.check(jwt), false);
  state.answer = keys(signer.jwk);
  state.now += 61 * 1000;
  assert.equal(await state.check(jwt), true);
});

test('a failed fetch of the signing keys is not repeated for each request', async () => {
  const state = setup(() => { throw new Error('offline'); });
  const jwt = await signer.sign();
  assert.deepEqual([await state.check(jwt), await state.check(jwt), state.calls], [false, false, 1]);
  state.now += 59 * 1000;
  assert.deepEqual([await state.check(jwt), state.calls], [false, 1]);
  state.now += 2 * 1000;
  assert.deepEqual([await state.check(jwt), await state.check(jwt), state.calls], [false, false, 2], 'tried again, and the new failure counts too');
  assert.deepEqual([...new Set(state.logs)], ['Access sign-in refused: signing keys are unavailable']);
});

test('a known key keeps working while the signing keys cannot be renewed', async () => {
  const state = setup();
  const good = await signer.sign();
  const unknown = await signer.sign({}, { kid: 'unknown' });
  assert.deepEqual([await state.check(good), state.calls], [true, 1]);
  state.now += 61 * 1000;
  state.answer = () => new Response('', { status: 500 });
  assert.deepEqual([await state.check(unknown), state.calls], [false, 2]);
  assert.deepEqual([await state.check(good), await state.check(unknown), await state.check(good), state.calls], [true, false, true, 2]);
});

test('a failure for one team does not hold back another', async () => {
  const state = setup(() => { throw new Error('offline'); });
  const other = 'other-team.cloudflareaccess.com';
  assert.deepEqual([await state.check(await signer.sign()), state.calls], [false, 1]);
  state.answer = () => Response.json({ keys: [signer.jwk] });
  assert.deepEqual([await state.check(await signer.sign({ iss: `https://${other}` }), { ...ACCESS, ACCESS_TEAM_DOMAIN: other }), state.calls], [true, 2]);
});

test('the log names the reason, but neither the token nor the address', async () => {
  const state = setup();
  const jwt = await signer.sign({ email: 'stranger@example.com' });
  await state.check(jwt);
  await state.check('{"secret".x.y');
  assert.deepEqual(state.logs, ['Access sign-in refused: address not allowed', 'Access sign-in refused: malformed token']);
});

// Runs the script of the page against just enough of a browser to see which part is shown.
async function openPage(answers) {
  const html = await (await call('/ui')).text();
  const nodes = new Map();
  const node = () => ({
    hidden: false, value: '', textContent: '', dataset: {}, children: [], style: {}, classList: { toggle() {}, add() {}, remove() {} },
    append() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}, querySelectorAll: () => [], contains: () => false,
  });
  const document = {
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, Object.assign(node(), { hidden: new RegExp(`id="${id}"[^>]*\\shidden`).test(html) }));
      return nodes.get(id);
    },
    createElement: node, querySelectorAll: () => [],
  };
  const requests = [];
  const fetchPage = async (url, init) => {
    const name = url.replace('/ui/api/', '').split('?')[0];
    requests.push([name, init.headers.authorization]);
    return answers[name](init.headers.authorization);
  };
  const shownAtFirst = !document.getElementById('login').hidden;
  new Function('document', 'fetch', /<script>([\s\S]*)<\/script>/.exec(html)[1])(document, fetchPage);
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  return { nodes, node: id => document.getElementById(id), requests, settle, shownAtFirst, shown: () => ['login', 'app'].filter(id => !nodes.get(id)?.hidden) };
}
const EMPTY = { repo: [], category: [], kind: [], type: [], tool: [], project: [], pending: 0 };
const data = { stats: () => Response.json(EMPTY), records: () => Response.json({ items: [], next: null }) };

test('the page opens the list when signed in and asks for the token otherwise', async () => {
  const signedIn = await openPage({ ...data, session: () => Response.json({ authenticated: true }) });
  assert.equal(signedIn.shownAtFirst, false);
  assert.deepEqual(signedIn.shown(), ['app']);
  assert.ok(signedIn.requests.every(([, authorization]) => authorization === undefined));

  for (const answer of [() => Response.json({ authenticated: false }), () => Response.json({ error: 'not found' }, { status: 404 }), () => { throw new Error('offline'); }]) {
    const page = await openPage({ ...data, session: answer });
    assert.deepEqual(page.shown(), ['login']);
    assert.deepEqual(page.requests, [['session', undefined]], 'nothing else is asked for');
    page.node('token').value = 'mcp-t';
    page.nodes.get('login').onsubmit({ preventDefault() {} });
    await page.settle();
    assert.deepEqual(page.shown(), ['app']);
    assert.deepEqual(page.requests.at(-1), ['records', 'Bearer mcp-t']);
  }
});

test('the page offers the token again when the sign-in runs out', async () => {
  let valid = true;
  const guarded = answer => () => (valid ? answer() : Response.json({ error: 'unauthorized' }, { status: 401 }));
  const page = await openPage({ stats: guarded(data.stats), records: guarded(data.records), session: () => Response.json({ authenticated: true }) });
  assert.deepEqual(page.shown(), ['app']);
  valid = false;
  page.nodes.get('search').onsubmit({ preventDefault() {} });
  await page.settle();
  assert.deepEqual(page.shown(), ['login', 'app']);
});
