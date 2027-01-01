#!/usr/bin/env node
// Local stdio MCP server that forwards to the user's Worker, so no tool config has to hold the token.
import os from 'node:os';
import { createInterface } from 'node:readline';
import { forgetToken, loadConfig, readToken } from './config.mjs';
import { mask } from './mask.mjs';
import { serverFetch } from './server.mjs';

const TIMEOUT_MS = 15000;
// For apps without hooks. The tools set up here already record through hooks.
const HOOKLESS_ONLY = ['log'];
const flag = process.argv.indexOf('--home');
const home = flag > 0 ? process.argv[flag + 1] : os.homedir();

function clean(message, cfg) {
  if (message.method === 'tools/call' && HOOKLESS_ONLY.includes(message.params?.name)) throw new Error('this tool is already recorded by its hooks');
  // Private records are searched only when the user's own setup says so.
  if (message.method === 'tools/call' && message.params?.arguments) {
    const { include_private: _, ...args } = message.params.arguments;
    const added = ['search', 'get'].includes(message.params.name) && cfg.includePrivate ? { include_private: true } : {};
    message = { ...message, params: { ...message.params, arguments: { ...args, ...added } } };
  }
  const args = message.method === 'tools/call' ? message.params?.arguments : null;
  if (!args) return message;
  const raw = JSON.stringify(args).toLowerCase();
  if (cfg.denyTerms.some(term => term && raw.includes(term.toLowerCase()))) throw new Error('blocked: the text contains a word listed in denyTerms');
  const fix = value => (typeof value === 'string' ? mask(value, cfg.redactTerms) : Array.isArray(value) ? value.map(fix) : value);
  const safe = Object.fromEntries(Object.entries(args).map(([name, value]) => [name, ['title', 'body', 'tags', 'query'].includes(name) ? fix(value) : value]));
  return { ...message, params: { ...message.params, arguments: safe } };
}

async function forward(message) {
  const cfg = loadConfig(home);
  const body = JSON.stringify(clean(message, cfg));
  const send = token => serverFetch(cfg)(`${cfg.endpoint}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const token = readToken(cfg, 'mcp-token');
  let response = await send(token);
  // A rotated token is fetched again at once. Nothing was done by a rejected request.
  if (response.status === 401) {
    forgetToken(cfg, 'mcp-token');
    const fresh = readToken(cfg, 'mcp-token');
    if (fresh !== token) response = await send(fresh);
  }
  if (response.status === 202) return null;
  if (!response.ok) {
    const reason = await response.json().then(body => String(body.error ?? '').slice(0, 120), () => '');
    throw new Error(`server answered ${response.status}${reason ? `: ${reason}` : ''}`);
  }
  const reply = await response.json();
  if (message.method !== 'tools/list' || !reply.result?.tools) return reply;
  return { ...reply, result: { ...reply.result, tools: reply.result.tools.filter(tool => !HOOKLESS_ONLY.includes(tool.name)) } };
}

async function handle(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  try {
    const reply = await forward(message);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  } catch (error) {
    if (message.id === undefined) return;
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: error.message } })}\n`);
  }
}

createInterface({ input: process.stdin }).on('line', line => { if (line.trim()) handle(line); });
