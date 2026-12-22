# Arquitetura de referência • decisões de implementação

Uma aplicação desktop local, um processo Rust responsável pelos dados e uma fila durável. Serviços de imagem e linguagem são adaptadores substituíveis. O Blender é um processo separado, iniciado sob demanda. Escolhas de biblioteca abaixo podem ser ajustadas por compatibilidade documentada, preservando a stack e as garantias. Ver stack0–5, bpy0, ollama0–3 e imgdocs2–3 em [fontes](docs/SOURCES.md).

## Estrutura dentro de app/

| Caminho | Responsabilidade |
|---|---|
| `src/features/{workspace,studio,manager,art,modeling,qa,review,library,settings}` | SFCs Vue 3 com Composition API, TypeScript estrito, componentes acessíveis, composables por área. |
| `src/ui`, `src/styles`, `src/bridge` | Tokens, ícones, Inter e OFL. Vite com plugin @tailwindcss/vite e import de tailwindcss no CSS. Bridge tipada com invoke e eventos. Vue Router hash e Pinia para projeções de tela. |
| `src-tauri/src/{domain,commands,storage,jobs,providers,blender,export}` | Rust, serde, thiserror, tracing sem segredos, SQLite via rusqlite com bundled, migrações, reqwest com timeout e SHA-256. Evitar manter lock durante await ou processo externo. |
| `src-tauri/resources/{blender,art,fixtures}` | Scripts versionados, workflow e exemplo seguro. Registrar em bundle.resources. Resolver pelo diretório de recursos de Tauri, testar fora do diretório de desenvolvimento. |
| `tests/{contracts,e2e,fixtures}` | Vitest, Vue Test Utils, Playwright para shell web com bridge de teste isolada, testes Rust reais e smoke WebDriver Tauri em Windows se disponível. |
| `scripts` | Comandos reproduzíveis de verificação, inicialização e relatório. Manter npm e Cargo lockfiles. |

Use comandos assíncronos para I/O, workers para CPU/processos e eventos de progresso com sequência persistida. Frontend sem acesso genérico ao SO. Apenas janela local registrada nas capabilities mínimas. Sem shell, HTTP ou filesystem irrestritos no webview. CSP restritiva, sem CDN, sem conteúdo remoto executável. Não usar v-html para texto do usuário. Limitar previews a bytes decodificados do projeto. Build de produção não carrega fallback de demonstração.

## Contratos IPC v1

Todos os comandos que alteram estado recebem `requestId` idempotente, `projectId` quando aplicável, `expectedRevision` para alterações concorrentes e dados validados no Rust. Obter IDs opacos da caixa nativa de seleção. O JS nunca escolhe um executável ou caminho de saída arbitrário por texto. Retornar DTO de sucesso ou `{code,message,action,retryable,traceId}` em PT-BR. Schemas e fixtures de contrato testados nos dois lados.

| Grupo | Operações e retorno |
|---|---|
| Workspace | `create_project, list_projects, open_project, rename_project, duplicate_project, get_snapshot` → projeto, cabeças de versão, nós, arestas, tarefas, decisões e último seq. |
| Arquivos | `choose_import, attach_bytes, inspect_source, get_preview, remove_attachment` → IDs, digest, tipo, dimensões, objetos elegíveis, âncoras e impedimentos. |
| Gestor | `save_draft, submit_message, answer_clarification, get_plan` → mensagem, plano tipado ou pergunta, próximos jobs. |
| Serviços | `probe_connector, configure_connector` → saúde e capacidades sem credenciais. |
| Arte | `generate_concepts, list_concepts, save_markup, approve_concept` → lote, versões, ficha e tarefa seguinte. |
| Produção | `start_model, cancel_job, retry_job, run_qa, get_report` → jobId e referências. Aprovação de conceito e start_model usam a mesma chave de intenção para não duplicar trabalho. |
| Revisão | `request_changes, reject_revision, approve_revision, restore_revision, export_release, export_pilot_csv` → histórico, decisão e destino local quando aplicável. |

Evento `studio:change` carrega `{projectId,seq,entity,id,revision,state,progress?,traceId}`. Ignorar duplicados e projetos alheios, recuperar snapshot se houver lacuna. Cancelar listeners ao desmontar. A UI sempre relê estado depois de falha de comando.

## Modelo persistente

SQLite sob appLocalData com foreign_keys ativadas por conexão, migrações transacionais, busy timeout e WAL em disco local. UTC nos dados. IDs UUID, versões inteiras monotônicas por agregado. Chaves estrangeiras compostas por projeto evitam vazamento entre workspaces.

- `projects`, `assets` e `asset_heads` mantêm activeConcept, approvedRevision e lockVersion. `threads/messages/drafts/attachments` mantêm autor, texto, menções resolvidas, blobs e status.
- `blobs(projectId,digest,bytes,kind,relativePath)` com unicidade por projeto e SHA-256. `concepts` guarda imagem, prompt, receita, origem, parâmetros, marcações e hash do pacote. `briefs` guarda intenção, base, conceito quando aplicável, invariantes, critérios e versão do schema.
- `jobs` guarda tipo, status, projeto, intenção, tentativa, dependências, lease, heartbeat, handle externo, erro e tempos. `job_edges` modela DAG sem ciclos. `requests` associa requestId, hash da entrada e resultado. Reusar ID com payload diferente é conflito.
- `revisions` guarda asset, pai, brief, conceito, tentativa, fonte, export, vistas e manifesto. `qa_runs/checks` vinculam hash da candidata, regras, processo, versão, esperado, medido, unidade, obrigatório, verdict e evidência. `decisions` e `events` são append-only. `exports` e `pilot_runs` registram resultados sem editar a fonte.
- Arquivos por projeto em `blobs/sha256/<prefixo>/<digest>` e trabalho privado em `jobs/<uuid>/attempt-<n>/`. Estagiar, verificar tamanho e hash, fechar e mover no mesmo volume antes de confirmar referências no banco. Na queda entre etapas, reconciliar órfãos sem promover e sem remover itens referenciados. Exportar para diretório novo completo com manifesto relativo, sem links externos.
- Na promoção, transação imediata relê projeto, revisão, hash físico, aprovação do conceito exigido, base esperada, decisão, critérios e QA atual. Exigir que todos os IDs de regras obrigatórias estejam presentes uma vez e passem. Atualizar ponteiro com compare-and-swap e registrar evento na mesma transação. Uma linha de QA vazia jamais é aprovação. Restaurar valida integridade da versão escolhida.

## Executor e recuperação

Fila local com lease persistido e limite de um Blender pesado ou inferência de imagem por vez. Evitar saturar a placa gráfica. Prévia em CPU com amostras baixas e qualidade final configurável. Não exigir CUDA. Início do app reconcilia leases vencidos, staging e handles de geração. Jobs interrompidos criam tentativa nova ou reanexam ao mesmo handle comprovado. Não repetir POST de efeito incerto. Evitar processo órfão com Windows Job Object ou mecanismo equivalente, sem encerrar Blender ou servidor pertencentes ao usuário. Definir timeout por operação, cancelamento cooperativo e encerramento da árvore própria após carência. Logs limitados por tamanho, sem payloads privados.

### Gestor no produto

Classe de adaptador `Planner` independente do Claude que programa o MVP. P0 inclui Ollama em loopback, descoberta via `GET /api/tags`, `POST /api/chat` com modelo escolhido já instalado, stream false, mensagens delimitadas e `format` com JSON Schema. Enviar só contexto necessário, IDs permitidos e instruções de preservação. Apenas modelos de visão compatíveis recebem imagens autorizadas. Não exigir leitura de imagem pelo LLM para preparar a ficha.

A saída aceita `intent ∈ {concept,build_slingshot,scale,review,revise,clarify}`, IDs existentes ou nulos, factor opcional, restrições, referências e pergunta. Rejeitar propriedades extras, números não finitos, alvos desconhecidos, comandos ou URLs. O Rust calcula as regras, proteções e DAG. Texto do modelo não aprova, não remove invariantes e não escolhe scripts. Validar uma segunda tentativa de reparo, depois ir ao modo guiado.

Modo guiado também atende “reduza em 10%”, “deixe em 90%”, vírgula decimal, menções e geração por texto livre no editor. Mostrar interpretação antes do job. Não confundir reduzir **em** com reduzir **para**. Em ambiguidade, perguntar. Fator inicial suportado 0,5–1,5. Fora disso exigir revisão de escopo. Adaptadores de outros harnesses ficam atrás da mesma interface.

### Fronteira Blender

- Detectar caminho configurado, variável BLENDER_BIN, PATH e instalações locais usuais. Testar versão e capacidades em modo background. Capturar versão real do bpy, disponibilidade de render e export/import. Usar Rust Command com vetor de argumentos sem shell. Exemplo de ordem `blender --background --factory-startup --disable-autoexec --threads 4 --python-exit-code 41 --python <trusted_worker.py> -- <manifest.json>`. O worker abre somente a cópia autorizada com use_scripts=False. Desabilitar autoexec é uma camada, sem assumir sandbox completo.
- Aceitar inicialmente .blend local confiável e autocontido via seletor nativo, além de PNG/JPEG/WebP para arte. Limites iniciais configuráveis 512 MiB para cena, 32 MiB e 32 MP para imagem. Validar tipo, tamanho e decodificação. Recusar traversal, caminhos UNC, links simbólicos, junctions, dependências externas não resolvidas e recursos ativos não suportados. Bloquear execução de cenas de origem desconhecida. Não ler projetos inteiros em busca de referências.
- Inspeção retorna nomes, IDs mapeados, objetos protegidos, câmera, unidade, frame, apoio e inventário das transformações. Rota de edição suporta malha rígida separada com âncora definida e transformação representável. Recusar alvo vinculado, deformadores, constraints dinâmicas, escala singular, shear não preservável ou seleção ambígua. Congelar frame e não tocar nas partes protegidas. Se não houver câmera, criar rig temporário idêntico para os dois renders, identificado como estúdio.
- Para escala uniforme, seja A o apoio mundial e M a matriz original. `M' = T(A) · S(f) · T(−A) · M`. Verificar ponto físico local `p = inverse(M) · A` em `M'·p` e também a geometria real. Um Empty parado isoladamente não comprova apoio. Conferir erro por vértice correspondente, dimensões e topologia contra a base. Converter unidades por `1000 × scene.unit_settings.scale_length` em cenas métricas. Exigir unidade declarada quando ausente.
- QA recebe um manifesto de entrada selado pelo Rust, sem confiar em valores calculados pelo editor. Reabre os arquivos em outro processo, extrai malha avaliada e compara baseline, alturas, pontos, pose, câmera, luz, materiais, UV, conectividade, invariantes, GLB reimportado e render. O Rust valida o laudo, hashes, regras e saídas. Código de saída zero sem relatório válido é falha técnica. Reprovação legítima gera relatório legível.
- A demonstração de calibração contém hipóteses locais específicas de matriz, escala e material. Não promover seus scripts diretamente a executor genérico. A referência de produção deve contemplar pontos fora da origem, unidades e escala de pai quando suportada, além de detectar um objeto protegido alterado mesmo com o mesmo nome.
