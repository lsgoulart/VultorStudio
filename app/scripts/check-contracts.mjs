#!/usr/bin/env node
/**
 * Conferência de contrato entre o núcleo Rust e os tipos da interface.
 *
 * Os testes de integração gravam cada troca real (comando, pedido, resposta, erro e eventos)
 * quando `VS_CONTRACT_DIR` está definido. Este script transforma as amostras em constantes
 * TypeScript anotadas com os tipos de `src/bridge/types.ts` e pede ao compilador para conferir:
 * campo ausente, campo a mais, `null` onde o tipo não aceita e valor fora de uma união de literais
 * viram erro de tipo.
 *
 * Uso: node scripts/check-contracts.mjs <pasta com *.jsonl> [--out <relatorio.json>] [--keep]
 * Sai com código 1 se houver divergência ou nenhuma amostra.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
let samplesDir = null;
let outFile = null;
let keep = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--out') outFile = resolve(args[(i += 1)]);
  else if (args[i] === '--keep') keep = true;
  else samplesDir = resolve(args[i]);
}
if (!samplesDir || !existsSync(samplesDir)) {
  console.error('Informe a pasta com as amostras (*.jsonl) gravadas pelos testes de integração.');
  process.exit(1);
}

const MAX_PER_SLOT = 14;
const MAX_STRING = 160;

/** Assinatura da forma de um valor: chaves e tipos, com listas reduzidas ao conjunto de formas dos itens. */
function shape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${[...new Set(value.map(shape))].sort().join('|')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${key}:${shape(value[key])}`)
      .join(',')}}`;
  }
  return typeof value;
}

/** Encurta textos longos: o tipo deles é `string` e o tamanho não muda a conferência. */
function trim(value) {
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (Array.isArray(value)) return value.map(trim);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trim(v)]));
  return value;
}

/** slot → Map(assinatura → {value, origin}) */
const slots = new Map();
function add(slot, type, value, origin) {
  if (!slots.has(slot)) slots.set(slot, { type, samples: new Map(), seen: 0 });
  const entry = slots.get(slot);
  entry.seen += 1;
  const signature = shape(value);
  if (!entry.samples.has(signature) && entry.samples.size < MAX_PER_SLOT) entry.samples.set(signature, { value: trim(value), origin });
}

const files = readdirSync(samplesDir).filter((name) => name.endsWith('.jsonl'));
let lines = 0;
const unknownCommands = new Set();
const typesSource = readFileSync(join(appDir, 'src', 'bridge', 'types.ts'), 'utf8');
const commandsBlock = typesSource.slice(typesSource.indexOf('export interface Commands {'), typesSource.indexOf('export type CommandName'));
const known = new Set([...commandsBlock.matchAll(/^\s{2}([a-z_]+):\s*\{/gm)].map((m) => m[1]));

for (const file of files) {
  const text = readFileSync(join(samplesDir, file), 'utf8');
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    lines += 1;
    const sample = JSON.parse(line);
    const origin = `${file}:${index + 1}`;
    if (sample.event) {
      add('evento studio:change', 'ChangeEvent', sample.event, origin);
      return;
    }
    if (!known.has(sample.command)) {
      // Comando que o contrato da interface não declara: só interessa se o núcleo o aceitou.
      if (sample.ok) unknownCommands.add(sample.command);
      return;
    }
    if (sample.ok) {
      add(`${sample.command} · resposta`, `Commands['${sample.command}']['out']`, sample.result, origin);
      add(`${sample.command} · pedido`, `Commands['${sample.command}']['in']`, sample.payload, origin);
    } else {
      add('erro tipado', 'StudioError', sample.error, origin);
    }
  });
}
if (!lines) {
  console.error('Nenhuma amostra encontrada. Rode os testes de integração com VS_CONTRACT_DIR definido.');
  process.exit(1);
}

const workDir = join(appDir, 'tests', 'contracts', '.generated');
rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });
const index = [];
const source = ["import type { ChangeEvent, Commands, StudioError } from '../../../src/bridge/types';", ''];
for (const [slot, entry] of [...slots.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  for (const { value, origin } of entry.samples.values()) {
    // Uma amostra por linha: o número da linha do erro identifica a amostra.
    source.push(`export const s${index.length}: ${entry.type} = ${JSON.stringify(value)};`);
    index.push({ line: source.length, slot, origin });
  }
}
source.push('export type { ChangeEvent, Commands, StudioError };', '');
writeFileSync(join(workDir, 'samples.ts'), source.join('\n'));
writeFileSync(
  join(workDir, 'tsconfig.json'),
  JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [] }, files: ['./samples.ts'] }, null, 2),
);

const tsc = join(appDir, 'node_modules', 'typescript', 'bin', 'tsc');
const run = spawnSync(process.execPath, [tsc, '-p', join(workDir, 'tsconfig.json'), '--pretty', 'false'], { cwd: appDir, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;

const problems = new Map();
let current = null;
for (const line of output.split(/\r?\n/)) {
  const match = /samples\.ts\((\d+),\d+\): error (TS\d+): (.*)$/.exec(line);
  if (match) {
    const sample = index.find((entry) => entry.line === Number(match[1]));
    current = { slot: sample?.slot ?? 'amostra desconhecida', origin: sample?.origin ?? '', code: match[2], text: match[3] };
    const key = `${current.slot}|${current.text}`;
    if (!problems.has(key)) problems.set(key, { ...current, detail: [], count: 0 });
    current = problems.get(key);
    current.count += 1;
  } else if (current && /^\s+\S/.test(line) && current.count === 1) {
    current.detail.push(line.trim());
  }
}

const slotsReport = [...slots.entries()].map(([slot, entry]) => ({ slot, seen: entry.seen, checked: entry.samples.size })).sort((a, b) => a.slot.localeCompare(b.slot));
const declaredOnly = [...known].filter((name) => !slots.has(`${name} · resposta`)).sort();
const report = {
  checkedAt: new Date().toISOString(),
  files: files.length,
  exchanges: lines,
  samplesChecked: index.length,
  commandsWithSamples: slotsReport.filter((row) => row.slot.endsWith('· resposta')).length,
  commandsDeclared: known.size,
  commandsWithoutSample: declaredOnly,
  acceptedButUndeclared: [...unknownCommands].sort(),
  problems: [...problems.values()],
  slots: slotsReport,
};
if (outFile) writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
if (!keep) rmSync(workDir, { recursive: true, force: true });

console.log(`${lines} trocas reais em ${files.length} arquivos; ${index.length} formas distintas conferidas em ${report.commandsWithSamples} de ${known.size} comandos.`);
if (declaredOnly.length) console.log(`Sem amostra de resposta: ${declaredOnly.join(', ')}`);
if (unknownCommands.size) console.log(`REPROVA  o núcleo aceita comandos que o contrato da interface não declara: ${report.acceptedButUndeclared.join(', ')}`);
for (const problem of report.problems) {
  console.log(`REPROVA  ${problem.slot} (${problem.origin}): ${problem.text}`);
  for (const detail of problem.detail.slice(0, 6)) console.log(`           ${detail}`);
}
const failed = report.problems.length > 0 || unknownCommands.size > 0 || (run.status !== 0 && report.problems.length === 0);
if (run.status !== 0 && report.problems.length === 0) console.log(output.split(/\r?\n/).slice(0, 20).join('\n'));
console.log(failed ? `Contrato: ${report.problems.length} divergência(s).` : 'Contrato: nenhuma divergência.');
process.exit(failed ? 1 : 0);
