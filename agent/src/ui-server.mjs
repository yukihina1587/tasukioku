// Serves the viewer for local records, only to this PC and only while the command runs.
import http from 'node:http';
import { localRequest } from './server.mjs';

const MAX_BODY = 64 * 1024;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function answer(cfg, req, res, host) {
  // Another site's name pointing at this PC must not reach the viewer.
  const url = new URL(req.url, `http://${host}`);
  if (req.headers.host !== host || url.host !== host || !(url.pathname === '/ui' || url.pathname.startsWith('/ui/'))) {
    res.writeHead(404).end('not found');
    return;
  }
  const body = req.method === 'POST' ? await readBody(req) : undefined;
  const response = await localRequest(cfg, new Request(url, { method: req.method, headers: req.headers, body }));
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

export async function startViewer(cfg, port = 0) {
  let host = '';
  const server = http.createServer((req, res) => {
    answer(cfg, req, res, host).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
  host = `127.0.0.1:${server.address().port}`;
  return { server, url: `http://${host}/ui` };
}
