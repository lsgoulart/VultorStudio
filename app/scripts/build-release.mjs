#!/usr/bin/env node
/**
 * Build de uso: compila o front-end, o núcleo e o instalador, sem deixar no executável
 * a pasta pessoal de quem compilou nem a pasta do projeto, e audita o resultado (S02).
 *
 * Uso: node scripts/build-release.mjs [--no-bundle]
 *   --no-bundle   só o executável e os recursos em src-tauri/target/release, sem instalador
 *
 * Os caminhos de compilação são trocados por rótulos neutros com `--remap-path-prefix`.
 * Nada é instalado fora do projeto: as ferramentas do empacotador ficam em src-tauri/target/.tauri.
 */
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const appDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const noBundle = process.argv.includes('--no-bundle');
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo');
const rustupHome = process.env.RUSTUP_HOME ?? join(homedir(), '.rustup');
// Quando mais de um prefixo casa, o rustc usa o último: o geral vem primeiro, os específicos depois.
const flags = [
  `--remap-path-prefix=${homedir()}=home`,
  `--remap-path-prefix=${resolve(appDir, '..')}=vultorstudio`,
  `--remap-path-prefix=${rustupHome}=rustup`,
  `--remap-path-prefix=${cargoHome}=cargo`,
];
// Separador 0x1F: funciona mesmo com espaços nos caminhos.
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') };
delete env.RUSTFLAGS;

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// `--locked`: o Cargo falha em vez de alterar o Cargo.lock; a build de uso sai exatamente das versões travadas.
const build = spawnSync(npm, ['run', 'tauri', 'build', '--', ...(noBundle ? ['--no-bundle'] : []), '--', '--locked'], { cwd: appDir, env, stdio: 'inherit', shell: process.platform === 'win32' });
if (build.status !== 0) process.exit(build.status ?? 1);

const audit = spawnSync(process.execPath, [join(appDir, 'scripts', 'audit-bundle.mjs'), join(appDir, 'src-tauri', 'target', 'release'), ...process.argv.slice(2).filter((a) => a !== '--no-bundle')], { cwd: appDir, stdio: 'inherit' });
process.exit(audit.status ?? 1);
