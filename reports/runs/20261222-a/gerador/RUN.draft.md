# Run 20261222-a • índice de evidências

Rodada final em 22/12/2026. Caminhos relativos a esta pasta (`reports/runs/20261222-a/`). Comandos rodados em `app/`, salvo indicação.

`SHA256SUMS.txt`, nesta pasta, lista o SHA-256 de cada arquivo de evidência.

## Máquina e versões

| Item | Valor |
|---|---|
| SO | Windows 11 Pro 10.0.26300, x64 |
| CPU / RAM / GPU | i7-12700KF 12c/20t · 31,8 GB · RTX 3070 Ti |
| Node / npm | v26.15.0 / 11.21.3 |
| Rust / Cargo | rustc 1.100.1, cargo 1.100.1, `x86_64-pc-windows-msvc` |
| Tauri | crate `tauri` 2.13.1, @tauri-apps/cli 2.13.1 |
| Blender | 5.2.1 LTS, `C:\Program Files\Blender Foundation\Blender 5.2\blender.exe` |
| WebView2 | 159.0.4402.72 |
| ComfyUI / Ollama | ausentes (portas 8188 e 11434 recusam conexão) |

## Comandos da rodada final

Resultado e hora local em que cada registro foi fechado. O gerador deste índice recusa registro que tenha começado antes da última mudança numa fonte que ele cobre; a última mudança de fonte em `app/` foi em @@ULTIMA_FONTE@@.

| # | Comando | Resultado | Registro |
|---|---|---|---|
@@GATE_ROWS@@

## Entradas (SHA-256)

| Arquivo | SHA-256 |
|---|---|
@@INPUT_ROWS@@

As cenas de teste (lanterna em centímetros, peça fundida, peça deformada, cópia guardada em coleção desligada e as demais variantes) são geradas pelos próprios testes a cada execução, em pasta temporária, por `app/tests/blender/make_fixture.py`. As imagens de referência dos testes de arte são desenhadas pelo teste e identificadas como sem IA.

## Saídas (SHA-256)

| Arquivo | Bytes | SHA-256 |
|---|---|---|
| `app/src-tauri/target/release/vultorstudio.exe` | @@EXE_BYTES@@ | `@@EXE_SHA@@` |
| `app/src-tauri/target/release/bundle/nsis/VultorStudio_0.1.0_x64-setup.exe` | @@SETUP_BYTES@@ | `@@SETUP_SHA@@` |
| `vultorstudio.exe` dentro do instalador (lido do pacote, sem instalar) | @@EXE_BYTES@@ | `@@INNER_SHA@@` |

O executável de dentro do instalador difere do de fora em 3 bytes: o empacotador do Tauri troca `__TAURI_BUNDLE_TYPE_VAR_UNK` por `…_NSS` antes de empacotar e desfaz a troca depois (`native/@@PACKED@@` mostra o trecho). Os 12 arquivos de `resources` são idênticos dentro e fora. A auditoria e o ensaio nativo rodaram no executável de fora.

O ensaio nativo grava o SHA-256 do executável que rodou (`native/@@SMOKE@@/native-smoke.json`, campo `exeSha256`): é o mesmo da tabela. Cada exportação feita pelos testes traz `manifesto.json` com o SHA-256 dos arquivos copiados; os testes conferem esses hashes no disco (`app/d03/`, `native/@@SMOKE@@/native-smoke.json`).

## Pastas

| Pasta | Conteúdo | Origem |
|---|---|---|
| `app/` | evidência por ID dos testes de integração (laudos, vistas, JSON), `logs/` com a saída de cada alvo e `integration-summary.json` | núcleo do aplicativo com Blender real; ComfyUI e Ollama por servidor controlado |
| `contracts/` | cada troca real entre núcleo e interface, gravada pelos testes | conferida contra `app/src/bridge/types.ts` |
| `gates/` | registros `final-*.log` da rodada final; `repo-00-varredura.json` (busca por caminho da conta, nome, e-mail e chave nos arquivos candidatos ao repositório Git, binários incluídos), `repo-02-varredura-do-commit.json` (a mesma busca só no que foi para o commit), `repo-01-exportacao-git.log` (a fonte versionada conferida a partir de `git archive`), `repo-04-build-na-exportacao.log` e `repo-05-ensaio-na-exportacao.log`, com o resumo `repo-05-ensaio-na-exportacao.json` (a build de uso e o ensaio nativo nessa mesma exportação; as capturas desse ensaio não foram guardadas) e `repo-03-envio.log` (os commits enviados e a conferência do remoto) | comandos da tabela acima |
| `native/@@SMOKE@@/` | ensaio final no executável de uso: `telas/`, `telas-extras/` (Modelagem da peça aprovada, fora da numeração), `u04/`, `fora-do-aplicativo/`, `registro-do-aplicativo/` e `native-smoke.json` | execução real, automatizada, em cópia fora da árvore de fontes |
| `native/@@BUILDLOG@@`, `native/@@AUDIT@@`, `native/instalador-arquivos-final-03.txt`, `native/@@PACKED@@` | build final, auditoria do pacote e do diário, a lista de arquivos que o instalador grava e a conferência do conteúdo dele, lido sem executar | build de uso |
| `native/primeira-abertura-pasta-padrao/` e `.log` | o executável final aberto uma vez com a pasta de dados padrão (`%LOCALAPPDATA%\br.vultor.studio`): captura da lista vazia, diário e relatório; o banco e o diário criados ali foram apagados em seguida e a pasta voltou ao estado anterior | execução real, automatizada |
| `@@BEDIT@@/`, `@@BCREATE@@/` | autotestes dos workers do Blender, isolados do núcleo | Blender real |
| `ui/` | telas dos testes de interface e referência do protótipo | ponte simulada; só para a tela |
| `kit/` | provas do kit (integridade, smoke do Blender, sondagem do ComfyUI) | não contam como resultado do aplicativo |
| `gerador/` | script e modelos que montaram `reports/MORNING.md` e este índice a partir dos registros, recusando número que não bate; `conferir_instalador.py` (lê o instalador), `primeira_abertura.mjs`, `instalacao_limpa.sh`, `varrer_candidatos.mjs` e `exportacao_git.sh` (os dois do repositório Git). É a única parte desta pasta que vai para o repositório | ferramenta de quem implementou; não faz parte do aplicativo |

Histórico, substituído pela rodada final e mantido para consulta: `modeling/`, `blender-edit/`, `blender-edit-2/`, `blender-edit-3/`, `blender-create/`, `blender-create-2/`, `blender-create-3/`, `blender-create-4/`, os registros soltos `blender-create-3.log`, `blender-edit-2.log` e `first-native-build.log`, os ensaios `native/smoke-*` anteriores (entre eles `smoke-final-01-achado-u04/`, que acusou o nome cortado no mapa, e `smoke-final-02-antes-do-d050/`, que passou na tela com a inspeção falhando no diário), `native/build-final-01-antes-da-correcao.log`, `native/build-final-02-antes-do-d050.log`, `gates/final-03a-integration-primeira-passagem.log`, `gates/final-03c-integration-segunda-passagem.log` (72 testes, antes dos testes novos) e `gates/final-13a-contracts-primeira-passagem.log` (as 13 divergências de tipo corrigidas em D-052).
