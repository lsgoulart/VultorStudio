/** Fábricas de DTOs para testes de unidade. Só o mínimo; cada teste sobrescreve o que importa. */
import type {
  AssetView,
  AttachmentView,
  ChangeEvent,
  JobView,
  MapEdge,
  MapNode,
  MessageView,
  PendingDecision,
  ProjectDetail,
  ProjectSummary,
  Snapshot,
  StudioError,
} from '@/bridge/types';

const T0 = '2026-12-22T10:00:00Z';

export function studioError(code = 'boom', overrides: Partial<StudioError> = {}): StudioError {
  return { code, message: 'Não deu certo.', action: 'Tente de novo.', retryable: true, traceId: 't-1', ...overrides };
}

export function changeEvent(projectId: string, seq: number, overrides: Partial<ChangeEvent> = {}): ChangeEvent {
  return { projectId, seq, entity: 'work', id: 'w1', revision: 1, state: 'running', traceId: 't-1', ...overrides };
}

export function projectSummary(id = 'p1', overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return { id, name: 'Gnome Wars', kind: 'normal', createdAt: T0, updatedAt: T0, openedAt: null, lockVersion: 1, assetCount: 0, pendingDecisions: 0, activeJobs: 0, ...overrides };
}

export function projectDetail(id = 'p1', overrides: Partial<ProjectDetail> = {}): ProjectDetail {
  return { ...projectSummary(id), style: '', exclusions: '', exportDirLabel: null, planner: { mode: 'guided', model: null }, checkpoint: null, ...overrides };
}

export function mapNode(id: MapNode['id'], overrides: Partial<MapNode> = {}): MapNode {
  const names = { gestor: ['Gestor', 'Coordenação'], arte: ['Iris', 'Direção de Arte'], modelagem: ['Atlas', 'Modelagem 3D'], qa: ['Vega', 'Qualidade'] } as const;
  return { id, name: names[id][0], role: names[id][1], state: 'idle', stateLabel: 'Disponível', activity: 'Sem trabalho na fila', items: [], ...overrides };
}

export function mapEdge(from: MapEdge['from'], to: MapEdge['to'], overrides: Partial<MapEdge> = {}): MapEdge {
  return { from, to, kind: 'flow', label: '', active: false, assetIds: [], ...overrides };
}

export function asset(id = 'a1', overrides: Partial<AssetView> = {}): AssetView {
  return {
    id,
    name: 'Estilingue',
    family: 'slingshot',
    origin: 'created',
    originNote: '',
    sourceName: null,
    sourceDigest: null,
    inspectionState: 'none',
    inspection: null,
    target: null,
    anchor: null,
    head: { activeSheetId: null, approvedRevisionId: null, versionCounter: 0, lockVersion: 1 },
    thumbDigest: null,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function job(id = 'j1', overrides: Partial<JobView> = {}): JobView {
  return {
    id,
    workId: 'w1',
    assetId: 'a1',
    kind: 'scale',
    agent: 'modelagem',
    label: 'Aplicar escala',
    attempt: 1,
    status: 'running',
    statusLabel: 'Em produção',
    progress: 0,
    progressLabel: '',
    error: null,
    cancellable: true,
    retryable: false,
    createdAt: T0,
    startedAt: T0,
    finishedAt: null,
    durationMs: null,
    ...overrides,
  };
}

export function attachment(id = 'at1', overrides: Partial<AttachmentView> = {}): AttachmentView {
  return { id, name: 'ref.png', mime: 'image/png', bytes: 1200, width: 64, height: 64, digest: 'd'.repeat(64), messageId: null, ...overrides };
}

export function message(id = 'm1', overrides: Partial<MessageView> = {}): MessageView {
  return { id, author: 'director', kind: 'text', text: 'Olá', mentions: [], attachments: [], plan: null, question: null, workId: null, assetId: null, route: null, createdAt: T0, ...overrides };
}

export function decision(id = 'd1', overrides: Partial<PendingDecision> = {}): PendingDecision {
  return { id, kind: 'review_revision', title: 'Revisar a versão', detail: 'Candidata pronta.', agent: 'qa', assetId: 'a1', workId: 'w1', route: { area: 'comparador', revisionId: 'r2' }, ...overrides };
}

export function snapshot(projectId = 'p1', lastSeq = 0, overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    project: projectDetail(projectId),
    lastSeq,
    assets: [],
    works: [],
    jobs: [],
    nodes: [mapNode('gestor'), mapNode('arte'), mapNode('modelagem'), mapNode('qa')],
    edges: [mapEdge('gestor', 'arte'), mapEdge('arte', 'modelagem'), mapEdge('modelagem', 'qa'), mapEdge('qa', 'gestor', { kind: 'return' })],
    decisions: [],
    thread: { id: 'th1', messages: [], draft: { text: '', updatedAt: null }, pendingAttachments: [] },
    concepts: [],
    sheets: [],
    revisions: [],
    qaRuns: [],
    history: [],
    exports: [],
    connectors: [],
    pilot: { runs: [], pairs: [], medianReductionPct: null, syntheticOnly: false, note: '' },
    journal: [],
    ...overrides,
  };
}
