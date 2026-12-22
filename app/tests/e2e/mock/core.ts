/**
 * Núcleo da ponte de teste (__VULTOR_MOCK_BRIDGE__).
 *
 * Ferramenta de teste de interface: simula o contrato IPC v1 em memória para o Playwright dirigir as telas.
 * Nada aqui é evidência de integração com Rust, Blender, ComfyUI ou Ollama, e nada daqui entra na build.
 *
 * Como estender (sem editar este arquivo):
 *   - crie `tests/e2e/mock/handlers/<sua-area>.ts`;
 *   - chame `defineHandlers({ comando: (payload, ctx) => resultado })` para os comandos da sua área;
 *   - chame `defineSeed((snapshot, ctx) => { ... })` para acrescentar dados ao projeto de exemplo;
 *   - chame `defineDeriver((snapshot) => { ... })` para ajustar nós, arestas e decisões derivados.
 * Todo arquivo em `handlers/` é carregado sozinho por `bridge.ts`.
 */
import type {
  AgentId,
  ChangeEvent,
  CommandName,
  Commands,
  ConnectorView,
  Digest,
  Iso,
  MapEdge,
  MapItem,
  MapNode,
  NodeState,
  PendingDecision,
  RouteRef,
  Snapshot,
  StudioError,
  WorkView,
} from '@/bridge/types';

export const SENTINEL = '__VULTOR_MOCK_BRIDGE__';
const STORAGE_KEY = 'vultor-mock-state-v1';

export interface MockState {
  version: 1;
  /** Projetos por id. Cada valor é o snapshot vivo, alterado no lugar pelos handlers. */
  projects: Record<string, Snapshot>;
  /** Conectores são do aplicativo, não do projeto. Entram em cada snapshot na leitura. */
  connectors: ConnectorView[];
  /** Imagens por digest, como data URL. */
  blobs: Record<Digest, string>;
  /** Resultados por requestId, para repetir a mesma resposta ao mesmo pedido. */
  requests: Record<string, { key: string; result: unknown }>;
  /** Espaço livre para os arquivos de handlers guardarem estado próprio. Use uma chave por arquivo. */
  extra: Record<string, unknown>;
}

export interface Ctx {
  state: MockState;
  /** Snapshot vivo do projeto. Rejeita com `project_missing` se não existir. */
  project(projectId: string): Snapshot;
  /** Registra a mudança: recalcula o mapa, avança `seq`, grava e emite `studio:change`. */
  touch(projectId: string, entity: string, id: string, state?: string, progress?: number): void;
  id(): string;
  digest(): Digest;
  now(): Iso;
  /** Rejeita o comando com um `StudioError`. */
  fail(code: string, message: string, action?: string | null, retryable?: boolean): never;
  /** Desenha uma imagem de teste rotulada e devolve o digest para usar em DTOs. */
  image(label: string, options?: ImageOptions): Digest;
  /** Guarda bytes já prontos (data URL) e devolve o digest. */
  storeDataUrl(dataUrl: string): Digest;
  /** Agenda uma mudança futura (progresso de job, conclusão). O tempo é multiplicado por `__vultorMock.speed`. */
  after(ms: number, run: () => void): void;
}

export interface ImageOptions {
  width?: number;
  height?: number;
  /** Matiz da peça desenhada, 0 a 360. */
  hue?: number;
  /** Escala do desenho, 1 = base. */
  scale?: number;
  /** `shape`: peça. `clay`: sem cor. `flat`: chapado. `silhouette`: silhueta. */
  style?: 'shape' | 'clay' | 'flat' | 'silhouette';
}

export type Handler<K extends CommandName> = (payload: Commands[K]['in'], ctx: Ctx) => Commands[K]['out'] | Promise<Commands[K]['out']>;
type AnyHandler = (payload: never, ctx: Ctx) => unknown;

const handlers = new Map<string, AnyHandler>();
const seeds: ((snapshot: Snapshot, ctx: Ctx) => void)[] = [];
const derivers: ((snapshot: Snapshot) => void)[] = [];
const listeners = new Set<(event: ChangeEvent) => void>();

export function defineHandlers(map: { [K in CommandName]?: Handler<K> }): void {
  for (const [command, handler] of Object.entries(map)) {
    if (handlers.has(command)) throw new Error(`Ponte de teste: comando registrado duas vezes: ${command}`);
    handlers.set(command, handler as AnyHandler);
  }
}

/** Acrescenta dados ao projeto criado com `create_project { example: true }`. Roda na ordem de registro. */
export function defineSeed(seed: (snapshot: Snapshot, ctx: Ctx) => void): void {
  seeds.push(seed);
}

/** Ajusta os dados derivados (nós, arestas, decisões) depois do cálculo padrão. */
export function defineDeriver(deriver: (snapshot: Snapshot) => void): void {
  derivers.push(deriver);
}

export function runSeeds(snapshot: Snapshot): void {
  for (const seed of seeds) seed(snapshot, ctx);
}

// ───────────────────────── Estado e persistência ─────────────────────────

function defaultConnectors(): ConnectorView[] {
  return [
    {
      kind: 'blender',
      name: 'Blender',
      status: 'ok',
      statusLabel: 'Disponível',
      version: 'Blender de teste',
      capabilities: ['Inspecionar cena', 'Aplicar escala em cópia', 'Construir estilingue', 'Renderizar vistas', 'Validar em processo separado'],
      models: [],
      selectedModel: null,
      endpoint: 'blender.exe (executável de teste)',
      lastTestAt: null,
      problem: null,
      solution: null,
      fallbacks: [],
    },
    {
      kind: 'comfyui',
      name: 'ComfyUI',
      status: 'missing',
      statusLabel: 'Não encontrado',
      version: null,
      capabilities: [],
      models: [],
      selectedModel: null,
      endpoint: 'http://127.0.0.1:8188',
      lastTestAt: null,
      problem: 'Nenhum ComfyUI respondeu neste endereço.',
      solution: 'Abra o ComfyUI neste computador e clique em Testar.',
      fallbacks: ['Importar uma imagem como conceito', 'Usar o esboço geométrico (sem IA)'],
    },
    {
      kind: 'ollama',
      name: 'Ollama',
      status: 'missing',
      statusLabel: 'Não encontrado',
      version: null,
      capabilities: [],
      models: [],
      selectedModel: null,
      endpoint: 'http://127.0.0.1:11434',
      lastTestAt: null,
      problem: 'Nenhum Ollama respondeu neste endereço.',
      solution: 'Abra o Ollama neste computador e clique em Testar.',
      fallbacks: ['Modo guiado (sem LLM)'],
    },
  ];
}

function emptyState(): MockState {
  return { version: 1, projects: {}, connectors: defaultConnectors(), blobs: {}, requests: {}, extra: {} };
}

function load(): MockState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockState;
      if (parsed.version === 1) return recover(parsed);
    }
  } catch {
    // Estado ilegível: começa limpo.
  }
  return emptyState();
}

/** Como no aplicativo real, trabalho em curso quando a janela fechou volta como interrompido. */
function recover(loaded: MockState): MockState {
  for (const snapshot of Object.values(loaded.projects)) {
    for (const job of snapshot.jobs) {
      if (job.status !== 'queued' && job.status !== 'running') continue;
      job.status = 'interrupted';
      job.statusLabel = 'Interrompido';
      job.cancellable = false;
      job.retryable = true;
      job.finishedAt = new Date().toISOString();
      const work = snapshot.works.find((w) => w.id === job.workId);
      if (work && (work.state === 'running' || work.state === 'validating' || work.state === 'ready')) {
        work.state = 'interrupted';
        work.stateLabel = 'Interrompido';
        work.blockReason = 'O aplicativo fechou durante este trabalho. Nada foi alterado no arquivo original.';
      }
    }
    // O mapa é recalculado em cada leitura (`readSnapshot`), já com os derivadores registrados.
  }
  return loaded;
}

export const state: MockState = load();

export function persist(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Cota estourada (imagem grande em teste): segue só em memória.
  }
}

export function resetState(): void {
  Object.assign(state, emptyState());
  persist();
}

// ───────────────────────── Mapa derivado ─────────────────────────

const NODE_ORDER: NodeState[] = ['blocked', 'waiting', 'working', 'done', 'idle'];
const NODE_LABEL: Record<NodeState, string> = { idle: 'Disponível', working: 'Em produção', waiting: 'Aguardando você', blocked: 'Bloqueado', done: 'Concluído' };
const ROLES: Record<AgentId, [name: string, role: string]> = {
  gestor: ['Gestor', 'Coordenação'],
  arte: ['Iris', 'Direção de Arte'],
  modelagem: ['Atlas', 'Modelagem 3D'],
  qa: ['Vega', 'Qualidade'],
};
const AGENT_AREA: Record<AgentId, RouteRef['area']> = { gestor: 'gestor', arte: 'arte', modelagem: 'modelagem', qa: 'qualidade' };

export function workNodeState(work: WorkView): NodeState | null {
  switch (work.state) {
    case 'ready':
    case 'running':
    case 'validating':
      return 'working';
    case 'awaiting_info':
    case 'in_review':
      return 'waiting';
    case 'blocked':
    case 'interrupted':
    case 'qa_failed':
    case 'failed':
    case 'stale':
      return 'blocked';
    case 'approved':
      return 'done';
    default:
      return null;
  }
}

function defaultRoute(work: WorkView): RouteRef {
  if (work.state === 'in_review' && work.currentRevisionId) return { area: 'comparador', assetId: work.assetId, workId: work.id, revisionId: work.currentRevisionId };
  if (work.state === 'awaiting_info') return { area: 'gestor', workId: work.id };
  if (work.state === 'qa_failed') return { area: 'qualidade', assetId: work.assetId, workId: work.id };
  return { area: AGENT_AREA[work.agent], assetId: work.assetId, workId: work.id };
}

function decisionKind(work: WorkView): PendingDecision['kind'] | null {
  switch (work.state) {
    case 'awaiting_info':
      return 'answer_question';
    case 'in_review':
      return work.kind === 'concept' ? 'choose_concept' : 'review_revision';
    case 'qa_failed':
      return 'qa_failed';
    case 'blocked':
    case 'interrupted':
    case 'failed':
    case 'stale':
      return 'blocked';
    default:
      return null;
  }
}

/** Recalcula nós, arestas, decisões e contadores a partir dos trabalhos. Só para a ponte de teste. */
export function derive(snapshot: Snapshot): void {
  const items: Record<AgentId, MapItem[]> = { gestor: [], arte: [], modelagem: [], qa: [] };
  const decisions: PendingDecision[] = [];

  for (const work of snapshot.works) {
    const nodeState = workNodeState(work);
    if (!nodeState) continue;
    const route = work.actions.find((action) => action.route)?.route ?? defaultRoute(work);
    items[work.agent].push({ assetId: work.assetId, workId: work.id, state: nodeState, label: `${work.title} · ${work.stateLabel}`, blockReason: work.blockReason, route });
    const kind = decisionKind(work);
    if (kind) {
      decisions.push({
        id: `dec-${work.id}`,
        kind,
        title:
          kind === 'review_revision'
            ? `Revisar: ${work.title}`
            : kind === 'choose_concept'
              ? `Escolher conceito: ${work.title}`
              : kind === 'answer_question'
                ? `Responder ao Gestor: ${work.title}`
                : `${work.stateLabel}: ${work.title}`,
        detail:
          work.blockReason ??
          (kind === 'review_revision' ? 'A candidata passou pelo QA e espera a sua decisão.' : kind === 'choose_concept' ? 'As imagens estão prontas para você escolher e marcar.' : work.stateLabel),
        agent: work.agent,
        assetId: work.assetId,
        workId: work.id,
        route,
      });
    }
  }

  const nodes: MapNode[] = (Object.keys(ROLES) as AgentId[]).map((id) => {
    const list = items[id];
    const nodeState = NODE_ORDER.find((s) => list.some((item) => item.state === s)) ?? 'idle';
    const lead = list.find((item) => item.state === nodeState);
    return { id, name: ROLES[id][0], role: ROLES[id][1], state: nodeState, stateLabel: NODE_LABEL[nodeState], activity: lead ? lead.label : 'Sem trabalho na fila', items: list };
  });

  const live = (agent: AgentId) => snapshot.works.filter((w) => w.agent === agent && workNodeState(w) === 'working').map((w) => w.assetId);
  const scaleAssets = snapshot.works.filter((w) => w.kind === 'scale' && workNodeState(w) !== null && workNodeState(w) !== 'done').map((w) => w.assetId);
  const edges: MapEdge[] = [
    { from: 'gestor', to: 'arte', kind: 'flow', label: 'pedido de conceito', active: live('arte').length > 0, assetIds: live('arte') },
    { from: 'arte', to: 'modelagem', kind: 'flow', label: 'ficha aprovada', active: snapshot.works.some((w) => w.kind === 'create' && w.agent === 'modelagem' && workNodeState(w) === 'working'), assetIds: [] },
    { from: 'modelagem', to: 'qa', kind: 'flow', label: 'candidata', active: live('qa').length > 0, assetIds: live('qa') },
    { from: 'qa', to: 'gestor', kind: 'return', label: 'laudo e revisão', active: snapshot.works.some((w) => w.state === 'in_review'), assetIds: snapshot.works.filter((w) => w.state === 'in_review').map((w) => w.assetId) },
  ];
  if (scaleAssets.length) {
    edges.push({ from: 'gestor', to: 'modelagem', kind: 'reuse', label: 'ajuste reutiliza a arte existente', active: snapshot.works.some((w) => w.kind === 'scale' && w.agent === 'modelagem' && workNodeState(w) === 'working'), assetIds: scaleAssets });
  }

  snapshot.nodes = nodes;
  snapshot.edges = edges;
  snapshot.decisions = decisions;
  for (const deriver of derivers) deriver(snapshot);
  snapshot.project.assetCount = snapshot.assets.length;
  snapshot.project.pendingDecisions = snapshot.decisions.length;
  snapshot.project.activeJobs = snapshot.jobs.filter((job) => job.status === 'queued' || job.status === 'running').length;
}

// ───────────────────────── Contexto dos handlers ─────────────────────────

export function studioError(code: string, message: string, action: string | null = null, retryable = false): StudioError {
  return { code, message, action, retryable, traceId: `teste-${Math.random().toString(16).slice(2, 10)}` };
}

function hex(bytes: number): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return [...data].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function drawImage(label: string, options: ImageOptions): string {
  const width = options.width ?? 480;
  const height = options.height ?? 360;
  const hue = options.hue ?? 28;
  const scale = options.scale ?? 1;
  const style = options.style ?? 'shape';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) return canvas.toDataURL('image/png');

  g.fillStyle = style === 'silhouette' ? '#ffffff' : '#1b1c23';
  g.fillRect(0, 0, width, height);
  if (style !== 'silhouette') {
    g.strokeStyle = '#ffffff10';
    for (let x = 0; x < width; x += 24) {
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, height);
      g.stroke();
    }
  }

  // Estilingue em Y, desenhado a partir do punho. A base fica fixa para a escala ser visível.
  const baseX = width / 2;
  const baseY = height * 0.86;
  const unit = Math.min(width, height) * 0.3 * scale;
  const body = style === 'clay' ? '#9a9aa6' : style === 'silhouette' ? '#000000' : `hsl(${hue} 46% 46%)`;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = body;
  g.lineWidth = Math.max(6, unit * 0.2);
  g.beginPath();
  g.moveTo(baseX, baseY);
  g.lineTo(baseX, baseY - unit * 1.05);
  g.lineTo(baseX - unit * 0.62, baseY - unit * 2.05);
  g.moveTo(baseX, baseY - unit * 1.05);
  g.lineTo(baseX + unit * 0.62, baseY - unit * 2.05);
  g.stroke();
  if (style === 'shape' || style === 'flat') {
    g.strokeStyle = `hsl(${(hue + 320) % 360} 30% 26%)`;
    g.lineWidth = Math.max(2, unit * 0.05);
    g.beginPath();
    g.moveTo(baseX - unit * 0.62, baseY - unit * 2.05);
    g.quadraticCurveTo(baseX, baseY - unit * 1.2, baseX + unit * 0.62, baseY - unit * 2.05);
    g.stroke();
  }

  g.font = '600 13px sans-serif';
  g.fillStyle = style === 'silhouette' ? '#444444' : '#ffffffcc';
  g.fillText(label, 12, 22);
  g.font = '11px sans-serif';
  g.fillStyle = style === 'silhouette' ? '#666666' : '#ffcb96';
  g.fillText('IMAGEM DE TESTE · ponte simulada', 12, height - 12);
  return canvas.toDataURL('image/png');
}

function storeDataUrl(dataUrl: string): Digest {
  const digest = hex(32);
  state.blobs[digest] = dataUrl;
  return digest;
}

export function emit(event: ChangeEvent): void {
  // Como no IPC real, o evento chega depois do retorno do comando.
  setTimeout(() => {
    for (const listener of [...listeners]) listener(event);
  }, 0);
}

export const controls = {
  /** Multiplicador dos tempos de `ctx.after`. 0 conclui os trabalhos simulados quase na hora. */
  speed: 1,
  /** Espera de cada comando, em ms, para imitar o IPC assíncrono. */
  latency: 10,
  latencyByCommand: {} as Record<string, number>,
  failNext: {} as Record<string, StudioError>,
  calls: [] as { command: string; requestId: string | null; at: number }[],
  /** Resultado forçado do próximo trabalho simulado: QA reprova ou o passo do Blender falha. Consumido uma vez. */
  nextOutcome: undefined as 'qa_fail' | 'job_fail' | 'export_fail' | undefined,
  /** Próxima resposta da caixa nativa. `null` simula cancelamento. `undefined` usa o padrão por finalidade. */
  nextPick: undefined as { token: string; label: string; bytes: number | null } | null | undefined,
  reveals: [] as { projectId: string; exportId: string }[],
};

export const ctx: Ctx = {
  state,
  project(projectId) {
    const snapshot = state.projects[projectId];
    if (!snapshot) throw studioError('project_missing', 'Projeto não encontrado.', 'Volte à lista de projetos e abra de novo.');
    return snapshot;
  },
  touch(projectId, entity, id, entityState = 'changed', progress) {
    const snapshot = state.projects[projectId];
    if (!snapshot) return;
    derive(snapshot);
    snapshot.lastSeq += 1;
    snapshot.project.updatedAt = new Date().toISOString();
    persist();
    emit({ projectId, seq: snapshot.lastSeq, entity, id, revision: snapshot.lastSeq, state: entityState, ...(progress === undefined ? {} : { progress }), traceId: `teste-${snapshot.lastSeq}` });
  },
  id: () => crypto.randomUUID(),
  digest: () => hex(32),
  now: () => new Date().toISOString(),
  fail(code, message, action = null, retryable = false) {
    throw studioError(code, message, action, retryable);
  },
  image: (label, options = {}) => storeDataUrl(drawImage(label, options)),
  storeDataUrl,
  after(ms, run) {
    setTimeout(
      () => {
        run();
        persist();
      },
      Math.max(0, ms * controls.speed),
    );
  },
};

// ───────────────────────── Despacho ─────────────────────────

function fnv(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([key]) => key !== 'requestId')
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
    .join(',')}}`;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function dispatch<K extends CommandName>(command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']> {
  const requestId = typeof (payload as { requestId?: unknown }).requestId === 'string' ? (payload as { requestId: string }).requestId : null;
  controls.calls.push({ command, requestId, at: Date.now() });
  await wait(controls.latencyByCommand[command] ?? controls.latency);

  const planned = controls.failNext[command];
  if (planned) {
    delete controls.failNext[command];
    throw planned;
  }

  let key = '';
  if (requestId) {
    key = fnv(`${command}:${stable(payload)}`);
    const seen = state.requests[requestId];
    if (seen) {
      if (seen.key !== key) throw studioError('request_conflict', 'Este pedido já foi usado com outros dados.', 'Repita a ação.');
      return structuredClone(seen.result) as Commands[K]['out'];
    }
  }

  const handler = handlers.get(command) as Handler<K> | undefined;
  if (!handler) {
    throw studioError('not_in_test_bridge', `A ponte de teste ainda não simula o comando "${command}".`, 'Registre o comando em tests/e2e/mock/handlers/.');
  }
  const result = await handler(payload, ctx);
  const out = structuredClone(result);
  if (requestId) state.requests[requestId] = { key, result: out };
  persist();
  return out;
}

/** Guarda o rótulo de uma seleção da caixa nativa simulada, para os comandos que recebem o token. */
export function rememberPick(token: string, label: string): void {
  const picks = (state.extra.picks ??= {}) as Record<string, string>;
  picks[token] = label;
}

/** Rótulo da seleção. Rejeita com `selection_expired` se o token não veio de `bridge.pick`. */
export function resolvePick(token: string): string {
  const label = ((state.extra.picks ?? {}) as Record<string, string>)[token];
  if (!label) throw studioError('selection_expired', 'A seleção de arquivo ou pasta não vale mais.', 'Escolha de novo.');
  return label;
}

export function subscribe(handler: (event: ChangeEvent) => void): () => void {
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}

/** Snapshot pronto para a interface: derivado, com os conectores do aplicativo e sem compartilhar referências. */
export function readSnapshot(projectId: string): Snapshot {
  const snapshot = ctx.project(projectId);
  derive(snapshot);
  return structuredClone({ ...snapshot, connectors: state.connectors });
}

export async function readBlob(digest: Digest, maxSide: number): Promise<Blob> {
  const dataUrl = state.blobs[digest];
  if (!dataUrl) throw studioError('blob_missing', 'Imagem não encontrada no projeto.', null);
  const [head, body = ''] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(head ?? '')?.[1] ?? 'image/png';
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: mime });
  if (!maxSide) return blob;
  // Miniatura: reduz como o núcleo faria, mantendo a proporção.
  const bitmap = await createImageBitmap(blob);
  const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (ratio === 1) return blob;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((small) => resolve(small ?? blob), 'image/png'));
}
