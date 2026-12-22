# VultorStudio

Estúdio local de direção de arte e modelagem 3D para um criador solo, em Windows 11. Você conversa com o Gestor; Iris (Direção de Arte) cuida do conceito e da ficha de medidas, Atlas (Modelagem 3D) cria ou ajusta a peça no Blender, Vega (Qualidade) mede o resultado em outro processo, e só você aprova.

Aplicativo desktop em Tauri 2, Rust, Vue 3 com TypeScript e Tailwind CSS 4. Nada sai da máquina: os conectores só falam com `127.0.0.1`.

## Estado

Versão 0.1.0, MVP 1. **Entrega parcial**: 22 de 26 critérios de aceite passaram, 4 estão bloqueados porque dependem de ComfyUI e Ollama locais, e nenhum falhou.

| Quero saber | Arquivo |
|---|---|
| O que passou, o que falta e como conferir | [reports/MORNING.md](reports/MORNING.md) |
| O que vem depois | [ROADMAP.md](ROADMAP.md) |
| De onde retomar o trabalho | [reports/STATE.md](reports/STATE.md) |
| Como usar, testar e empacotar o aplicativo | [app/README.md](app/README.md) |

## Começar em outro computador

### 1. Instalar

| Ferramenta | Versão usada na entrega | Para quê |
|---|---|---|
| Windows 11, 64 bits | Pro 10.0.26300 | único sistema suportado |
| Git | 2.55 | clonar |
| Node.js e npm | 26.15.0 e 11.21.3 | interface, scripts e testes |
| Rust estável, alvo MSVC | 1.100.1 | núcleo e janela |
| Visual Studio Build Tools com “Desenvolvimento para desktop com C++” | 2026 | o Rust MSVC precisa do compilador e do SDK do Windows |
| WebView2 Runtime | 159 | já vem no Windows 11 |
| Blender | 5.2.1 LTS, na pasta padrão | criar, ajustar, renderizar e medir. Abaixo da versão 4 é recusado |
| Microsoft Edge | o do sistema | só para os testes de tela |
| Python 3 | 3.14.7 | opcional: ferramentas do kit e gerador do relatório |

Se o Blender estiver em outra pasta, defina `BLENDER_BIN` com o caminho do executável ou escolha em **Conectores**, dentro do aplicativo.

Nada fixa a versão das ferramentas: não há `rust-toolchain.toml` nem `engines` no `package.json`. As versões da tabela são as que passaram em todos os portões; um Rust mais novo pode trazer avisos novos e reprovar o `cargo clippy` com `-D warnings`. As dependências, estas sim, estão fixadas por `package-lock.json` e `Cargo.lock`.

### 2. Clonar e montar

```
git clone https://github.com/lsgoulart/VultorStudio.git
cd VultorStudio/app
npm ci
npm run build:release
```

A primeira compilação levou cerca de 7 minutos na máquina de origem e precisa de internet (pacotes do npm, crates do Rust e o NSIS do instalador). Reserve espaço: lá, a pasta `app/src-tauri/target` chegou a 15 GB com todas as builds e testes.

Saem dois arquivos, que não são versionados:

| O quê | Onde |
|---|---|
| Executável | `app/src-tauri/target/release/vultorstudio.exe` (precisa da pasta `resources` ao lado) |
| Instalador | `app/src-tauri/target/release/bundle/nsis/VultorStudio_0.1.0_x64-setup.exe` (por usuário, sem administrador, sem assinatura) |

O SHA-256 de um executável montado de novo não coincide com o registrado em `reports/MORNING.md`: na exportação limpa, na própria máquina de origem, ele já saiu diferente. O que confere a sua build são os portões do passo 3.

Para desenvolver com recarga: `npm run tauri dev`, também em `app/`.

### 3. Conferir que está tudo certo

Em `app/`, do mais rápido para o mais lento:

| Comando | Precisa de | Duração na origem |
|---|---|---|
| `npm run lint`, `npm run typecheck`, `npm run test:unit` | nada além do `npm ci` | segundos; 205 testes |
| `npm run test:e2e` | Edge e a pasta `prototype/` | 1 a 4 minutos; 122 testes de tela |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Blender | 8 minutos; 134 testes |
| `node scripts/native-smoke.mjs --stage --u04 --evidence <pasta nova>` | Blender e a build de uso | 2 minutos; 45 passos no executável |
| `npm run test:integration -- --evidence <pasta nova>` | Blender | 27 minutos; 75 testes em 9 alvos |

A lista completa, com o que cada comando confere, está em [app/README.md](app/README.md), seção “Verificar”. Rode um de cada vez: juntos, os testes com Blender ficam bem mais lentos.

Este caminho foi conferido na máquina de origem numa exportação limpa do que está versionado, sem `node_modules` nem `target`: `npm ci`, lint, tipos, os testes de unidade e de tela, `npm run build:release` e o ensaio nativo de 45 passos passaram.

### 4. Programas opcionais

Todos locais. O aplicativo não instala programas nem baixa modelos.

| Programa | Para quê | Sem ele |
|---|---|---|
| ComfyUI em `127.0.0.1:8188`, com um checkpoint | gerar as opções de conceito por prompt | importar referência ou esboço geométrico, sempre identificados como sem IA |
| Ollama em `127.0.0.1:11434`, com um modelo | ler o pedido em linguagem livre | modo guiado, sem LLM |

São eles que liberam os 4 critérios bloqueados. O passo a passo está no [ROADMAP.md](ROADMAP.md), seção 2.

### 5. Seus dados

Os projetos não ficam no repositório. Ficam em `%LOCALAPPDATA%\br.vultor.studio` (banco, arquivos e diário) e as exportações em `Documentos\VultorStudio\Exportações`, salvo outra pasta escolhida no projeto. Para levar projetos a outra máquina: com o aplicativo fechado, copie a pasta de dados inteira.

Variáveis de ambiente opcionais: `VULTOR_DATA_DIR`, `VULTOR_EXPORT_DIR`, `BLENDER_BIN` e `VULTOR_CHECKPOINT`.

## Mapa do repositório

| Caminho | Conteúdo |
|---|---|
| `app/` | O aplicativo: interface (`src/`), núcleo Rust (`src-tauri/`), testes e scripts de verificação |
| `prototype/` | Protótipo navegável aprovado: referência visual da interface. Os testes de tela abrem esta pasta |
| `docs/` | Direção de arte, pesquisa de modelagem, protocolo do piloto e catálogo de fontes |
| `examples/`, `reference/` | Exemplos de ficha e de pedido, o grafo do ComfyUI e os scripts de referência do Blender |
| `tests/`, `tools/` | Verificações do kit feitas antes da implementação |
| `reports/` | Estado, decisões e relatório da entrega. Em `reports/runs/20261222-a/gerador/`, os scripts que montaram e conferiram o relatório |
| raiz | Especificação, plano, critérios de aceite, arquitetura, regras de trabalho e este roteiro |

## Documentação, na ordem de leitura

| # | Arquivo | Responde |
|---|---|---|
| 1 | [ROADMAP.md](ROADMAP.md) | O que está pronto, o próximo passo e o que foi planejado para depois |
| 2 | [reports/MORNING.md](reports/MORNING.md) | Resultado da entrega, matriz de aceite, limitações |
| 3 | [reports/STATE.md](reports/STATE.md) | Ponto de retomada, comandos, cuidados ao rodar |
| 4 | [SPEC.md](SPEC.md) | O que o produto precisa fazer (R01 a R12) e as duas jornadas |
| 5 | [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md) | Os 26 critérios e o que conta como evidência |
| 6 | [ARCHITECTURE.md](ARCHITECTURE.md) | Arquitetura de referência: estrutura de `app/`, contratos IPC, modelo persistente, executor e recuperação, fronteira com o Blender |
| 7 | [app/README.md](app/README.md) | Uso, verificação, empacotamento, recuperação, limites, licenças |
| 8 | [app/docs/UI_FOUNDATION.md](app/docs/UI_FOUNDATION.md) | Estrutura da interface, ponte com o núcleo, convenções |
| 9 | [app/docs/BLENDER_WORKERS.md](app/docs/BLENDER_WORKERS.md) | Contrato dos workers Python do Blender |
| 10 | [docs/ART_DIRECTION.md](docs/ART_DIRECTION.md), [docs/MODELING_RESEARCH.md](docs/MODELING_RESEARCH.md), [docs/PILOT.md](docs/PILOT.md), [docs/SOURCES.md](docs/SOURCES.md) | Direção de arte, modelagem, piloto e fontes |
| 11 | [reports/DECISIONS.md](reports/DECISIONS.md), [reports/MODELING_DECISIONS.md](reports/MODELING_DECISIONS.md) | Por que cada escolha foi feita e como reverter |
| 12 | [CLAUDE.md](CLAUDE.md), [START_HERE.md](START_HERE.md), [PLAN.md](PLAN.md) | Regras de trabalho, a missão original do MVP 1 e as etapas já executadas |

## Continuar o desenvolvimento

1. Escolha a próxima tarefa no [ROADMAP.md](ROADMAP.md).
2. Leia a etapa atual e os cuidados em [reports/STATE.md](reports/STATE.md).
3. Trabalhe em `app/` e `reports/`. As pastas `prototype/`, `docs/`, `examples/`, `reference/`, `tests/` e `tools/` e os documentos de especificação da raiz são entradas: copie para `app/` o que precisar, sem alterar o original. Este `README.md` e o `ROADMAP.md` são a exceção: atualize os dois sempre que o estado mudar.
4. Cada falha pede reprodução, teste de regressão e correção na causa. Depois de mexer em `app/`, refaça os portões da seção 3.
5. Registre o estado em `reports/STATE.md` e as escolhas reversíveis em `reports/DECISIONS.md`.

Com o Claude Code: abra-o na raiz do repositório. As regras permanentes estão em [CLAUDE.md](CLAUDE.md) e valem para qualquer sessão ([AGENTS.md](AGENTS.md) repete as mesmas regras para outros agentes). O `START_HERE.md` descreve a missão do MVP 1, que já foi executada: para uma tarefa nova, peça a leitura deste README, do ROADMAP e do STATE antes de começar. Pelas regras, o agente não publica nem faz push por conta própria; peça quando quiser enviar.

A evidência de cada execução vai para uma pasta nova em `reports/runs/<id>/`, que não é versionada. Os testes de tela são exceção: gravam sempre em `reports/runs/20261222-a/ui/`.

## O que não está no repositório

| O quê | Por quê | Efeito num clone |
|---|---|---|
| Executável, instalador, `node_modules`, `dist`, `target` | saídas de build | voltam com `npm ci` e `npm run build:release` |
| `reports/runs/`, fora a pasta `gerador/` | evidência da execução: 355 MB, com caminhos da máquina de origem | os caminhos `reports/runs/20261222-a/…` citados nos relatórios só existem na origem |
| `design/VultorStudio-Experiencia.pdf` | plano de experiência original | o link dele em `START_HERE.md` não abre; o conteúdo de planejamento está em texto no ROADMAP |
| `evidence/` | provas do kit | `tools/verify_pack.py` e `tests/comfy_contract.py` não rodam; o aplicativo e os testes dele não dependem dessa pasta |
| `INICIAR.cmd` | atalho que abria a sessão do MVP 1 | nenhum no aplicativo; `tools/verify_pack.py` também procura por ele |

Para levar também o que fica de fora, copie à mão `reports/runs/20261222-a/`, `design/`, `evidence/` e `INICIAR.cmd` para as mesmas posições dentro do clone. O Git continua ignorando tudo isso. Com `design/`, `evidence/` e `INICIAR.cmd` no lugar, `python -I tools/verify_pack.py` volta a passar (conferido num clone).

O repositório não converte fim de linha (`.gitattributes` com `* -text`), porque `MANIFEST.sha256` fixa os bytes dos arquivos do kit.
