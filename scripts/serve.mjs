// Tiny static file server (no dependencies) for local development and for previewing the production headers.
//   npm run dev      serves public/ with "Cache-Control: no-store" so edits show up at once
//   npm run preview  serves public/ with the headers from vercel.json, as Vercel will send them
// PORT=9000 npm run dev  changes the port. Content types, in particular application/wasm, are set from the file extension.
import { createServer as createHttpServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

/**
 * The response headers vercel.json would add for a path. Only the source forms this project uses are understood:
 * an exact path ("/engine.wasm") and a catch-all containing "(.*)" ("/(.*)").
 */
export function headersFor(config, pathname) {
  const out = {};
  for (const rule of config?.headers ?? []) {
    const re = new RegExp('^' + rule.source.split('(.*)').map((p) => p.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&')).join('.*') + '$');
    if (re.test(pathname)) for (const h of rule.headers) out[h.key] = h.value;
  }
  return out;
}

/** @param options.config  a parsed vercel.json: send its headers instead of the development "no-store" */
export function createServer(root, { config = null } = {}) {
  return createHttpServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let rel = decodeURIComponent(url.pathname);
      if (rel.endsWith('/')) rel += 'index.html';
      const file = normalize(join(root, rel));
      if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end('forbidden'); return; }
      if (!(await stat(file)).isFile()) throw new Error('not a file');
      const body = await readFile(file);
      const headers = { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Content-Length': body.length };
      if (config) Object.assign(headers, headersFor(config, url.pathname === '/' ? '/' : rel)); else headers['Cache-Control'] = 'no-store';
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const prod = process.argv.includes('--prod');
  const config = prod ? JSON.parse(readFileSync(join(here, '..', 'vercel.json'), 'utf8')) : null;
  const port = Number(process.env.PORT ?? 8080);
  createServer(join(here, '..', 'public'), { config }).listen(port, () => console.log(`Pixel Revival${prod ? ' (vercel.json headers)' : ''}: http://localhost:${port}/`));
}
