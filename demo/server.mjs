import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = path.join(__dirname, 'index.html');
const ASSETS_DIR = path.join(__dirname, 'assets');
const PORT = Number(process.env.PORT ?? 4321);
const HOST = '127.0.0.1';

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

async function handleProxy(req, res, url) {
  const targetOriginRaw = req.headers['x-tether-origin'];
  if (!targetOriginRaw || typeof targetOriginRaw !== 'string') {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing X-Tether-Origin header' }));
    return;
  }

  let base;
  try {
    base = new URL(targetOriginRaw.trim());
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      throw new Error('Only http:// and https:// origins are allowed');
    }
  } catch (err) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: `Invalid X-Tether-Origin: ${err instanceof Error ? err.message : String(err)}` }));
    return;
  }

  const upstreamPath = url.pathname.replace(/^\/proxy/, '') || '/';
  const upstreamUrl = new URL(upstreamPath + url.search, base);

  const forwardHeaders = new Headers();
  forwardHeaders.set('user-agent', 'tether-demo-studio/0.1');
  if (req.headers.authorization) {
    forwardHeaders.set('authorization', req.headers.authorization);
  }
  if (req.headers['content-type']) {
    forwardHeaders.set('content-type', req.headers['content-type']);
  }
  if (req.headers.accept) {
    forwardHeaders.set('accept', req.headers.accept);
  }

  const method = req.method || 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await readBody(req) : undefined;

  try {
    const started = Date.now();
    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method,
        headers: forwardHeaders,
        body,
      });
    } catch (firstErr) {
      // macOS/Node often resolves `localhost` to ::1 while `cf dev` / wrangler binds IPv4 127.0.0.1.
      if (upstreamUrl.hostname === 'localhost') {
        const ipv4Url = new URL(upstreamUrl.toString());
        ipv4Url.hostname = '127.0.0.1';
        upstreamRes = await fetch(ipv4Url, {
          method,
          headers: forwardHeaders,
          body,
        });
      } else {
        throw firstErr;
      }
    }
    const elapsedMs = Date.now() - started;
    const resBuf = Buffer.from(await upstreamRes.arrayBuffer());
    const contentType = upstreamRes.headers.get('content-type') || 'application/octet-stream';

    res.writeHead(upstreamRes.status, {
      'content-type': contentType,
      'x-proxy-elapsed-ms': String(elapsedMs),
      'cache-control': 'no-store',
    });
    res.end(resBuf);
  } catch (err) {
    const detail =
      err && typeof err === 'object' && 'cause' in err && err.cause
        ? `${err.message} (${err.cause.code || err.cause.message || String(err.cause)})`
        : err instanceof Error
          ? err.message
          : String(err);
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: `Failed to reach ${upstreamUrl.origin}: ${detail}`,
      }),
    );
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (url.pathname === '/proxy' || url.pathname.startsWith('/proxy/')) {
    await handleProxy(req, res, url);
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
    const filename = url.pathname.slice('/assets/'.length);
    if (!/^[a-zA-Z0-9._-]+\.(png|jpe?g|webp)$/i.test(filename)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    try {
      const data = await fs.readFile(path.join(ASSETS_DIR, filename));
      const ext = path.extname(filename).toLowerCase();
      const ct = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.writeHead(200, {
        'content-type': ct,
        'cache-control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Asset not found');
    }
    return;
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    try {
      const html = await fs.readFile(INDEX_PATH);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`Failed to read demo/index.html: ${err instanceof Error ? err.message : String(err)}`);
    }
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, HOST, () => {
  console.log(`tether ⊩ Demo Studio listening at http://${HOST}:${PORT}/`);
  console.log('Local-only mode: proxies /proxy/* to your configured Tether Worker with zero CORS issues.');
});
