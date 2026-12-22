# MORNING • relatório de entrega

Fechado em 22/12/2026, @@HORA@@. Evidência em `reports/runs/20261222-a/` (índice em `RUN.md`, hashes em `SHA256SUMS.txt`). Retomada: `reports/STATE.md`.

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
| Executável de uso | `app/src-tauri/target/release/vultorstudio.exe` · @@EXE_BYTES@@ bytes · SHA-256 `@@EXE_SHA@@` |
| Instalador NSIS | `app/src-tauri/target/release/bundle/nsis/VultorStudio_0.1.0_x64-setup.exe` · @@SETUP_BYTES@@ bytes · SHA-256 `@@SETUP_SHA@@` · **gerado e auditado, não executado** (D-032). Conteúdo lido sem executar (`native/@@PACKED@@`): os 12 recursos são idênticos aos da build; o executável de dentro difere do de fora em 3 bytes, a marca do tipo de pacote que o Tauri grava só na cópia do instalador (SHA-256 de dentro `@@INNER_SHA@@`) |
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
| U01 | PASSOU | `npm run test:integration` (alvo `chat`) · `node scripts/native-smoke.mjs --stage --u04` | `app/u01/` · `native/@@SMOKE@@/telas/30`, `34`, `35` |
| U02 | PASSOU | idem | `app/u02/conversa.json` · `native/@@SMOKE@@/telas/31` a `33` |
| U03 | BLOQUEADO | `npm run test:integration` (alvos `chat`, `attempts`) | Ollama ausente: conexão recusada na porta 11434 (`gates/final-00-servicos-externos.log`). `app/u03/` cobre tudo menos a cláusula “Ollama real”. |
| U04 | PASSOU | `node scripts/native-smoke.mjs --stage --u04` · `npm run test:e2e` | `native/@@SMOKE@@/u04/` (@@U04_TELAS@@ telas e `u04.json`) · `ui/reference/` (protótipo, para comparar). Ressalva: o aviso flutuante some sozinho em 4 a 9 s e tem “Dispensar aviso”; enquanto aparece, pode cobrir botões do rodapé em janelas abaixo de 1360 px. |
| G01 | PASSOU | `npm run test:integration` (alvo `art`) | `app/g01/` · servidor controlado, como o critério pede |
| G02 | BLOQUEADO | — | ComfyUI ausente: conexão recusada na porta 8188 (`gates/final-00-servicos-externos.log`, `kit/comfy_probe_real.log`) |
| G03 | PASSOU | alvo `art` · ensaio nativo, jornada A | `app/g03/` · `native/@@SMOKE@@/telas/21` a `23`, `29` |
| G04 | PASSOU | alvo `art` | `app/g04/` |
| M01 | BLOQUEADO | alvo `create` | Depende de G02. `app/m01/` mostra o caminho inteiro com esboço identificado como sem IA. |
| M02 | PASSOU | alvo `create` · `node scripts/blender-selftest-create.mjs <pasta>` | `app/m02/` · `@@BCREATE@@/` |
| M03 | PASSOU | idem | `app/m03/` · `@@BCREATE@@/` |
| M04 | PASSOU | idem | `app/m04/` |
| B01 | PASSOU | alvo `edit` · `node scripts/blender-selftest-edit.mjs <pasta>` · ensaio nativo, jornada B | `app/b01/` · `@@BEDIT@@/` · `native/@@SMOKE@@/` |
| B02 | PASSOU | alvos `edit`, `attempts` | `app/b02/` |
| B03 | PASSOU | alvo `edit` | `app/b03/` |
| B04 | PASSOU | alvo `edit` | `app/b04-*/` (seis adulterações e troca do arquivo de saída) |
| B05 | PASSOU | alvo `edit` | `app/b05/` |
| D01 | PASSOU | alvo `decisions` · ensaio nativo, jornada B | `app/d01/` · `native/@@SMOKE@@/telas/06` a `11`, `14` a `16` |
| D02 | PASSOU | alvos `decisions`, `attempts` | `app/d02/` |
| D03 | PASSOU | alvo `decisions` · ensaio nativo (exportação aberta por outro Blender) | `app/d03/` · `native/@@SMOKE@@/fora-do-aplicativo/`. Ressalva: “disco indisponível” foi simulado apagando a pasta de destino. |
| D04 | PASSOU | alvos `recovery`, `attempts` · ensaio nativo (queda forçada do executável) | `app/d04-*/` · `native/@@SMOKE@@/telas/36`. Ressalva: os três pontos de queda matam um processo que hospeda o núcleo, sem janela; a queda da janela real foi provada em um ponto (durante o Blender). |
| S01 | PASSOU | alvo `security` | `app/s01/` |
| S02 | PASSOU | `npm run build:release` · `node scripts/audit-bundle.mjs … --log … --out …` | `native/@@BUILDLOG@@` · `native/@@AUDIT@@` (pacote, capabilities, CSP e o diário do ensaio) |
| S03 | PASSOU | ver “Portões” | `gates/final-*.log` |
| S04 | BLOQUEADO | `node scripts/native-smoke.mjs --stage --u04` | Falta só a imagem gerada da jornada A. `native/@@SMOKE@@/`: @@SMOKE_STEPS@@ passos, validação **automatizada**, em cópia fora da árvore de fontes. |
| P01 | PASSOU | alvo `pilot` | `app/p01/` (CSV de seis sessões com rótulo de teste) |

## Portões (S03)

Rodada final, no código que gerou a build acima. Registros em `reports/runs/20261222-a/gates/` (ou `native/`, quando indicado).

| Portão | Resultado | Registro |
|---|---|---|
@@GATES@@

Skips: @@SKIPS@@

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

Todas em `reports/runs/20261222-a/native/@@SMOKE@@/telas/`.

@@IMAGENS@@

As @@U04_TELAS@@ telas das áreas nas larguras da SPEC estão em `native/@@SMOKE@@/u04/`.

## Tempo e uso observados

| Medida | Valor | Fonte |
|---|---|---|
@@TIMES@@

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
