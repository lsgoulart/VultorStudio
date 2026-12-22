# STATE • diário de retomada

Atualizado a cada etapa. Ao retomar: conferir os arquivos citados e rodar o **último comando** antes de continuar.

## Etapa atual

| Campo | Valor |
|---|---|
| Etapa | 07 · Portões finais e entrega: **concluída** em 22/12/2026, 15:45 (relatório regenerado às 16:40, com as conferências do repositório). Entrega parcial: 22 de 26 IDs passaram, 4 bloqueados por ComfyUI e Ollama ausentes, nenhum falhou. Relatório em `reports/MORNING.md`. Depois da entrega: a raiz do kit virou repositório Git, com `README.md` e `ROADMAP.md` (seção “Repositório Git”, D-057 e D-058); nenhum arquivo de `app/` mudou. |
| Requisito | R01–R12 e todos os IDs de `ACCEPTANCE_CRITERIA.md`. Bloqueados: G02, M01 (cláusula da imagem de G02), S04 (trecho de geração da jornada A) e U03 (cláusula “Ollama real”). |
| Run | `reports/runs/20261222-a/` |
| Arquivos mexidos por último | Fonte: `app/scripts/lib/native-u04.mjs` (14:38), `app/src/features/modeling/TargetForm.vue`, `app/tests/e2e/specs/modeling.spec.ts`, `app/scripts/native-smoke.mjs`, `app/scripts/lib/native-journey-a.mjs` (14:31), `app/src-tauri/src/commands/{chat.rs,modeling.rs}` e `app/src-tauri/tests/{create.rs,edit.rs,chat.rs,pilot.rs}` (até 14:15). Relatórios: `reports/MORNING.md`, `reports/runs/20261222-a/RUN.md`, `reports/DECISIONS.md` (D-049 a D-058). Raiz: `README.md`, `ROADMAP.md`, `.gitignore` e `.gitattributes`, novos. |
| Último comando | Na raiz do kit: `python -I reports/runs/20261222-a/gerador/gerar_relatorios.py <raiz do kit> smoke-final-03 build-final-03.log audit-final-03.json blender-create-5 blender-edit-4 instalador-conteudo-final-03.json` (saída 0: gravou `MORNING.md` e `RUN.md` depois de conferir cada registro contra a build e contra a hora da última mudança de fonte). Antes dele: `node reports/runs/20261222-a/gerador/primeira_abertura.mjs app <pasta nova>` (primeira abertura na pasta de dados padrão: PASSOU) e `bash reports/runs/20261222-a/gerador/exportacao_git.sh <raiz do kit> <pasta de rascunho> <registro>` (a fonte versionada passa nos portões: saída 0) e, em `app/` dessa exportação, `npm run build:release` e `node scripts/native-smoke.mjs --stage --u04 --evidence <pasta nova>` (executável e instalador montados do zero; 45 de 45 passos). Depois dele, só comandos do Git (`git add`, `git commit`, `git push origin main`). |
| Saída resumida | Portões no código final: `cargo fmt --check` 0, `cargo clippy` 0, integração 75 / 0 / 0 em 9 alvos, contratos sem divergência em 45 de 45 comandos, `cargo test` 134 passaram / 0 falharam / 1 ignorado (processo auxiliar), lint 0, tipos 0, 205 testes de unidade, 122 de tela, build da interface verificada, instalação limpa em cópia isolada, autotestes do Blender 50 de 50 e 15 de 15. Build de uso às 15:10, auditoria sem achados: executável 17.935.360 bytes, SHA-256 `0b5b43a4b4f6657231ccbd77d30971f93af87a0002fc26e539ad8607c260330b`; instalador 5.218.931 bytes, SHA-256 `273f2269a1af53a867fc60cb725f72897c09f1cbd4087a63afd6251d12b4d99b` (não executado, D-032; conteúdo lido e conferido, D-055). Ensaio nativo `smoke-final-03`: 45 de 45 passos, diário e console sem erro, 97 capturas, varredura visual sem achado. |
| Evidência | `reports/runs/20261222-a/` (índice em `RUN.md`, hashes em `SHA256SUMS.txt`): `gates/final-00` a `final-13`, `app/`, `contracts/`, `blender-create-5/`, `blender-edit-4/`, `native/build-final-03.log`, `native/smoke-final-03/`, `native/audit-final-03.json`, `native/instalador-conteudo-final-03.json`, `native/primeira-abertura-pasta-padrao/`, `gates/repo-00-varredura.json`, `gates/repo-01-exportacao-git.log`, `gates/repo-04-build-na-exportacao.log`, `gates/repo-05-ensaio-na-exportacao.log`, `gerador/`. Desta pasta, só `gerador/` vai para o repositório Git. |
| Pendência | Nenhuma com correção local possível. Dependem de programa externo: 1) ComfyUI local com checkpoint em `127.0.0.1:8188` libera G02, M01 e S04: abrir o ComfyUI e rodar em `app/` `node scripts/native-smoke.mjs --only a --evidence <pasta nova>`. 2) Ollama local com modelo em `127.0.0.1:11434` libera U03: Conectores → Testar; Ajustes do projeto → Planejador do Gestor → Ollama local; enviar “reduza em 10%” e “deixe em 90%” e conferir fator 0,90. Sondagem de fechamento às 15:14: as duas portas recusam conexão (`gates/final-00-servicos-externos.log`). |
| Próxima ação | Do diretor, no computador de origem: abrir `app/src-tauri/target/release/vultorstudio.exe` e seguir o roteiro de cinco minutos de `reports/MORNING.md`. Num clone, em outro computador: seguir o `README.md` da raiz, “Começar em outro computador” (o executável não vem no repositório; a build o gera). Do implementador, em nova sessão: ler `README.md` e `ROADMAP.md`; a próxima tarefa é a seção 2 do `ROADMAP.md` (sondar as portas 8188 e 11434; com serviço presente, rodar o item correspondente da pendência e atualizar a matriz). |

## Repositório Git

| Campo | Valor |
|---|---|
| Remoto | `origin` = `https://github.com/lsgoulart/VultorStudio`, criado pelo diretor em 22/12/2026 (público nessa data). Ramo `main`. |
| Versionado | 310 arquivos: `app/` (fonte, testes, scripts, recursos e os dois lockfiles), os documentos da raiz com `README.md` e `ROADMAP.md`, `prototype/`, `docs/`, `examples/`, `reference/`, `tests/`, `tools/` e, de `reports/`, `STATE.md`, `DECISIONS.md`, `MORNING.md`, `MODELING_DECISIONS.md` e a pasta `runs/20261222-a/gerador/` (scripts e modelos do relatório). |
| Fica só no computador de origem | `reports/runs/` fora a pasta `gerador/` (evidência: 355 MB; registros, `.blend` e renders trazem o caminho da conta do Windows), `design/` (o PDF do plano de experiência), `evidence/` (provas do kit), `INICIAR.cmd` e as saídas de build (`node_modules`, `app/dist`, `app/src-tauri/target`). O executável e o instalador não estão no repositório. Decisões do diretor (D-057, D-058); o `.gitignore` da raiz mantém isso. |
| Num clone, em outro computador | O passo a passo está no `README.md` da raiz, “Começar em outro computador”. Em resumo: 1) instalar as ferramentas da tabela de lá; 2) em `app/`, `npm ci` e `npm run build:release` geram o executável e o instalador; 3) rodar os portões, com `--evidence` numa pasta nova (`reports/runs/<id novo>/`). O “Último comando” da tabela acima não se aplica a um clone: ele confere a evidência da execução `20261222-a`, que ficou na origem; num clone, a retomada começa pelos portões do `README.md`. Os caminhos `reports/runs/20261222-a/…` citados aqui e em `MORNING.md` são dessa evidência. `tools/verify_pack.py`, `tests/comfy_contract.py` e o link de `START_HERE.md` para o PDF não funcionam num clone, porque `design/`, `evidence/` e `INICIAR.cmd` não vêm junto (copiados à mão para o clone, `verify_pack.py` volta a passar); o aplicativo e os testes dele não dependem dessas pastas. Os testes de tela dependem de `prototype/`, que vem. |
| Fim de linha | `.gitattributes` com `* -text`: o Git não converte nada. `MANIFEST.sha256` e os hashes dos recursos em `RUN.md` fixam os bytes. |
| Cuidado na pasta de origem | Não usar `git clean`, `git reset --hard`, `git stash` nem `git checkout` de arquivos: evidência e build são ignoradas pelo Git e não voltam, e um arquivo de `app/` regravado invalida os registros dos portões (cuidado 6, abaixo). |
| Conferido antes do envio | Varredura dos 4.823 arquivos candidatos, binários incluídos (`gates/repo-00-varredura.json`): caminho da conta só em `reports/runs/`; nenhum e-mail e nenhuma chave em lugar algum; o nome do diretor só em `prototype/app.js`, que o diretor decidiu versionar. O conjunto de cada commit, varrido de novo: `gates/repo-02-varredura-do-commit.json`. Exportação `git archive` do que está versionado (`gates/repo-01-exportacao-git.log`): idêntica à pasta de trabalho; `npm ci`, lint, tipos, 205 testes de unidade, 122 testes de tela, build e `cargo check --locked --all-targets` do zero com saída 0. Na mesma exportação, `npm run build:release` montou o executável e o instalador (auditoria do pacote sem achados) e o ensaio nativo passou 45 de 45 passos (`gates/repo-04-build-na-exportacao.log`, `gates/repo-05-ensaio-na-exportacao.log`). |

## Como rodar o que já existe

| O quê | Comando (em `app/`) |
|---|---|
| Testes unitários do núcleo | `cd src-tauri && cargo test --lib` |
| Integração (Blender real, servidores controlados) | `node scripts/integration.mjs --evidence ../reports/runs/20261222-a/app` |
| Um alvo só | `node scripts/integration.mjs chat` (alvos: art, attempts, chat, create, decisions, edit, pilot, recovery, security) |
| Autotestes dos workers Blender | `node scripts/blender-selftest-edit.mjs <pasta nova>` e `node scripts/blender-selftest-create.mjs <pasta nova>` |
| Lint, tipos, unidade da UI | `npm run lint`, `npm run typecheck`, `npm run test:unit` |
| Build de uso sem instalador / com instalador | `node scripts/build-release.mjs --no-bundle` / `npm run build:release` |
| Auditoria do pacote | `npm run audit:bundle` |
| Ensaio nativo das jornadas no executável | `node scripts/native-smoke.mjs --evidence <pasta nova>` (`--only a`, `--only b`, `--stage`) |
| Conferência de contratos Rust ↔ TypeScript | `node scripts/integration.mjs --contracts <pasta>` e `node scripts/check-contracts.mjs <pasta>` |

## Cuidados ao rodar

1. Não editar `app/src-tauri/` enquanto `scripts/integration.mjs` roda: ele compila alvo por alvo, e uma edição no meio deixa parte dos alvos testada com código antigo.
2. `scripts/integration.mjs` não aceita filtro de teste. Para um teste só: `cargo test --manifest-path src-tauri/Cargo.toml --test <alvo> <nome>`.
3. Não rodar Python de dentro de `app/src-tauri/resources/blender/`: existe um `inspect.py` ali que encobre o módulo padrão. Usar `python -I` a partir de outra pasta.
4. O instalador NSIS não é executado pela validação (D-032). O ensaio usa `--stage`.
5. Rodar builds, E2E e integração um de cada vez: juntos, os testes com Blender ficam bem mais lentos (o alvo `edit` foi de cerca de 5 para 10 minutos).
6. O gerador de relatórios (`reports/runs/20261222-a/gerador/gerar_relatorios.py`) recusa registro que começou antes da última mudança numa fonte que ele cobre: depois de mexer em `app/`, refazer os portões correspondentes antes de gerar `MORNING.md`.

## Ferramentas observadas (22/12/2026)

| Item | Versão / caminho | Estado |
|---|---|---|
| SO | Windows 11 Pro 10.0.26300, x64 | ok |
| CPU / RAM / GPU | i7-12700KF 12c/20t · 31,8 GB · RTX 3070 Ti | ok |
| Node / npm | v26.15.0 / 11.21.3 | ok |
| Rust / Cargo | rustc 1.100.1, cargo 1.100.1, host `x86_64-pc-windows-msvc` | ok |
| MSVC | Build Tools 2026 18.13.0 e VS Community 2026 18.13.2 — primeira build nativa passou em 7m09s | ok |
| WebView2 Runtime / Edge | 159.0.4402.72 | ok |
| Blender | 5.2.1 LTS, hash 9e2066aef7ef, `C:\Program Files\Blender Foundation\Blender 5.2\blender.exe` (fora do PATH; o app e os testes o localizam sozinhos) | ok |
| Python externo | `python` 3.14.7 (só orquestra os testes do kit) | ok |
| Git | 2.55.0 — repositório na raiz do kit desde 22/12/2026, ramo `main`, remoto `origin` (seção “Repositório Git”); `gh` não está instalado. Push só a pedido do diretor (`CLAUDE.md`) | ok |
| ComfyUI | sem resposta em 127.0.0.1:8188, nenhuma instalação localizada | **ausente** |
| Ollama | sem resposta em 127.0.0.1:11434, sem `ollama.exe`, sem `~/.ollama` | **ausente** |
| `VULTOR_CHECKPOINT` | não definido | — |

## Bloqueios externos conhecidos

- **G02, cláusula "imagem de G02" de M01, jornada A com imagem real em S04** — exigem ComfyUI local com checkpoint. Não instalo nem baixo pesos (CLAUDE.md).
- **U03, cláusula "Ollama real"** — exige Ollama local com modelo já instalado. O contrato do adaptador e a validação da saída passam contra servidor controlado.
- Reprovar as portas 8188 e 11434 a cada marco.

## Histórico de etapas

| # | Etapa | Resultado |
|---|---|---|
| 00 | Preflight | Kit íntegro (59 arquivos), contrato ComfyUI do kit passou no stub, smoke Blender 5.2.1 do kit passou. |
| 01 | Esqueleto que abre | `app/` criado (Tauri 2, Vue 3, TS, Tailwind 4). `npm run tauri build -- --no-bundle` passou; exe aberto e dirigido por CDP com CSP restrita. |
| 02 | Núcleo e fila | SQLite com WAL e gatilhos de só-acréscimo, blobs por SHA-256, fila com lease e recuperação, adaptadores Blender/ComfyUI/Ollama, 36 comandos idempotentes, casca Tauri (`studio`, `studio_blob`, `studio_pick`, `studio_reveal`, evento `studio:change`). `cargo test --lib` 55/55. Integração: edit 1, chat 6, security 3, pilot 2. |
| 03 | Interface | Mapa, Gestor, Arte, Modelagem, Qualidade, Comparador, Biblioteca e Conectores em Vue 3 sobre a ponte tipada. `npm run test:unit` 205/205; `npm run test:e2e` 121/121 na prévia web (ponte simulada, só para a tela). |
| 04 | Jornada B | Worker de escala, render com a mesma câmera, QA em outro processo, decisão com revisão esperada, restauração e exportação. Autoteste `blender-selftest-edit` 15/15. |
| 05 | Jornada A | Adaptador ComfyUI (provado contra servidor controlado), ficha com marcações, passagem para Atlas, receita paramétrica do estilingue, QA de criação, GLB. Autoteste `blender-selftest-create` 49/49. |
| 06 | Integração e build nativa | Executável de uso dirigido pela tela: `native/smoke-full-02` 45/45 (B, A com esboço sem IA, U01/U02, queda forçada do D04, U04 com 55 telas). Auditoria do pacote sem achado. |
| 07 | Portões finais e entrega | Concluída. Revisão independente do núcleo (19 achados, D-038 a D-048). A rodada final foi refeita por achados dos próprios portões (D-049 a D-055). Estado final: integração 75/75, `cargo test` 134, unidade 205, tela 122, autotestes do Blender 50 e 15, contratos 45 de 45 comandos, ensaio nativo `smoke-final-03` 45/45 com 60 telas de U04. Matriz: 22 PASSOU, 4 BLOQUEADO (G02, M01, S04, U03), 0 FALHOU. |
