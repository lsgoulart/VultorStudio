#!/usr/bin/env node
// VultorStudio · autoteste do caminho de criação no nível dos workers Blender (Atlas + Vega).
// Uso: node scripts/blender-selftest-create.mjs <outDir>
// Blender vem de BLENDER_BIN ou do caminho padrão do Windows. Só biblioteca padrão do Node.
// Sai com código diferente de zero se qualquer verificação falhar. Uma linha por cenário.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { pngTextKeys, scanBytes } from "./lib/local-paths.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKERS = path.resolve(HERE, "..", "src-tauri", "resources", "blender");
const HELPERS = path.resolve(HERE, "..", "tests", "blender");
const BLENDER = process.env.BLENDER_BIN || "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe";

// Expectativas fixas do aceite (M02). Não são lidas de nenhum laudo.
const HEIGHT_MM = 160;
const SPAN_A_MM = 102;
const SPAN_B_MM = 114.24;
const LEATHER_A = "#673721";
const LEATHER_B = "#255EA2";
const LIMITS = { heightMm: 1.0, spanMm: 2.0, colorChannel: 2, glbMm: 0.1 };
const CHECK_IDS = [
  "create.height", "create.span", "create.colors", "create.budget", "create.volume", "create.parts",
  "mesh.finite", "mesh.faces", "mesh.duplicates", "mesh.open_edges", "uv.valid", "glb.roundtrip", "glb.axes",
];
const COMPARATOR = {
  "create.height": "abs_diff_le", "create.span": "abs_diff_le",
  "create.colors": "le", "create.budget": "le", "glb.roundtrip": "le",
  "create.volume": "ge", "create.parts": "ge",
};

function sheetA() {
  return {
    recipe: "slingshot.v1",
    annotationFrame: { width: 1000, height: 1000 },
    points: {
      top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.245, 0.15], rightTip: [0.755, 0.15],
      fork: [0.5, 0.55], grip: [0.5, 0.7],
    },
    heightMm: 160,
    materials: { wood: "#99542D", leather: LEATHER_A, metal: "#B78648", gem: "#28A47A", band: "#E3CBAB" },
    inferred: { gripRadiusMm: 9, pouchDepthMm: 7 },
    budget: { triangles: 5000, slots: 5 },
  };
}

function sheetB() {
  const sheet = sheetA();
  sheet.points.leftTip = [0.2144, 0.15];
  sheet.points.rightTip = [0.7856, 0.15];
  sheet.materials.leather = LEATHER_B;
  return sheet;
}

// ---------------------------------------------------------------- utilidades

const outRoot = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (!outRoot) {
  console.error("Uso: node scripts/blender-selftest-create.mjs <outDir>");
  process.exit(2);
}
if (fs.existsSync(outRoot) && fs.readdirSync(outRoot).length > 0) {
  console.error("outDir já existe e não está vazio. Use uma pasta nova para cada execução.");
  process.exit(2);
}
if (!fs.existsSync(BLENDER)) {
  console.error("Blender não encontrado. Defina BLENDER_BIN.");
  process.exit(2);
}
fs.mkdirSync(outRoot, { recursive: true });

const startedAt = new Date().toISOString();
const scenarios = [];
let blenderVersion = null;

class Failed extends Error {}

function expect(condition, message) {
  if (!condition) throw new Failed(message);
}

function near(value, target, tolerance) {
  return Number.isFinite(value) && Math.abs(value - target) <= tolerance + 1e-9;
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function hexToRgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function fmt(value, digits = 3) {
  return Number.isFinite(value) ? value.toFixed(digits) : String(value);
}

/** Executa um worker em processo separado. O worker só escreve em <dir>/out. */
function runWorker(script, dir, manifest) {
  const out = path.join(dir, "out");
  fs.mkdirSync(out, { recursive: true });
  const manifestPath = path.join(dir, "manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, outDir: out }, null, 1));
  const started = Date.now();
  const result = spawnSync(BLENDER, [
    "--background", "--factory-startup", "--disable-autoexec",
    "--threads", String(Math.min(8, os.cpus().length)),
    "--python-exit-code", "41", "--python", script, "--", manifestPath,
  ], { encoding: "utf8", timeout: 600000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  const seconds = (Date.now() - started) / 1000;
  fs.writeFileSync(path.join(dir, "blender.log"),
    `exit=${result.status} signal=${result.signal} seconds=${seconds.toFixed(1)}\n--- stdout ---\n${result.stdout || ""}\n--- stderr ---\n${result.stderr || ""}`);
  let report = null;
  const reportPath = path.join(out, "report.json");
  if (fs.existsSync(reportPath)) report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  if (report && report.blender) blenderVersion = report.blender;
  return { code: result.status, report, out, seconds, files: fs.readdirSync(out).sort() };
}

function build(dir, brief) {
  return runWorker(path.join(WORKERS, "build_slingshot.py"), dir, { schemaVersion: 1, op: "build_slingshot", brief });
}

function qa(dir, source, glb, brief) {
  return runWorker(path.join(WORKERS, "qa_create.py"), dir, {
    schemaVersion: 1, op: "qa_create", source, glb, brief, deliveryObject: "VS_Sling_LOD0", limits: LIMITS,
  });
}

function mutate(dir, source, mutation, extra = {}) {
  return runWorker(path.join(HELPERS, "create_mutate.py"), dir, {
    schemaVersion: 1, op: "create_mutate", source, deliveryObject: "VS_Sling_LOD0", mutation, ...extra,
  });
}

/** Refaz o veredito de cada regra pelos números, como o Rust fará, e confere a forma do laudo. */
function auditChecks(report) {
  expect(report && report.ok === true, "QA sem laudo válido");
  expect(Array.isArray(report.checks), "laudo sem checks");
  const ids = report.checks.map((c) => c.id);
  expect(ids.length === CHECK_IDS.length && CHECK_IDS.every((id) => ids.filter((x) => x === id).length === 1),
    `conjunto de regras inesperado: ${ids.join(",")}`);
  const failing = [];
  for (const check of report.checks) {
    for (const key of ["measured", "expected", "limit"]) {
      expect(typeof check[key] === "number" && Number.isFinite(check[key]), `${check.id}.${key} não é número finito`);
    }
    expect(["pass", "fail", "inconclusive"].includes(check.verdict), `${check.id} com veredito inválido`);
    expect(typeof check.evidence === "string" && check.evidence.length > 0, `${check.id} sem evidência`);
    expect(!/[A-Za-z]:[\\/]|\\\\|\/Users\/|\/home\//.test(check.evidence), `${check.id} com caminho absoluto na evidência`);
    const kind = COMPARATOR[check.id] || "zero";
    let passes;
    if (kind === "abs_diff_le") passes = Math.abs(check.measured - check.expected) <= check.limit + 1e-9;
    else if (kind === "le") passes = check.measured <= check.limit + 1e-9;
    else if (kind === "ge") passes = check.measured >= check.limit - 1e-9;
    else passes = check.measured === 0 && check.expected === 0 && check.limit === 0;
    expect(!(check.verdict === "pass" && !passes), `${check.id} diz pass com número fora do limite`);
    if (check.verdict !== "pass") failing.push(check.id);
  }
  expect(report.verdict === (failing.length ? "fail" : "pass"), "veredito geral incoerente com as regras");
  return failing.sort();
}

function checkOf(report, id) {
  return report.checks.find((c) => c.id === id);
}

// PNG de 8 bits sem entrelaçamento, só com a biblioteca padrão.
function readPng(file) {
  const data = fs.readFileSync(file);
  expect(data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), "PNG inválido: " + path.basename(file));
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("latin1", offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    } else if (type === "IDAT") idat.push(body);
    offset += 12 + length;
  }
  expect(header && header.depth === 8 && header.interlace === 0 && (header.color === 2 || header.color === 6),
    "PNG fora do formato esperado (8 bits RGB/RGBA)");
  const channels = header.color === 2 ? 3 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = header.width * channels;
  const pixels = Buffer.alloc(stride * header.height);
  for (let y = 0; y < header.height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[y * stride + x - channels] : 0;
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[(y - 1) * stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      pixels[y * stride + x] = value & 255;
    }
  }
  return { width: header.width, height: header.height, channels, pixels };
}

function pixel(image, x, y) {
  const i = (y * image.width + x) * image.channels;
  return [image.pixels[i], image.pixels[i + 1], image.pixels[i + 2]];
}

function countColor(image, hex, tolerance = 2, fromX = 0, toX = image.width - 1) {
  const target = hexToRgb(hex);
  let count = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = Math.max(0, fromX); x <= Math.min(image.width - 1, toX); x++) {
      const p = pixel(image, x, y);
      if (Math.abs(p[0] - target[0]) <= tolerance && Math.abs(p[1] - target[1]) <= tolerance
        && Math.abs(p[2] - target[2]) <= tolerance) count++;
    }
  }
  return count;
}

function patchMedian(image, cx, cy, half = 3) {
  const channels = [[], [], []];
  for (let y = cy - half; y <= cy + half; y++) {
    for (let x = cx - half; x <= cx + half; x++) pixel(image, x, y).forEach((v, k) => channels[k].push(v));
  }
  return channels.map((values) => values.sort((a, b) => a - b)[values.length >> 1]);
}

/** Caixa, em pixels, do que não é fundo. */
function contentBox(image, backgroundHex, tolerance = 6) {
  const bg = hexToRgb(backgroundHex);
  const box = { left: image.width, right: -1, top: image.height, bottom: -1 };
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const p = pixel(image, x, y);
      if (Math.abs(p[0] - bg[0]) > tolerance || Math.abs(p[1] - bg[1]) > tolerance || Math.abs(p[2] - bg[2]) > tolerance) {
        box.left = Math.min(box.left, x); box.right = Math.max(box.right, x);
        box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y);
      }
    }
  }
  return box;
}

function parseGlb(file) {
  const data = fs.readFileSync(file);
  expect(data.readUInt32LE(0) === 0x46546c67 && data.readUInt32LE(4) === 2, "cabeçalho GLB inválido");
  expect(data.readUInt32LE(8) === data.length, "comprimento do GLB difere do arquivo");
  const jsonLength = data.readUInt32LE(12);
  expect(data.readUInt32LE(16) === 0x4e4f534a, "primeiro bloco do GLB não é JSON");
  const json = JSON.parse(data.toString("utf8", 20, 20 + jsonLength));
  const binHeader = 20 + jsonLength;
  expect(data.readUInt32LE(binHeader + 4) === 0x004e4942, "segundo bloco do GLB não é BIN");
  return { data, json, jsonStart: 20, jsonLength, binStart: binHeader + 8, binLength: data.readUInt32LE(binHeader) };
}

function findKey(value, key, trail = "$", found = []) {
  if (Array.isArray(value)) value.forEach((item, i) => findKey(item, key, `${trail}[${i}]`, found));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === key) found.push(`${trail}.${k}`);
      findKey(v, key, `${trail}.${k}`, found);
    }
  }
  return found;
}

function scenario(id, title, body) {
  const record = { id, title, pass: false, numbers: {}, error: null };
  try {
    const summary = body(record.numbers) || "";
    record.pass = true;
    record.summary = summary;
  } catch (error) {
    record.error = error instanceof Failed ? error.message : `${error.name}: ${error.message}`;
  }
  scenarios.push(record);
  console.log(`${record.pass ? "PASS" : "FAIL"}  ${id.padEnd(22)} ${title} :: ${record.pass ? record.summary : record.error}`);
  return record.pass;
}

function dirOf(name) {
  const dir = path.join(outRoot, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- cenários

const built = {};
const judged = {};

function buildAndJudge(tag, brief, spanMm, leatherHex) {
  scenario(`M02-${tag}-build`, `Atlas constrói a ficha ${tag}`, (n) => {
    const run = build(dirOf(`build_${tag}`), brief);
    expect(run.code === 0, `código de saída ${run.code}`);
    expect(run.report && run.report.ok === true, `construtor recusou: ${JSON.stringify(run.report && run.report.error)}`);
    expect(JSON.stringify(run.files) === JSON.stringify(["prop.glb", "report.json", "source.blend"]),
      `arquivos inesperados em outDir: ${run.files.join(",")}`);
    const r = run.report;
    expect(r.files.source === "source.blend" && r.files.glb === "prop.glb", "chaves de files inesperadas");
    expect(near(r.derived.mmPerPx, 0.2, 1e-9), "mmPerPx diferente de 0,2");
    expect(JSON.stringify(r.frame.centerMm) === JSON.stringify([0, 0, 40]) && r.frame.widthMm === 200 && r.frame.heightMm === 200,
      "quadro da imagem diferente do esperado");
    const source = Object.fromEntries(r.provenance.map((p) => [p.param, p.source]));
    expect(source.heightMm === "ficha" && source.gripRadiusMm === "estimado" && source.pouchDepthMm === "estimado",
      "proveniência não separa ficha de estimado");
    expect(r.provenance.every((p) => typeof p.param === "string" && ["string", "number"].includes(typeof p.value)),
      "proveniência com valor que não é texto nem número");
    expect(r.parts.some((p) => p.name === "VS_Sling_Wood" && /Skin/.test(p.editable)), "partes sem a madeira editável");
    expect(Array.isArray(r.limitations) && r.limitations.length > 0, "laudo sem limitações");
    expect(r.tipCentersMm.left.length === 3 && r.tipCentersMm.right.length === 3, "tipCentersMm incompleto");
    built[tag] = {
      source: path.join(run.out, "source.blend"), glb: path.join(run.out, "prop.glb"), report: r, brief,
      sourceHash: sha256(path.join(run.out, "source.blend")), glbHash: sha256(path.join(run.out, "prop.glb")),
    };
    Object.assign(n, { builderHeightMm: r.measured.heightMm, builderSpanMm: r.measured.spanMm, triangles: r.measured.triangles, seconds: run.seconds });
    return `altura ${fmt(r.measured.heightMm)} mm, vão ${fmt(r.measured.spanMm)} mm, ${r.measured.triangles} triângulos, ${r.parts.length} partes`;
  });

  scenario(`M02-${tag}-qa`, `Vega aprova a ficha ${tag} medindo sozinha`, (n) => {
    const b = built[tag];
    expect(b, "construção ausente");
    const run = qa(dirOf(`qa_${tag}`), b.source, b.glb, brief);
    expect(run.code === 0, `código de saída ${run.code}`);
    expect(JSON.stringify(run.files) === JSON.stringify(["report.json"]), `QA gravou arquivos extras: ${run.files.join(",")}`);
    const failing = auditChecks(run.report);
    expect(failing.length === 0, `regras reprovadas: ${failing.join(", ")}`);
    const height = checkOf(run.report, "create.height").measured;
    const span = checkOf(run.report, "create.span").measured;
    const colors = checkOf(run.report, "create.colors").measured;
    const m = run.report.measurements;
    expect(near(height, HEIGHT_MM, 1), `altura ${height} fora de ${HEIGHT_MM} ± 1`);
    expect(near(span, spanMm, 2), `vão ${span} fora de ${spanMm} ± 2`);
    expect(colors <= 2, `erro de cor ${colors} acima de 2/255`);
    expect(m.colors.leather === leatherHex && m.colorErrors.leather <= 2, `couro medido ${m.colors.leather}, esperado ${leatherHex}`);
    expect(sha256(b.source) === b.sourceHash && sha256(b.glb) === b.glbHash, "o QA alterou os arquivos de entrada");
    judged[tag] = run.report;
    Object.assign(n, { heightMm: height, spanMm: span, colorError: colors, triangles: m.triangles, slots: m.slots, leather: m.colors.leather, seconds: run.seconds });
    return `altura ${fmt(height)} mm, vão ${fmt(span)} mm, cor ${fmt(colors, 4)}/255, couro ${m.colors.leather}, ${m.triangles} triângulos`;
  });
}

buildAndJudge("A", sheetA(), SPAN_A_MM, LEATHER_A);
buildAndJudge("B", sheetB(), SPAN_B_MM, LEATHER_B);

scenario("M02-diferenca", "A e B diferem na geometria avaliada", (n) => {
  expect(judged.A && judged.B, "laudos ausentes");
  const a = judged.A.measurements, b = judged.B.measurements;
  const delta = b.spanMm - a.spanMm;
  expect(near(delta, SPAN_B_MM - SPAN_A_MM, 2), `diferença de vão ${delta}`);
  expect(b.widthMm - a.widthMm > 8, "largura avaliada não mudou");
  expect(Math.abs(b.heightMm - a.heightMm) <= 1, "a altura mudou entre A e B");
  expect(built.A.glbHash !== built.B.glbHash && built.A.sourceHash !== built.B.sourceHash, "arquivos idênticos");
  Object.assign(n, { spanDeltaMm: delta, widthDeltaMm: b.widthMm - a.widthMm });
  return `vão +${fmt(delta)} mm, largura +${fmt(b.widthMm - a.widthMm)} mm, altura igual`;
});

const BACKGROUND = "#1B2330";

function renderViews(tag) {
  const frame = built[tag].report.frame;
  const scale = Math.max(frame.widthMm, frame.heightMm);
  const size = 512;
  const width = Math.round(size * frame.widthMm / scale), height = Math.round(size * frame.heightMm / scale);
  const front = { kind: "ortho", width, height, centerMm: frame.centerMm, direction: [0, -1, 0], orthoScaleMm: scale, distanceMm: 800, background: BACKGROUND };
  const free = (direction, extra = {}) => ({ kind: "ortho", width: 512, height: 512, centerMm: frame.centerMm, direction, orthoScaleMm: 205, distanceMm: 800, background: BACKGROUND, ...extra });
  return [
    { name: "front_material", ...front, style: "material" },
    { name: "front_clay", ...front, style: "clay" },
    { name: "front_flat", ...front, style: "flat" },
    { name: "front_silhouette", ...front, style: "silhouette", background: "#FFFFFF" },
    { name: "side_material", ...free([1, 0, 0]), style: "material" },
    { name: "side_clay", ...free([1, 0, 0]), style: "clay" },
    { name: "three_quarter_material", ...free([0.55, -0.75, 0.36]), style: "material" },
    { name: "three_quarter_clay", ...free([0.55, -0.75, 0.36]), style: "clay" },
    { name: "close_fork", ...free([0.3, -0.9, 0.25], { centerMm: [0, 0, 26], orthoScaleMm: 80 }), style: "material" },
    { name: "close_tip", ...free([0.25, -0.9, 0.3], { centerMm: [-30, 0, 100], orthoScaleMm: 92 }), style: "material" },
    { name: "mini", ...free([0.55, -0.75, 0.36], { width: 64, height: 64 }), style: "material" },
    { name: "game_iso", ...free([0.577, -0.577, 0.577], { width: 64, height: 64, orthoScaleMm: 230 }), style: "material" },
  ];
}

const rendered = {};
for (const [tag, leather, otherLeather] of [["A", LEATHER_A, LEATHER_B], ["B", LEATHER_B, LEATHER_A]]) {
  scenario(`M02-${tag}-render`, `Renders da ficha ${tag} pelo render.py`, (n) => {
    const b = built[tag];
    expect(b, "construção ausente");
    const views = renderViews(tag);
    const run = runWorker(path.join(WORKERS, "render.py"), dirOf(`render_${tag}`),
      { schemaVersion: 1, op: "render_views", scene: b.source, samples: 48, views });
    expect(run.code === 0 && run.report && run.report.ok === true, `render falhou (código ${run.code})`);
    expect(sha256(b.source) === b.sourceHash, "o render alterou o fonte");
    const images = {};
    for (const view of views) {
      const file = path.join(run.out, `view_${view.name}.png`);
      expect(fs.existsSync(file), `vista ausente: ${view.name}`);
      images[view.name] = readPng(file);
      expect(images[view.name].width === view.width && images[view.name].height === view.height, `dimensão errada em ${view.name}`);
    }
    // Paleta: cada cor da ficha aparece chapada na vista flat; o couro da outra ficha não aparece.
    const flat = images.front_flat;
    const counts = {};
    for (const [name, hex] of Object.entries(b.brief.materials)) {
      counts[name] = countColor(flat, hex);
      expect(counts[name] >= 60, `cor de ${name} (${hex}) com só ${counts[name]} px na vista flat`);
    }
    expect(countColor(flat, otherLeather) === 0, "a vista flat mostra o couro da outra ficha");
    // Registro: a pega da ficha cai no couro e a caixa do desenho bate com topo e base marcados.
    const frame = b.report.frame;
    const mmPerPixel = frame.widthMm / flat.width;
    const toPixel = (x, z) => [Math.round((x - (frame.centerMm[0] - frame.widthMm / 2)) / mmPerPixel),
      Math.round(((frame.centerMm[2] + frame.heightMm / 2) - z) / mmPerPixel)];
    const [gx, gy] = toPixel(0, 0);
    const median = patchMedian(flat, gx, gy);
    const target = hexToRgb(leather);
    expect(median.every((v, k) => Math.abs(v - target[k]) <= 2), `região do couro com ${median.join(",")}, esperado ${target.join(",")}`);
    // As tiras são curvas, não malhas: entre a bolsa e a amarração só elas têm a cor do elástico.
    const half = (tag === "A" ? SPAN_A_MM : SPAN_B_MM) / 2;
    const strips = [-1, 1].map((side) => {
      const columns = [toPixel(side * 0.45 * half, 0)[0], toPixel(side * 0.7 * half, 0)[0]];
      return countColor(flat, b.brief.materials.band, 2, Math.min(...columns), Math.max(...columns));
    });
    expect(strips[0] >= 40 && strips[1] >= 40, `tiras sem a cor do elástico na vista flat (${strips.join(" e ")} px)`);
    const box = contentBox(images.front_silhouette, "#FFFFFF", 40);
    const heightMm = (box.bottom - box.top + 1) * mmPerPixel;
    const topMm = frame.centerMm[2] + frame.heightMm / 2 - box.top * mmPerPixel;
    expect(near(heightMm, HEIGHT_MM, 1.5), `altura na silhueta frontal ${heightMm} mm`);
    expect(near(topMm, 120, 1.5), `topo na silhueta frontal em Z=${topMm} mm`);
    rendered[tag] = { dir: run.out, widthMm: (box.right - box.left + 1) * mmPerPixel };
    Object.assign(n, { leatherMedian: median, silhouetteHeightMm: heightMm, silhouetteTopMm: topMm, silhouetteWidthMm: rendered[tag].widthMm, flatCounts: counts, bandStripPixels: strips, seconds: run.seconds });
    return `${views.length} vistas, couro ${median.join(",")} na pega, silhueta ${fmt(heightMm, 1)} mm de altura`;
  });
}

scenario("M02-render-diferenca", "Os renders de A e B diferem como as fichas", (n) => {
  expect(rendered.A && rendered.B, "renders ausentes");
  const delta = rendered.B.widthMm - rendered.A.widthMm;
  expect(near(delta, SPAN_B_MM - SPAN_A_MM, 2.5), `diferença de largura na silhueta ${delta} mm`);
  n.silhouetteWidthDeltaMm = delta;
  return `silhueta frontal ${fmt(delta, 1)} mm mais larga em B`;
});

scenario("CRUZADO-A-ficha-B", "Vega reprova a construção A contra a ficha B", (n) => {
  expect(built.A, "construção ausente");
  const run = qa(dirOf("qa_A_contra_B"), built.A.source, built.A.glb, sheetB());
  expect(run.code === 0, `código de saída ${run.code}`);
  const failing = auditChecks(run.report);
  expect(JSON.stringify(failing) === JSON.stringify(["create.colors", "create.span"]), `regras reprovadas: ${failing.join(", ") || "nenhuma"}`);
  n.failing = failing;
  n.spanMm = checkOf(run.report, "create.span").measured;
  n.colorError = checkOf(run.report, "create.colors").measured;
  return `reprovou só create.span (${fmt(n.spanMm)} mm contra 114,24) e create.colors (${fmt(n.colorError, 1)}/255)`;
});

scenario("M03-malha", "Orçamento, malha, UV, junção e notas dos laudos de A e B", (n) => {
  const parts = [];
  for (const tag of ["A", "B"]) {
    const r = judged[tag];
    expect(r, `laudo ${tag} ausente`);
    for (const id of ["create.budget", "mesh.finite", "mesh.faces", "mesh.duplicates", "mesh.open_edges", "uv.valid"]) {
      expect(checkOf(r, id).verdict === "pass", `${id} não passou em ${tag}`);
    }
    const m = r.measurements;
    expect(m.triangles <= 5000 && m.slots <= 5, `orçamento estourado em ${tag}`);
    expect(m.uvDensityPxPerM512 > 0 && m.components >= 1 && m.vertices > 0, `medições ausentes em ${tag}`);
    const notes = r.notes.join(" | ");
    for (const word of ["Junção", "Densidade UV", "Limitação", "Bake dispensado"]) expect(notes.includes(word), `nota ausente em ${tag}: ${word}`);
    expect(m.junction.woodIslands === 1 && m.junction.openEdges === 0 && m.junction.triangles > 0,
      `a madeira de ${tag} não é uma ilha única e fechada na junção`);
    expect(m.junction.maxDihedralDeg < 60, `vinco de ${m.junction.maxDihedralDeg}° na junção de ${tag}`);
    n[tag] = { triangles: m.triangles, slots: m.slots, components: m.components, uvDensityPxPerM512: m.uvDensityPxPerM512, junction: m.junction };
    parts.push(`${tag}: ${m.triangles} triângulos, ${m.slots} slots, ${m.components} ilhas, UV ${fmt(m.uvDensityPxPerM512, 0)} px/m, diedro máx. ${fmt(m.junction.maxDihedralDeg, 1)}°`);
  }
  return parts.join("; ");
});

scenario("M03-orcamento-baixo", "Vega reprova quando a ficha pede menos triângulos", (n) => {
  const brief = sheetA();
  brief.budget.triangles = 1000;
  const run = qa(dirOf("qa_orcamento_baixo"), built.A.source, built.A.glb, brief);
  const failing = auditChecks(run.report);
  expect(JSON.stringify(failing) === JSON.stringify(["create.budget"]), `regras reprovadas: ${failing.join(", ") || "nenhuma"}`);
  n.failing = failing;
  return "reprovou só create.budget";
});

scenario("M01-partes", "O fonte abre com partes editáveis e não é um plano com imagem", (n) => {
  const r = judged.A;
  expect(r, "laudo ausente");
  expect(checkOf(r, "create.parts").verdict === "pass" && checkOf(r, "create.volume").verdict === "pass", "partes ou volume reprovados");
  const parts = r.measurements.parts;
  const wood = parts.find((p) => p.name === "VS_Sling_Wood");
  expect(wood && wood.modifiers.includes("SKIN") && wood.modifiers.includes("SUBSURF"), "madeira sem Skin + Subdivision vivos");
  expect(parts.filter((p) => p.modifiers.length > 0 || p.type === "CURVE").length >= 5, "poucas partes com construção viva");
  expect(parts.every((p) => p.renderVisible), "há parte editável fora do render");
  expect(r.measurements.depthMm >= 5, "profundidade abaixo de 5 mm");
  Object.assign(n, { parts: parts.map((p) => `${p.name}:${p.type}:${p.modifiers.join("+") || "-"}`), depthMm: r.measurements.depthMm });
  return `${parts.length} partes, madeira com ${wood.modifiers.join("+")}, profundidade ${fmt(r.measurements.depthMm, 1)} mm`;
});

// Regressão: a cópia de entrega fica numa coleção desligada e derrubava a inspeção da peça aprovada.
scenario("M01-inspecao", "A inspeção do aplicativo lê o fonte construído: partes ajustáveis, cópia de entrega de fora", (n) => {
  const b = built.A;
  expect(b, "construção ausente");
  const run = runWorker(path.join(WORKERS, "inspect.py"), dirOf("inspect_A"),
    { schemaVersion: 1, op: "inspect", scene: b.source, thumbnails: true, thumbSize: 96, samples: 4 });
  expect(run.code === 0 && run.report && run.report.ok === true, `inspeção falhou (código ${run.code})`);
  expect(sha256(b.source) === b.sourceHash, "a inspeção alterou o fonte");
  const objects = run.report.objects;
  const delivery = objects.find((o) => o.name === "VS_Sling_LOD0");
  expect(delivery && delivery.triangles > 0, "cópia de entrega ausente da lista ou sem medida");
  expect(delivery.editable === false && delivery.reasons.join() === "hidden", `cópia de entrega com motivos ${delivery.reasons.join()}`);
  const parts = objects.filter((o) => o.type === "MESH" && o.editable);
  expect(parts.length >= 10, `só ${parts.length} partes ajustáveis`);
  for (const part of parts) expect(run.files.includes(run.report.files[`thumb:${part.name}`]), `miniatura ausente: ${part.name}`);
  expect(!("thumb:VS_Sling_LOD0" in run.report.files), "miniatura de objeto que a cena não mostra");
  const root = run.report.anchors.find((a) => a.name === "VS_Sling_Root");
  expect(root && root.nearestMesh && root.nearestMesh !== "VS_Sling_LOD0", `raiz com malha mais próxima ${root && root.nearestMesh}`);
  Object.assign(n, { objects: objects.length, editableParts: parts.length, deliveryReasons: delivery.reasons, rootNearest: root.nearestMesh, rootDistanceMm: root.distanceMm });
  return `${parts.length} partes ajustáveis com miniatura; VS_Sling_LOD0 fora por "hidden"; raiz junto de ${root.nearestMesh}`;
});

scenario("ENTREGA-sem-caminho-local", "Fonte, GLB e vistas não carregam caminho desta máquina nem metadados de render", (n) => {
  expect(built.A && rendered.A, "construção ou renders ausentes");
  const files = [built.A.source, built.A.glb, ...fs.readdirSync(rendered.A.dir).filter((name) => name.endsWith(".png")).map((name) => path.join(rendered.A.dir, name))];
  for (const file of files) {
    const bytes = fs.readFileSync(file);
    const hits = scanBytes(bytes);
    expect(hits.length === 0, `${path.basename(file)} carrega caminho local (${hits.map((h) => h.encoding).join(", ")})`);
    if (file.endsWith(".png")) {
      const keys = pngTextKeys(bytes).filter((key) => ["File", "Date", "Time", "Camera", "Scene", "Note", "Hostname"].includes(key));
      expect(keys.length === 0, `${path.basename(file)} com metadados de render: ${keys.join(", ")}`);
    }
  }
  n.files = files.length;
  return `${files.length} arquivos entregues sem caminho local`;
});

scenario("M04-glb-arquivo", "GLB autocontido, Y para cima, sem referência externa", (n) => {
  for (const tag of ["A", "B"]) {
    const r = judged[tag];
    expect(r, "laudo ausente");
    expect(checkOf(r, "glb.roundtrip").verdict === "pass" && checkOf(r, "glb.axes").verdict === "pass", `GLB ${tag} reprovado`);
    expect(checkOf(r, "glb.roundtrip").measured <= 0.1, "caixa do GLB acima de 0,1 mm");
    const g = r.measurements.glb;
    expect(g.triangles === r.measurements.triangles && g.materials === r.measurements.slots
      && g.components === r.measurements.componentsWelded, "contagens do GLB diferem da cópia avaliada");
    const glb = parseGlb(built[tag].glb);
    const uris = findKey(glb.json, "uri");
    expect(uris.length === 0, `GLB com uri: ${uris.join(", ")}`);
    expect(!glb.json.images && !glb.json.textures, "GLB com imagem ou textura");
    expect(glb.json.buffers.length === 1 && glb.json.buffers[0].byteLength <= glb.binLength, "buffer do GLB inconsistente");
    expect(glb.json.materials.map((m) => m.name).sort().join(",") === "band,gem,leather,metal,wood", "materiais do GLB inesperados");
    let low = Infinity, high = -Infinity;
    for (const mesh of glb.json.meshes) for (const primitive of mesh.primitives) {
      const accessor = glb.json.accessors[primitive.attributes.POSITION];
      low = Math.min(low, accessor.min[1]); high = Math.max(high, accessor.max[1]);
    }
    expect(near((high - low) * 1000, HEIGHT_MM, 1), `altura no arquivo (eixo Y) de ${(high - low) * 1000} mm`);
    n[`fileHeightMm${tag}`] = (high - low) * 1000;
    n[`bboxErrorMm${tag}`] = checkOf(r, "glb.roundtrip").measured;
    n[`bytes${tag}`] = glb.data.length;
  }
  return `caixa a ${fmt(n.bboxErrorMmA, 4)} mm, altura no arquivo ${fmt(n.fileHeightMmA)} mm em +Y, zero uri`;
});

function corrupted(name, change) {
  const dir = dirOf(`glb_${name}`);
  const input = path.join(dir, "input");
  fs.mkdirSync(input, { recursive: true });
  const glb = parseGlb(built.A.glb);
  const file = path.join(input, "prop.glb");
  fs.writeFileSync(file, change(Buffer.from(glb.data), glb));
  return { dir, file };
}

for (const [name, title, change] of [
  ["truncado", "GLB truncado é falha técnica", (data) => data.subarray(0, Math.floor(data.length * 0.6))],
  ["cabecalho", "GLB com cabeçalho corrompido é falha técnica", (data) => { data[0] ^= 0xff; return data; }],
  ["json", "GLB com JSON corrompido é falha técnica", (data, glb) => { data.fill(0xff, glb.jsonStart, glb.jsonStart + 8); return data; }],
]) {
  scenario(`M04-glb-${name}`, title, (n) => {
    expect(built.A, "construção ausente");
    const { dir, file } = corrupted(name, change);
    const run = qa(dir, built.A.source, file, sheetA());
    expect(run.code !== 0, "o QA terminou com código 0 para um GLB corrompido");
    expect(run.report === null, "o QA gravou laudo para um GLB corrompido");
    n.exitCode = run.code;
    return `código ${run.code}, sem laudo`;
  });
}

scenario("M04-glb-ausente", "GLB ausente é falha técnica", (n) => {
  const run = qa(dirOf("glb_ausente"), built.A.source, path.join(outRoot, "glb_ausente", "nao_existe.glb"), sheetA());
  expect(run.code !== 0 && run.report === null, "o QA não falhou para GLB ausente");
  n.exitCode = run.code;
  return `código ${run.code}, sem laudo`;
});

scenario("M04-glb-binario", "GLB com bytes trocados no bloco binário nunca passa", (n) => {
  const { dir, file } = corrupted("binario", (data, glb) => {
    const start = glb.binStart + (Math.floor(glb.binLength / 2) & ~3);
    for (let i = start; i < start + 512; i++) data[i] ^= 0xff;
    return data;
  });
  const run = qa(dir, built.A.source, file, sheetA());
  if (run.report === null) {
    expect(run.code !== 0, "sem laudo e com código 0");
    n.outcome = `falha técnica (código ${run.code})`;
  } else {
    const failing = auditChecks(run.report);
    expect(run.report.verdict === "fail" && failing.includes("glb.roundtrip"), "o QA aprovou um GLB com bytes trocados");
    n.outcome = `reprovado em ${failing.join(", ")}`;
  }
  return n.outcome;
});

// Defeitos propositais na cópia de entrega, feitos por um auxiliar de teste, nunca pelos workers do produto.
for (const [mutation, title, extra, mustFail, exactly] of [
  ["open_edge", "face removida abre a malha", {}, ["mesh.open_edges", "create.volume"], false],
  ["duplicate_face", "face duplicada", {}, ["mesh.duplicates"], false],
  ["collapse_uv", "UV colapsada", {}, ["uv.valid"], true],
  ["degenerate", "triângulo degenerado", {}, ["mesh.faces"], false],
  ["flat_plane", "plano com imagem no lugar da peça", {}, ["create.volume", "create.span"], false],
  ["both_visible", "entrega e partes juntas no render", {}, ["create.parts"], true],
  ["non_finite", "coordenada não finita na entrega", {}, ["mesh.finite"], false],
  ["glb_zup", "GLB exportado com Z para cima", {}, ["glb.axes", "glb.roundtrip"], true],
  ["scale", "altura 0,7 mm acima passa", { factor: 1.0044 }, [], true],
  ["scale", "altura 1,06 mm acima reprova", { factor: 1.0066 }, ["create.height"], true],
]) {
  const name = `${mutation}${extra.factor ? "_" + String(extra.factor).replace(".", "_") : ""}`;
  scenario(`MUT-${name}`, `Vega e o defeito: ${title}`, (n) => {
    expect(built.A, "construção ausente");
    const made = mutate(dirOf(`mut_${name}`), built.A.source, mutation, extra);
    expect(made.code === 0 && made.report && made.report.ok, `auxiliar de mutação falhou (código ${made.code})`);
    expect(sha256(built.A.source) === built.A.sourceHash, "o auxiliar alterou o fonte original");
    const glb = made.report.files.glb ? path.join(made.out, "prop.glb") : built.A.glb;
    const run = qa(dirOf(`mut_${name}_qa`), path.join(made.out, "source.blend"), glb, sheetA());
    expect(run.code === 0, `código de saída ${run.code}`);
    const failing = auditChecks(run.report);
    for (const id of mustFail) expect(failing.includes(id), `${id} deveria reprovar; reprovadas: ${failing.join(", ") || "nenhuma"}`);
    if (exactly) expect(JSON.stringify(failing) === JSON.stringify([...mustFail].sort()), `reprovadas: ${failing.join(", ") || "nenhuma"}`);
    n.failing = failing;
    n.heightMm = checkOf(run.report, "create.height").measured;
    return failing.length ? `reprovou ${failing.join(", ")}` : `aprovou com altura ${fmt(n.heightMm)} mm`;
  });
}

// Recusas de domínio do construtor: nenhuma grava arquivo além do laudo.
for (const [name, code, edit] of [
  ["ordem", "brief_invalid_order", (s) => { s.points.fork = [0.5, 0.75]; }],
  ["vao", "brief_span_impractical", (s) => { s.points.leftTip = [0.4875, 0.15]; s.points.rightTip = [0.5125, 0.15]; }],
  ["altura", "brief_height_out_of_range", (s) => { s.heightMm = 5; }],
  ["cor", "brief_color_invalid", (s) => { s.materials.gem = "verde"; }],
  ["receita", "recipe_unsupported", (s) => { s.recipe = "character.v1"; }],
  ["orcamento", "brief_budget_unreachable", (s) => { s.budget.triangles = 800; }],
  ["estimativa", "brief_inferred_impractical", (s) => { s.heightMm = 60; }],
  ["topo", "brief_invalid_order", (s) => { s.points.leftTip = [0.245, 0.1]; s.points.rightTip = [0.755, 0.1]; }],
  ["ficha", "brief_malformed", (s) => { delete s.points.grip; }],
]) {
  scenario(`RECUSA-${name}`, `Atlas recusa com ${code}`, (n) => {
    const brief = sheetA();
    edit(brief);
    const run = build(dirOf(`recusa_${name}`), brief);
    expect(run.code === 0, `código de saída ${run.code}`);
    expect(run.report && run.report.ok === false, "o construtor não recusou");
    expect(run.report.error && run.report.error.code === code, `código ${run.report.error && run.report.error.code}`);
    expect(typeof run.report.error.message === "string" && run.report.error.message.length > 0, "recusa sem mensagem");
    expect(JSON.stringify(run.files) === JSON.stringify(["report.json"]), `a recusa gravou arquivos: ${run.files.join(",")}`);
    n.code = run.report.error.code;
    n.message = run.report.error.message;
    return `"${run.report.error.message}"`;
  });
}

// Fichas diferentes da de aceite: a receita tem de continuar medindo certo fora do exemplo.
// Altura e vão esperados são contas à mão sobre as marcações (vão = abertura horizontal entre as pontas).
for (const [name, title, expectHeight, expectSpan, bodyLevels, edit, gripDrift = false] of [
  ["assimetrica", "pontas desniveladas e cabo inclinado", 160, 97.142857, 2, (s) => {
    s.points = { top: [0.5, 0.08], bottom: [0.53, 0.92], leftTip: [0.27, 0.16], rightTip: [0.78, 0.11], fork: [0.5, 0.52], grip: [0.515, 0.72] };
  }],
  ["larga", "vão de 136 mm", 160, 136, 2, (s) => { s.points.leftTip = [0.16, 0.15]; s.points.rightTip = [0.84, 0.15]; }],
  ["muito_larga", "vão de 288 mm, 1,8 vez a altura", 160, 288, 1, (s) => {
    s.annotationFrame = { width: 1536, height: 1024 }; s.points.leftTip = [0.02, 0.15]; s.points.rightTip = [0.98, 0.15];
  }],
  ["pontas_baixas", "pontas marcadas bem abaixo do topo", 160, 120, 2, (s) => { s.points.leftTip = [0.2, 0.38]; s.points.rightTip = [0.8, 0.38]; }],
  ["rasa", "bifurcação alta com vão largo, sem altura para a bolsa de tamanho normal", 160, 136, 2, (s) => {
    s.points.leftTip = [0.16, 0.15]; s.points.rightTip = [0.84, 0.15]; s.points.fork = [0.5, 0.28];
  }],
  ["desnivelada", "ponta esquerda 60 mm abaixo da direita", 160, 102, 2, (s) => {
    s.points.leftTip = [0.245, 0.45]; s.points.rightTip = [0.755, 0.15]; s.points.fork = [0.5, 0.6];
  }],
  ["cantos", "marcações nas bordas da imagem e bifurcação perto da pega", 160, 160, 2, (s) => {
    s.points = { top: [0.5, 0.0], bottom: [0.5, 1.0], leftTip: [0.0, 0.08], rightTip: [1.0, 0.08], fork: [0.5, 0.6], grip: [0.5, 0.75] };
  }, true],
  ["fina", "pega fina, corpo com um nível de subdivisão para caber no orçamento", 160, 102, 1, (s) => {
    s.inferred = { gripRadiusMm: 6.5, pouchDepthMm: 6 };
  }],
  ["pequena", "peça de 60 mm", 60, 38.25, 2, (s) => { s.heightMm = 60; s.inferred = { gripRadiusMm: 3.4, pouchDepthMm: 2.6 }; }],
  ["alta", "peça de 400 mm com a estimativa padrão de 9 mm", 400, 255, 1, (s) => { s.heightMm = 400; }],
  ["grande", "peça de 320 mm em quadro retangular", 320, 174.545455, 2, (s) => {
    s.heightMm = 320; s.inferred = { gripRadiusMm: 18, pouchDepthMm: 14 }; s.annotationFrame = { width: 1536, height: 1024 };
    s.points = { top: [0.5, 0.06], bottom: [0.5, 0.94], leftTip: [0.34, 0.1], rightTip: [0.66, 0.1], fork: [0.5, 0.5], grip: [0.5, 0.72] };
  }],
]) {
  scenario(`VAR-${name}`, `Outra ficha: ${title}`, (n) => {
    const brief = sheetA();
    edit(brief);
    const made = build(dirOf(`var_${name}`), brief);
    expect(made.code === 0 && made.report && made.report.ok === true, `construção falhou: ${JSON.stringify(made.report && made.report.error)} (código ${made.code})`);
    const levels = made.report.provenance.find((p) => p.param === "subdivisão do corpo").value;
    expect(levels === bodyLevels, `corpo com ${levels} níveis de subdivisão`);
    // A calibração do construtor fecha na altura da ficha; quando o raio da pega não fecha, o laudo avisa.
    expect(Math.abs(made.report.measured.heightMm - expectHeight) <= 0.01, `calibração parou em ${made.report.measured.heightMm} mm`);
    const drift = made.report.limitations.filter((line) => line.startsWith("Raio da pega"));
    expect(drift.length === (gripDrift ? 1 : 0), `aviso de raio da pega: ${drift.length ? drift.join(" ") : "ausente"}`);
    const run = qa(dirOf(`var_${name}_qa`), path.join(made.out, "source.blend"), path.join(made.out, "prop.glb"), brief);
    expect(run.code === 0, `código de saída ${run.code}`);
    const failing = auditChecks(run.report);
    expect(failing.length === 0, `regras reprovadas: ${failing.join(", ")}`);
    const height = checkOf(run.report, "create.height").measured;
    const span = checkOf(run.report, "create.span").measured;
    expect(near(height, expectHeight, 1), `altura ${height} fora de ${expectHeight} ± 1`);
    expect(near(span, expectSpan, 2), `vão ${span} fora de ${expectSpan} ± 2`);
    expect(run.report.measurements.triangles <= 5000, "acima de 5.000 triângulos");
    Object.assign(n, { heightMm: height, expectedHeightMm: expectHeight, spanMm: span, expectedSpanMm: expectSpan,
      triangles: run.report.measurements.triangles, bodyLevels: levels, gripRadiusNote: drift[0] || null });
    return `altura ${fmt(height)} de ${expectHeight} mm, vão ${fmt(span)} de ${fmt(expectSpan)} mm, ${n.triangles} triângulos${drift.length ? ", raio da pega avisado" : ""}`;
  });
}

// ---------------------------------------------------------------- evidência

const passed = scenarios.filter((s) => s.pass).length;
const summary = {
  startedAt, finishedAt: new Date().toISOString(), node: process.version, blender: blenderVersion,
  platform: `${os.platform()} ${os.release()}`,
  expectations: { heightMm: HEIGHT_MM, spanAMm: SPAN_A_MM, spanBMm: SPAN_B_MM, leatherB: LEATHER_B, limits: LIMITS },
  totals: { scenarios: scenarios.length, pass: passed, fail: scenarios.length - passed },
  scenarios,
};
fs.writeFileSync(path.join(outRoot, "summary.json"), JSON.stringify(summary, null, 1));

function walk(dir, list = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, list);
    else if (entry.name !== "hashes.sha256") list.push(full);
  }
  return list;
}
const lines = walk(outRoot).sort().map((file) => `${sha256(file)}  ${path.relative(outRoot, file).split(path.sep).join("/")}`);
fs.writeFileSync(path.join(outRoot, "hashes.sha256"), lines.join("\n") + "\n");

console.log(`${passed}/${scenarios.length} cenários passaram. Evidência em ${path.relative(process.cwd(), outRoot) || "."}`);
process.exit(passed === scenarios.length ? 0 : 1);
