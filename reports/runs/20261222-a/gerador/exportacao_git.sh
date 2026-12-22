#!/usr/bin/env bash
# Prova que o que está preparado no git basta para montar o aplicativo: exporta a árvore preparada
# (git archive, sem .git, sem nada ignorado), confere byte a byte contra a pasta de trabalho e roda a
# instalação limpa, os testes de unidade e de tela e a verificação do Rust dentro da exportação.
# Uso: bash exportacao_git.sh <raiz do kit> <pasta de rascunho> <registro>
set -u
ROOT="$1"
SCR="$2"
LOG="$3"
OUT="$SCR/exportacao-git"
rm -rf "$OUT"
mkdir -p "$OUT"
cd "$ROOT" || exit 1
{
  TREE="$(git write-tree)"
  echo "# $(date -Iseconds) git archive da árvore preparada $TREE (na raiz do kit)"
  git archive --format=tar "$TREE" | tar -C "$OUT" -xf -
  echo "exit=$?"
  echo "arquivos na árvore: $(git ls-files | wc -l) · arquivos exportados: $(find "$OUT" -type f | wc -l)"
  echo "subárvore app/ desta árvore: $(git rev-parse "$TREE:app")"
  echo "subárvore prototype/ desta árvore: $(git rev-parse "$TREE:prototype")"
  echo "# exportação igual à pasta de trabalho, byte a byte"
  diffs=0
  while IFS= read -r -d '' f; do cmp -s "$ROOT/$f" "$OUT/$f" || { diffs=$((diffs + 1)); echo "DIFERE: $f"; }; done < <(git ls-files -z)
  echo "arquivos diferentes: $diffs"
  echo "exit=$([ "$diffs" -eq 0 ] && echo 0 || echo 1)"
  cd "$OUT/app" || exit 1
  echo "# $(date -Iseconds) npm ci (em app/ da exportação)"
  npm ci
  echo "exit=$?"
  for c in lint typecheck test:unit test:e2e build verify:dist; do
    echo "# npm run $c"
    npm run "$c"
    echo "exit=$?"
  done
  echo "# $(date -Iseconds) cargo check --locked --all-targets --manifest-path src-tauri/Cargo.toml (compila o Rust do zero, gera gen/schemas, confere recursos)"
  cargo check --locked --all-targets --manifest-path src-tauri/Cargo.toml
  echo "exit=$?"
  echo "# lockfiles da exportação iguais aos do projeto depois de tudo"
  cmp package-lock.json "$ROOT/app/package-lock.json" && cmp src-tauri/Cargo.lock "$ROOT/app/src-tauri/Cargo.lock"
  echo "exit=$?"
  echo "# $(date -Iseconds) fim"
} > "$LOG" 2>&1
grep -n "^exit=\|^# \|Tests \| passed (\| failed\| flaky\| skipped\|did not run\|verify-dist:\|arquivos \|subárvore\|DIFERE\|added \|Finished\|^error" "$LOG" | cut -c1-200
