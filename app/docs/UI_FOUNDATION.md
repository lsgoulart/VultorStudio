# Fundação da interface (Vue 3 + TypeScript + Tailwind CSS 4)

Guia para quem escreve telas em `app/src`. Tudo aqui descreve o que existe em disco.

## 1. Comandos

Rodar dentro de `app/`:

| Comando | O que confere |
|---|---|
| `npm run lint` | ESLint (TypeScript, Vue, `vue/no-v-html` como erro) |
| `npm run typecheck` | `vue-tsc --noEmit` sobre `src/`, `tests/unit`, `tests/e2e`, configs |
| `npm run test:unit` | Vitest + jsdom, `tests/unit/**/*.spec.ts` |
| `npm run build` | typecheck + `vite build` (recusa `VITE_BRIDGE=mock`) |
| `npm run verify:dist` | `dist/` sem ponte de teste, sem "Simular falha", sem URL remota |
| `npm run test:e2e` | Playwright no Edge instalado, Vite em `127.0.0.1:5183` com a ponte de teste |

Um único `tsconfig.json` cobre tudo. Não há `tsconfig.node.json`.

## 2. Estrutura

```
src/
  bridge/     types.ts (contrato, não editar) · index.ts (`bridge`) · tauri.ts · errors.ts
  stores/     studio.ts (projeto aberto) · projects.ts (lista) · toasts.ts · calls.ts (requestId)
  router/     index.ts (hash) · areas.ts (tabela de áreas, `routeFor`, `areaRoute`)
  ui/         kit: botões, diálogo, abas, estado, imagem por digest, ícones, formatação
  styles/     main.css (tokens e classes do protótipo) · fonts/ (Inter local + OFL)
  features/   workspace · studio (moldura e mapa) · manager · art · modeling · qa · review · library · settings
tests/unit/   specs + helpers/fakeBridge.ts (dublê controlável)
tests/e2e/    playwright.config.ts · specs/ · support/app.ts · mock/ (ponte de teste)
scripts/      verify-dist.mjs · serve-static.mjs
```

## 3. Ponte (`src/bridge`)

`import { bridge } from '@/bridge'` é o único acesso ao núcleo. A implementação vem do alias `@bridge-impl`:

| Onde | Implementação |
|---|---|
| build e `tauri dev` | `src/bridge/tauri.ts` |
| Vite com `VITE_BRIDGE=mock` (só Playwright) | `tests/e2e/mock/bridge.ts` |
| Vitest | `tests/unit/helpers/fakeBridge.ts` |

`tauri.ts` usa só `invoke('studio', { command, payload })`, `invoke('studio_blob', { projectId, digest, maxSide })`, `invoke('studio_pick', { purpose })`, `invoke('studio_reveal', { projectId, exportId })` e `listen('studio:change')`. Nenhuma outra API do Tauri, nenhum plugin, nenhum `fetch`.

Erros: toda rejeição vira `StudioError` (`toStudioError`). `describeError(e)` junta mensagem e ação. `localError(code, message, action)` cria erro de validação da própria tela.

Telas não chamam `bridge.call` direto. Usam o store (abaixo), que cuida de `requestId`, aviso e releitura. `bridge.pick` e `bridge.reveal` podem ser chamados direto.

## 4. Store do projeto (`useStudio`)

```ts
const studio = useStudio();
```

| Membro | Uso |
|---|---|
| `snapshot` | `Snapshot` atual (`shallowRef`, só leitura). Nunca altere no lugar |
| `status` | `'idle' \| 'loading' \| 'ready' \| 'error'`. As áreas só montam com `'ready'` |
| `projectId`, `project`, `assets`, `filteredAssets` | atalhos de leitura |
| `assetById(id)`, `workById(id)`, `revisionById(id)`, `sheetById(id)` | busca no snapshot, devolvem `null` |
| `run(command, payload, options?)` | comando que altera estado. Preenche `requestId` e o `projectId` aberto |
| `query(command, payload, options?)` | comando de leitura (sem `requestId`) |
| `refresh()` | relê `get_snapshot` agora. Serializado; leitura velha não sobrescreve nova |
| `ui` | estado só de interface do projeto aberto, sobrevive à navegação (abaixo) |
| `setAssetFilter(id \| null)` | filtro de peça compartilhado entre mapa e áreas |
| `askManager({ text?, assetId? })` | leva ao composer do Gestor: insere texto, fixa a peça de contexto, foca |
| `composerAssetId` | peça que vai em `submit_message.assetId` |

Semântica de `run`:

- **Uma intenção, um `requestId`.** A intenção é o par (comando, payload). Repetir o mesmo payload depois de uma falha reutiliza o `requestId`; depois do sucesso, a mesma ação gera outro. Payload diferente gera outro. Duas chamadas idênticas simultâneas (duplo clique) viram uma só.
- `options.intent`: nome da intenção quando o payload é grande ou quando repetir o mesmo payload é proposital (anexar duas vezes o mesmo arquivo). Quem passa `intent` não muda o payload dentro dela.
- **Falha:** aviso com mensagem e ação, releitura do snapshot e a Promise rejeita com `StudioError`. `options.silent: true` tira o aviso; use dentro de diálogos e mostre o erro no próprio diálogo (ver 7).
- **Sucesso:** agenda releitura do snapshot. Se a tela precisa do estado novo já, `await studio.refresh()`.

Eventos `studio:change`: `classifyEvent(projectId, lastSeq, event)` devolve `foreign`, `duplicate`, `next` ou `gap`. Outro projeto e `seq` repetido são ignorados; `next` agrupa releituras (120 ms, teto de 600 ms); `gap` relê na hora. Evento de `job` com `progress` atualiza a barra no lugar. A escuta é cancelada em `close()`.

`studio.ui` (por projeto):

```ts
{
  assetFilter: string | null,
  map: { tab: 'mapa' | 'lista', selected: AgentId | null, zoom: number },
  comparator: { mode: 'lado' | 'ab' | 'sobreposicao', zoom, panX, panY, view: string | null, showB: boolean },
  area: Record<string, unknown>,   // livre: uma chave por área, por exemplo ui.area.arte = { ... }
}
```

Ação de tela com botão: `useAction(fn)` de `@/ui/useAction` devolve `{ busy, error, run }`, impede reentrada e guarda o `StudioError`.

Outros stores: `useProjects()` (lista, criar, renomear, duplicar) e `useToasts()` (`info(msg, detalhe?)`, `error(studioError)`).

## 5. Rotas e registro de áreas

Hash router. `/` é a lista de projetos. Dentro de `/p/:projectId`:

| Nome da rota (`Area`) | Caminho | Arquivo |
|---|---|---|
| `mapa` | `mapa` | `features/studio/MapView.vue` |
| `gestor` | `gestor` | `features/manager/ManagerView.vue` |
| `arte` | `arte/:assetId?` | `features/art/ArtView.vue` |
| `modelagem` | `modelagem/:assetId?` | `features/modeling/ModelingView.vue` |
| `qualidade` | `qualidade/:assetId?` | `features/qa/QaView.vue` |
| `comparador` | `comparador/:revisionId?` | `features/review/ReviewView.vue` |
| `biblioteca` | `biblioteca` | `features/library/LibraryView.vue` |
| `conectores` | `conectores` | `features/settings/ConnectorsView.vue` |
| `piloto` | `piloto` | `features/settings/PilotView.vue` |

**Para entregar uma área, substitua o conteúdo do arquivo `*View.vue` dela.** Rota, item da navegação, título e contador de decisões já estão ligados em `router/areas.ts`. Não é preciso editar `areas.ts`, `router/index.ts` nem a moldura.

- `routeFor(projectId, routeRef)` converte um `RouteRef` do núcleo em destino. `assetId`, `revisionId` e `workId` que não são parâmetro da rota vão na consulta (`route.query.workId`).
- `areaRoute(projectId, area, id?)` monta o destino de uma área.
- A área lê os parâmetros com `useRoute()`; quando o parâmetro opcional falta, escolhe pelo `studio.ui.assetFilter` ou mostra a lista de peças.
- `meta.composer`: `'full'` (composer fixo) ou `'compact'` (só o botão "Falar com o Gestor"). `arte` e `comparador` são `compact` porque usam o rodapé para as próprias ações. O espaço ocupado fica em `--foot`; `.content` já reserva esse espaço.

## 6. Kit (`src/ui`)

| Componente | Props | Notas |
|---|---|---|
| `VButton` | `variant: 'btn' \| 'primary' \| 'ghost' \| 'link'`, `icon?`, `iconEnd?`, `type?`, `busy?`, `disabled?`, `reason?`, `danger?` | `reason`: motivo em PT-BR. O botão continua focável, não dispara e explica o porquê (dica e texto para leitor de tela) |
| `IconButton` | `icon`, `label` (obrigatório), `disabled?`, `reason?`, `busy?` | botão só com ícone; `label` vira nome acessível e dica |
| `VDialog` | `open` (`v-model:open`), `title`, `size?: 'md' \| 'detail' \| 'wide'`, `locked?` | `<dialog>` nativo com `showModal()`: foco preso, Esc fecha, foco volta. Slots: padrão e `actions` |
| `VTabs` | `items: { id, label, reason? }[]`, `modelValue`, `label` | `role="tablist"`, setas, Home e End |
| `StatePill` | `label`, `tone?` | estado sempre em texto; a cor é reforço |
| `EmptyState` | `title`, `text?`, `icon?` | slot padrão para a ação seguinte |
| `BlobImage` | `digest`, `alt`, `maxSide?`, `projectId?` | carrega por `bridge.blob`; slot `empty` quando `digest` é nulo |
| `VIcon` | `name: IconName`, `title?` | traço 24×24 do protótipo |
| `DeptMark`, `BotMark`, `ManagerLogo`, `BrandLogo` | `agent` (os dois primeiros) | marcas dos departamentos |
| `ToastHost` | — | montado em `App.vue` |

Auxiliares: `tones.ts` (`workTone`, `jobTone`, `revisionTone`, `qaTone`, `connectorTone`, `exportTone`, `conceptTone`, `nodeTone` → tom do `StatePill`), `format.ts` (`formatDateTime`, `formatDate`, `formatTime`, `formatNumber`, `formatInteger`, `formatPercent`, `formatBytes`, `formatDuration`, `formatClock`, `shortId`, `shortHash`, `versionLabel`, `fold`, `plural`, `providerLabel`), `agents.ts` (`AGENTS`, `agentMeta(id)`: nome, departamento, cor, ícone, área).

## 7. Convenções

- **PT-BR** em todo texto visível, com acentos. Rótulos de estado vêm do núcleo (`stateLabel`, `statusLabel`, `verdictLabel`); a interface só escolhe o tom.
- **A interface não decide regra de negócio.** "Aprovar" habilita só por `RevisionView.canApprove` e `SheetView.missing.length === 0`. Motivos vêm de `blockers` e `missing`.
- **Sem `v-html`** (o lint falha). Texto do usuário entra por interpolação. Para destacar menções use `splitMentions` de `features/manager/mentions.ts`.
- **Imagens:** só `BlobImage` ou `acquireBlobUrl`/`releaseBlobUrl` de `@/ui/blobUrls` (contagem de referências; revoga depois que o último uso sai da tela e ao fechar o projeto). Nunca caminho de arquivo, `asset://` ou URL remota.
- **Diálogos:** com um `<dialog>` modal aberto o resto da página fica inerte, inclusive os avisos. Dentro de diálogo use `studio.run(..., { silent: true })` e mostre `useAction().error` em `<p class="err" role="alert">`.
- **Todo controle visível funciona ou explica.** Indisponível: `reason` no botão, ou texto ao lado. Nada de botão de falha simulada, microfone ou dado de demonstração.
- **CSS:** cada área guarda o CSS novo no próprio SFC (`<style scoped>`). `styles/main.css` é da fundação.
- **Arquivos por dono:** não edite `styles/main.css`, `router/*`, `stores/*`, `ui/*`, `features/studio/ProjectShell.vue`, `tests/e2e/mock/core.ts`, `tests/e2e/mock/bridge.ts` nem os handlers `00-`, `10-`, `20-` e `30-`. Precisa de algo? Descreva em "Lacunas" e crie no seu arquivo.

Checklist de acessibilidade de cada tela:

1. Navegável só por teclado; foco visível (o estilo base já desenha o contorno).
2. Todo botão tem nome acessível (`IconButton` exige `label`).
3. Estado em texto, nunca só cor.
4. Região viva para o que muda sozinho: `role="status"` (progresso, salvo) e `role="alert"` (erro).
5. Esc fecha diálogo e popup; o foco volta para quem abriu.
6. Sem rolagem horizontal da moldura em 1440, 1280, 1024 e 390 px. Tabela larga rola dentro de `.tableWrap`.
7. Texto longo quebra (`overflow-wrap: anywhere` já vale no `body`); use `.ellipsis` só com `title`.
8. Animação respeita `prefers-reduced-motion` (regra global em `main.css`).

## 8. Classes do protótipo (`styles/main.css`)

Tailwind 4 por `@tailwindcss/vite`. O CSS do protótipo foi portado para `@layer components`, então utilitários do Tailwind vencem as classes.

Renomes em relação ao protótipo (colidiam com utilitários do Tailwind ou eram seletores de elemento):

| Protótipo | App |
|---|---|
| `.grid` | `.tiles` |
| `.grow` | `.fill` |
| `.group` | `.vgroup` |
| `.label` | `.navLabel` |
| `aside`, `#shell`, `header`, `main` | `.side`, `.shell`, `.topbar`, `.content` |
| `#composer`, `#mentions`, `#toast`, `#shade` | `.composer`, `.mentions`, `.toastHost` + `.toast`, `.shade` |
| `label` (estilo global) | `.field` |
| `body.menu`, `body.expanded` | `.menu` na moldura, `.composer.expanded` |

`<a>` com aparência de botão precisa da classe `as-button` (junto de `btn`, `primary`, `ghost` ou `nav`).

Classes prontas para as áreas: layout `.row .between .end .stack .vgroup .fill .ellipsis .tiles .cards .workspace .workSide .splitMain .sectionTitle .sectionBar .areaTitle .toolbar .fieldGrid`; superfícies `.panel .card .item .option .deliverable .miniProp .stage .turn .comparison .compareView`; texto e estado `.state.t-* .tag(.ready|.wait|.bad|.test) .count .info(.warn|.bad|.good) .err .hint .hashText .mono .muted`; dados `.kv .chips .steps .stats .testLine(.fail) .progress .tableWrap + table.data .jobRow .log .palette .swatch .rangeLabel .versionNote`; formulário `.field .check`; acessibilidade `.vh` (só para leitor de tela).

## 9. Ponte de teste (`tests/e2e/mock`)

Ferramenta de teste de tela. Não é evidência de integração e não entra na build (`vite build` recusa `VITE_BRIDGE=mock`; `verify-dist` procura a sentinela `__VULTOR_MOCK_BRIDGE__`).

- `core.ts`: estado em memória com cópia em `localStorage` (sobrevive a recarregar a página; cada teste do Playwright começa limpo), despacho por comando, idempotência por `requestId`, eventos `studio:change` com `seq`, mapa derivado dos trabalhos, imagens de teste rotuladas.
- `bridge.ts`: implementa `Bridge` e carrega **todo arquivo em `handlers/*.ts`** em ordem alfabética.
- `pipeline.ts`: simulação de trabalhos para qualquer handler importar: `startWork(ctx, projectId, { assetId, kind: 'create' | 'scale', title, plan, factor?, sheetId?, baseRevisionId? })` (modelagem → vistas → QA → revisão), `runAttempt(ctx, projectId, workId)`, `revalidate(ctx, projectId, revisionId)`, `startConceptBatch(ctx, projectId, { assetId, prompt, negative, count, seed, width, height, parentConceptId, workId? })`, `addJob`, `runJob`, `say` (mensagem do Gestor). `controls.nextOutcome = 'qa_fail' | 'job_fail'` força o próximo resultado.
- `handlers/00-example.ts` (dados do projeto de exemplo: peça "Estilingue do gnomo" com v01 e v02 aprovadas e um laudo de QA) e `10-workspace.ts` (projetos).
- Comandos reservados para os handlers da UI-A (`20-manager.ts`, `30-production.ts`): `attach_bytes`, `remove_attachment`, `save_draft`, `submit_message`, `answer_clarification`, `get_plan`, `probe_connector`, `configure_connector`, `cancel_job`, `retry_job`, `retry_work`, `cancel_work`, `run_qa`, `get_report`, `restore_revision`, `export_release`, `retry_export`, `save_pilot_run`, `delete_pilot_run`, `export_pilot_csv`, `export_journal_csv`.
- Livres para a UI-B registrar: `create_asset`, `rename_asset`, `import_asset`, `inspect_source`, `set_target`, `generate_concepts`, `list_concepts`, `import_concept`, `save_sketch`, `save_markup`, `approve_concept`, `start_model`, `acknowledge_warning`, `request_changes`, `reject_revision`, `approve_revision`.

Para simular comandos de outra área, crie `handlers/50-<area>.ts`:

```ts
import { defineHandlers, defineSeed, defineDeriver } from '../core';

defineHandlers({
  approve_revision: ({ projectId, revisionId, expectedRevision }, ctx) => {
    const snapshot = ctx.project(projectId);       // snapshot vivo; altere no lugar
    // ...
    ctx.touch(projectId, 'revision', revisionId, 'approved');   // recalcula mapa, avança seq, grava, emite evento
    return { decision, head };
  },
});
defineSeed((snapshot, ctx) => { /* dados extras do projeto de exemplo */ });
defineDeriver((snapshot) => { /* ajustar snapshot.decisions, nodes, edges */ });
```

`ctx`: `project(id)`, `touch(projectId, entity, id, state?, progress?)`, `id()`, `digest()`, `now()`, `fail(code, message, action?, retryable?)`, `image(label, { width, height, hue, scale, style })`, `storeDataUrl(dataUrl)`, `after(ms, fn)`, `state` (`state.extra` é livre). Registrar o mesmo comando duas vezes lança erro na carga. Comando sem handler rejeita com `not_in_test_bridge`.

O mapa derivado lê `snapshot.works`: `work.state` define o estado do nó de `work.agent`, e trabalhos que esperam o diretor viram decisão com rota `work.actions[].route` (ou uma rota padrão pelo estado).

Ganchos em `window.__vultorMock`: `run(command, payload)`, `failNext(command, message?, action?, code?)`, `callsTo(command)`, `setConnector(kind, patch)`, `emit(event)`, `reset()`, `controls` (`speed`, `latency`, `latencyByCommand`, `nextPick`, `reveals`, `calls`), `state`.

Playwright (`tests/e2e/playwright.config.ts`): projetos `1440x900`, `1280x720`, `1024x768`, `390x844`. Teste sem marca roda só em 1440×900; título com `@viewports` roda nos quatro. Auxiliares em `tests/e2e/support/app.ts`: `openApp`, `seedProject(page, nome, exemplo)`, `gotoArea`, `mockRun`, `callsTo`, `setMockSpeed`. Evidências visuais vão para `reports/runs/20261222-a/ui/`.

## 10. Build sem URL remota

`verify-dist` aceita só `http://ipc.localhost`, `http://tauri.localhost`, namespaces `http://www.w3.org/` e as duas URLs do texto da licença OFL em `dist/licenses/Inter-OFL.txt`. O Vue embute o prefixo de documentação de erros e o Tailwind embute o endereço no cabeçalho de licença; `vite.config.ts` (`stripDocUrls`) remove só o `https://` desses dois literais na build. Não há exceção no verificador.
