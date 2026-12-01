import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {Readable, pipeline} from 'node:stream';
import {pathToFileURL} from 'node:url';
import {createFluxRoute} from './flux/route.mjs';

const mime = new Map([
  ['/', 'text/html'], ['/index.html', 'text/html'], ['/style.css', 'text/css'],
  ['/app.mjs', 'text/javascript'], ['/engine.mjs', 'text/javascript'], ['/sse.mjs', 'text/javascript'],
  ['/flux-panel.mjs', 'text/javascript'], ['/flux-memory.mjs', 'text/javascript'], ['/flux-settings.mjs', 'text/javascript'], ['/project-context.mjs', 'text/javascript'], ['/catalog.json', 'application/json'],
]);
const dist = new URL('../dist/', import.meta.url);
const catalog = JSON.parse(await readFile(new URL('catalog.json', dist), 'utf8'));

export function createStudioServer({apiKey, model, fetchImpl, timeoutMs} = {}) {
  const flux = createFluxRoute({apiKey, model, fetchImpl, catalog, timeoutMs});
  return createServer(async (req, res) => {
    const port = req.socket.localPort;
    const localHosts = ['127.0.0.1:' + port, 'localhost:' + port];
    if (!localHosts.includes(req.headers.host) || !req.url?.startsWith('/') || req.url.startsWith('//') || req.url.includes('\\')) {
      res.writeHead(403).end('Use the local Studio address.');
      return;
    }
    const url = new URL(req.url, 'http://' + req.headers.host);
    const disconnect = new AbortController();
    res.on('close', () => { if (!res.writableFinished) disconnect.abort(); });
    try {
      if (url.pathname.startsWith('/api/')) {
        const method = req.method;
        const body = method === 'POST' ? Readable.toWeb(req) : undefined;
        const response = await flux(new Request(url, {
          method, headers: req.headers, body, duplex: 'half', signal: disconnect.signal,
        }));
        if (res.destroyed) { await response.body?.cancel(); return; }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.flushHeaders();
        if (response.body) pipeline(Readable.fromWeb(response.body), res, () => {});
        else res.end();
        return;
      }
      const type = mime.get(url.pathname);
      if (!type || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404).end('Not found'); return; }
      const file = await readFile(new URL(url.pathname === '/' ? 'index.html' : url.pathname.slice(1), dist));
      res.writeHead(200, {
        'Content-Type': type + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      });
      res.end(req.method === 'HEAD' ? undefined : file);
    } catch {
      if (!res.headersSent) res.writeHead(500, {'Content-Type': 'text/plain; charset=utf-8'});
      res.end('Studio could not process this request.');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be between 1 and 65535.');
  const server = createStudioServer({
    apiKey: process.env.OPENAI_API_KEY?.trim(),
    model: process.env.FLUX_MODEL?.trim() || 'gpt-4.1-mini',
  });
  server.listen(port, '127.0.0.1', () => console.log('CircuitFlux Studio: http://127.0.0.1:' + port));
}
