#!/usr/bin/env bash
# Instalação limpa numa cópia isolada do app (sem node_modules, dist, target nem test-results), com os lockfiles do projeto.
# Uso: bash instalacao_limpa.sh <pasta app> <pasta de rascunho> <registro>
set -u
APP="$1"
SCR="$2"
LOG="$3"
COPY="$SCR/instalacao-limpa/app"
rm -rf "$SCR/instalacao-limpa"
mkdir -p "$COPY"
tar -C "$APP" --exclude=./node_modules --exclude=./dist --exclude=./src-tauri/target --exclude=./test-results -cf - . | tar -C "$COPY" -xf -
cd "$COPY" || exit 1
{
  echo "# $(date -Iseconds) instalação limpa em cópia isolada (sem node_modules, dist nem target): npm ci"
  npm ci
  echo "exit=$?"
  for c in lint typecheck test:unit build verify:dist; do
    echo "# npm run $c"
    npm run "$c"
    echo "exit=$?"
  done
  echo "# $(date -Iseconds) cargo metadata --locked --manifest-path src-tauri/Cargo.toml (o Cargo.lock atende o Cargo.toml sem alteração)"
  cargo metadata --locked --format-version 1 --manifest-path src-tauri/Cargo.toml > "$SCR/instalacao-limpa/metadata.json"
  code=$?
  echo "pacotes resolvidos: $(python -I -c "import json,sys;print(len(json.load(open(sys.argv[1],encoding='utf8'))['packages']))" "$SCR/instalacao-limpa/metadata.json")"
  echo "exit=$code"
  echo "# sha256 dos lockfiles da cópia"
  sha256sum package-lock.json src-tauri/Cargo.lock
  echo "# lockfiles da cópia iguais aos do projeto depois de tudo"
  cmp package-lock.json "$APP/package-lock.json" && cmp src-tauri/Cargo.lock "$APP/src-tauri/Cargo.lock"
  echo "exit=$?"
} > "$LOG" 2>&1
grep -n "^exit=\|^# \|Tests \|verify-dist:\|pacotes resolvidos\|added " "$LOG" | cut -c1-200
