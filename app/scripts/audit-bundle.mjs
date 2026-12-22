#!/usr/bin/env node
/**
 * Auditoria do pacote (critério S02): capabilities, CSP, executável, recursos e, se informado, o diário.
 *
 * Uso: node scripts/audit-bundle.mjs <pasta do app> [--log <arquivo de log>] [--forbid <texto>]...
 *                                    [--positive-control <binário de teste>] [--out <relatorio.json>]
 *   <pasta do app>       pasta com `vultorstudio.exe` e `resources/` (instalação ou `src-tauri/target/release`)
 *   --log                diário gravado pelo app em um uso real; não pode conter os textos de `--forbid`
 *   --forbid             texto privado usado no teste (prompt, nome de projeto) que não pode aparecer no diário
 *   --positive-control   binário compilado COM estímulos de teste: a marca tem de ser achada nele,
 *                        o que prova que a busca funciona
 *
 * Sai com código 1 e lista cada achado quando algo reprova. Achados informativos não reprovam.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { zstdCompressSync } from 'node:zlib';
import { needles, pngTextKeys, scanBytes } from './lib/local-paths.mjs';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
let bundleDir = null;
let logFile = null;
let control = null;
let outFile = null;
const forbidInLog = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--log') logFile = resolve(args[(i += 1)]);
  else if (args[i] === '--forbid') forbidInLog.push(args[(i += 1)]);
  else if (args[i] === '--positive-control') control = resolve(args[(i += 1)]);
  else if (args[i] === '--out') outFile = resolve(args[(i += 1)]);
  else bundleDir = resolve(args[i]);
}
if (!bundleDir || !existsSync(join(bundleDir, 'vultorstudio.exe'))) {
  console.error('Informe a pasta que contém vultorstudio.exe e resources/.');
  process.exit(1);
}

const findings = [];
const notes = [];
const fail = (area, detail) => findings.push({ area, detail });
const note = (area, detail) => notes.push({ area, detail });

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Procura um texto em UTF-8 e em UTF-16LE, como o Windows guarda cadeias largas. */
function has(buffer, text) {
  return buffer.includes(Buffer.from(text, 'utf8')) || buffer.includes(Buffer.from(text, 'utf16le'));
}

// ───────────── 1. Capabilities ─────────────
const ALLOWED_PERMISSIONS = new Set(['core:app:allow-version', 'core:event:allow-listen', 'core:event:allow-unlisten', 'core:window:allow-set-title']);
const capDir = join(appDir, 'src-tauri', 'capabilities');
const capabilities = readdirSync(capDir).filter((n) => n.endsWith('.json'));
for (const name of capabilities) {
  const cap = JSON.parse(readFileSync(join(capDir, name), 'utf8'));
  for (const permission of cap.permissions ?? []) {
    const id = typeof permission === 'string' ? permission : permission.identifier;
    if (!ALLOWED_PERMISSIONS.has(id)) fail('capabilities', `${name}: permissão fora da lista aceita: ${id}`);
  }
  if (cap.remote) fail('capabilities', `${name}: capability aberta a origem remota`);
  if (JSON.stringify(cap.windows ?? []) !== JSON.stringify(['main'])) fail('capabilities', `${name}: janelas diferentes de ["main"]`);
}
if (!capabilities.length) fail('capabilities', 'nenhuma capability encontrada');

// ───────────── 2. CSP e configuração ─────────────
const conf = JSON.parse(readFileSync(join(appDir, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const csp = conf.app?.security?.csp ?? '';
const directives = Object.fromEntries(
  String(csp)
    .split(';')
    .map((d) => d.trim().split(/\s+/))
    .filter((d) => d[0])
    .map(([name, ...values]) => [name, values]),
);
const expectCsp = (name, check, why) => {
  if (!directives[name] || !check(directives[name])) fail('csp', `${name}: ${why} (atual: ${(directives[name] ?? []).join(' ') || 'ausente'})`);
};
expectCsp('default-src', (v) => v.join(' ') === "'self'", "deve ser só 'self'");
expectCsp('script-src', (v) => v.join(' ') === "'self'", "deve ser só 'self', sem inline nem eval");
expectCsp('connect-src', (v) => v.every((x) => x === 'ipc:' || x === 'http://ipc.localhost'), 'só o IPC do Tauri');
expectCsp('object-src', (v) => v.join(' ') === "'none'", "deve ser 'none'");
expectCsp('base-uri', (v) => v.join(' ') === "'none'", "deve ser 'none'");
expectCsp('form-action', (v) => v.join(' ') === "'none'", "deve ser 'none'");
for (const [name, values] of Object.entries(directives)) {
  for (const value of values) {
    if (/^https?:/i.test(value) && value !== 'http://ipc.localhost') fail('csp', `${name}: origem remota ${value}`);
    if (value === "'unsafe-eval'") fail('csp', `${name}: unsafe-eval`);
    if (value === '*') fail('csp', `${name}: curinga`);
  }
}
if (conf.app?.withGlobalTauri) fail('config', 'withGlobalTauri ligado');
if ((conf.plugins && Object.keys(conf.plugins).length) || conf.app?.security?.assetProtocol?.enable) fail('config', 'plugin ou protocolo de arquivos exposto ao webview');

// ───────────── 3. Executável ─────────────
const exePath = join(bundleDir, 'vultorstudio.exe');
const exe = readFileSync(exePath);
const SENTINELS = [
  { text: 'VULTOR_FAULT_INJECTION_BUILD', why: 'estímulos de falha de teste compilados no binário' },
  { text: '__VULTOR_MOCK_BRIDGE__', why: 'ponte de teste da interface' },
  { text: 'tests/e2e/mock', why: 'caminho da ponte de teste' },
  { text: 'Simular falha', why: 'controle de falha simulada do protótipo' },
];
for (const { text, why } of SENTINELS) {
  if (has(exe, text)) fail('executável', `${why}: “${text}”`);
}
if (control) {
  const controlBytes = readFileSync(control);
  if (has(controlBytes, 'VULTOR_FAULT_INJECTION_BUILD')) note('controle positivo', `a marca dos estímulos de teste foi achada em ${relative(appDir, control)}: a busca funciona`);
  else fail('controle positivo', `a marca não foi achada em ${control}: a busca não prova nada`);
}
const projectRoot = resolve(appDir, '..');
const DEV_PATHS = [
  { text: projectRoot, why: 'caminho da pasta de desenvolvimento' },
  { text: projectRoot.split(sep).join('/'), why: 'caminho da pasta de desenvolvimento' },
  { text: homedir(), why: 'pasta pessoal de quem compilou' },
  { text: homedir().split(sep).join('/'), why: 'pasta pessoal de quem compilou' },
];
for (const { text, why } of DEV_PATHS) {
  if (has(exe, text)) fail('executável', `${why} embutido no binário`);
}
if (has(exe, 'localhost:1420')) note('executável', 'o endereço de desenvolvimento (localhost:1420) aparece como texto de configuração; a build de uso não o abre');
for (const dll of ['VCRUNTIME140', 'MSVCP140']) {
  if (has(exe, `${dll}.dll`) || has(exe, `${dll.toLowerCase()}.dll`)) fail('executável', `depende de ${dll}.dll, que não vem com a instalação`);
}
const SECRET_PATTERNS = [
  { re: /sk-[A-Za-z0-9]{32,}/, why: 'chave no formato sk-' },
  { re: /AKIA[0-9A-Z]{16}/, why: 'chave de acesso AWS' },
  { re: /gh[pousr]_[A-Za-z0-9]{36}/, why: 'token do GitHub' },
  { re: /xox[baprs]-[A-Za-z0-9-]{10,}/, why: 'token do Slack' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, why: 'chave privada' },
];
function scanSecrets(label, buffer) {
  const text = buffer.toString('latin1');
  for (const { re, why } of SECRET_PATTERNS) {
    const hit = re.exec(text);
    if (hit) fail('segredos', `${label}: ${why}`);
  }
}
scanSecrets('vultorstudio.exe', exe);

// ───────────── 4. Recursos ─────────────
const resourcesDir = join(bundleDir, 'resources');
const EXPECTED = [/^README\.txt$/, /^art\/comfy\.workflow\.json$/, /^blender\/[a-z_]+\.py$/, /^fixtures\/estilingue_exemplo\.(blend|json|png)$/];
const REQUIRED = ['art/comfy.workflow.json', 'blender/inspect.py', 'blender/scale.py', 'blender/qa_scale.py', 'blender/render.py', 'blender/build_slingshot.py', 'blender/qa_create.py', 'blender/probe.py', 'fixtures/estilingue_exemplo.blend', 'fixtures/estilingue_exemplo.json'];
if (!existsSync(resourcesDir)) {
  fail('recursos', 'pasta resources/ ausente ao lado do executável');
} else {
  const files = walk(resourcesDir).map((f) => relative(resourcesDir, f).split(sep).join('/'));
  // A busca por caminho local abre .blend comprimido e lê texto em UTF-8 e UTF-16. Antes de confiar
  // nela, um controle: um bloco comprimido com a pasta pessoal desta máquina tem de ser achado.
  const planted = zstdCompressSync(Buffer.from(`BLENDER ${'x'.repeat(64)} ${needles()[0]}\\Documentos ${'y'.repeat(64)}`, 'latin1'));
  if (scanBytes(planted).length) note('controle positivo', 'um caminho local plantado em bloco comprimido foi achado: a busca nos recursos funciona');
  else fail('controle positivo', 'a busca não achou um caminho local plantado em bloco comprimido');
  const mask = (text) => needles().reduce((out, needle) => out.split(needle).join('<pasta do usuário>'), text);
  for (const file of files) {
    if (!EXPECTED.some((re) => re.test(file))) fail('recursos', `arquivo inesperado no pacote: ${file}`);
    const bytes = readFileSync(join(resourcesDir, file));
    scanSecrets(`resources/${file}`, bytes);
    for (const hit of scanBytes(bytes).slice(0, 1)) fail('recursos', `${file}: caminho local de quem compilou embutido no arquivo (${hit.encoding}): ${mask(hit.excerpt).slice(0, 110)}`);
    if (file.endsWith('.png')) {
      const keys = pngTextKeys(bytes).filter((key) => ['File', 'Date', 'Time', 'Camera', 'Scene', 'Note', 'Hostname'].includes(key));
      if (keys.length) fail('recursos', `${file}: metadados de render gravados na imagem (${keys.join(', ')})`);
    }
    if (!file.endsWith('.blend') && !file.endsWith('.png')) {
      const text = bytes.toString('utf8');
      const urls = text.match(/https?:\/\/[^\s"'`<>()\\,;]+/g) ?? [];
      for (const url of urls) {
        if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) fail('recursos', `${file}: URL remota ${url}`);
      }
      for (const { text: devPath, why } of DEV_PATHS) {
        if (text.includes(devPath)) fail('recursos', `${file}: ${why}`);
      }
    }
  }
  for (const needed of REQUIRED) {
    if (!files.includes(needed)) fail('recursos', `recurso obrigatório ausente: ${needed}`);
  }
  note('recursos', `${files.length} arquivos, todos na lista esperada`);
}
const extras = readdirSync(bundleDir).filter((n) => /\.(pdb|env|pem|key|log)$/i.test(n));
for (const name of extras) note('pacote', `arquivo auxiliar ao lado do executável: ${name}`);

// ───────────── 5. Diário de um uso real ─────────────
if (logFile) {
  if (!existsSync(logFile)) {
    fail('diário', `arquivo não encontrado: ${logFile}`);
  } else {
    const log = readFileSync(logFile);
    if (log.length > 5 * 1024 * 1024 + 64 * 1024) fail('diário', `passou do teto de tamanho: ${log.length} bytes`);
    scanSecrets('diário', log);
    for (const text of forbidInLog) {
      if (has(log, text)) fail('diário', `texto privado do teste apareceu no diário: “${text}”`);
    }
    note('diário', `${log.length} bytes, sem os ${forbidInLog.length} textos privados procurados`);
  }
}

const report = { bundleDir, exeBytes: exe.length, capabilities, csp, findings, notes, checkedAt: new Date().toISOString() };
if (outFile) writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
for (const { area, detail } of notes) console.log(`nota   ${area}: ${detail}`);
for (const { area, detail } of findings) console.log(`REPROVA ${area}: ${detail}`);
console.log(findings.length ? `Auditoria do pacote: ${findings.length} achado(s).` : 'Auditoria do pacote: nenhum achado.');
process.exit(findings.length ? 1 : 0);
