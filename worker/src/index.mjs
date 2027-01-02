import { createAccessCheck } from './access.mjs';
import { buildContext } from './context.mjs';
import { HttpError, json, readJson, requireToken, text } from './http.mjs';
import { handleMcp } from './mcp.mjs';
import { LIMITS, resolveProject } from './store.mjs';
import { syncBatch } from './sync.mjs';
import { exportRecords, importRecords } from './transfer.mjs';
import { uiPage } from './ui-page.mjs';
import { UI_ROUTES } from './ui.mjs';

// Only the daily allowance: other limits (CPU, memory, size) can be passed by sending less at once,
// which the client does on a 500.
const isDatabaseLimit = error => {
  const message = String(error?.message);
  return /D1|SQLITE/i.test(message) && /daily/i.test(message) && /limit|quota/i.test(message);
};

const ROUTES = {
  'POST /v1/projects/resolve': ['SYNC_TOKEN', async (request, env) => {
    const body = await readJson(request);
    const key = text(body.project_key, 'project_key', LIMITS.key, { required: true });
    return json({ project_id: await resolveProject(env.DB, key, text(body.display_name, 'display_name', LIMITS.key)) });
  }],
  'POST /v1/sync/batch': ['SYNC_TOKEN', async (request, env) => json(await syncBatch(env.DB, await readJson(request)))],
  'GET /v1/export': ['SYNC_TOKEN', async (request, env) => json(await exportRecords(env.DB, new URL(request.url).searchParams.get('after')))],
  'POST /v1/import': ['SYNC_TOKEN', async (request, env) => json(await importRecords(env.DB, await readJson(request)))],
  'GET /v1/context': ['MCP_TOKEN', async (request, env) => {
    const query = new URL(request.url).searchParams;
    return new Response(await buildContext(env.DB, { project: query.get('project'), maxChars: query.get('max_chars'), includePrivate: query.get('private') === '1' }),
      { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }],
  'POST /mcp': ['MCP_TOKEN', (request, env) => handleMcp(request, env.DB)],
};

const hasAccess = createAccessCheck();

async function authorize(request, env, secret, isUi) {
  if (!isUi) return requireToken(request, env[secret]);
  // The token comes first: checking a sign-in may have to wait for Cloudflare's signing keys.
  if (request.headers.has('authorization')) {
    try { return await requireToken(request, env[secret]); }
    catch { /* A sign-in may still let the request in; otherwise the same error is thrown below. */ }
  }
  if (!await hasAccess(request, env)) await requireToken(request, env[secret]);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/health') return json({ ok: true });
    // The page itself holds no data; its API below needs the token or a Cloudflare Access sign-in.
    if (request.method === 'GET' && pathname === '/ui') return uiPage();
    const name = `${request.method} ${pathname}`;
    // Tells the page whether to ask for the token, and nothing else.
    if (name === 'GET /ui/api/session') return Response.json({ authenticated: await hasAccess(request, env) }, { headers: { 'cache-control': 'no-store' } });
    const isUi = Object.hasOwn(UI_ROUTES, name);
    const route = ROUTES[name] ?? (isUi ? ['MCP_TOKEN', (req, env) => UI_ROUTES[name](req, env.DB)] : null);
    if (!route) return json({ error: 'not found' }, 404);
    try {
      const [secret, handler] = route;
      await authorize(request, env, secret, isUi);
      return await handler(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      // Details stay in the Worker log; callers get no internals.
      console.error(error);
      // The one failure the user can act on: the database's own limit, such as the free plan's daily writes.
      if (isDatabaseLimit(error)) return json({ error: 'database limit reached (free plan limits reset at 00:00 UTC)' }, 429);
      return json({ error: 'internal error' }, 500);
    }
  },
};
