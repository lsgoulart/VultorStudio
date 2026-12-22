// Abre o executável de uso uma vez com a pasta de dados padrão (sem VULTOR_DATA_DIR), como o primeiro
// duplo clique do diretor: confere a lista vazia, guarda a captura e o diário, fecha e apaga só o que
// esta abertura criou na pasta de dados (a pasta EBWebView, cache do WebView2, fica como estava).
// Uso: node primeira_abertura.mjs <pasta app> <pasta de saída nova>
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [appArg, outArg] = process.argv.slice(2);
const appDir = resolve(appArg);
const outDir = resolve(outArg);
if (existsSync(outDir)) throw new Error('a pasta de saída já existe');
if (process.env.VULTOR_DATA_DIR) throw new Error('VULTOR_DATA_DIR está definido: esta conferência é da pasta padrão');
mkdirSync(outDir, { recursive: true });

const { launchNative } = await import(pathToFileURL(join(appDir, 'scripts', 'lib', 'native.mjs')).href);
const exe = join(appDir, 'src-tauri', 'target', 'release', 'vultorstudio.exe');
const dataDir = join(process.env.LOCALAPPDATA, 'br.vultor.studio');
const documents = join(process.env.USERPROFILE, 'Documents', 'VultorStudio');
const before = existsSync(dataDir) ? readdirSync(dataDir).sort() : [];
const documentsBefore = existsSync(documents);
const exeBefore = statSync(exe).mtimeMs;

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]));
const report = { checkedAt: new Date().toISOString(), exeSha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), dataDir: '%LOCALAPPDATA%\\br.vultor.studio', before, checks: {} };

const app = await launchNative({ exe, port: 9333 });
try {
  const page = app.page;
  await page.getByRole('heading', { name: 'Nenhum projeto ainda' }).waitFor({ state: 'visible', timeout: 30_000 });
  report.checks.emptyHeading = true;
  const projects = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('studio', { command: 'list_projects', payload: {} }));
  report.checks.projects = projects.length;
  const info = await page.evaluate(() => ({ url: window.location.href, mock: typeof window.__vultorMock, title: document.title }));
  report.checks.origin = info.url;
  report.checks.testBridge = info.mock;
  // A detecção dos conectores roda ao abrir; esperar o Blender responder antes de fechar.
  await sleep(6000);
  await page.screenshot({ path: join(outDir, 'projetos-pasta-padrao.png'), animations: 'disabled' });
} finally {
  await app.close();
}
await sleep(1500);

const after = readdirSync(dataDir).sort();
const created = after.filter((name) => !before.includes(name));
report.after = after;
report.created = created;
report.createdFiles = created.flatMap((name) => {
  const full = join(dataDir, name);
  return statSync(full).isDirectory() ? walk(full).map((file) => relative(dataDir, file).replaceAll('\\', '/')) : [name];
});
const log = created.flatMap((name) => (statSync(join(dataDir, name)).isDirectory() ? walk(join(dataDir, name)) : [join(dataDir, name)])).find((file) => file.endsWith('vultorstudio.log'));
if (log) {
  copyFileSync(log, join(outDir, 'vultorstudio.log'));
  const lines = readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean);
  report.checks.logLines = lines.length;
  report.checks.logStarted = lines.some((line) => line.includes('VultorStudio iniciado'));
  report.checks.logErrors = lines.filter((line) => /^\S+\s+ERROR\s|\sWARN\s.*job não concluído/.test(line));
  report.checks.blender = lines.find((line) => /blender/i.test(line))?.replace(/^\S+\s+/, '').slice(0, 200) ?? null;
}
report.checks.documentsFolderCreated = !documentsBefore && existsSync(documents);
report.checks.exeUntouched = statSync(exe).mtimeMs === exeBefore;

// Volta a pasta de dados ao estado anterior: apaga só as entradas que esta abertura criou.
for (const name of created) rmSync(join(dataDir, name), { recursive: true, force: true });
report.restored = JSON.stringify(readdirSync(dataDir).sort()) === JSON.stringify(before);

const ok = report.checks.emptyHeading && report.checks.projects === 0 && report.checks.testBridge === 'undefined' && /^https?:\/\/tauri\.localhost\//.test(report.checks.origin) &&
  report.checks.logStarted === true && report.checks.logErrors.length === 0 && report.checks.exeUntouched && report.restored && !report.checks.documentsFolderCreated;
report.result = ok ? 'PASSOU' : 'FALHOU';
writeFileSync(join(outDir, 'primeira-abertura.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Primeira abertura na pasta padrão: ${report.result}. Criado e removido: ${created.join(', ') || 'nada'}. Projetos: ${report.checks.projects}.`);
process.exit(ok ? 0 : 1);
