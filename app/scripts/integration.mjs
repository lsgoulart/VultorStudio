#!/usr/bin/env node
/**
 * Testes de integração do núcleo: comandos IPC reais, SQLite real, Blender real e servidores HTTP
 * controlados em loopback. Roda todos os alvos de `src-tauri/tests/*.rs`.
 *
 * Uso: node scripts/integration.mjs [--evidence <pasta>] [--contracts <pasta>] [--threads <n>] [alvo ...]
 *   --evidence  pasta onde os testes copiam renders, laudos e manifestos, e onde fica o log de cada alvo
 *   --contracts pasta onde cada troca real com o núcleo é gravada, para `scripts/check-contracts.mjs`
 *   --threads   testes em paralelo dentro de cada alvo (padrão 3; cada teste pode abrir um Blender)
 *   alvo        nome de arquivo de teste sem extensão (padrão: todos)
 *
 * Sai com código 1 se algum teste falhar, se algum teste estiver ignorado ou se o Blender não for achado.
 * Nenhum teste fala com serviços reais desta máquina além do Blender local.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const crateDir = join(appDir, 'src-tauri');

const args = process.argv.slice(2);
let evidence = null;
let contracts = null;
let threads = '3';
const wanted = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--evidence') evidence = resolve(args[(i += 1)] ?? '');
  else if (args[i] === '--contracts') contracts = resolve(args[(i += 1)] ?? '');
  else if (args[i] === '--threads') threads = String(Number.parseInt(args[(i += 1)] ?? '', 10) || 3);
  else wanted.push(args[i]);
}

function findBlender() {
  const fromEnv = process.env.BLENDER_BIN;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const roots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean);
  for (const root of roots) {
    const base = join(root, 'Blender Foundation');
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base).sort().reverse()) {
      const exe = join(base, name, 'blender.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

const blender = findBlender();
if (!blender) {
  console.error('Blender não encontrado. Defina BLENDER_BIN com o caminho do blender.exe e rode de novo.');
  process.exit(1);
}

const all = readdirSync(join(crateDir, 'tests'))
  .filter((name) => name.endsWith('.rs'))
  .map((name) => name.slice(0, -3))
  .sort();
const targets = wanted.length ? wanted : all;
const unknown = targets.filter((name) => !all.includes(name));
if (unknown.length) {
  console.error(`Alvo desconhecido: ${unknown.join(', ')}. Disponíveis: ${all.join(', ')}.`);
  process.exit(1);
}

const env = { ...process.env, BLENDER_BIN: blender };
if (evidence) {
  mkdirSync(join(evidence, 'logs'), { recursive: true });
  env.VS_EVIDENCE_DIR = evidence;
}
if (contracts) {
  mkdirSync(contracts, { recursive: true });
  env.VS_CONTRACT_DIR = contracts;
}

// Entradas de processo auxiliar marcadas com #[ignore]: não são testes, são o corpo do processo que os
// testes de queda iniciam e matam. Qualquer outro teste ignorado reprova o alvo.
const HELPERS = new Set(['d04_app_process']);

const summary = [];
let failed = false;
for (const target of targets) {
  const started = Date.now();
  const run = spawnSync('cargo', ['test', '--test', target, '--', `--test-threads=${threads}`], { cwd: crateDir, env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  if (evidence) writeFileSync(join(evidence, 'logs', `${target}.log`), output);
  const result = /test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/.exec(output);
  const helpers = [...output.matchAll(/^test (\S+) \.\.\. ignored/gm)].filter((match) => HELPERS.has(match[1])).length;
  const row = {
    target,
    exitCode: run.status,
    passed: result ? Number(result[2]) : 0,
    failed: result ? Number(result[3]) : 0,
    ignored: result ? Number(result[4]) - helpers : 0,
    helpers,
    seconds: Math.round((Date.now() - started) / 100) / 10,
  };
  summary.push(row);
  const ok = run.status === 0 && result && row.failed === 0 && row.ignored === 0 && row.passed > 0;
  if (!ok) {
    failed = true;
    process.stdout.write(output.split(/\r?\n/).slice(-60).join('\n'));
    process.stdout.write('\n');
  }
  console.log(`${ok ? 'PASSOU' : 'FALHOU'}  ${target.padEnd(10)} ${row.passed} passaram, ${row.failed} falharam, ${row.ignored} ignorados${row.helpers ? `, ${row.helpers} processo auxiliar fora da contagem` : ''}, ${row.seconds} s`);
}

const totals = summary.reduce((acc, row) => ({ passed: acc.passed + row.passed, failed: acc.failed + row.failed, ignored: acc.ignored + row.ignored, helpers: acc.helpers + row.helpers }), { passed: 0, failed: 0, ignored: 0, helpers: 0 });
console.log(`Total: ${totals.passed} passaram, ${totals.failed} falharam, ${totals.ignored} ignorados em ${summary.length} alvos.${totals.helpers ? ` ${totals.helpers} entrada de processo auxiliar (#[ignore]) não é teste e fica fora da contagem.` : ''}`);
if (evidence) {
  writeFileSync(join(evidence, 'integration-summary.json'), `${JSON.stringify({ finishedAt: new Date().toISOString(), blender, threads: Number(threads), targets: summary, totals }, null, 2)}\n`);
}
process.exit(failed ? 1 : 0);
