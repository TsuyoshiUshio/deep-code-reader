import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { paths } from '../paths.mjs';
import { App } from './app.mjs';
import { createPrefs } from './prefs.mjs';
import { locateFile, ReaderError } from './workspace.mjs';

const bodyLimit = 64 * 1024;
const statuses = { bad_request: 400, outside_workspace: 403, not_found: 404, send_failed: 502, comment_failed: 502, internal: 500,
  not_git: 400, gh_missing: 503, gh_auth: 401, gh_no_access: 403, azdo_auth: 401, azdo_no_access: 403, revision_missing: 404 };
const bad = (message) => new ReaderError('bad_request', message);
const missing = () => new ReaderError('not_found', 'The endpoint or asset was not found.');
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'";
const assetCsp = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
const types = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2' };

async function jsonBody(req, limit = bodyLimit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw bad('Send application/json.');
  if (Number(req.headers['content-length']) > limit) throw bad('The JSON body is too large.');
  const parts = [];
  let length = 0;
  // Do not destroy the socket on an early iterator return; it carries the error response.
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    length += part.length;
    if (length > limit) throw bad('The JSON body is too large.');
    parts.push(part);
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw bad('Send a JSON object.');
}

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function serveStatic(route, res) {
  let directory = paths.ui, file = route || 'index.html', physical;
  if (route === 'logo.svg') {
    physical = paths.logo;
    file = basename(physical);
  } else if (route.startsWith('shared/')) {
    directory = paths.shared;
    file = route.slice('shared/'.length);
    if (!/^[\w.-]+\.mjs$/.test(file)) throw missing();
  }
  const type = types[extname(file)];
  if (!type) throw missing();
  const data = await readFile(physical ?? (await locateFile(directory, file)).physical).catch(() => { throw missing(); });
  res.writeHead(200, { 'Content-Type': type });
  res.end(data);
}

export async function startServer({ root, scope, focus, send, port = 0, pulls }) {
  const app = new App(send, pulls);
  try {
    await app.setWorkspace(root, scope ? undefined : focus);
    if (scope) {
      await app.setScope(scope);
      if (focus) await app.focus(focus);
    }
  } catch (error) { app.close(); throw error; }
  const prefs = createPrefs();
  const prefix = `/${randomBytes(24).toString('base64url')}/`;
  const streams = new Set();
  const gets = {
    workspace: () => app.workspace(),
    file: (params) => app.file(params.get('path')),
    links: (params) => app.links(params.get('path')),
    callgraph: (params) => app.graph(params.get('path')),
    scopes: (params) => app.scopes(params.get('kind')),
    comments: () => app.comments(),
    prefs: () => prefs.get(),
  };
  const posts = {
    workspace: ({ root }) => app.setWorkspace(root),
    scope: (scope) => app.setScope(scope),
    selection: async ({ selection }) => { await app.setSelection(selection); return { ok: true }; },
    ask: async (body) => { await app.ask(body); return { ok: true }; },
    'comments/reply': (body) => app.editComment(body, true),
    'comments/resolve': (body) => app.editComment(body, false),
    prefs: (body) => prefs.update(body),
  };
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', csp);
    res.setHeader('Referrer-Policy', 'no-referrer');
    try {
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(req.headers.host ?? '')) {
        throw new ReaderError('outside_workspace', 'A loopback Host header is required.');
      }
      const [raw, ...query] = (req.url ?? '').split('?');
      if (!raw.startsWith(prefix)) throw missing();
      let route;
      try { route = decodeURIComponent(raw.slice(prefix.length)); } catch { throw bad('Invalid URL encoding.'); }
      if (route === 'events' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write(': connected\n\n');
        streams.add(res);
        const unsubscribe = app.subscribe((event) => {
          if (res.writableLength > 64 * 1024) res.destroy();
          else res.write(`data: ${JSON.stringify(event)}\n\n`);
        });
        res.once('close', () => { unsubscribe(); streams.delete(res); });
      } else if (route === 'api/asset' && req.method === 'GET') {
        const { type, data } = await app.asset(new URLSearchParams(query.join('?')).get('path'));
        res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': assetCsp });
        res.end(data);
      } else if (route.startsWith('api/')) {
        const key = route.slice(4);
        if (req.method === 'GET' && Object.hasOwn(gets, key)) {
          json(res, await gets[key](new URLSearchParams(query.join('?'))));
        } else if (req.method === 'POST' && Object.hasOwn(posts, key)) {
          json(res, await posts[key](await jsonBody(req, key === 'comments/reply' ? 384 * 1024 : bodyLimit)));
        } else throw missing();
      } else if (req.method === 'GET') {
        await serveStatic(route, res);
      } else throw missing();
    } catch (error) {
      if (res.headersSent || res.destroyed) { res.destroy(); return; }
      req.resume();
      const { code, message } = error instanceof ReaderError ? error :
        { code: 'internal', message: 'Deep Code Reader could not complete the request.' };
      json(res, { error: { code, message } }, statuses[code]);
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) { app.close(); throw error; }
  return {
    url: `http://127.0.0.1:${server.address().port}${prefix}`,
    app,
    close() {
      app.close();
      for (const stream of streams) stream.destroy();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
