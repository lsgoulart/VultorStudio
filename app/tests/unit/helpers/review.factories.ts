/** Fábricas de DTOs de produção e revisão para os testes de unidade de Modelagem, Qualidade e Comparador. */
import type { DecisionView, QaCheckView, QaRunView, RevisionView, SheetView, WorkView } from '@/bridge/types';

const T0 = '2026-12-22T10:00:00Z';

export function revision(id = 'r2', overrides: Partial<RevisionView> = {}): RevisionView {
  return {
    id,
    assetId: 'a1',
    workId: 'w1',
    kind: 'scale',
    version: 2,
    attempt: 1,
    state: 'in_review',
    stateLabel: 'Em revisão',
    parentRevisionId: 'r1',
    sheetId: null,
    blendDigest: 'b'.repeat(64),
    glbDigest: 'c'.repeat(64),
    views: { camera: 'd1'.repeat(32), front: 'd2'.repeat(32) },
    baseViews: { camera: 'e1'.repeat(32), front: 'e2'.repeat(32) },
    cameraLabel: 'Câmera do projeto',
    measurements: {},
    parts: [],
    provenance: [],
    limitations: [],
    warnings: [],
    acknowledged: [],
    staleReason: null,
    manifestHash: 'f'.repeat(64),
    latestQaRunId: null,
    isCurrent: false,
    canApprove: false,
    blockers: [],
    note: '',
    createdAt: T0,
    approvedAt: null,
    ...overrides,
  };
}

export function qaCheck(ruleId = 'scale.ratio', overrides: Partial<QaCheckView> = {}): QaCheckView {
  return {
    ruleId,
    label: 'Escala alvo',
    expected: 0.9,
    measured: 0.9,
    unit: 'razão',
    limit: 0.01,
    mandatory: true,
    verdict: 'pass',
    verdictLabel: 'Aprovado',
    evidence: '',
    action: '',
    ...overrides,
  };
}

export function qaRun(id = 'q1', overrides: Partial<QaRunView> = {}): QaRunView {
  return {
    id,
    revisionId: 'r2',
    attempt: 1,
    mode: 'scale',
    verdict: 'pass',
    verdictLabel: 'Aprovado',
    candidateHash: '1'.repeat(64),
    rulesHash: '2'.repeat(64),
    blender: 'Blender 5.2.1',
    error: null,
    checks: [qaCheck()],
    measurements: {},
    notes: [],
    durationMs: 2100,
    createdAt: T0,
    ...overrides,
  };
}

export function work(id = 'w1', overrides: Partial<WorkView> = {}): WorkView {
  return {
    id,
    assetId: 'a1',
    kind: 'scale',
    title: 'Reduzir em 10%: Estilingue',
    state: 'in_review',
    stateLabel: 'Em revisão',
    agent: 'qa',
    blockReason: null,
    actions: [],
    attempts: 1,
    corrections: 0,
    correctionsLeft: 2,
    plan: null,
    currentRevisionId: 'r2',
    jobIds: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  };
}

export function decisionView(id = 'h1', overrides: Partial<DecisionView> = {}): DecisionView {
  return { id, assetId: 'a1', revisionId: 'r2', sheetId: null, kind: 'reject', kindLabel: 'Rejeitada', comment: 'Ficou pequeno demais.', region: null, actor: 'Diretor', createdAt: T0, ...overrides };
}

export function sheet(id = 's1', overrides: Partial<SheetView> = {}): SheetView {
  return {
    id,
    assetId: 'a1',
    revision: 1,
    conceptId: 'c1',
    state: 'approved',
    stateLabel: 'Aprovada',
    payload: {
      recipe: 'slingshot.v1',
      view: 'front',
      annotationFrame: { width: 1024, height: 1024 },
      points: {},
      heightMm: 160,
      materials: { wood: { color: '#6B4A2B', source: 'amostra', at: [0.5, 0.7] }, leather: { color: '#255EA2', source: 'manual', at: null } },
      inferred: { gripRadiusMm: 11, pouchDepthMm: 14 },
      preserve: [],
      notes: [],
      rights: 'Imagem criada no estúdio.',
      budget: { triangles: 5000, slots: 5 },
    },
    imageDigest: 'a'.repeat(64),
    packageHash: '9'.repeat(64),
    derived: { mmPerPx: 0.2, spanMm: 102, pointsMm: { top: [0, 160], bottom: [0, 0], leftTip: [-51, 160], rightTip: [51, 160], fork: [0, 90], grip: [0, 30] } },
    missing: [],
    author: 'Diretor',
    lockVersion: 2,
    createdAt: T0,
    updatedAt: T0,
    approvedAt: T0,
    ...overrides,
  };
}
