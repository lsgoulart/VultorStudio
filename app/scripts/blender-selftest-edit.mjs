// VultorStudio · autoteste dos workers Blender do caminho de edição (probe, inspect, scale, qa_scale).
//
// Uso:   node scripts/blender-selftest-edit.mjs <outDir> [--write-example]
// Blender vem de BLENDER_BIN ou da instalação padrão. <outDir> precisa ser uma pasta nova.
// Imprime uma linha por cenário, sai com código diferente de zero se alguma asserção falhar e
// grava toda a evidência em <outDir>: manifestos, laudos, .blend, .glb, PNG, summary.json e hashes.sha256.
// --write-example regenera o exemplo empacotado em src-tauri/resources/fixtures antes de conferi-lo.
// Só usa a biblioteca padrão do Node.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pngTextKeys, scanBytes } from './lib/local-paths.mjs';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKERS = path.join(APP, 'src-tauri', 'resources', 'blender');
const SHIPPED = path.join(APP, 'src-tauri', 'resources', 'fixtures');
const STIMULI = path.join(APP, 'tests', 'blender');
const BLENDER = process.env.BLENDER_BIN || 'C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe';
const LIMITS = { ratioTol: 0.01, anchorMm: 2.0, vertexMm: 2.0, glbMm: 0.1 };
const RULES = ['scale.ratio', 'anchor.displacement', 'geometry.vertex_error', 'topology.preserved', 'uv.preserved',
  'materials.preserved', 'protected.objects', 'camera.preserved', 'lights.preserved', 'pose.frame', 'mesh.integrity',
  'glb.roundtrip'];
const VARIANTS = ['sling_calibration', 'lantern_offset', 'two_candidates', 'fused', 'deformed', 'animated', 'impediments', 'textured', 'hidden_copy'];
const EXAMPLE = {
  blend: path.join(SHIPPED, 'estilingue_exemplo.blend'),
  json: path.join(SHIPPED, 'estilingue_exemplo.json'),
  png: path.join(SHIPPED, 'estilingue_exemplo.png'),
};
const SLING = { target: 'VS_Prop', anchor: { kind: 'object', name: 'VS_Grip' } };
const LANTERN = { target: 'VS_Lantern', anchor: { kind: 'object', name: 'VS_Lantern_Grip' } };

const args = process.argv.slice(2);
const WRITE_EXAMPLE = args.includes('--write-example');
const outArg = args.find((arg) => !arg.startsWith('--'));
if (!outArg) {
  console.error('Uso: node scripts/blender-selftest-edit.mjs <outDir> [--write-example]');
  process.exit(2);
}
const OUT = path.resolve(outArg);
if (fs.existsSync(OUT) && fs.readdirSync(OUT).length) {
  console.error(`A pasta de evidência precisa ser nova: ${OUT}`);
  process.exit(2);
}
if (!fs.existsSync(BLENDER)) {
  console.error(`Blender não encontrado em ${BLENDER}. Defina BLENDER_BIN.`);
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- utilidades

const startedAt = new Date().toISOString();
const results = [];
let blenderRuns = 0;

const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rel = (file) => path.relative(OUT, file).split(path.sep).join('/');
const fixture = (variant) => path.join(OUT, 'fixtures', variant, `${variant}.blend`);
const failed = (report) => report.checks.filter((item) => item.verdict !== 'pass').map((item) => item.id);
const rule = (report, id) => report.checks.find((item) => item.id === id);
const num = (value, digits = 6) => (typeof value === 'number' ? value.toFixed(digits) : String(value));

function copyInto(dir, source, name) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, name);
  fs.copyFileSync(source, target);
  return target;
}

function pngSize(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes: bytes.length };
}

// Roda um worker em processo próprio. `rawFactor` troca o fator por um literal que o JSON.stringify não escreve.
function runWorker(dir, script, fields, rawFactor) {
  fs.mkdirSync(dir, { recursive: true });
  let text = JSON.stringify({ schemaVersion: 1, ...fields, outDir: dir }, null, 1);
  if (rawFactor !== undefined) text = text.replace('"__RAW__"', rawFactor);
  const manifest = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifest, text);
  const run = spawnSync(BLENDER, ['--background', '--factory-startup', '--disable-autoexec', '--threads', '8',
    '--python-exit-code', '41', '--python', script, '--', manifest],
  { encoding: 'utf8', windowsHide: true, timeout: 600000, maxBuffer: 256 * 1024 * 1024 });
  if (run.error) throw run.error;
  blenderRuns += 1;
  fs.writeFileSync(path.join(dir, 'blender.log'), `${run.stdout ?? ''}${run.stderr ?? ''}`);
  const reportFile = path.join(dir, 'report.json');
  const report = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : null;
  return { status: run.status, report, dir };
}

const worker = (name) => path.join(WORKERS, name);
const makeFixture = (dir, variant, fileName) => runWorker(dir, path.join(STIMULI, 'make_fixture.py'), { op: 'make_fixture', variant, fileName });
const mutate = (dir, scene, target, mutation, extra = {}) => runWorker(dir, path.join(STIMULI, 'mutate.py'), { op: 'mutate', scene, target, fileName: 'mutated.blend', mutation, ...extra });
const inspect = (dir, scene, thumbnails = false) => runWorker(dir, worker('inspect.py'), { op: 'inspect', scene, thumbnails, thumbSize: 256, samples: 16 });
const scale = (dir, scene, spec, factor, rawFactor) => runWorker(dir, worker('scale.py'), { op: 'scale_about_anchor', scene, target: spec.target, anchor: spec.anchor, factor }, rawFactor);
const qa = (dir, base, candidate, glb, spec, factor, limits = LIMITS) => runWorker(dir, worker('qa_scale.py'), { op: 'qa_scale', base, candidate, glb, target: spec.target, anchor: spec.anchor, factor, limits });
const render = (dir, scene, samples = 24) => runWorker(dir, worker('render.py'), { op: 'render_views', scene, samples, views: [{ name: 'camera', kind: 'scene_camera', width: 512, height: 512 }] });

function scenario(id, title, body) {
  const failures = [];
  const measurements = {};
  let assertions = 0;
  const t = {
    dir: path.join(OUT, id),
    m: measurements,
    ok(condition, message) {
      assertions += 1;
      if (!condition) failures.push(message);
      return Boolean(condition);
    },
    near(value, expected, tolerance, label) {
      return this.ok(typeof value === 'number' && Math.abs(value - expected) <= tolerance, `${label}: ${value}, esperado ${expected} ± ${tolerance}`);
    },
    // Worker terminou bem e aceitou o pedido. Sem isso o cenário não tem como continuar.
    must(run, label) {
      assertions += 1;
      if (run.status !== 0 || !run.report || run.report.ok !== true) {
        throw new Error(`${label}: saída ${run.status}, laudo ${run.report ? JSON.stringify(run.report.error) : 'ausente'} (${rel(run.dir)})`);
      }
      return run.report;
    },
    // Recusa de domínio legível: saída 0, ok=false, código esperado e nenhuma candidata gravada.
    refused(run, code, label) {
      const report = run.report;
      this.ok(run.status === 0 && report && report.ok === false, `${label}: esperava recusa de domínio, saída ${run.status}`);
      this.ok(report && report.error && report.error.code === code, `${label}: código ${report && report.error && report.error.code}, esperado ${code}`);
      this.ok(report && report.error && typeof report.error.message === 'string' && report.error.message.length > 0, `${label}: recusa sem mensagem`);
      this.ok(!fs.existsSync(path.join(run.dir, 'candidate.blend')) && !fs.existsSync(path.join(run.dir, 'candidate.glb')), `${label}: candidata gravada apesar da recusa`);
      return report;
    },
    // Falha técnica: saída diferente de zero e nenhum laudo. Nunca aprovação.
    crashed(run, label) {
      this.ok(run.status !== 0, `${label}: esperava saída diferente de zero, veio ${run.status}`);
      this.ok(run.report === null, `${label}: não deveria existir laudo`);
      this.ok(!(run.report && run.report.verdict === 'pass'), `${label}: aprovou`);
    },
    unchanged(file, hash, label) {
      return this.ok(sha256(file) === hash, `arquivo base alterado depois de ${label}`);
    },
  };
  let line = '';
  try {
    line = body(t) || '';
  } catch (error) {
    failures.push(`interrompido: ${error.message}`);
  }
  const pass = failures.length === 0;
  results.push({ id, title, pass, assertions, failures, measurements });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id.padEnd(4)} ${title}${pass && line ? ` · ${line}` : ''}`);
  for (const failure of failures) console.log(`        falhou: ${failure}`);
}

// Forma do laudo de QA: as 12 regras, uma vez cada, números finitos, evidência legível e veredito
// coerente com os números pelo mesmo comparador que o Rust aplica.
function audit(t, report, label) {
  const ids = report.checks.map((item) => item.id);
  t.ok(JSON.stringify(ids) === JSON.stringify(RULES), `${label}: regras ${ids.join(',')}`);
  for (const item of report.checks) {
    const finite = [item.measured, item.expected, item.limit].every((value) => typeof value === 'number' && Number.isFinite(value));
    t.ok(finite, `${label}: ${item.id} com número não finito`);
    t.ok(['pass', 'fail', 'inconclusive'].includes(item.verdict), `${label}: ${item.id} com veredito ${item.verdict}`);
    t.ok(typeof item.evidence === 'string' && item.evidence.length > 8 && !/[A-Za-z]:[\\/]/.test(item.evidence), `${label}: ${item.id} com evidência vazia ou com caminho absoluto`);
    let backed;
    if (item.id === 'scale.ratio') backed = Math.abs(item.measured - item.expected) <= item.limit + 1e-9;
    else if (['anchor.displacement', 'geometry.vertex_error', 'glb.roundtrip'].includes(item.id)) backed = item.measured <= item.limit + 1e-9;
    else backed = item.measured === 0 && item.expected === 0 && item.limit === 0;
    t.ok(item.verdict !== 'pass' || backed, `${label}: ${item.id} aprovou com número fora do limite`);
  }
  const allPass = report.checks.every((item) => item.verdict === 'pass');
  t.ok(report.verdict === (allPass ? 'pass' : 'fail'), `${label}: veredito geral ${report.verdict} não bate com as regras`);
}

// ---------------------------------------------------------------- cenários

scenario('P00', 'sondagem do Blender', (t) => {
  const report = t.must(runWorker(t.dir, worker('probe.py'), { op: 'probe' }), 'probe');
  t.ok(Array.isArray(report.version) && report.version[0] === 5 && report.version[1] === 2, `versão ${report.versionString}`);
  t.ok(report.cycles === true && report.gltfExport === true && report.gltfImport === true, 'Cycles ou glTF indisponível');
  Object.assign(t.m, { versionString: report.versionString, python: report.python, cycles: report.cycles });
  return `${report.versionString} · Python ${report.python} · Cycles ${report.cycles} · glTF ${report.gltfExport}/${report.gltfImport}`;
});

scenario('F00', 'cenas de teste geradas', (t) => {
  for (const variant of VARIANTS) {
    const report = t.must(makeFixture(path.join(OUT, 'fixtures', variant), variant, `${variant}.blend`), variant);
    t.ok(fs.existsSync(fixture(variant)), `${variant}: .blend ausente`);
    t.m[variant] = { objects: report.objects.length, sha256: sha256(fixture(variant)) };
  }
  return `${VARIANTS.length} variantes`;
});

scenario('EX', 'exemplo empacotado', (t) => {
  if (WRITE_EXAMPLE) {
    const build = path.join(t.dir, 'build');
    t.must(makeFixture(build, 'sling_calibration', 'estilingue_exemplo.blend'), 'gerar exemplo');
    const blend = path.join(build, 'estilingue_exemplo.blend');
    t.must(render(path.join(t.dir, 'build-preview'), blend, 64), 'prévia do exemplo');
    const seen = t.must(inspect(path.join(t.dir, 'build-inspect'), blend), 'inspeção do exemplo gerado');
    fs.mkdirSync(SHIPPED, { recursive: true });
    fs.copyFileSync(blend, EXAMPLE.blend);
    fs.copyFileSync(path.join(t.dir, 'build-preview', 'view_camera.png'), EXAMPLE.png);
    fs.writeFileSync(EXAMPLE.json, `${JSON.stringify({
      name: 'Estilingue de exemplo',
      description: 'Estilingue procedural de 160 mm com o apoio na pega, um gabarito de mão e um manequim de teste ao lado. Serve para experimentar um ajuste de escala sem tocar em arte real.',
      origin: 'Exemplo procedural do VultorStudio, gerado por script próprio',
      license: 'Uso livre local para teste do aplicativo',
      blender: seen.blender,
      sha256: sha256(EXAMPLE.blend),
      target: 'VS_Prop',
      anchor: 'VS_Grip',
      heightMm: 160,
      objects: seen.objects.map(({ name, type }) => ({ name, type })),
    }, null, 2)}\n`);
  }
  const meta = JSON.parse(fs.readFileSync(EXAMPLE.json, 'utf8'));
  for (const key of ['name', 'description', 'origin', 'license', 'blender', 'sha256', 'target', 'anchor', 'heightMm', 'objects']) {
    t.ok(meta[key] !== undefined && meta[key] !== '', `ficha do exemplo sem ${key}`);
  }
  t.ok(meta.origin === 'Exemplo procedural do VultorStudio, gerado por script próprio', 'origem do exemplo');
  t.ok(meta.license === 'Uso livre local para teste do aplicativo', 'licença do exemplo');
  t.ok(meta.sha256 === sha256(EXAMPLE.blend), 'sha256 da ficha não bate com o .blend empacotado');
  const preview = pngSize(EXAMPLE.png);
  t.ok(preview && preview.width === 512 && preview.height === 512, 'prévia não é PNG de 512 px');
  // O exemplo vai dentro do instalador: não pode carregar caminho da máquina de quem o gerou.
  for (const file of [EXAMPLE.blend, EXAMPLE.png, EXAMPLE.json]) {
    t.ok(scanBytes(fs.readFileSync(file)).length === 0, `${path.basename(file)} carrega caminho local de quem gerou o exemplo`);
  }
  const stamped = pngTextKeys(fs.readFileSync(EXAMPLE.png)).filter((key) => ['File', 'Date', 'Time', 'Camera', 'Scene', 'Note', 'Hostname'].includes(key));
  t.ok(stamped.length === 0, `prévia do exemplo com metadados de render: ${stamped.join(', ')}`);
  const copy = copyInto(t.dir, EXAMPLE.blend, 'estilingue_exemplo.blend');
  copyInto(t.dir, EXAMPLE.json, 'estilingue_exemplo.json');
  copyInto(t.dir, EXAMPLE.png, 'estilingue_exemplo.png');
  const seen = t.must(inspect(path.join(t.dir, 'inspect'), copy), 'inspeção do exemplo');
  t.ok(JSON.stringify(seen.objects.map(({ name, type }) => ({ name, type }))) === JSON.stringify(meta.objects), 'objetos da ficha diferentes dos objetos da cena');
  const prop = seen.objects.find((item) => item.name === meta.target);
  t.ok(prop && prop.editable === true && prop.reasons.length === 0, 'alvo do exemplo não é editável');
  t.near(prop && prop.dimensionsMm[2], meta.heightMm, 0.01, 'altura do exemplo');
  t.ok(prop && prop.triangles <= 5000 && prop.materials.length === 5, `exemplo com ${prop && prop.triangles} triângulos e ${prop && prop.materials.length} materiais`);
  const grip = seen.anchors.find((item) => item.name === meta.anchor);
  t.ok(grip && grip.nearestMesh === meta.target && grip.distanceMm === 0, 'apoio do exemplo não está dentro do alvo');
  t.ok(seen.unit.mmPerUnit === 1000 && seen.camera === 'VS_Camera' && seen.impediments.length === 0, 'unidade, câmera ou impedimentos do exemplo');
  for (const name of ['VS_Hand_Template', 'VS_Bram_Standin']) t.ok(seen.objects.some((item) => item.name === name && item.type === 'MESH'), `${name} ausente do exemplo`);
  Object.assign(t.m, { sha256: meta.sha256, heightMm: prop && prop.dimensionsMm[2], triangles: prop && prop.triangles, regenerated: WRITE_EXAMPLE });
  return `${num(prop.dimensionsMm[2], 3)} mm · ${prop.triangles} triângulos · sha256 ${meta.sha256.slice(0, 12)}…${WRITE_EXAMPLE ? ' · regenerado' : ''}`;
});

scenario('B01', 'escala 0,9 em torno do apoio, no exemplo empacotado', (t) => {
  const base = copyInto(t.dir, EXAMPLE.blend, 'base.blend');
  const hash = sha256(base);
  t.must(scale(path.join(t.dir, 'scale'), base, SLING, 0.9), 'scale');
  t.unchanged(base, hash, 'scale');
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const glb = path.join(t.dir, 'scale', 'candidate.glb');
  t.ok(fs.existsSync(candidate) && fs.existsSync(glb), 'candidate.blend ou candidate.glb ausente');
  const report = t.must(qa(path.join(t.dir, 'qa'), base, candidate, glb, SLING, 0.9), 'qa');
  t.unchanged(base, hash, 'qa');
  audit(t, report, 'laudo');
  t.ok(report.verdict === 'pass', `veredito ${report.verdict}; reprovadas: ${failed(report).join(', ')}`);
  const m = report.measurements;
  t.near(m.baseHeightMm, 160, 0.01, 'altura da base');
  t.near(m.candidateHeightMm, 144, 0.01, 'altura da candidata');
  t.near(m.glbHeightMm, 144, 0.1, 'altura do GLB');
  t.ok(m.ratio >= 0.89 && m.ratio <= 0.91, `razão ${m.ratio} fora de 0,89 a 0,91`);
  t.ok(m.anchorErrorMm <= 2, `apoio deslocou ${m.anchorErrorMm} mm`);
  t.ok(m.vertexErrorMaxMm <= 2, `erro de vértice ${m.vertexErrorMaxMm} mm`);
  t.must(render(path.join(t.dir, 'render-base'), base), 'render da base');
  t.must(render(path.join(t.dir, 'render-candidate'), candidate), 'render da candidata');
  t.unchanged(base, hash, 'render');
  // O que vai para a pasta exportada não carrega caminho desta máquina nem metadados de render.
  const delivered = [candidate, glb, ...['render-base', 'render-candidate'].flatMap((dir) => fs.readdirSync(path.join(t.dir, dir)).filter((name) => name.endsWith('.png')).map((name) => path.join(t.dir, dir, name)))];
  for (const file of delivered) {
    const bytes = fs.readFileSync(file);
    t.ok(scanBytes(bytes).length === 0, `${path.basename(file)} carrega caminho local desta máquina`);
    if (file.endsWith('.png')) t.ok(!pngTextKeys(bytes).some((key) => ['File', 'Date', 'Time', 'Camera', 'Scene', 'Note', 'Hostname'].includes(key)), `${path.basename(file)} com metadados de render`);
  }
  Object.assign(t.m, { baseSha256: hash, baseHeightMm: m.baseHeightMm, candidateHeightMm: m.candidateHeightMm, glbHeightMm: m.glbHeightMm, ratio: m.ratio, anchorErrorMm: m.anchorErrorMm, vertexErrorMaxMm: m.vertexErrorMaxMm, triangles: m.trianglesCandidate, verdict: report.verdict });
  return `${num(m.baseHeightMm, 3)} → ${num(m.candidateHeightMm, 3)} mm · razão ${num(m.ratio)} · apoio ${num(m.anchorErrorMm)} mm · vértice ${num(m.vertexErrorMaxMm)} mm · 12/12 regras · base intacta`;
});

scenario('B02', 'deslocamento de 8 mm depois da escala correta, e nova tentativa a partir da base', (t) => {
  const base = copyInto(t.dir, fixture('sling_calibration'), 'base.blend');
  const hash = sha256(base);
  const first = path.join(t.dir, 'attempt-1');
  t.must(scale(path.join(first, 'scale'), base, SLING, 0.9), 'scale 1');
  const good = path.join(first, 'scale', 'candidate.blend');
  t.must(mutate(path.join(first, 'mutate'), good, SLING.target, 'translate_target', { valueMm: 8 }), 'mutate');
  const bad = path.join(first, 'mutate', 'mutated.blend');
  const report = t.must(qa(path.join(first, 'qa'), base, bad, path.join(first, 'scale', 'candidate.glb'), SLING, 0.9), 'qa 1');
  t.unchanged(base, hash, 'tentativa 1');
  audit(t, report, 'laudo 1');
  const ratio = rule(report, 'scale.ratio');
  const anchor = rule(report, 'anchor.displacement');
  t.ok(report.verdict === 'fail', `tentativa 1 com veredito ${report.verdict}`);
  t.ok(ratio.verdict === 'pass', `scale.ratio ${ratio.verdict}`);
  t.ok(anchor.verdict === 'fail', `anchor.displacement ${anchor.verdict}`);
  t.near(anchor.measured, 8, 0.01, 'deslocamento medido');
  t.ok(anchor.limit === 2 && anchor.unit === 'mm', `limite ${anchor.limit} ${anchor.unit}`);
  t.ok(/8,0\d* mm/.test(anchor.evidence) && /2,0\d* mm/.test(anchor.evidence), `evidência pouco legível: ${anchor.evidence}`);
  t.ok(rule(report, 'glb.roundtrip').verdict === 'fail', 'o GLB antigo, que não acompanha a candidata deslocada, passou');

  const second = path.join(t.dir, 'attempt-2');
  const redo = t.must(scale(path.join(second, 'scale'), base, SLING, 0.9), 'scale 2');
  t.near(redo.before.dimensionsMm[2], 160, 0.01, 'tentativa 2 partiu de');
  const again = t.must(qa(path.join(second, 'qa'), base, path.join(second, 'scale', 'candidate.blend'), path.join(second, 'scale', 'candidate.glb'), SLING, 0.9), 'qa 2');
  t.unchanged(base, hash, 'tentativa 2');
  audit(t, again, 'laudo 2');
  t.ok(again.verdict === 'pass', `tentativa 2 com veredito ${again.verdict}; reprovadas: ${failed(again).join(', ')}`);
  t.near(again.measurements.candidateHeightMm, 144, 0.01, 'altura da tentativa 2');
  Object.assign(t.m, { attempt1: { verdict: report.verdict, failed: failed(report), scaleRatio: ratio.verdict, anchorMeasuredMm: anchor.measured, anchorLimitMm: anchor.limit, evidence: anchor.evidence },
    attempt2: { verdict: again.verdict, startedFromMm: redo.before.dimensionsMm[2], candidateHeightMm: again.measurements.candidateHeightMm } });
  return `tentativa 1 reprovada: razão passa, apoio ${num(anchor.measured, 4)} mm contra limite ${anchor.limit} mm · tentativa 2 da base: ${num(again.measurements.candidateHeightMm, 3)} mm, aprovada`;
});

scenario('B03', 'outro prop: centímetros, pai com escala, rotação, apoio longe da origem, fator 1,10 e limites', (t) => {
  const base = copyInto(t.dir, fixture('lantern_offset'), 'base.blend');
  const hash = sha256(base);
  const seen = t.must(inspect(path.join(t.dir, 'inspect-base'), base), 'inspeção da base');
  const mm = seen.unit.mmPerUnit;
  const prop = seen.objects.find((item) => item.name === LANTERN.target);
  const grip = seen.anchors.find((item) => item.name === LANTERN.anchor.name);
  t.near(mm, 10, 1e-5, 'mm por unidade');
  t.ok(prop && prop.editable && prop.parent === 'VS_Lantern_Rig', 'alvo não editável ou sem o pai esperado');
  const origin = [3, 7, 11].map((index) => prop.matrixWorld[index] * mm);
  const fromOrigin = Math.hypot(...origin.map((value, axis) => value - grip.worldMm[axis]));
  t.ok(Math.hypot(...grip.worldMm) > 100, 'apoio perto demais da origem do mundo');
  t.ok(fromOrigin > 150, `origem do objeto a só ${fromOrigin} mm do apoio`);
  const size = Math.hypot(prop.matrixWorld[0], prop.matrixWorld[4], prop.matrixWorld[8]);
  const tilted = [1, 2, 4, 6, 8, 9].filter((index) => Math.abs(prop.matrixWorld[index] / size) > 0.05).length;
  t.ok(tilted >= 5, 'rotação do alvo não envolve mais de um eixo');
  t.near(size, 0.8, 1e-5, 'escala herdada do pai');

  t.must(scale(path.join(t.dir, 'scale'), base, LANTERN, 1.1), 'scale');
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const glb = path.join(t.dir, 'scale', 'candidate.glb');
  const report = t.must(qa(path.join(t.dir, 'qa'), base, candidate, glb, LANTERN, 1.1), 'qa');
  t.unchanged(base, hash, 'scale e qa');
  audit(t, report, 'laudo');
  t.ok(report.verdict === 'pass', `veredito ${report.verdict}; reprovadas: ${failed(report).join(', ')}`);
  const m = report.measurements;
  t.ok(m.ratio >= 1.09 && m.ratio <= 1.11, `razão ${m.ratio}`);
  t.ok(m.anchorErrorMm <= 2 && m.vertexErrorMaxMm <= 2, `apoio ${m.anchorErrorMm} mm, vértice ${m.vertexErrorMaxMm} mm`);
  t.near(m.glbHeightMm, m.candidateHeightMm, 0.1, 'altura do GLB em mm (unidade convertida)');
  t.ok(rule(report, 'protected.objects').verdict === 'pass' && rule(report, 'camera.preserved').verdict === 'pass', 'gabarito de mão ou câmera reprovados');
  const after = t.must(inspect(path.join(t.dir, 'inspect-candidate'), candidate), 'inspeção da candidata');
  for (const name of ['VS_Hand_Template', 'VS_Camera', 'VS_Lantern_Grip', 'VS_Lantern_Rig']) {
    const a = seen.objects.find((item) => item.name === name);
    const b = after.objects.find((item) => item.name === name);
    t.ok(a && b && JSON.stringify(a.matrixWorld) === JSON.stringify(b.matrixWorld), `${name} mudou de lugar`);
  }
  t.must(render(path.join(t.dir, 'render-base'), base), 'render da base');
  t.must(render(path.join(t.dir, 'render-candidate'), candidate), 'render da candidata');

  // Limite inclusivo. O .blend guarda float32: o estímulo procura a última posição que cabe em 2,00 mm.
  const exact = { valueMm: 2, base, anchor: LANTERN.anchor, factor: 1.1, exportGlb: true };
  const edge = (name, extra) => {
    const dir = path.join(t.dir, name);
    t.must(mutate(path.join(dir, 'mutate'), candidate, LANTERN.target, 'translate_target', extra), `mutate ${name}`);
    const laudo = t.must(qa(path.join(dir, 'qa'), base, path.join(dir, 'mutate', 'mutated.blend'), path.join(dir, 'mutate', 'mutated.glb'), LANTERN, 1.1), `qa ${name}`);
    audit(t, laudo, name);
    return laudo;
  };
  const at = edge('limit-2.00', { ...exact, snap: 'at_limit' });
  const atAnchor = rule(at, 'anchor.displacement');
  t.ok(atAnchor.verdict === 'pass' && atAnchor.measured <= 2 && atAnchor.measured > 1.999, `2,00 mm: apoio ${atAnchor.verdict} com ${atAnchor.measured}`);
  t.ok(at.verdict === 'pass', `2,00 mm: veredito ${at.verdict}; reprovadas: ${failed(at).join(', ')}`);
  const next = edge('limit-next-float', { ...exact, snap: 'above_limit' });
  const over = next.checks.filter((item) => ['anchor.displacement', 'geometry.vertex_error'].includes(item.id) && item.verdict === 'fail');
  t.ok(next.verdict === 'fail' && over.length > 0 && over.every((item) => item.measured > 2 && item.measured < 2.001), `passo float32 seguinte: veredito ${next.verdict}, reprovadas ${failed(next).join(', ')}`);
  const beyond = edge('limit-2.01', { valueMm: 2.01, exportGlb: true });
  const beyondAnchor = rule(beyond, 'anchor.displacement');
  t.ok(beyondAnchor.verdict === 'fail' && beyond.verdict === 'fail', `2,01 mm: apoio ${beyondAnchor.verdict}`);
  t.near(beyondAnchor.measured, 2.01, 0.001, '2,01 mm medido');
  t.ok(JSON.stringify(failed(beyond)) === JSON.stringify(['anchor.displacement', 'geometry.vertex_error']), `2,01 mm reprovou ${failed(beyond).join(', ')}`);
  const blind = edge('limit-blind-2.00', { valueMm: 2, exportGlb: true });
  t.unchanged(base, hash, 'limites');
  Object.assign(t.m, { mmPerUnit: mm, ratio: m.ratio, anchorErrorMm: m.anchorErrorMm, vertexErrorMaxMm: m.vertexErrorMaxMm, glbHeightMm: m.glbHeightMm, candidateHeightMm: m.candidateHeightMm, originToAnchorMm: fromOrigin, verdict: report.verdict,
    limits: { at200: { anchorMm: atAnchor.measured, vertexMm: rule(at, 'geometry.vertex_error').measured, anchor: atAnchor.verdict, verdict: at.verdict },
      nextFloat: { anchorMm: rule(next, 'anchor.displacement').measured, vertexMm: rule(next, 'geometry.vertex_error').measured, failed: failed(next), verdict: next.verdict },
      at201: { anchorMm: beyondAnchor.measured, failed: failed(beyond), verdict: beyond.verdict },
      blind200: { note: 'translação pedida às cegas, sem snap: o float32 decide de que lado do limite cai', anchorMm: rule(blind, 'anchor.displacement').measured, anchor: rule(blind, 'anchor.displacement').verdict } } });
  return `razão ${num(m.ratio)} · apoio ${num(m.anchorErrorMm)} mm · 12/12 · mão e câmera intactas · limite: ${num(atAnchor.measured, 7)} passa, ${num(over[0] ? over[0].measured : NaN, 7)} reprova, ${num(beyondAnchor.measured, 4)} reprova`;
});

scenario('B04', 'adulterações individuais depois da escala correta', (t) => {
  const base = copyInto(t.dir, fixture('sling_calibration'), 'base.blend');
  const hash = sha256(base);
  t.must(scale(path.join(t.dir, 'scale'), base, SLING, 0.9), 'scale');
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const glb = path.join(t.dir, 'scale', 'candidate.glb');
  // Regra que tem de reprovar em cada adulteração, e o conjunto exato de regras reprovadas.
  // Câmera e luz também são objetos protegidos, por isso reprovam nas duas regras.
  const expected = {
    material_color: ['materials.preserved'],
    move_protected: ['protected.objects'],
    camera: ['camera.preserved', 'protected.objects'],
    light: ['lights.preserved', 'protected.objects'],
    uv: ['uv.preserved'],
    vertices_same_bbox: ['geometry.vertex_error'],
    rename_swap: ['protected.objects'],
    add_object: ['protected.objects'],
  };
  const caught = [];
  for (const [mutation, rules] of Object.entries(expected)) {
    const dir = path.join(t.dir, mutation);
    const stimulus = t.must(mutate(path.join(dir, 'mutate'), candidate, SLING.target, mutation), `mutate ${mutation}`);
    const report = t.must(qa(path.join(dir, 'qa'), base, path.join(dir, 'mutate', 'mutated.blend'), glb, SLING, 0.9), `qa ${mutation}`);
    audit(t, report, mutation);
    t.ok(report.verdict === 'fail', `${mutation}: veredito ${report.verdict}`);
    t.ok(JSON.stringify(failed(report).sort()) === JSON.stringify([...rules].sort()), `${mutation}: reprovou ${failed(report).join(', ') || 'nada'}, esperado ${rules.join(', ')}`);
    const hit = rule(report, rules[0]);
    t.ok(hit.verdict === 'fail' && hit.measured > 0, `${mutation}: ${rules[0]} com ${hit.verdict} e medida ${hit.measured}`);
    if (mutation === 'vertices_same_bbox') {
      t.ok(rule(report, 'scale.ratio').verdict === 'pass' && stimulus.detail.bboxUnchanged === true, 'vertices_same_bbox mexeu na caixa');
      t.near(report.measurements.candidateHeightMm, 144, 0.01, 'altura com vértices deslocados');
    }
    t.m[mutation] = { failed: failed(report), measured: hit.measured, evidence: hit.evidence, stimulus: stimulus.detail };
    caught.push(`${mutation}→${rules[0]}`);
  }
  t.unchanged(base, hash, 'adulterações');
  return `8/8 bloqueadas na regra esperada, sem reprovação alheia: ${caught.join(', ')}`;
});

scenario('B05', 'falhas técnicas e peças fora do escopo', (t) => {
  const base = copyInto(t.dir, fixture('sling_calibration'), 'base.blend');
  const hash = sha256(base);
  t.must(scale(path.join(t.dir, 'scale'), base, SLING, 0.9), 'scale');
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const glb = path.join(t.dir, 'scale', 'candidate.glb');

  const missing = qa(path.join(t.dir, 'qa-glb-missing'), base, candidate, path.join(t.dir, 'nao-existe.glb'), SLING, 0.9);
  t.crashed(missing, 'GLB ausente');
  const bytes = fs.readFileSync(glb);
  const truncated = path.join(t.dir, 'truncated.glb');
  fs.writeFileSync(truncated, bytes.subarray(0, Math.floor(bytes.length / 2)));
  const corrupt = qa(path.join(t.dir, 'qa-glb-truncated'), base, candidate, truncated, SLING, 0.9);
  t.crashed(corrupt, 'GLB truncado');
  t.unchanged(base, hash, 'QA com GLB inválido');

  const fused = t.must(inspect(path.join(t.dir, 'inspect-fused'), fixture('fused')), 'inspeção da peça fundida');
  t.ok(!fused.objects.some((item) => item.name === 'VS_Prop'), 'peça fundida ainda aparece como objeto separado');
  t.ok(fused.anchors.some((item) => item.name === 'VS_Grip' && item.nearestMesh === 'VS_Bram_Standin' && item.distanceMm === 0), 'apoio da peça fundida não cai dentro da malha do corpo');
  // Limite conhecido: uma malha estática fundida não tem marcador técnico. O que a inspeção diz do corpo fica registrado.
  const body = fused.objects.find((item) => item.name === 'VS_Bram_Standin');
  t.ok(body && body.type === 'MESH', 'corpo fundido ausente');
  t.refused(scale(path.join(t.dir, 'scale-fused'), fixture('fused'), SLING, 0.9), 'target_missing', 'escala na peça fundida');

  const deformed = t.must(inspect(path.join(t.dir, 'inspect-deformed'), fixture('deformed')), 'inspeção da peça deformada');
  const bent = deformed.objects.find((item) => item.name === 'VS_Prop');
  t.ok(bent && bent.editable === false && bent.hasArmature === true && bent.vertexGroups === 1, 'peça deformada marcada como editável');
  t.ok(bent && JSON.stringify(bent.reasons) === JSON.stringify(['has_armature', 'deform_modifier']), `motivos da peça deformada: ${bent && bent.reasons}`);
  const refusal = t.refused(scale(path.join(t.dir, 'scale-deformed'), fixture('deformed'), SLING, 0.9), 'target_not_editable', 'escala na peça deformada');
  t.ok(refusal && /has_armature/.test(refusal.error.message), 'recusa sem o motivo has_armature');

  const animated = t.must(inspect(path.join(t.dir, 'inspect-animated'), fixture('animated')), 'inspeção da peça animada');
  const moving = animated.objects.find((item) => item.name === 'VS_Prop');
  t.ok(moving && moving.editable === false && JSON.stringify(moving.reasons) === JSON.stringify(['has_constraints']), `motivos da peça animada: ${moving && moving.reasons}`);
  t.refused(scale(path.join(t.dir, 'scale-animated'), fixture('animated'), SLING, 0.9), 'target_not_editable', 'escala na peça animada');

  // Cópia guardada numa coleção desligada: a inspeção termina, não a oferece como alvo e o worker de escala a recusa.
  const stored = t.must(inspect(path.join(t.dir, 'inspect-hidden'), fixture('hidden_copy'), true), 'inspeção da cena com cópia guardada');
  const spare = stored.objects.find((item) => item.name === 'VS_Prop_Guardado');
  t.ok(spare && spare.triangles > 0 && spare.editable === false && JSON.stringify(spare.reasons) === JSON.stringify(['hidden']), `motivos da cópia guardada: ${spare && spare.reasons}`);
  t.ok(stored.objects.some((item) => item.name === 'VS_Prop' && item.editable === true), 'a peça visível deixou de ser editável');
  t.ok(stored.anchors.some((item) => item.name === 'VS_Grip' && item.nearestMesh !== 'VS_Prop_Guardado'), 'apoio associado à cópia guardada');
  t.ok(!('thumb:VS_Prop_Guardado' in stored.files) && 'thumb:VS_Prop' in stored.files, 'miniaturas: só a peça que a cena mostra');
  const hiddenRefusal = t.refused(scale(path.join(t.dir, 'scale-hidden'), fixture('hidden_copy'), { target: 'VS_Prop_Guardado', anchor: SLING.anchor }, 0.9), 'target_not_editable', 'escala na cópia guardada');
  t.ok(hiddenRefusal && /hidden/.test(hiddenRefusal.error.message), 'recusa sem o motivo hidden');
  t.must(scale(path.join(t.dir, 'scale-hidden-visible'), fixture('hidden_copy'), SLING, 0.9), 'escala da peça visível na cena com cópia guardada');

  t.refused(scale(path.join(t.dir, 'scale-not-mesh'), base, { target: 'VS_Camera', anchor: SLING.anchor }, 0.9), 'target_not_editable', 'escala em objeto que não é malha');
  t.refused(scale(path.join(t.dir, 'scale-anchor-missing'), base, { target: 'VS_Prop', anchor: { kind: 'object', name: 'VS_Nada' } }, 0.9), 'anchor_missing', 'apoio inexistente');
  t.refused(scale(path.join(t.dir, 'scale-scene-missing'), path.join(t.dir, 'nao-existe.blend'), SLING, 0.9), 'scene_missing', 'cena inexistente');
  t.refused(scale(path.join(t.dir, 'scale-anchor-short'), base, { target: 'VS_Prop', anchor: { kind: 'world', pointMm: [0, 0] } }, 0.9), 'anchor_invalid', 'ponto de apoio incompleto');
  t.refused(scale(path.join(t.dir, 'scale-anchor-kind'), base, { target: 'VS_Prop', anchor: { kind: 'bone', name: 'VS_Grip' } }, 0.9), 'anchor_invalid', 'tipo de apoio desconhecido');
  t.refused(scale(path.join(t.dir, 'scale-no-target'), base, { anchor: SLING.anchor }, 0.9), 'manifest_invalid', 'manifesto sem alvo');
  t.refused(inspect(path.join(t.dir, 'inspect-scene-missing'), path.join(t.dir, 'nao-existe.blend')), 'scene_missing', 'inspeção de cena inexistente');
  t.crashed(qa(path.join(t.dir, 'qa-target-missing'), base, fixture('fused'), glb, SLING, 0.9), 'QA sem o alvo na candidata');
  t.crashed(runWorker(path.join(t.dir, 'scale-wrong-op'), worker('scale.py'), { op: 'qa_scale', scene: base, target: 'VS_Prop', anchor: SLING.anchor, factor: 0.9 }), 'manifesto de outra operação');
  t.unchanged(base, hash, 'recusas');
  Object.assign(t.m, { glbMissingExit: missing.status, glbTruncatedExit: corrupt.status, glbTruncatedBytes: Math.floor(bytes.length / 2),
    fused: { separateTarget: false, bodyEditable: body && body.editable, bodyReasons: body && body.reasons, scaleCode: 'target_missing' },
    deformed: { reasons: bent && bent.reasons, scaleCode: 'target_not_editable' },
    animated: { reasons: moving && moving.reasons, scaleCode: 'target_not_editable' },
    hiddenCopy: { reasons: spare && spare.reasons, scaleCode: 'target_not_editable' } });
  return `QA sem GLB: saída ${missing.status}, sem laudo · GLB truncado: saída ${corrupt.status}, sem laudo · fundida: VS_Prop não existe (target_missing), corpo fundido com editable=${body.editable} e sem código de motivo · deformada: ${bent.reasons.join('+')} · animada: ${moving.reasons.join('+')} · cópia guardada em coleção desligada: ${spare.reasons.join('+')} · 11 recusas de domínio sem candidata`;
});

scenario('T01', 'prop com textura de imagem em caminho relativo', (t) => {
  const base = copyInto(t.dir, fixture('textured'), 'base.blend');
  fs.cpSync(path.join(path.dirname(fixture('textured')), 'textured_tex'), path.join(t.dir, 'textured_tex'), { recursive: true });
  const hash = sha256(base);
  const seen = t.must(inspect(path.join(t.dir, 'inspect-base'), base), 'inspeção da base');
  t.ok(seen.impediments.length === 0, `impedimentos com a textura ao lado: ${JSON.stringify(seen.impediments)}`);
  t.must(scale(path.join(t.dir, 'scale'), base, SLING, 0.9), 'scale');
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const report = t.must(qa(path.join(t.dir, 'qa'), base, candidate, path.join(t.dir, 'scale', 'candidate.glb'), SLING, 0.9), 'qa');
  audit(t, report, 'laudo');
  t.ok(report.verdict === 'pass', `veredito ${report.verdict}; reprovadas: ${failed(report).join(', ')}`);
  const after = t.must(inspect(path.join(t.dir, 'inspect-candidate'), candidate), 'inspeção da candidata');
  t.ok(after.impediments.length === 0, `a candidata, gravada em outra pasta, perdeu a textura: ${JSON.stringify(after.impediments)}`);
  t.must(render(path.join(t.dir, 'render-candidate'), candidate), 'render da candidata');
  // Só o .blend, sem a pasta da textura: a inspeção acusa a imagem ausente.
  const alone = copyInto(path.join(t.dir, 'alone'), fixture('textured'), 'base.blend');
  const lost = t.must(inspect(path.join(t.dir, 'alone', 'inspect'), alone), 'inspeção sem a textura');
  t.ok(JSON.stringify(lost.impediments.map((item) => item.code)) === JSON.stringify(['missing_image']), `sem a textura: ${JSON.stringify(lost.impediments)}`);
  t.unchanged(base, hash, 'scale e qa');
  Object.assign(t.m, { verdict: report.verdict, materialsEvidence: rule(report, 'materials.preserved').evidence, aloneImpediments: lost.impediments });
  return `textura ao lado da base: 12/12 regras, candidata em outra pasta continua achando a imagem · .blend sozinho: missing_image`;
});

scenario('I01', 'impedimentos de cena e objeto de biblioteca externa', (t) => {
  const scene = fixture('impediments');
  const hash = sha256(scene);
  const seen = t.must(inspect(path.join(t.dir, 'inspect'), scene), 'inspeção');
  const codes = seen.impediments.map((item) => item.code).sort();
  t.ok(JSON.stringify(codes) === JSON.stringify(['external_library', 'missing_image', 'python_driver', 'registered_script', 'unit_undeclared']), `impedimentos: ${codes.join(', ')}`);
  t.ok(seen.impediments.every((item) => typeof item.detail === 'string' && item.detail.length > 0 && !/[A-Za-z]:[\\/]/.test(item.detail)), 'impedimento sem detalhe ou com caminho absoluto');
  t.ok(seen.unit.system === 'NONE', `sistema de unidades ${seen.unit.system}`);
  const linked = seen.objects.find((item) => item.name === 'VS_Linked_Prop');
  t.ok(linked && linked.editable === false && JSON.stringify(linked.reasons) === JSON.stringify(['linked_library']) && linked.library === 'impediments_lib.blend', `objeto ligado: ${linked && linked.reasons} de ${linked && linked.library}`);
  const prop = seen.objects.find((item) => item.name === 'VS_Prop');
  t.ok(prop && prop.editable === true, 'o prop local deixou de ser editável');
  t.refused(scale(path.join(t.dir, 'scale'), scene, SLING, 0.9), 'unit_undeclared', 'escala em cena sem unidade');
  t.unchanged(scene, hash, 'inspeção e recusa');
  Object.assign(t.m, { impediments: seen.impediments, linked: linked && { reasons: linked.reasons, library: linked.library }, scaleCode: 'unit_undeclared' });
  return `5 impedimentos (${codes.join(', ')}) · objeto ligado: linked_library · escala recusada: unit_undeclared`;
});

scenario('A01', 'apoio dado como ponto no mundo, em mm, numa cena em centímetros', (t) => {
  const base = copyInto(t.dir, fixture('lantern_offset'), 'base.blend');
  const hash = sha256(base);
  const seen = t.must(inspect(path.join(t.dir, 'inspect'), base), 'inspeção');
  const grip = seen.anchors.find((item) => item.name === LANTERN.anchor.name);
  const byPoint = { target: LANTERN.target, anchor: { kind: 'world', pointMm: grip.worldMm } };
  const done = t.must(scale(path.join(t.dir, 'scale'), base, byPoint, 0.8), 'scale');
  t.ok(done.anchorWorldMm.every((value, axis) => Math.abs(value - grip.worldMm[axis]) < 1e-6), `apoio aplicado ${done.anchorWorldMm}`);
  const candidate = path.join(t.dir, 'scale', 'candidate.blend');
  const glb = path.join(t.dir, 'scale', 'candidate.glb');
  const point = t.must(qa(path.join(t.dir, 'qa-point'), base, candidate, glb, byPoint, 0.8), 'qa pelo ponto');
  const object = t.must(qa(path.join(t.dir, 'qa-object'), base, candidate, glb, LANTERN, 0.8), 'qa pelo objeto');
  for (const [label, report] of [['ponto', point], ['objeto', object]]) {
    audit(t, report, label);
    t.ok(report.verdict === 'pass', `${label}: veredito ${report.verdict}; reprovadas: ${failed(report).join(', ')}`);
    t.ok(report.measurements.ratio >= 0.79 && report.measurements.ratio <= 0.81, `${label}: razão ${report.measurements.ratio}`);
  }
  // O QA usa o apoio do manifesto: julgada em torno de um ponto 30 mm ao lado, a mesma candidata reprova por 6 mm.
  const aside = { target: LANTERN.target, anchor: { kind: 'world', pointMm: [grip.worldMm[0] + 30, grip.worldMm[1], grip.worldMm[2]] } };
  const wrong = t.must(qa(path.join(t.dir, 'qa-other-point'), base, candidate, glb, aside, 0.8), 'qa por outro ponto');
  audit(t, wrong, 'outro ponto');
  const shifted = rule(wrong, 'anchor.displacement');
  t.ok(wrong.verdict === 'fail' && shifted.verdict === 'fail', `outro ponto: veredito ${wrong.verdict}`);
  t.near(shifted.measured, 6, 0.001, 'deslocamento com o apoio 30 mm ao lado');
  t.unchanged(base, hash, 'scale e qa');
  Object.assign(t.m, { pointMm: grip.worldMm, ratio: point.measurements.ratio, anchorErrorMm: point.measurements.anchorErrorMm, vertexErrorMaxMm: point.measurements.vertexErrorMaxMm, otherPointAnchorMm: shifted.measured });
  return `fator 0,8 em torno de [${grip.worldMm.map((value) => num(value, 1)).join(', ')}] mm · razão ${num(point.measurements.ratio)} · apoio ${num(point.measurements.anchorErrorMm)} mm · aprovada pelo ponto e pelo objeto · ponto 30 mm ao lado: ${num(shifted.measured, 4)} mm, reprovada`;
});

scenario('Q01', 'QA sensível ao fator e comparação inclusiva no limite', (t) => {
  const base = copyInto(t.dir, fixture('sling_calibration'), 'base.blend');
  const hash = sha256(base);
  // Candidata escalada por 0,95 julgada contra o fator 0,90.
  t.must(scale(path.join(t.dir, 'scale-0.95'), base, SLING, 0.95), 'scale 0,95');
  const other = t.must(qa(path.join(t.dir, 'qa-wrong-factor'), base, path.join(t.dir, 'scale-0.95', 'candidate.blend'), path.join(t.dir, 'scale-0.95', 'candidate.glb'), SLING, 0.9), 'qa com fator errado');
  audit(t, other, 'fator errado');
  const ratio = rule(other, 'scale.ratio');
  t.ok(other.verdict === 'fail' && ratio.verdict === 'fail', `fator errado: veredito ${other.verdict}, scale.ratio ${ratio.verdict}`);
  t.near(ratio.measured, 0.95, 1e-4, 'razão medida');
  t.ok(rule(other, 'anchor.displacement').verdict === 'pass', 'a escala foi em torno do apoio, o apoio devia passar');

  // Limite inclusivo com a medida exata: desloca 1,5 mm, mede e repete o QA com o limite igual à medida.
  t.must(scale(path.join(t.dir, 'scale-0.90'), base, SLING, 0.9), 'scale 0,90');
  t.must(mutate(path.join(t.dir, 'mutate'), path.join(t.dir, 'scale-0.90', 'candidate.blend'), SLING.target, 'translate_target', { valueMm: 1.5, exportGlb: true }), 'mutate 1,5 mm');
  const moved = path.join(t.dir, 'mutate', 'mutated.blend');
  const movedGlb = path.join(t.dir, 'mutate', 'mutated.glb');
  const judge = (name, anchorMm, vertexMm) => {
    const report = t.must(qa(path.join(t.dir, name), base, moved, movedGlb, SLING, 0.9, { ...LIMITS, anchorMm, vertexMm }), name);
    audit(t, report, name);
    return report;
  };
  const first = judge('qa-default', LIMITS.anchorMm, LIMITS.vertexMm);
  const measured = rule(first, 'anchor.displacement').measured;
  const vertex = rule(first, 'geometry.vertex_error').measured;
  t.ok(first.verdict === 'pass', `1,5 mm com limite 2 mm: veredito ${first.verdict}`);
  t.near(measured, 1.5, 0.001, 'deslocamento medido');
  const equal = judge('qa-limit-equal', measured, vertex);
  t.ok(rule(equal, 'anchor.displacement').measured === measured && rule(equal, 'anchor.displacement').limit === measured, 'a medida não se repetiu bit a bit');
  t.ok(equal.verdict === 'pass', `limite igual à medida: veredito ${equal.verdict}; reprovadas: ${failed(equal).join(', ')}`);
  const inside = judge('qa-limit-minus-5e-10', measured - 5e-10, vertex);
  t.ok(inside.verdict === 'pass', `limite 5e-10 abaixo da medida (dentro da folga de 1e-9): veredito ${inside.verdict}`);
  const outside = judge('qa-limit-minus-2e-9', measured - 2e-9, vertex);
  t.ok(outside.verdict === 'fail' && JSON.stringify(failed(outside)) === JSON.stringify(['anchor.displacement']), `limite 2e-9 abaixo da medida: reprovou ${failed(outside).join(', ') || 'nada'}`);
  t.unchanged(base, hash, 'scale e qa');
  Object.assign(t.m, { wrongFactor: { requested: 0.9, measuredRatio: ratio.measured, failed: failed(other) },
    boundary: { measuredMm: measured, vertexMm: vertex, limitEqual: equal.verdict, limitMinus5e10: inside.verdict, limitMinus2e9: outside.verdict } });
  return `candidata 0,95 julgada contra 0,90: razão ${num(ratio.measured)} reprova · medida ${measured} mm: limite igual passa, 5e-10 abaixo passa, 2e-9 abaixo reprova`;
});

scenario('C02', 'cena com dois candidatos', (t) => {
  const seen = t.must(inspect(t.dir, fixture('two_candidates'), true), 'inspeção com miniaturas');
  const editable = seen.objects.filter((item) => item.editable).map((item) => item.name);
  t.ok(JSON.stringify(editable) === JSON.stringify(['VS_Prop_A', 'VS_Prop_B']), `malhas editáveis: ${editable.join(', ')}`);
  t.ok(JSON.stringify(seen.anchors.map((item) => `${item.name}>${item.nearestMesh}`)) === JSON.stringify(['VS_Grip_A>VS_Prop_A', 'VS_Grip_B>VS_Prop_B']), `apoios: ${JSON.stringify(seen.anchors)}`);
  const thumbs = editable.map((name) => seen.files[`thumb:${name}`]);
  t.ok(Object.keys(seen.files).length === 2 && thumbs.every(Boolean), `miniaturas: ${JSON.stringify(seen.files)}`);
  const sizes = thumbs.filter(Boolean).map((name) => pngSize(path.join(t.dir, name)));
  t.ok(sizes.length === 2 && sizes.every((size) => size && size.width === 256 && size.height === 256 && size.bytes > 2000), 'miniatura não é PNG de 256 px');
  t.ok(thumbs.every(Boolean) && sha256(path.join(t.dir, thumbs[0])) !== sha256(path.join(t.dir, thumbs[1])), 'as duas miniaturas são iguais');
  Object.assign(t.m, { editable, anchors: seen.anchors.map((item) => item.name), thumbnails: seen.files });
  return `2 malhas editáveis (${editable.join(', ')}) · 2 apoios · 2 miniaturas de 256 px`;
});

scenario('S01', 'B01 dentro de pasta com espaço, acento e apóstrofo', (t) => {
  const dir = path.join(t.dir, "Peça d'água 01");
  const base = copyInto(dir, EXAMPLE.blend, 'base.blend');
  const hash = sha256(base);
  t.must(scale(path.join(dir, 'scale'), base, SLING, 0.9), 'scale');
  const candidate = path.join(dir, 'scale', 'candidate.blend');
  const report = t.must(qa(path.join(dir, 'qa'), base, candidate, path.join(dir, 'scale', 'candidate.glb'), SLING, 0.9), 'qa');
  audit(t, report, 'laudo');
  t.ok(report.verdict === 'pass', `veredito ${report.verdict}; reprovadas: ${failed(report).join(', ')}`);
  t.near(report.measurements.candidateHeightMm, 144, 0.01, 'altura da candidata');
  const seen = t.must(inspect(path.join(dir, 'inspect'), candidate, true), 'inspeção com miniatura');
  t.ok(fs.existsSync(path.join(dir, 'inspect', seen.files['thumb:VS_Prop'] || 'ausente')), 'miniatura ausente');
  t.must(render(path.join(dir, 'render'), candidate), 'render');
  t.ok(fs.existsSync(path.join(dir, 'render', 'view_camera.png')), 'render ausente');
  t.unchanged(base, hash, 'todos os passos');
  Object.assign(t.m, { folder: "Peça d'água 01", candidateHeightMm: report.measurements.candidateHeightMm, ratio: report.measurements.ratio, verdict: report.verdict });
  return `"Peça d'água 01": ${num(report.measurements.candidateHeightMm, 3)} mm, 12/12 regras, miniatura e render gravados`;
});

scenario('G01', 'guarda do fator', (t) => {
  const base = copyInto(t.dir, fixture('sling_calibration'), 'base.blend');
  const hash = sha256(base);
  const cases = [
    ['0.49', 0.49, undefined, 'factor_out_of_range'], ['1.51', 1.51, undefined, 'factor_out_of_range'],
    ['zero', 0, undefined, 'factor_out_of_range'], ['negative', -0.9, undefined, 'factor_out_of_range'],
    ['nan', '__RAW__', 'NaN', 'factor_invalid'], ['infinity', '__RAW__', 'Infinity', 'factor_invalid'],
    ['overflow', '__RAW__', '1e999', 'factor_invalid'], ['text', '0.9', undefined, 'factor_invalid'],
    ['null', null, undefined, 'factor_invalid'], ['boolean', true, undefined, 'factor_invalid'],
  ];
  for (const [name, factor, raw, code] of cases) {
    t.refused(scale(path.join(t.dir, name), base, SLING, factor, raw), code, `fator ${name}`);
    t.m[name] = code;
  }
  for (const [name, factor, height] of [['edge-0.5', 0.5, 80], ['edge-1.5', 1.5, 240]]) {
    const report = t.must(scale(path.join(t.dir, name), base, SLING, factor), `fator ${factor}`);
    t.near(report.after.dimensionsMm[2], height, 0.01, `altura com fator ${factor}`);
    t.m[name] = report.after.dimensionsMm[2];
  }
  t.unchanged(base, hash, 'guarda do fator');
  return `${cases.length} fatores recusados sem candidata (fora de 0,5 a 1,5 ou não finitos) · 0,5 e 1,5 aceitos`;
});

// ---------------------------------------------------------------- resumo

const passed = results.filter((item) => item.pass).length;
const summary = {
  tool: 'blender-selftest-edit', startedAt, finishedAt: new Date().toISOString(), node: process.version,
  blender: results[0] && results[0].measurements.versionString, blenderRuns, limits: LIMITS,
  passed, failed: results.length - passed,
  scenarios: Object.fromEntries(results.map((item) => [item.id, { title: item.title, result: item.pass ? 'pass' : 'fail', assertions: item.assertions, failures: item.failures, measurements: item.measurements }])),
};
fs.writeFileSync(path.join(OUT, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

const listed = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (rel(full) !== 'hashes.sha256') listed.push(full);
  }
};
walk(OUT);
fs.writeFileSync(path.join(OUT, 'hashes.sha256'), `${listed.map((file) => `${sha256(file)}  ${rel(file)}`).sort((a, b) => a.slice(66).localeCompare(b.slice(66))).join('\n')}\n`);

console.log(`${passed}/${results.length} cenários aprovados · ${blenderRuns} execuções do Blender · ${listed.length} arquivos de evidência em ${OUT}`);
process.exit(passed === results.length ? 0 : 1);
