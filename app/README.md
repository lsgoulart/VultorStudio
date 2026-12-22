# VultorStudio

Estúdio local de direção de arte e modelagem 3D para um criador solo, em Windows 11. Você conversa com o Gestor; Iris (Arte) cuida do conceito e da ficha de medidas, Atlas (Modelagem) cria ou ajusta a peça no Blender, Vega (Qualidade) mede o resultado em outro processo, e só você aprova.

Stack: Tauri 2, Rust, Vue 3 com TypeScript e Tailwind CSS 4. Nada sai da máquina: os conectores só falam com `127.0.0.1`.

O estado da entrega (o que passou, o que falhou e o que ficou bloqueado, com evidência) está em `../reports/MORNING.md`.

## Usar

| O que | Onde |
|---|---|
| Instalador | `src-tauri/target/release/bundle/nsis/VultorStudio_0.1.0_x64-setup.exe` (por usuário, sem privilégio de administrador) |
| Executável sem instalar | `src-tauri/target/release/vultorstudio.exe`, com a pasta `resources` ao lado |
| Dados do aplicativo | `%LOCALAPPDATA%\br.vultor.studio` (projetos, versões, diário em `logs\`) |
| Exportações | a pasta escolhida no projeto ou, sem escolha, `Documentos\VultorStudio\Exportações` |

Programas externos, todos locais e opcionais:

| Programa | Para quê | Sem ele |
|---|---|---|
| Blender (testado com 5.2.1 LTS; abaixo da versão 4 é recusado) | criar, ajustar, renderizar e medir | o aplicativo abre; Conectores mostra “Não encontrado” com a solução, a inspeção da cena falha com o motivo na peça, o Gestor avisa na conversa e nenhum ajuste ou laudo é produzido |
| ComfyUI em `127.0.0.1:8188` com um checkpoint | gerar as opções de conceito | importar uma referência ou usar o esboço geométrico, sempre identificados como tal |
| Ollama em `127.0.0.1:11434` | ler o pedido em linguagem livre | modo guiado, sem LLM, identificado na tela |

O Blender é achado sozinho na instalação padrão. Para outro caminho, use **Conectores** no aplicativo. O aplicativo não instala programas nem baixa modelos.

Variáveis de ambiente opcionais: `VULTOR_DATA_DIR` (outra pasta de dados), `VULTOR_EXPORT_DIR` (outra pasta padrão de exportação), `BLENDER_BIN` (executável do Blender), `VULTOR_CHECKPOINT` (checkpoint do ComfyUI).

## Desenvolver

Requisitos: Node 26, Rust 1.100 (MSVC), Blender 5.2 LTS. Comandos a partir desta pasta (`app/`).

```
npm install
npm run tauri dev
```

## Verificar

| Comando | O que confere |
|---|---|
| `npm run lint` | ESLint em TypeScript e Vue |
| `npm run typecheck` | tipos da interface (`vue-tsc`) |
| `npm run test:unit` | lógica da interface (Vitest) |
| `npm run test:e2e` | telas com a ponte de teste, no Edge (Playwright). Teste de tela, não de integração |
| `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check` e `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings` | formatação e avisos do núcleo |
| `cargo test --manifest-path src-tauri/Cargo.toml` | regras do núcleo e todos os alvos de integração (pede o Blender instalado; três testes por vez, por `.cargo/config.toml`) |
| `npm run test:integration -- --evidence <pasta>` | núcleo de ponta a ponta com o Blender real e servidores HTTP controlados |
| `node scripts/check-contracts.mjs <pasta>` | respostas reais do núcleo contra os tipos da interface (grave antes com `npm run test:integration -- --contracts <pasta>`) |
| `node scripts/blender-selftest-edit.mjs <pasta>` e `node scripts/blender-selftest-create.mjs <pasta>` | workers do Blender isolados |
| `node scripts/native-smoke.mjs --evidence <pasta>` | o executável de uso, pela tela, sem servidor de desenvolvimento: jornadas A e B com o Blender real. `--stage` roda uma cópia fora da árvore de fontes; `--u04` inspeciona as áreas nas larguras da SPEC (contraste, nomes, teclado, texto longo, ação encoberta). O ensaio completo também cria um segundo projeto, confere conversa, anexos e rascunho, e derruba o próprio processo do aplicativo com o Blender trabalhando para conferir a recuperação. Reprova também se o diário do aplicativo tiver linha de erro ou etapa não concluída |
| `npm run audit:bundle -- src-tauri/target/release` | pacote: permissões, CSP, segredos, caminhos de desenvolvimento, recursos |

Os testes usam só projetos descartáveis e o exemplo incluído. Nenhum teste fala com serviços reais da máquina além do Blender.

## Empacotar

```
npm run build:release
```

Compila a interface, o núcleo e o instalador, troca os caminhos de compilação por rótulos neutros e roda a auditoria do pacote. `-- --no-bundle` gera só o executável. As ferramentas do instalador ficam em `src-tauri/target/.tauri/`.

## Recuperar

| Situação | O que o aplicativo faz | O que você faz |
|---|---|---|
| O aplicativo fechou no meio de um trabalho | Ao abrir, a etapa interrompida volta para a fila a partir da base intacta. Depois de três interrupções seguidas na mesma etapa ele desiste e mostra o motivo. Imagem já gerada e versão já gravada não são refeitas | Nada. Acompanhe a fila no Mapa |
| A cópia de exportação falhou (disco cheio, pasta removida) | A versão aprovada continua na Biblioteca com a exportação marcada como pendente | Biblioteca → “Repetir cópia” |
| Aprovou a versão errada | As versões anteriores ficam guardadas | Biblioteca → “Restaurar” na versão aprovada anterior |
| Um trabalho ficou em “Falha técnica”, “Interrompido” ou “Cancelado” | Mostra o motivo na peça e na conversa. A base não muda | “Nova tentativa” |
| Um trabalho ficou “Bloqueado” (arquivo alterado fora do aplicativo, limite da receita) | Mostra o motivo. Repetir daria a mesma recusa, por isso não oferece nova tentativa | “Cancelar” e pedir de novo com a entrada corrigida: nova revisão da ficha em Arte, ou outro valor |
| Mandou parar uma etapa e o aplicativo fechou antes | Ao abrir, a etapa fica cancelada e não volta para a fila | “Nova tentativa”, se ainda quiser |
| Pediu nova verificação e quer decidir já | A aprovação espera o laudo da nova verificação | Esperar o laudo ou cancelar a verificação na fila: o laudo anterior continua valendo |
| O Blender mudou de pasta | as etapas de Modelagem e Qualidade falham com “O Blender não foi encontrado nesta máquina” | Conectores → escolher o executável → “Testar”; depois repita a inspeção ou a tentativa |
| ComfyUI ou Ollama fora do ar | Arte oferece importar referência e esboço geométrico. O Gestor segue no modo guiado | Iniciar o serviço e usar “Testar” em Conectores |
| Trocar de máquina ou guardar uma cópia | — | Com o aplicativo fechado, copiar a pasta de dados inteira |

O diário técnico fica em `logs\` dentro da pasta de dados. O diário de passos de cada projeto fica em **Piloto e diário**, com exportação em CSV.

## Limites desta versão

- Cria uma família de peça: o estilingue paramétrico. Pedido de personagem ou de outra família recebe a resposta de limite, sem peça trocada de nome.
- Ajusta escala de props rígidos separados em torno de um apoio. Malha fundida ao personagem, deformada por armadura ou com chaves de forma fica fora do escopo e é recusada na inspeção.
- Objeto ou coleção desligados na cena (ocultos na viewport) aparecem na inspeção como não ajustáveis: a cena não os mostra nas vistas. É o caso da cópia de entrega `VS_Sling_LOD0` de uma peça construída aqui.
- Peça construída aqui não recebe ajuste de escala: o tamanho vem da ficha. Para mudar, altere a altura na ficha em Direção de Arte e aprove de novo; Atlas constrói outra versão. O Gestor responde isso ao pedido de ajuste, e a Modelagem mostra as partes dessa peça sem oferecer alvo.
- A pergunta do Gestor sobre qual objeto ajustar mostra até 8 opções. Em cena com mais objetos ajustáveis ela diz quantos são; para outro, cite o nome no pedido ou escolha o alvo em Modelagem.
- A cena de exemplo é de calibração, sem mão nem personagem: o apoio é medido como ponto de referência e o aplicativo diz que o encaixe na mão não foi verificado.
- O Qualidade mede geometria, materiais, câmera, luzes e reimportação do GLB. Não julga beleza, legibilidade em jogo nem interpenetração entre partes fechadas.
- Interface só em português do Brasil. Só Windows 11. O instalador não é assinado.
- A caixa nativa de escolha de arquivo e “Abrir pasta” não entram no ensaio automático.
- Ajuste de escala de até 1% é recusado: fica dentro da tolerância da medição. A faixa aceita vai de 50% a 150%.
- Em janelas de 1280×720 ou menores, as saídas sem IA da Direção de Arte ficam numa coluna com rolagem própria. Abaixo de 1360 px, o aviso flutuante pode cobrir botões do rodapé enquanto aparece: ele some sozinho em 4 a 9 s e tem “Dispensar aviso”.
- Conhecidos e sem correção, raros e sem perda de dados: se o aplicativo cair enquanto cria o projeto de exemplo, pode sobrar um projeto incompleto; duplicar um projeto no instante em que uma etapa começa pode copiar um estado intermediário; pedir duas vezes seguidas o render da base cria dois renders; se o banco falhar durante a recuperação ao abrir, o aplicativo não abre até a próxima tentativa.
- A ficha não confere o orçamento de triângulos antes da aprovação. Abaixo do mínimo da receita (cerca de 2.500 triângulos no estilingue), Atlas recusa na construção e o trabalho fica “Bloqueado” com o número necessário.
- A pasta de trabalho de uma etapa (`jobs\` dentro da pasta de cada projeto, na pasta de dados) é apagada quando a etapa termina bem. Etapas que falharam, foram canceladas ou interrompidas mantêm a pasta, para diagnóstico; com o aplicativo fechado, essas sobras podem ser removidas: as versões e os arquivos aprovados ficam em `blobs\`.

## Dependências e licenças

Uso (vão no executável):

| Componente | Versão | Licença |
|---|---|---|
| Tauri (`tauri`, `tauri-build`, `tauri-plugin-dialog`, `@tauri-apps/api`) | 2.13.1, 2.8.1, 2.9.0, 2.13.0 | Apache-2.0 ou MIT |
| Vue, Vue Router, Pinia | 3.5.48, 5.7.6, 4.1.1 | MIT |
| rusqlite, com SQLite embutido | 0.44.0 | MIT (SQLite em domínio público) |
| serde, serde_json, reqwest, image, sha2, hex, base64, uuid, chrono, thiserror, win32job | ver `src-tauri/Cargo.lock` | MIT ou Apache-2.0 |
| tracing, tracing-subscriber | 0.1.45, 0.3.24 | MIT |
| Fonte Inter (400 e 700), copiada do protótipo da entrega | — | SIL Open Font License 1.1, em `public/licenses/Inter-OFL.txt` |

Desenvolvimento e testes (não vão no executável): Vite 8, Tailwind CSS 4, TypeScript 6, vue-tsc, ESLint 10 com eslint-plugin-vue e typescript-eslint, Vitest 5, jsdom, @vue/test-utils (MIT ou Apache-2.0), Playwright 1.66 (Apache-2.0), tempfile (MIT ou Apache-2.0). O NSIS que monta o instalador é baixado pelo Tauri para `src-tauri/target/.tauri/`.

Recursos próprios empacotados em `src-tauri/resources/`: workers Python do Blender, a cena de exemplo (procedural, gerada por script próprio, uso livre para testes) e o grafo de referência do ComfyUI, cópia fiel do `reference/art/comfy.workflow.json` da entrega. O aplicativo não inclui Blender, ComfyUI, Ollama nem pesos de modelos: cada um segue a própria licença na instalação do usuário. As versões exatas de todas as dependências estão em `package-lock.json` e `src-tauri/Cargo.lock`.

## Organização

| Pasta | Conteúdo |
|---|---|
| `src/` | interface Vue: `bridge/` (contrato com o núcleo), `stores/`, `features/` (uma pasta por área), `ui/` |
| `src-tauri/src/` | núcleo Rust: `commands/` (contrato), `domain/` (regras), `jobs/` (fila e recuperação), `providers/` (ComfyUI e Ollama), `blender/`, `storage/`, `export/`, `shell.rs` (janela) |
| `src-tauri/resources/blender/` | workers Python confiáveis que o núcleo executa no Blender. Contrato em `docs/BLENDER_WORKERS.md` |
| `src-tauri/resources/fixtures/` | cena de exemplo que acompanha o aplicativo |
| `src-tauri/tests/` | testes de integração do núcleo |
| `tests/` | testes da interface, estímulos de teste do Blender e contratos HTTP |
| `scripts/` | verificação, ensaio nativo, auditoria e empacotamento |

## Regras que o código garante

- Só o diretor aprova conceito e versão. Conversa, fila e recuperação não promovem nada.
- O arquivo importado e cada versão aprovada são imutáveis, guardados por hash.
- Cada tentativa sai da base intacta. Rejeitar ou pedir ajuste nunca muda a versão que vale.
- O laudo de qualidade é refeito pelo núcleo a partir das medidas; regra ausente, duplicada ou reprovada bloqueia a aprovação.
- A tela nunca envia caminhos de arquivo: só fichas de uso único vindas da caixa nativa de seleção. Do núcleo ela recebe caminhos apenas como texto para mostrar (pasta de exportação, executável do Blender).
- Só a tentativa mais recente de um trabalho pode ser verificada ou decidida. Um laudo que chega depois da decisão é descartado.
- Sem shell: o Blender recebe argumentos fixos e um manifesto JSON. Nomes de objetos e textos do projeto são dados.
