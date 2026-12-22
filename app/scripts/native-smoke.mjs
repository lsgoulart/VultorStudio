#!/usr/bin/env node
/**
 * Ensaio nativo (S04): abre o executável de uso, sem servidor de desenvolvimento, e percorre o
 * aplicativo pela própria tela, com o núcleo Rust e o Blender reais.
 *
 * O ensaio usa só pastas descartáveis (dados e exportações) e o projeto de exemplo que acompanha o
 * aplicativo. Cliques de aprovação aqui são do implementador, em projeto descartável.
 *
 * Uso: node scripts/native-smoke.mjs [--exe <caminho>] [--evidence <pasta>] [--port <n>] [--only b|a] [--stage] [--u04] [--keep]
 *   --exe       executável a ensaiar (padrão: src-tauri/target/release/vultorstudio.exe)
 *   --evidence  pasta para capturas, registro do aplicativo e resumo em JSON
 *   --only      roda só a jornada B (ajuste) ou só a A (peça nova)
 *   --stage     copia o executável e a pasta `resources` para uma pasta nova fora do projeto e roda a
 *               cópia: o mesmo conjunto de arquivos que o instalador grava, sem instalar nada
 *   --u04       depois das jornadas, inspeciona todas as áreas nas larguras da SPEC e com zoom de 125%:
 *               capturas, contraste medido, controles sem nome, ações encobertas, sobra horizontal, teclado e texto longo
 *   --keep      não apaga as pastas descartáveis ao terminar
 *
 * Leitura de estado: o ensaio consulta `get_snapshot` pela mesma ponte da tela, só para conferir.
 * Toda mudança de estado é feita por clique ou teclado na interface.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { release, tmpdir, version as osVersion } from 'node:os';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { launchNative } from './lib/native.mjs';
import { journeyA } from './lib/native-journey-a.mjs';
import { inspectU04 } from './lib/native-u04.mjs';
import { conversationU02 } from './lib/native-u02.mjs';
import { crashD04 } from './lib/native-d04.mjs';
import { pngTextKeys, scanTree } from './lib/local-paths.mjs';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = { exe: join(appDir, 'src-tauri', 'target', 'release', 'vultorstudio.exe'), evidence: null, port: 9347, only: null, keep: false, stage: false, u04: false };
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--exe') opt.exe = resolve(args[(i += 1)]);
  else if (args[i] === '--evidence') opt.evidence = resolve(args[(i += 1)]);
  else if (args[i] === '--port') opt.port = Number(args[(i += 1)]);
  else if (args[i] === '--only') opt.only = args[(i += 1)];
  else if (args[i] === '--keep') opt.keep = true;
  else if (args[i] === '--stage') opt.stage = true;
  else if (args[i] === '--u04') opt.u04 = true;
}
if (!existsSync(opt.exe)) {
  console.error(`Executável não encontrado: ${opt.exe}`);
  process.exit(1);
}
const evidence = opt.evidence ?? mkdtempSync(join(tmpdir(), 'vultor-ensaio-evidencia-'));
mkdirSync(join(evidence, 'telas'), { recursive: true });

// Caminho com espaços e acentos, como o de um usuário real.
const sandbox = mkdtempSync(join(tmpdir(), 'VultorStudio ensaio nativo ação '));
const dataDir = join(sandbox, 'dados do estúdio');
const exportDir = join(sandbox, 'Exportações do ensaio');
mkdirSync(dataDir, { recursive: true });
mkdirSync(exportDir, { recursive: true });

const builtExe = opt.exe;
if (opt.stage) {
  // Só o que o instalador grava: o executável e a pasta de recursos.
  const stageDir = join(sandbox, 'VultorStudio instalado');
  mkdirSync(stageDir, { recursive: true });
  cpSync(builtExe, join(stageDir, 'vultorstudio.exe'));
  cpSync(join(resolve(builtExe, '..'), 'resources'), join(stageDir, 'resources'), { recursive: true });
  opt.exe = join(stageDir, 'vultorstudio.exe');
}

const REQUEST_B = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão. Preserve a pose, a câmera, os materiais e o personagem';
const REQUEST_A = '@Iris faça duas opções de estilingue de nogueira com couro azul, aro de latão e gema verde, para leitura em câmera isométrica';

const summary = {
  startedAt: new Date().toISOString(),
  mode: 'automatizado (Playwright por CDP no WebView2 do executável de uso)',
  exe: builtExe,
  ranFrom: opt.stage ? 'cópia em pasta nova fora do projeto (executável e resources, como o instalador grava)' : 'pasta de build',
  exeSha256: sha256(opt.exe),
  exeBytes: statSync(opt.exe).size,
  os: `${osVersion()} ${release()}`,
  dataDir,
  exportDir,
  steps: [],
  consoleErrors: [],
  facts: {},
  result: 'NÃO EXECUTADO',
};

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function portOpen(port) {
  return new Promise((done) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setTimeout(700);
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    for (const event of ['error', 'timeout']) socket.once(event, () => {
      socket.destroy();
      done(false);
    });
  });
}

let app = null;
let page = null;
let shotIndex = 0;

async function shot(name) {
  shotIndex += 1;
  const file = join(evidence, 'telas', `${String(shotIndex).padStart(2, '0')}-${name}.png`);
  try {
    await page.screenshot({ path: file, animations: 'disabled' });
  } catch (error) {
    console.log(`   (captura ${name} falhou: ${error.message.split('\n')[0]})`);
  }
  return file;
}

async function step(name, fn) {
  const started = Date.now();
  process.stdout.write(`• ${name} … `);
  try {
    const detail = await fn();
    const entry = { name, ok: true, seconds: Number(((Date.now() - started) / 1000).toFixed(1)), detail: detail ?? null };
    summary.steps.push(entry);
    console.log(`ok (${entry.seconds} s)`);
    return detail;
  } catch (error) {
    const message = String(error?.message ?? error).split('\n').slice(0, 12).join('\n');
    summary.steps.push({ name, ok: false, seconds: Number(((Date.now() - started) / 1000).toFixed(1)), error: message });
    console.log('FALHOU');
    console.log(message);
    if (page) await shot(`falha-${summary.steps.length}`);
    throw error;
  }
}

/** Comando de leitura pela ponte real da tela. Nunca usado para mudar estado. */
const READS = new Set(['list_projects', 'get_snapshot', 'get_report', 'get_plan', 'list_concepts']);
function read(command, payload) {
  if (!READS.has(command)) throw new Error(`o ensaio só lê estado pela ponte: ${command}`);
  return page.evaluate(([c, p]) => window.__TAURI_INTERNALS__.invoke('studio', { command: c, payload: p }), [command, payload]);
}
const snapshot = (projectId) => read('get_snapshot', { projectId });

/** Captura fora da numeração: registra uma conferência sem deslocar as capturas numeradas. */
async function extraShot(name) {
  const dir = join(evidence, 'telas-extras');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`), animations: 'disabled' });
}

async function until(what, fn, timeoutMs = 240_000, everyMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await sleep(everyMs);
  }
  throw new Error(`tempo esgotado esperando: ${what}`);
}

async function settle() {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('[aria-label$=": carregando"]')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForFunction(() => [...document.images].every((img) => img.complete), null, { timeout: 30_000 });
}

/** Toda imagem visível decodificou de verdade (bytes vindos do núcleo, não um marcador vazio). */
async function imagesDecoded(scope) {
  return scope.locator('img').evaluateAll((list) => list.filter((img) => img.offsetParent !== null).map((img) => ({ alt: img.alt, w: img.naturalWidth, h: img.naturalHeight })));
}

async function open() {
  app = await launchNative({ exe: opt.exe, port: opt.port, dataDir, env: { VULTOR_EXPORT_DIR: exportDir, BLENDER_BIN: process.env.BLENDER_BIN ?? '' }, timeoutMs: 45_000 });
  page = app.page;
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => summary.consoleErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') summary.consoleErrors.push(`console: ${message.text()}`);
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible({ timeout: 30_000 });
}

async function gotoArea(projectId, area) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/p/${projectId}/${area}`);
  const name = area.split(/[/?]/)[0];
  await expect(page.locator(`nav[aria-label="Áreas do projeto"] a[aria-current="page"][href="#/p/${projectId}/${name}"]`)).toHaveCount(1);
  await expect(page.getByText('Abrindo o projeto…')).toHaveCount(0);
}

const label = (revision) => `v${String(revision.version).padStart(2, '0')}`;

/** Blender desta máquina, para abrir a exportação como faria quem recebe a pasta. */
function blenderExe() {
  if (process.env.BLENDER_BIN && existsSync(process.env.BLENDER_BIN)) return process.env.BLENDER_BIN;
  const root = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Blender Foundation');
  if (!existsSync(root)) return null;
  return readdirSync(root).map((name) => join(root, name, 'blender.exe')).filter((file) => existsSync(file)).sort().at(-1) ?? null;
}

/** A pasta exportada não pode carregar a pasta pessoal desta máquina nem metadados de render nas imagens. */
function noLocalPaths(dir) {
  const { files, hits } = scanTree(dir);
  if (hits.length) throw new Error(`a exportação carrega caminho local desta máquina em ${hits.map((h) => `${h.file} (${h.found[0].encoding})`).join(', ')}`);
  const stamped = [];
  const walk = (folder) => {
    for (const name of readdirSync(folder)) {
      const full = join(folder, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.png') && pngTextKeys(readFileSync(full)).some((key) => ['File', 'Date', 'Time', 'Camera', 'Scene', 'Note', 'Hostname'].includes(key))) stamped.push(name);
    }
  };
  walk(dir);
  if (stamped.length) throw new Error(`imagens exportadas com metadados de render: ${stamped.join(', ')}`);
  return files;
}

/**
 * Abre o fonte e o GLB exportados num Blender separado, sem nenhum worker do aplicativo, e devolve
 * o que foi medido ali. Os arquivos exportados só são lidos.
 */
function openOutside(name, files) {
  const exe = blenderExe();
  if (!exe) throw new Error('Blender não encontrado para abrir a exportação fora do aplicativo');
  const outDir = join(evidence, 'fora-do-aplicativo', name);
  mkdirSync(outDir, { recursive: true });
  const manifest = join(outDir, 'manifest.json');
  writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, op: 'open_check', outDir, ...files }));
  const script = join(appDir, 'tests', 'blender', 'open_check.py');
  const run = spawnSync(exe, ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '41', '--python', script, '--', manifest], { encoding: 'utf8', timeout: 180_000 });
  writeFileSync(join(outDir, 'blender.log'), `${run.stdout ?? ''}\n${run.stderr ?? ''}`);
  if (run.status !== 0) throw new Error(`o Blender saiu com código ${run.status} ao abrir a exportação`);
  const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8'));
  const meshes = (report.blend?.objects ?? []).filter((o) => o.type === 'MESH' && o.bboxMm);
  const low = [0, 1, 2].map((axis) => Math.min(...meshes.map((o) => o.bboxMm.min[axis])));
  const high = [0, 1, 2].map((axis) => Math.max(...meshes.map((o) => o.bboxMm.max[axis])));
  return { report, meshes, blendDimensionsMm: meshes.length ? [0, 1, 2].map((axis) => high[axis] - low[axis]) : null };
}

async function acknowledgeAll() {
  const pending = page.getByRole('button', { name: 'Li e entendi' });
  let guard = 0;
  while ((await pending.count()) > 0 && guard < 10) {
    const before = await pending.count();
    await pending.first().click();
    await expect(pending).toHaveCount(before - 1);
    guard += 1;
  }
  return guard;
}

/** Responde às perguntas do Gestor que aparecerem (alvo e apoio), sem adivinhar por ele. */
async function answerQuestions(projectId, picks) {
  for (let round = 0; round < 4; round += 1) {
    const snap = await snapshot(projectId);
    const open = snap.thread.messages.filter((m) => m.question && !m.question.answered);
    if (!open.length) return round;
    const question = open[open.length - 1].question;
    const wanted = question.options.find((o) => picks.some((p) => p.test(`${o.label} ${o.detail ?? ''}`)));
    if (!wanted) throw new Error(`pergunta sem opção esperada: ${question.prompt} → ${question.options.map((o) => o.label).join(' | ')}`);
    const group = page.getByRole('group', { name: question.prompt });
    await group.getByRole('button', { name: new RegExp(wanted.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).first().click();
    await expect(group.getByRole('status')).toContainText('Resposta:');
  }
  throw new Error('o Gestor continuou perguntando depois de quatro respostas');
}

async function send(text) {
  const box = page.getByRole('textbox', { name: 'Mensagem para o Gestor' });
  await box.click();
  await box.fill(text);
  await box.press('Enter');
}

// ───────────────────────────── Abertura ─────────────────────────────

async function opening() {
  await step('sem servidor de desenvolvimento na porta 1420', async () => {
    if (await portOpen(1420)) throw new Error('há um servidor na porta 1420: o ensaio precisa rodar sem o Vite');
    return 'porta 1420 fechada';
  });
  await step('abrir o executável de uso', async () => {
    await open();
    const info = await page.evaluate(() => ({
      url: window.location.href,
      mock: typeof window.__vultorMock,
      tauri: typeof window.__TAURI_INTERNALS__,
      title: document.title,
      remote: performance.getEntriesByType('resource').map((r) => r.name).filter((n) => !/^(http:\/\/tauri\.localhost|https:\/\/tauri\.localhost|tauri:|ipc:|http:\/\/ipc\.localhost|blob:|data:)/.test(n)),
    }));
    if (!/^https?:\/\/tauri\.localhost\//.test(info.url)) throw new Error(`a tela veio de ${info.url}, não do pacote`);
    if (info.mock !== 'undefined') throw new Error('a ponte de teste está presente na build de uso');
    if (info.tauri !== 'object') throw new Error('a ponte nativa não está disponível');
    if (info.remote.length) throw new Error(`recursos fora do pacote: ${info.remote.join(', ')}`);
    summary.facts.origin = info.url;
    await shot('projetos-vazio');
    return info.url;
  });
  await step('lista vazia sem dados fictícios', async () => {
    await expect(page.getByRole('heading', { name: 'Nenhum projeto ainda' })).toBeVisible();
    const projects = await read('list_projects', {});
    if (projects.length) throw new Error(`a instalação nova já lista ${projects.length} projeto(s)`);
  });
}

// ───────────────────────────── Jornada B ─────────────────────────────

async function journeyB() {
  const state = {};

  await step('B · criar o projeto de exemplo pela tela', async () => {
    await page.getByRole('button', { name: 'Criar projeto de exemplo' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Nome do projeto').fill('Gnome Wars · ensaio de ajuste');
    await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
    await expect(page.locator('nav[aria-label="Áreas do projeto"]')).toBeVisible({ timeout: 60_000 });
    const projects = await read('list_projects', {});
    state.projectId = projects.find((p) => p.name === 'Gnome Wars · ensaio de ajuste')?.id;
    if (!state.projectId) throw new Error('o projeto criado não aparece na lista do núcleo');
    const snap = await until('inspeção da cena de exemplo', async () => {
      const s = await snapshot(state.projectId);
      if (s.assets[0]?.inspectionState === 'failed') throw new Error('a inspeção da cena de exemplo falhou');
      return s.assets[0]?.inspectionState === 'ready' && !s.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? s : null;
    }, 180_000);
    state.asset = snap.assets[0];
    state.sourceDigest = state.asset.sourceDigest;
    state.baseRevisionId = state.asset.head?.approvedRevisionId ?? null;
    await settle();
    await shot('b-mapa-inicial');
    return `peça ${state.asset.name}, fonte ${state.sourceDigest.slice(0, 12)}…`;
  });

  await step('conectores detectados ao abrir, sem clicar em “Testar”', async () => {
    await gotoArea(state.projectId, 'conectores');
    const snap = await until('detecção inicial dos três conectores', async () => {
      const s = await snapshot(state.projectId);
      return s.connectors.every((c) => c.status !== 'untested') ? s : null;
    }, 60_000, 500);
    const seen = [];
    for (const connector of snap.connectors) {
      const card = page.getByRole('article', { name: connector.name });
      // A tela mostra o mesmo estado que o núcleo gravou, sem ficar em "Não testado".
      await expect(card.getByText(connector.statusLabel, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
      await expect(card.getByText('Ainda não testado')).toHaveCount(0);
      if (connector.status !== 'ok' && connector.solution) await expect(card).toContainText(connector.solution.slice(0, 40));
      seen.push(`${connector.name}: ${connector.statusLabel}${connector.version ? ` ${connector.version}` : ''}`);
    }
    const blender = snap.connectors.find((c) => c.kind === 'blender');
    if (blender.status !== 'ok' || !blender.version) throw new Error(`o Blender desta máquina não foi detectado: ${blender.statusLabel}`);
    summary.facts.connectors = snap.connectors.map((c) => ({ kind: c.kind, status: c.status, version: c.version, models: c.models.length }));
    await settle();
    await shot('conectores-detectados');
    return seen.join(' · ');
  });

  await step('B · pedir a redução de 10% ao Gestor', async () => {
    await gotoArea(state.projectId, 'gestor');
    await send(REQUEST_B);
    await expect(page.locator('article.message.mine')).toHaveCount(1);
    await sleep(800);
    const answered = await answerQuestions(state.projectId, [/Estilingue|VS_Prop/i, /Empunhadura|VS_Grip|apoio/i]);
    const plan = page.getByRole('region', { name: 'Plano do Gestor' }).last();
    await expect(plan).toBeVisible({ timeout: 30_000 });
    await expect(plan).toContainText('0,90');
    const authors = await page.locator('article.message .head > b').allTextContents();
    const others = authors.filter((a) => !/Gestor|Você|Léo|Diretor/i.test(a));
    if (others.length) throw new Error(`outro autor respondeu na conversa: ${others.join(', ')}`);
    await shot('b-gestor-plano');
    return `${answered} pergunta(s) respondida(s); plano com fator 0,90`;
  });

  await step('B · Atlas ajusta, renderiza e Vega verifica (Blender real)', async () => {
    const snap = await until('primeira candidata na revisão', async () => {
      const s = await snapshot(state.projectId);
      const work = s.works.find((w) => w.kind === 'scale');
      if (work && ['failed', 'qa_failed', 'cancelled'].includes(work.state)) throw new Error(`o trabalho parou em ${work.state}: ${work.blockReason ?? ''}`);
      return work?.state === 'in_review' ? s : null;
    });
    state.work = snap.works.find((w) => w.kind === 'scale');
    state.first = snap.revisions.find((r) => r.id === state.work.currentRevisionId);
    const qa = snap.qaRuns.find((q) => q.revisionId === state.first.id);
    if (qa?.verdict !== 'pass') throw new Error(`o laudo da primeira tentativa não aprovou: ${qa?.verdict}`);
    const m = state.first.measurements;
    if (Math.abs(m.afterHeightMm - 144) > 1 || Math.abs(m.ratio - 0.9) > 0.01 || m.anchorErrorMm > 2) throw new Error(`medidas fora do esperado: ${JSON.stringify(m)}`);
    summary.facts.firstAttempt = { heightMm: m.afterHeightMm, ratio: m.ratio, anchorErrorMm: m.anchorErrorMm, vertexErrorMaxMm: m.vertexErrorMaxMm, checks: qa.checks.length };
    await gotoArea(state.projectId, 'mapa');
    await settle();
    await shot('b-mapa-decisao');
    return `altura ${m.afterHeightMm.toFixed(3)} mm, razão ${m.ratio.toFixed(6)}, apoio ${m.anchorErrorMm.toFixed(4)} mm, ${qa.checks.length} regras`;
  });

  await step('B · a decisão pendente leva ao Comparador certo', async () => {
    await page.getByRole('button', { name: /^Decisões com você: \d/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Decisões com você' });
    await dialog.getByRole('button').filter({ hasText: /Estilingue/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`#/p/${state.projectId}/comparador/${state.first.id}`));
    await settle();
  });

  await step('B · antes e depois na mesma câmera, sem alegar encaixe na mão', async () => {
    const version = label(state.first);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(version);
    await expect(page.locator('[data-pane="a"] .tag')).toContainText('A · Base');
    await expect(page.locator('[data-pane="b"] .tag')).toContainText(`B · Candidata ${version}`);
    await expect(page.getByText(/Mesma câmera, luz e exposição nas duas imagens/)).toBeVisible();
    const images = await imagesDecoded(page.locator('main.content'));
    const panes = images.filter((i) => /^(Base|Candidata)/.test(i.alt));
    if (panes.length < 2 || panes.some((i) => i.w < 64 || i.h < 64)) throw new Error(`imagens do comparador não decodificaram: ${JSON.stringify(images)}`);
    if (panes[0].w !== panes[1].w || panes[0].h !== panes[1].h) throw new Error(`as duas imagens têm tamanhos diferentes: ${JSON.stringify(panes)}`);
    await expect(page.getByRole('list', { name: 'Avisos desta versão' })).toContainText(/ponto de referência/);
    const body = await page.locator('main.content').innerText();
    if (/encaixe na mão (de Bram|do personagem) (foi )?verificado/i.test(body) && !/não foi verificado/i.test(body)) throw new Error('a tela alega encaixe verificado na mão do personagem');
    const approve = page.getByRole('button', { name: new RegExp(`^Aprovar versão ${version}`) });
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    // A/B: alternar não muda zoom nem enquadramento.
    await page.getByRole('button', { name: 'Aproximar' }).click();
    await page.getByRole('tab', { name: 'A/B' }).click();
    const fitB = page.locator('.fit[data-side="b"]');
    const boxB = await fitB.boundingBox();
    const transformB = await fitB.evaluate((el) => el.style.transform);
    await page.getByRole('tablist', { name: 'Imagem exibida' }).getByRole('tab', { name: /^A · Base/ }).click();
    const fitA = page.locator('.fit[data-side="a"]');
    const boxA = await fitA.boundingBox();
    const transformA = await fitA.evaluate((el) => el.style.transform);
    if (transformA !== transformB) throw new Error(`A/B mudou a transformação: ${transformA} ≠ ${transformB}`);
    for (const key of ['x', 'y', 'width', 'height']) if (Math.abs(boxA[key] - boxB[key]) > 0.5) throw new Error(`A/B mudou a caixa da imagem em ${key}`);
    await shot('b-comparador-ab');
    await page.getByRole('tab', { name: 'Lado a lado' }).click();
    await page.locator('[data-pane="b"]').focus();
    await page.keyboard.press('0');
    const measures = page.getByRole('table', { name: 'Antes e depois' });
    await expect(measures.getByRole('row', { name: /Altura do alvo/ }).first()).toContainText('−10,0%');
    await settle();
    await shot('b-comparador-lado-a-lado');
    return `imagens ${panes[0].w}×${panes[0].h}; aprovação travada até reconhecer o aviso`;
  });

  await step('B · marcar região e pedir ajuste: a primeira tentativa é recusada', async () => {
    const version = label(state.first);
    await page.getByRole('button', { name: 'Marcar região' }).click();
    const fit = await page.locator('.fit[data-side="b"]').boundingBox();
    await page.mouse.move(fit.x + fit.width * 0.4, fit.y + fit.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(fit.x + fit.width * 0.6, fit.y + fit.height * 0.65, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('region-box')).toBeVisible();
    await page.getByRole('button', { name: 'Concluir marcação' }).click();
    await page.getByRole('button', { name: 'Pedir ajuste' }).click();
    const dialog = page.getByRole('dialog', { name: `Pedir ajuste em ${version}` });
    await dialog.getByLabel('O que precisa mudar').fill('Ensaio: conferir a forquilha neste trecho antes de aprovar.');
    await dialog.getByRole('button', { name: /^Enviar pedido de ajuste/ }).dblclick();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    const snap = await snapshot(state.projectId);
    const entries = snap.history.filter((h) => h.revisionId === state.first.id && h.kind === 'request_changes');
    if (entries.length !== 1) throw new Error(`esperava uma decisão de ajuste, há ${entries.length}`);
    const region = entries[0].region;
    if (!region || Math.abs(region.x - 0.4) > 0.03 || Math.abs(region.w - 0.2) > 0.03) throw new Error(`região gravada fora do marcado: ${JSON.stringify(region)}`);
    const head = snap.assets.find((a) => a.id === state.asset.id).head;
    if ((head?.approvedRevisionId ?? null) !== state.baseRevisionId) throw new Error('pedir ajuste mudou a versão que vale');
    await shot('b-ajuste-pedido');
    return `região x ${region.x.toFixed(2)}, y ${region.y.toFixed(2)}, ${region.w.toFixed(2)} × ${region.h.toFixed(2)}; clique duplo gravou uma decisão`;
  });

  await step('B · nova tentativa a partir da base intacta', async () => {
    await page.getByRole('link', { name: 'Abrir na Modelagem' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${state.projectId}/modelagem/`));
    await page.getByRole('button', { name: /^Nova tentativa: / }).first().click();
    const dialog = page.getByRole('dialog', { name: /^Nova tentativa: / });
    await dialog.getByLabel('Motivo da nova tentativa (opcional)').fill('Ensaio: refazer com o mesmo fator.');
    await dialog.getByRole('button', { name: 'Nova tentativa' }).click();
    await expect(dialog).toBeHidden();
    await shot('b-modelagem-nova-tentativa');
    const snap = await until('segunda candidata na revisão', async () => {
      const s = await snapshot(state.projectId);
      const work = s.works.find((w) => w.id === state.work.id);
      if (work && ['failed', 'qa_failed', 'cancelled'].includes(work.state)) throw new Error(`o trabalho parou em ${work.state}: ${work.blockReason ?? ''}`);
      return work?.state === 'in_review' && work.currentRevisionId !== state.first.id ? s : null;
    });
    const work = snap.works.find((w) => w.id === state.work.id);
    state.second = snap.revisions.find((r) => r.id === work.currentRevisionId);
    if (state.second.attempt !== 2) throw new Error(`a segunda candidata diz tentativa ${state.second.attempt}`);
    if ((state.second.parentRevisionId ?? null) !== (state.first.parentRevisionId ?? null)) throw new Error('a segunda tentativa não saiu da mesma base da primeira');
    const m = state.second.measurements;
    if (Math.abs(m.afterHeightMm - 144) > 1) throw new Error(`a segunda tentativa mede ${m.afterHeightMm} mm: o fator foi aplicado sobre a tentativa anterior`);
    const asset = snap.assets.find((a) => a.id === state.asset.id);
    if (asset.sourceDigest !== state.sourceDigest) throw new Error('o hash da fonte mudou');
    return `tentativa 2 com ${m.afterHeightMm.toFixed(3)} mm, da mesma base; fonte com o hash original`;
  });

  await step('B · reconhecer o aviso e aprovar a segunda tentativa', async () => {
    const version = label(state.second);
    await gotoArea(state.projectId, `comparador/${state.second.id}`);
    await settle();
    const approve = page.getByRole('button', { name: new RegExp(`^Aprovar versão ${version}`) });
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    const acknowledged = await acknowledgeAll();
    if (!acknowledged) throw new Error('não havia aviso para reconhecer: o aviso sobre o apoio sumiu');
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');
    await shot('b-comparador-pronto');
    await approve.dblclick();
    await expect(page).toHaveURL(new RegExp(`#/p/${state.projectId}/biblioteca`), { timeout: 30_000 });
    const snap = await snapshot(state.projectId);
    const head = snap.assets.find((a) => a.id === state.asset.id).head;
    if (head.approvedRevisionId !== state.second.id) throw new Error('a versão aprovada não é a segunda tentativa');
    const approvals = snap.history.filter((h) => h.revisionId === state.second.id && h.kind === 'approve');
    if (approvals.length !== 1) throw new Error(`o clique duplo gravou ${approvals.length} aprovações`);
    state.approvedLock = head.lockVersion;
    await settle();
    await shot('b-biblioteca-aprovada');
    return `${version} aprovada uma única vez`;
  });

  await step('B · exportar a versão aprovada e conferir os hashes no disco', async () => {
    const version = label(state.second);
    const block = page.getByRole('region', { name: `Versões de ${state.asset.name}` });
    await block.getByRole('button', { name: `Exportar ${state.asset.name} ${version}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Exportar versão' });
    await expect(dialog.getByRole('radio', { name: /^Pasta do projeto/ })).toBeChecked();
    await dialog.getByRole('button', { name: /^Exportar/ }).click();
    const done = await until('exportação concluída', async () => {
      const s = await snapshot(state.projectId);
      const item = s.exports.find((e) => e.revisionId === state.second.id);
      if (item?.state === 'failed') throw new Error(`a cópia falhou: ${JSON.stringify(item.error ?? item)}`);
      return item?.state === 'done' ? item : null;
    }, 120_000);
    await expect(block.getByText('Exportada', { exact: true }).first()).toBeVisible();
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else files.push(full);
      }
    };
    walk(exportDir);
    const manifestFile = files.find((f) => /manifest.*\.json$/i.test(f));
    if (!manifestFile) throw new Error(`manifesto não encontrado entre ${files.length} arquivo(s) exportado(s)`);
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    const listed = manifest.files ?? [];
    if (!listed.length) throw new Error('o manifesto não lista arquivos');
    const dir = resolve(manifestFile, '..');
    for (const item of listed) {
      const actual = sha256(join(dir, item.name ?? item.path));
      if (actual !== item.sha256) throw new Error(`hash diferente em ${item.name ?? item.path}`);
    }
    state.exportFiles = files.map((f) => f.slice(exportDir.length + 1));
    summary.facts.export = { folder: dir.slice(exportDir.length + 1), files: listed.map((f) => ({ name: f.name ?? f.path, sha256: f.sha256, bytes: f.bytes })) };
    state.exportDir = dir;
    state.exportNames = listed.map((f) => f.name ?? f.path);
    await settle();
    await shot('b-biblioteca-exportada');
    return `${listed.length} arquivo(s) com hash conferido em "${summary.facts.export.folder}" (${done.destLabel ?? ''})`;
  });

  await step('B · abrir a exportação no Blender, fora do aplicativo', async () => {
    const blend = state.exportNames.find((n) => n.endsWith('.blend'));
    const glb = state.exportNames.find((n) => n.endsWith('.glb'));
    if (!blend || !glb) throw new Error(`a exportação não traz fonte e GLB: ${state.exportNames.join(', ')}`);
    const before = { blend: sha256(join(state.exportDir, blend)), glb: sha256(join(state.exportDir, glb)) };
    const outside = openOutside('jornada-b', { blend: join(state.exportDir, blend), glb: join(state.exportDir, glb) });
    const prop = outside.meshes.find((o) => o.name === 'VS_Prop');
    if (!prop) throw new Error(`o fonte exportado não tem o objeto VS_Prop: ${outside.meshes.map((o) => o.name).join(', ')}`);
    const height = Math.max(...prop.dimensionsMm);
    const expected = state.second.measurements.afterHeightMm;
    if (Math.abs(height - expected) > 0.1) throw new Error(`fora do aplicativo a peça mede ${height.toFixed(3)} mm; o laudo diz ${expected} mm`);
    if (height / 160 < 0.89 || height / 160 > 0.91) throw new Error(`razão ${(height / 160).toFixed(4)} fora de 0,89 a 0,91`);
    if (!outside.report.glb?.meshes) throw new Error('o GLB exportado não tem malha');
    if (sha256(join(state.exportDir, blend)) !== before.blend || sha256(join(state.exportDir, glb)) !== before.glb) throw new Error('abrir fora do aplicativo alterou os arquivos exportados');
    const scanned = noLocalPaths(state.exportDir);
    summary.facts.outsideB = { blender: outside.report.blender, propHeightMm: height, objects: outside.report.blend.objects.length, glbMeshes: outside.report.glb.meshes, glbTriangles: outside.report.glb.triangles, filesWithoutLocalPaths: scanned };
    return `Blender ${outside.report.blender}: VS_Prop com ${height.toFixed(3)} mm entre ${outside.report.blend.objects.length} objetos; GLB com ${outside.report.glb.meshes} malha(s) e ${outside.report.glb.triangles} triângulos; ${scanned} arquivos sem caminho local`;
  });

  await step('B · fechar o aplicativo e reabrir: tudo continua lá', async () => {
    await app.close();
    await sleep(1500);
    await open();
    await expect(page.getByRole('list', { name: 'Projetos recentes' })).toContainText('Gnome Wars · ensaio de ajuste');
    await shot('b-reaberto-projetos');
    await page.getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: /^Abrir Gnome Wars · ensaio de ajuste/ }).click();
    await expect(page.locator('nav[aria-label="Áreas do projeto"]')).toBeVisible();
    const snap = await snapshot(state.projectId);
    const asset = snap.assets.find((a) => a.id === state.asset.id);
    if (asset.head.approvedRevisionId !== state.second.id) throw new Error('a versão aprovada não sobreviveu ao reinício');
    if (asset.sourceDigest !== state.sourceDigest) throw new Error('o hash da fonte mudou depois do reinício');
    if (!snap.revisions.some((r) => r.id === state.first.id)) throw new Error('a tentativa recusada sumiu depois do reinício');
    if (!snap.exports.some((e) => e.revisionId === state.second.id && e.state === 'done')) throw new Error('a exportação sumiu depois do reinício');
    await settle();
    await shot('b-reaberto-mapa');
    await gotoArea(state.projectId, `comparador/${state.second.id}`);
    await settle();
    const panes = (await imagesDecoded(page.locator('main.content'))).filter((i) => /^(Base|Candidata|Versão)/.test(i.alt));
    if (panes.length < 2 || panes.some((i) => i.w < 64)) throw new Error('as imagens da versão aprovada não abriram depois do reinício');
    await shot('b-reaberto-comparador');
    await gotoArea(state.projectId, 'biblioteca');
    await settle();
    const block = page.getByRole('region', { name: `Versões de ${state.asset.name}` });
    await expect(block.getByText(`Versão atual: ${label(state.second)}`)).toBeVisible();
    return 'versão aprovada, tentativa recusada, exportação e imagens presentes';
  });

  await step('B · restaurar a versão anterior sem apagar as demais', async () => {
    const snapBefore = await snapshot(state.projectId);
    const previous = snapBefore.revisions.find((r) => r.id === state.baseRevisionId);
    if (!previous) return 'a peça não tinha versão aprovada anterior: nada a restaurar (registrado como não coberto)';
    const block = page.getByRole('region', { name: `Versões de ${state.asset.name}` });
    await block.getByRole('button', { name: `Restaurar ${state.asset.name} ${label(previous)}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Restaurar versão' });
    await dialog.getByRole('button', { name: 'Restaurar' }).dblclick();
    await expect(dialog).toBeHidden();
    await expect(block.getByText(`Versão atual: ${label(previous)}`)).toBeVisible();
    const snap = await snapshot(state.projectId);
    const head = snap.assets.find((a) => a.id === state.asset.id).head;
    if (head.approvedRevisionId !== previous.id) throw new Error('restaurar não trocou a versão atual');
    if (snap.revisions.length !== snapBefore.revisions.length) throw new Error('restaurar mudou a quantidade de versões');
    const restores = snap.history.filter((h) => h.kind === 'restore' && h.revisionId === previous.id);
    if (restores.length !== 1) throw new Error(`o clique duplo gravou ${restores.length} restaurações`);
    await settle();
    await shot('b-biblioteca-restaurada');
    return `${label(previous)} voltou a valer; ${snap.revisions.length} versões preservadas`;
  });

  return state;
}

// ───────────────────────────── Execução ─────────────────────────────

let failed = false;
try {
  await opening();
  if (opt.only !== 'a') await journeyB();
  if (opt.only !== 'b') {
    const reopen = async () => {
      await app.close();
      await sleep(1500);
      await open();
    };
    await journeyA({ page: () => page, step, shot, extraShot, settle, snapshot, read, until, gotoArea, send, answerQuestions, acknowledgeAll, imagesDecoded, label, summary, exportDir, sha256, REQUEST_A, reopen, openOutside, noLocalPaths });
    if (!opt.only) await conversationU02({ page: () => page, step, shot, settle, snapshot, read, until, gotoArea, summary, reopen });
    if (!opt.only) {
      const crash = async () => {
        const pid = app.pid;
        app.killHard();
        for (let i = 0; i < 80 && !app.hasExited(); i += 1) await sleep(100);
        if (!app.hasExited()) throw new Error('o processo do aplicativo não encerrou');
        try {
          await app.browser.close();
        } catch {
          // a conexão caiu junto com o processo
        }
        await sleep(1500);
        return pid;
      };
      await crashD04({ page: () => page, step, shot, settle, snapshot, read, until, gotoArea, send, answerQuestions, summary, REQUEST_B, marker: basename(sandbox).slice(-6), crash, open });
    }
  }
  if (opt.u04) await inspectU04({ page: () => page, step, settle, snapshot, read, summary, evidence });
} catch {
  failed = true;
} finally {
  if (page) {
    try {
      await shot('final');
    } catch {
      // janela já fechada
    }
  }
  if (app) await app.close();
  const logs = join(dataDir, 'logs');
  if (existsSync(logs)) cpSync(logs, join(evidence, 'registro-do-aplicativo'), { recursive: true });
  // Um passo pode passar na tela enquanto uma etapa falha por trás: linha de erro ou etapa não concluída no diário reprova o ensaio.
  summary.logErrors = [];
  if (existsSync(logs)) {
    for (const name of readdirSync(logs)) {
      for (const line of readFileSync(join(logs, name), 'utf8').split(/\r?\n/)) if (/^\S+\s+ERROR\s|\sWARN\s.*job não concluído/.test(line)) summary.logErrors.push(line.slice(0, 300));
    }
  }
  if (summary.logErrors.length) failed = true;
  // Erros de console que não vêm do aplicativo (favicon do WebView) não contam.
  summary.consoleErrors = summary.consoleErrors.filter((line) => !/favicon/i.test(line));
  if (summary.consoleErrors.length) failed = true;
  summary.finishedAt = new Date().toISOString();
  summary.result = failed ? 'FALHOU' : 'PASSOU';
  writeFileSync(join(evidence, 'native-smoke.json'), `${JSON.stringify(summary, null, 2)}\n`);
  if (!opt.keep) rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  const okSteps = summary.steps.filter((s) => s.ok).length;
  console.log(`\nEnsaio nativo: ${summary.result}. ${okSteps} de ${summary.steps.length} passos. Evidência em ${evidence}`);
  if (summary.consoleErrors.length) console.log(`Erros de console: ${summary.consoleErrors.slice(0, 5).join(' | ')}`);
  if (summary.logErrors.length) console.log(`Erros no diário do aplicativo (${summary.logErrors.length}): ${summary.logErrors.slice(0, 3).join(' | ')}`);
}
process.exit(failed ? 1 : 0);
