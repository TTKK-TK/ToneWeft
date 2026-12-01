import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const mimes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};
const server = createServer(async (req, res) => {
  try {
    if (!['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      return res.end();
    }
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const path = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
    if (
      !/^(?:index\.html|style\.css|mark\.svg|(?:web|core)\/[a-z][\w-]*\.mjs|assets\/(?:demo\.(?:wav|json)|demo-filtered\.wav)|docs\/[\w-]+\.png)$/.test(
        path
      )
    )
      throw Error();
    const bytes = await readFile(resolve(root, path)),
      type = mimes[extname(path)];
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': bytes.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
});
server.listen(Number(process.env.PORT || 4178), '127.0.0.1', () =>
  console.log('ToneWeft: http://127.0.0.1:' + server.address().port)
);
