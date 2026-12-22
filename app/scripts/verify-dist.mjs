#!/usr/bin/env node
/**
 * Verifica a build de uso (`dist/`):
 *  - não contém a ponte de teste (sentinela, caminho) nem controles de falha simulada;
 *  - não contém URL remota. Só são aceitos os endereços internos do Tauri,
 *    os namespaces do W3C e as URLs do texto da licença OFL da fonte Inter.
 *
 * Uso: node scripts/verify-dist.mjs [pasta]   (padrão: ./dist)
 * Sai com código 1 e lista cada ocorrência quando algo é encontrado.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const distDir = resolve(process.argv[2] ?? join(appDir, 'dist'));

const FORBIDDEN = [
  { token: '__VULTOR_MOCK_BRIDGE__', why: 'sentinela da ponte de teste' },
  { token: 'tests/e2e/mock', why: 'caminho da ponte de teste' },
  { token: 'tests\\e2e\\mock', why: 'caminho da ponte de teste' },
  { token: 'mock/bridge', why: 'caminho da ponte de teste' },
  { token: 'Simular falha', why: 'controle de falha simulada do protótipo' },
];

/** Prefixos aceitos em qualquer arquivo. */
const ALLOWED_PREFIXES = ['http://ipc.localhost', 'http://tauri.localhost', 'http://www.w3.org/'];

/** URLs aceitas só dentro do texto de licença da fonte. */
const LICENSE_FILE = 'licenses/Inter-OFL.txt';
const LICENSE_URLS = ['https://scripts.sil.org/OFL', 'https://github.com/rsms/inter'];

const URL_PATTERN = /https?:\/\/[^\s"'`<>()\\,;]*/g;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function context(text, index, length) {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  return text.slice(start, end).replace(/\s+/g, ' ');
}

function isAllowedUrl(url, file) {
  if (ALLOWED_PREFIXES.some((prefix) => url === prefix || url.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))) return 'interna';
  if (file === LICENSE_FILE && LICENSE_URLS.some((allowed) => url === allowed || url.startsWith(`${allowed}/`))) return 'licença';
  return null;
}

let files;
try {
  if (!statSync(distDir).isDirectory()) throw new Error('não é pasta');
  files = walk(distDir);
} catch {
  console.error(`verify-dist: pasta de build não encontrada: ${distDir}`);
  console.error('Rode "npm run build" antes.');
  process.exit(1);
}

const problems = [];
const accepted = { interna: 0, licença: 0 };
const names = files.map((full) => relative(distDir, full).split(sep).join('/'));

if (!names.includes('index.html')) problems.push({ file: '(build)', what: 'index.html ausente', where: '' });
if (!names.includes(LICENSE_FILE)) problems.push({ file: '(build)', what: `licença da fonte ausente: ${LICENSE_FILE}`, where: '' });

for (let i = 0; i < files.length; i += 1) {
  const file = names[i];
  // latin1 preserva cada byte: a busca por tokens ASCII funciona em texto e em binário.
  const text = readFileSync(files[i]).toString('latin1');

  for (const { token, why } of FORBIDDEN) {
    const needle = Buffer.from(token, 'utf8').toString('latin1');
    let at = text.indexOf(needle);
    while (at !== -1) {
      problems.push({ file, what: `${why}: "${token}"`, where: context(text, at, needle.length) });
      at = text.indexOf(needle, at + needle.length);
    }
  }

  for (const match of text.matchAll(URL_PATTERN)) {
    const url = match[0].replace(/[.:]+$/, '');
    const kind = isAllowedUrl(url, file);
    if (kind) accepted[kind] += 1;
    else problems.push({ file, what: `URL não permitida: ${url}`, where: context(text, match.index, match[0].length) });
  }
}

if (problems.length) {
  console.error(`verify-dist: ${problems.length} problema(s) em ${distDir}`);
  for (const p of problems) {
    console.error(`  ✗ ${p.file}: ${p.what}`);
    if (p.where) console.error(`      … ${p.where} …`);
  }
  process.exit(1);
}

console.log(`verify-dist: OK. ${files.length} arquivo(s) verificados em ${distDir}`);
console.log(`  sem ponte de teste, sem "Simular falha", sem URL remota`);
console.log(`  URLs aceitas: ${accepted.interna} interna(s) (Tauri e namespaces W3C), ${accepted['licença']} no texto da licença OFL`);
