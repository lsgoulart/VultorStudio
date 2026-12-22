#!/usr/bin/env node
/**
 * Servidor estático somente leitura, preso a 127.0.0.1.
 * Usado pelos testes de interface para abrir o protótipo aprovado como referência visual,
 * sem copiar nem alterar a pasta original.
 *
 * Uso: node scripts/serve-static.mjs <pasta> [porta]
 */
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import process from 'node:process';

const root = resolve(process.argv[2] ?? '.');
const port = Number(process.argv[3] ?? 5184);

if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('serve-static: porta inválida. Use um número entre 1024 e 65535.');
  process.exit(1);
}
try {
  if (!statSync(root).isDirectory()) throw new Error('não é pasta');
} catch {
  console.error(`serve-static: pasta não encontrada: ${root}`);
  process.exit(1);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};

function locate(url) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(url ?? '/', 'http://127.0.0.1').pathname);
  } catch {
    return { status: 400 };
  }
  const target = resolve(join(root, normalize(pathname)));
  if (target !== root && !target.startsWith(root + sep)) return { status: 403 };
  try {
    const info = statSync(target);
    if (info.isDirectory()) {
      const index = join(target, 'index.html');
      return statSync(index).isFile() ? { status: 200, file: index } : { status: 404 };
    }
    return info.isFile() ? { status: 200, file: target } : { status: 404 };
  } catch {
    return { status: 404 };
  }
}

const server = createServer((request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  const found = locate(request.url);
  if (found.status !== 200) {
    response.writeHead(found.status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(String(found.status));
    return;
  }
  response.writeHead(200, {
    'Content-Type': TYPES[extname(found.file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') response.end();
  else createReadStream(found.file).pipe(response);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`serve-static: ${root} em http://127.0.0.1:${port}/ (somente leitura)`);
});
