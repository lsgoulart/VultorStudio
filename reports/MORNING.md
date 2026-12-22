# MORNING • relatório de entrega

Fechado em 22/12/2026, 16:40. Evidência em `reports/runs/20261222-a/` (índice em `RUN.md`, hashes em `SHA256SUMS.txt`). Retomada: `reports/STATE.md`.

No repositório Git (`github.com/lsgoulart/VultorStudio`) entram o código-fonte, os documentos, o protótipo e os scripts que montam este relatório. A pasta de evidência, o PDF de design, as provas do kit, o executável e o instalador ficam no computador onde a entrega foi fechada: num clone, os caminhos de `reports/runs/` e de `target/` citados aqui só existem depois de rodar a build e os portões (ver `README.md` e `reports/STATE.md`, “Repositório Git”).

## Resultado geral

**ENTREGA PARCIAL.** 22 de 26 critérios passaram com evidência nova. 4 estão bloqueados por dois programas que não existem nesta máquina. Nenhum falhou.

| Bloqueado | O que falta | O que já passou dentro dele |
|---|---|---|
| G02 | ComfyUI local com checkpoint (porta 8188 sem resposta) | nada: este ID só vale com geração real |
| M01 | a imagem aprovada em G02 | base 3D, vistas, ficha de exportação, bloqueio sem aprovação ou sem hash e partes editáveis, a partir de um esboço identificado como sem IA |
| S04 | o trecho de geração de imagem da jornada A | jornada B inteira e jornada A inteira com esboço sem IA, no executável de uso, com reinício e exportação |
| U03 | Ollama local com modelo (porta 11434 sem resposta) | 0,90 nos dois pedidos, pergunta com dois candidatos, modelo ausente, resposta inválida e instrução maliciosa em anexo, contra servidor controlado |

Nada foi instalado, baixado ou enviado para fora da máquina para contornar isso. A decisão de viabilidade e a avaliação criativa do piloto ficam com você.

## Para começar agora

1. Abra `app/src-tauri/target/release/vultorstudio.exe` (dois cliques).
2. Em Projetos, clique em **Criar projeto de exemplo** e em **Criar e abrir**.
3. Siga o roteiro de cinco minutos logo abaixo.

## Build

| Item | Valor |
|---|---|
| Executável de uso | `app/src-tauri/target/release/vultorstudio.exe` · 17.935.360 bytes · SHA-256 `0b5b43a4b4f6657231ccbd77d30971f93af87a0002fc26e539ad8607c260330b` |
| Instalador NSIS | `app/src-tauri/target/release/bundle/nsis/VultorStudio_0.1.0_x64-setup.exe` · 5.218.931 bytes · SHA-256 `273f2269a1af53a867fc60cb725f72897c09f1cbd4087a63afd6251d12b4d99b` · **gerado e auditado, não executado** (D-032). Conteúdo lido sem executar (`native/instalador-conteudo-final-03.json`): os 12 recursos são idênticos aos da build; o executável de dentro difere do de fora em 3 bytes, a marca do tipo de pacote que o Tauri grava só na cópia do instalador (SHA-256 de dentro `74a476732dd182cdebdfc0941aa86270de4d80e800fdebc9796de1628c9ca4a1`) |
| Versão | 0.1.0 · Tauri 2.13.1 · rustc 1.100.1 · Node 26.15.0 · Rust compilado com `--locked`; `npm ci` conferido numa cópia isolada, com os mesmos lockfiles |
| Como abrir | Dois cliques no executável (precisa da pasta `resources` ao lado), ou rodar o instalador (por usuário, sem administrador). Não é assinado: o Windows pode pedir confirmação. |
| Blender | O aplicativo acha sozinho a instalação padrão. Testado com 5.2.1 LTS; abaixo da versão 4 é recusado. |
| Dados | `%LOCALAPPDATA%\br.vultor.studio` (banco, arquivos e diário). Nada é gravado na pasta do kit. O executável final foi aberto uma vez com essa pasta (lista vazia, sem erro) e o que a abertura criou foi apagado: o seu primeiro duplo clique começa do zero (`native/primeira-abertura-pasta-padrao/`). |

## Roteiro de cinco minutos

1. No projeto de exemplo, envie na conversa: `@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão`. O Gestor responde com o plano (fator 0,90) e Atlas começa. A candidata chega em 10 a 30 s.
2. Abra **Decisões com você** → Comparador. Alterne antes e depois, veja as medidas (160 → 144 mm) e o aviso de que o apoio é um ponto de referência, não a mão do personagem.
3. Clique em **Marcar região**, arraste na imagem, **Concluir marcação** e **Pedir ajuste**. Depois **Abrir na Modelagem** → **Nova tentativa**: ela sai da base intacta.
4. No Comparador da nova tentativa, clique em **Li e entendi** no aviso e aprove. Em Biblioteca, **Exportar versão** e abra a pasta no Blender.
5. Para a peça nova: crie outro projeto e peça `@Iris faça duas opções de estilingue de nogueira com couro azul, aro de latão e gema verde`. Sem ComfyUI, use **Esboço geométrico** ou **Importar referência** em Direção de Arte, marque os seis pontos, altura e cores, **Salvar ficha** e **Aprovar conceito**.

## Matriz de aceite

Estados: PASSOU · FALHOU · BLOQUEADO · NÃO EXECUTADO. Comandos rodam em `app/`. Caminhos de evidência são relativos a `reports/runs/20261222-a/`.

| ID | Estado | Comando | Evidência e observação |
|---|---|---|---|
| U01 | PASSOU | `npm run test:integration` (alvo `chat`) · `node scripts/native-smoke.mjs --stage --u04` | `app/u01/` · `native/smoke-final-03/telas/30`, `34`, `35` |
| U02 | PASSOU | idem | `app/u02/conversa.json` · `native/smoke-final-03/telas/31` a `33` |
| U03 | BLOQUEADO | `npm run test:integration` (alvos `chat`, `attempts`) | Ollama ausente: conexão recusada na porta 11434 (`gates/final-00-servicos-externos.log`). `app/u03/` cobre tudo menos a cláusula “Ollama real”. |
| U04 | PASSOU | `node scripts/native-smoke.mjs --stage --u04` · `npm run test:e2e` | `native/smoke-final-03/u04/` (60 telas e `u04.json`) · `ui/reference/` (protótipo, para comparar). Ressalva: o aviso flutuante some sozinho em 4 a 9 s e tem “Dispensar aviso”; enquanto aparece, pode cobrir botões do rodapé em janelas abaixo de 1360 px. |
| G01 | PASSOU | `npm run test:integration` (alvo `art`) | `app/g01/` · servidor controlado, como o critério pede |
| G02 | BLOQUEADO | — | ComfyUI ausente: conexão recusada na porta 8188 (`gates/final-00-servicos-externos.log`, `kit/comfy_probe_real.log`) |
| G03 | PASSOU | alvo `art` · ensaio nativo, jornada A | `app/g03/` · `native/smoke-final-03/telas/21` a `23`, `29` |
| G04 | PASSOU | alvo `art` | `app/g04/` |
| M01 | BLOQUEADO | alvo `create` | Depende de G02. `app/m01/` mostra o caminho inteiro com esboço identificado como sem IA. |
| M02 | PASSOU | alvo `create` · `node scripts/blender-selftest-create.mjs <pasta>` | `app/m02/` · `blender-create-5/` |
| M03 | PASSOU | idem | `app/m03/` · `blender-create-5/` |
| M04 | PASSOU | idem | `app/m04/` |
| B01 | PASSOU | alvo `edit` · `node scripts/blender-selftest-edit.mjs <pasta>` · ensaio nativo, jornada B | `app/b01/` · `blender-edit-4/` · `native/smoke-final-03/` |
| B02 | PASSOU | alvos `edit`, `attempts` | `app/b02/` |
| B03 | PASSOU | alvo `edit` | `app/b03/` |
| B04 | PASSOU | alvo `edit` | `app/b04-*/` (seis adulterações e troca do arquivo de saída) |
| B05 | PASSOU | alvo `edit` | `app/b05/` |
| D01 | PASSOU | alvo `decisions` · ensaio nativo, jornada B | `app/d01/` · `native/smoke-final-03/telas/06` a `11`, `14` a `16` |
| D02 | PASSOU | alvos `decisions`, `attempts` | `app/d02/` |
| D03 | PASSOU | alvo `decisions` · ensaio nativo (exportação aberta por outro Blender) | `app/d03/` · `native/smoke-final-03/fora-do-aplicativo/`. Ressalva: “disco indisponível” foi simulado apagando a pasta de destino. |
| D04 | PASSOU | alvos `recovery`, `attempts` · ensaio nativo (queda forçada do executável) | `app/d04-*/` · `native/smoke-final-03/telas/36`. Ressalva: os três pontos de queda matam um processo que hospeda o núcleo, sem janela; a queda da janela real foi provada em um ponto (durante o Blender). |
| S01 | PASSOU | alvo `security` | `app/s01/` |
| S02 | PASSOU | `npm run build:release` · `node scripts/audit-bundle.mjs … --log … --out …` | `native/build-final-03.log` · `native/audit-final-03.json` (pacote, capabilities, CSP e o diário do ensaio) |
| S03 | PASSOU | ver “Portões” | `gates/final-*.log` |
| S04 | BLOQUEADO | `node scripts/native-smoke.mjs --stage --u04` | Falta só a imagem gerada da jornada A. `native/smoke-final-03/`: 45 de 45 passos, validação **automatizada**, em cópia fora da árvore de fontes. |
| P01 | PASSOU | alvo `pilot` | `app/p01/` (CSV de seis sessões com rótulo de teste) |

## Portões (S03)

Rodada final, no código que gerou a build acima. Registros em `reports/runs/20261222-a/gates/` (ou `native/`, quando indicado).

| Portão | Resultado | Registro |
|---|---|---|
| `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check` | saída 0 | `final-01-fmt.log` |
| `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | saída 0, nenhum aviso | `final-02-clippy.log` |
| `npm run test:integration` (9 alvos, Blender real) | 75 passaram, 0 falharam, 0 ignorados | `final-03-integration.log` |
| `cargo test --manifest-path src-tauri/Cargo.toml` (núcleo + os 9 alvos; `BLENDER_BIN` no mesmo Blender 5.2.1 que o aplicativo detecta) | 134 passaram, 0 falharam, 1 ignorado (ver Skips) | `final-04-cargo-test.log` |
| `npm run lint` | saída 0 | `final-05-lint.log` |
| `npm run typecheck` | saída 0 | `final-06-typecheck.log` |
| `npm run test:unit` | 205 de 205 passaram | `final-07-unit.log` |
| `npm run test:e2e` (ponte simulada, quatro larguras) | 122 passaram em 57,2 s; nenhum pulado | `final-08-e2e.log` |
| `npm run build` · `npm run verify:dist` | saída 0; 50 arquivos conferidos, sem ponte simulada | `final-09-build.log` |
| Instalação limpa: `npm ci` em cópia isolada, depois lint, tipos, unidade, build e `cargo metadata --locked` | tudo com saída 0 | `final-10-clean-install.log` |
| `node scripts/blender-selftest-create.mjs` (workers de criação, Blender real) | 50 de 50 cenários | `final-11-blender-selftest-create.log` |
| `node scripts/blender-selftest-edit.mjs` (workers de ajuste, Blender real) | 15 de 15 cenários | `final-12-blender-selftest-edit.log` |
| `node scripts/check-contracts.mjs` (trocas reais núcleo ↔ tela contra `src/bridge/types.ts`) | nenhuma divergência; 3450 trocas, 147 formas, 45 de 45 comandos | `final-13-contracts.log` |
| `npm run build:release` (`tauri build -- --locked`, instalador e auditoria) | saída 0; auditoria sem achados | `../native/build-final-03.log` |
| `node scripts/native-smoke.mjs --stage --u04` | 45 de 45 passos; diário sem linha de erro | `../native/smoke-final-03.log` |
| `node scripts/audit-bundle.mjs … --log … --positive-control …` | nenhum achado; 7694 bytes, sem os 10 textos privados procurados | `../native/audit-final-03.json` |
| `node reports/runs/20261222-a/gerador/primeira_abertura.mjs app <pasta nova>` (na raiz do kit; pasta de dados padrão) | lista de projetos vazia, diário sem erro; o que a abertura criou foi apagado em seguida | `../native/primeira-abertura-pasta-padrao.log` |
| `bash reports/runs/20261222-a/gerador/exportacao_git.sh …` (na raiz do kit; `git archive` do que vai para o repositório, sem `.git` nem arquivo ignorado) | 310 arquivos, idênticos aos da pasta de trabalho; `npm ci`, lint, tipos, 205 testes de unidade, 122 de tela, build e `cargo check --locked --all-targets` do zero com saída 0 | `repo-01-exportacao-git.log` |
| `npm run build:release` (em `app/` dessa mesma exportação) | executável e instalador montados do zero; auditoria do pacote sem achados | `repo-04-build-na-exportacao.log` |
| `node scripts/native-smoke.mjs --stage --u04` (no executável montado nessa exportação) | 45 de 45 passos | `repo-05-ensaio-na-exportacao.log` |
| `python -I reports/runs/20261222-a/gerador/conferir_instalador.py …` (na raiz do kit; lê o instalador sem executar) | 12 de 12 recursos idênticos aos da build; executável de dentro difere em 3 bytes (marca do tipo de pacote) | `../native/instalador-conteudo-final-03.json` |

Skips: nenhum teste pulado. O único “ignored” do `cargo test` é `d04_app_process`: não é teste, é o corpo do processo que os testes de queda iniciam e matam (o executor de integração o conta à parte). Passagens anteriores desta rodada, substituídas por correções, ficaram guardadas com nome próprio: `final-03a-integration-primeira-passagem.log`, `final-03c-integration-segunda-passagem.log`, `final-13a-contracts-primeira-passagem.log`, `native/smoke-final-01-achado-u04/` e `native/smoke-final-02-antes-do-d050/`.

## O que é o quê

| Origem | O que prova | Onde |
|---|---|---|
| **Execução real** | Executável de uso dirigido pela tela (CDP no WebView2), Blender 5.2.1 real, exportação aberta por outro Blender | `native/` |
| **Aplicativo, núcleo sem janela** | Os mesmos comandos Rust que a tela chama, com Blender real | `app/` |
| **Servidor controlado** | Contrato HTTP dos adaptadores de ComfyUI e Ollama (G01, G04, U03). Não é geração real nem LLM real. | `app/g01/`, `app/u03/` |
| **Ponte simulada da interface** | Testes de tela no navegador (E2E). Não substituem o ensaio nativo. | `ui/` |
| **Provas do kit** | Integridade do kit e smoke do Blender. Não contam como resultado do aplicativo. | `kit/` |

Validação manual: **nenhuma**. Tudo acima é automatizado. Leitor de tela e escala do Windows não foram conferidos por pessoa.

## Imagens para olhar primeiro

Todas em `reports/runs/20261222-a/native/smoke-final-03/telas/`.

1. `06-b-comparador-ab.png` — antes e depois na mesma câmera.
2. `10-b-comparador-pronto.png` — segunda tentativa pronta para decidir.
3. `22-a-arte-ficha-salva.png` — os seis pontos, altura e cores da ficha.
4. `25-a-comparador-conceito-modelo.png` — conceito ao lado do modelo construído.
5. `36-d04-depois-da-queda.png` — o projeto depois da queda forçada.

As 60 telas das áreas nas larguras da SPEC estão em `native/smoke-final-03/u04/`.

## Tempo e uso observados

| Medida | Valor | Fonte |
|---|---|---|
| Abrir o executável até a tela de Projetos | 0,8 s | ensaio nativo |
| Ajuste de 10%: escala, render e verificação no Blender | 11,3 s e 12,6 s (duas tentativas) | ensaio nativo |
| Peça nova: construção, nove vistas e verificação | 9,3 s | ensaio nativo |
| Exportar uma versão e conferir os hashes | 1,2 s | ensaio nativo |
| Reabrir depois de uma queda e terminar a etapa | 12,8 s | ensaio nativo |
| Ensaio nativo inteiro (45 passos, 97 capturas) | 103 s | soma dos passos |
| Integração completa (9 alvos) | 27 min | `app/integration-summary.json` |
| Testes de tela (E2E) | 57,2 s | `gates/final-08-e2e.log` |

Uso de serviços pagos ou remotos: **nenhum**. Uso de GPU: nenhum; o render do Blender roda em Cycles na CPU, para dar o mesmo resultado em qualquer máquina.

## Defeitos achados e corrigidos

Na rodada final de portões (cada um com teste de regressão):

1. Inspeção de toda peça criada no aplicativo terminava em erro do Blender logo depois da aprovação: a cópia de entrega fica numa coleção desligada. Os passos na tela passavam; o defeito só aparecia no diário (D-050). O ensaio nativo agora reprova com erro no diário (D-051).
2. Com a inspeção funcionando, o Gestor perguntava alvo e apoio de uma peça criada e só então dizia que ela muda pela ficha; a Modelagem oferecia “alvo de ajuste” nas partes dela. Agora o Gestor diz o limite de saída, com atalho para a Arte, e a Modelagem mostra as partes sem oferecer alvo (D-053).
3. A conferência de contratos acusou 13 divergências: dois tipos da interface estavam mais estreitos do que o núcleo devolve. A tela já lia certo; a declaração foi corrigida (D-052).
4. No mapa a 390 px, o nome do projeto era cortado sem reticências e o ícone de troca saía do cartão (D-049).
5. Seis comandos da tela não tinham teste de núcleo (renomear projeto e peça, inspecionar de novo, definir alvo, testar conector, apagar sessão do piloto). Ganharam teste; nenhum defeito apareceu (D-054).

Pelo ensaio no executável, antes:

1. Versão criada não podia ser aprovada (“laudo feito com outro conjunto de regras”): número gravado como texto voltava diferente na última casa (D-030).
2. Arquivos exportados e o exemplo empacotado traziam a pasta pessoal de quem gerou, dentro do `.blend` e dos PNG (D-035).
3. Parar toda a geração aparecia como “Falha técnica”; Conectores ficava em “Não testado” depois da detecção inicial (D-036, D-037).

Pela revisão independente do núcleo (19 achados; cada correção tem teste):

1. Cor malformada com caractere acentuado derrubava o comando e travava o banco até fechar o aplicativo (D-044).
2. A aprovação podia passar com uma nova verificação ainda rodando; um laudo tardio regravava versão já decidida (D-039, D-040).
3. Verificar ou rejeitar uma tentativa antiga mexia na tentativa atual (D-039).
4. Cancelar uma etapa deixava o trabalho num estado sem saída; trabalho “Bloqueado” não tinha botão nenhum (D-041, D-042).
5. Ajuste de até 1% seria aprovado sem mudar nada, por caber na tolerância (D-043).

Demais correções: D-045 a D-048 em `reports/DECISIONS.md`.

## Limitações conhecidas

1. Só a família **estilingue** é construída. Outro pedido recebe um limite de capacidade.
2. **Peça construída aqui não recebe ajuste de escala.** O pedido da jornada B (“reduza em 10%…”) feito sobre o estilingue que você acabou de criar recebe a resposta “muda pela ficha em Arte”. O ajuste vale para cena importada e para o exemplo.
3. Sem ComfyUI não há geração por prompt: ficam importação e esboço, sempre identificados como sem IA.
4. O instalador foi gerado e auditado, mas **não foi instalado** nesta máquina (mexeria no registro e no menu Iniciar). O ensaio rodou uma cópia com os arquivos que ele grava; o executável instalado difere do ensaiado só nos 3 bytes da marca do tipo de pacote (D-055).
5. A cena de exemplo é de calibração: o aplicativo mede o apoio como ponto de referência e diz que o encaixe na mão **não** foi verificado.

Detalhes menores (os itens 2 a 4 também estão em `app/README.md`, “Limites desta versão”):

1. Leitor de tela e escala do Windows não foram conferidos por pessoa. Contraste, foco, teclado, ação encoberta e zoom de 125% foram medidos por script.
2. Em janelas de 1280×720 ou menores, as saídas sem IA da Arte ficam numa coluna com rolagem própria.
3. A ficha não confere o orçamento de triângulos antes da aprovação: abaixo do mínimo da receita, Atlas recusa e o trabalho fica “Bloqueado” com o número necessário.
4. Achados da revisão sem correção, raros e sem perda de dados: criar o projeto de exemplo pode deixar um projeto incompleto se o aplicativo cair no meio; duplicar um projeto no instante em que uma etapa começa pode copiar um estado intermediário; pedir duas vezes seguidas o render da base cria dois renders; se o banco falhar durante a recuperação, o aplicativo não abre até a próxima tentativa.
5. Na Modelagem de uma peça construída aqui, o cartão de resumo ainda mostra “Alvo: Não definido” e “Apoio: Sem apoio definido”, embora essa peça não receba alvo: o quadro “Alvo e apoio”, logo abaixo, explica.

## Menor ação humana por dependência externa

| Dependência | Libera | Ação (cerca de 5 minutos cada) |
|---|---|---|
| ComfyUI local com um checkpoint (MODEL+CLIP+VAE) já instalado | G02, M01, S04 | Abrir o ComfyUI em `127.0.0.1:8188`. Se houver mais de um checkpoint, escolher um em Conectores. Rodar `node scripts/native-smoke.mjs --only a --evidence <pasta nova>` e olhar as duas imagens geradas. |
| Ollama local com um modelo já baixado | U03 | Abrir o Ollama em `127.0.0.1:11434`. No aplicativo: Conectores → **Testar**; depois **Ajustes do projeto** → Planejador do Gestor → **Ollama local** e o modelo. No Gestor, enviar “reduza em 10%” e “deixe em 90%” e conferir fator 0,90 nos dois planos. Não há script para este passo: os testes automáticos só falam com servidor controlado. |

## Procedimento curto de revisão (seu)

1. Criar o exemplo e pedir a redução de 10%. Conferir valores, vistas e o julgamento da empunhadura.
2. Pedir uma revisão e confirmar que a base continua intacta. Aprovar e reabrir.
3. Em Arte, gerar (ou esboçar) a referência, marcar medidas e enviar a Atlas. Acompanhar a peça no mapa e comparar desenho e objeto.
4. Exportar uma cópia e abrir no Blender. Anotar onde ainda foi preciso intervir.
