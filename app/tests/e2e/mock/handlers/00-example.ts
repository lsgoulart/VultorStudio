/**
 * Dados do projeto de exemplo da ponte de teste. Só existem em projetos criados com
 * `create_project { example: true }`. Imagens são desenhos de teste rotulados, não resultados do aplicativo.
 * Outras áreas acrescentam os próprios dados com `defineSeed` em arquivos carregados depois deste.
 */
import type { Digest, JobView, RevisionView } from '@/bridge/types';
import { defineSeed, type Ctx } from '../core';

export const VIEW_NAMES = ['camera', 'front', 'side', 'three_quarter', 'clay_front', 'clay_side', 'clay_three_quarter', 'flat_front', 'silhouette'] as const;

/** Vistas de teste de uma versão. A escala do desenho acompanha o fator, com a base fixa. */
export function drawViews(ctx: Ctx, label: string, scale: number, hue = 28): Record<string, Digest> {
  const views: Record<string, Digest> = {};
  for (const name of VIEW_NAMES) {
    const style = name.startsWith('clay') ? 'clay' : name === 'flat_front' ? 'flat' : name === 'silhouette' ? 'silhouette' : 'shape';
    views[name] = ctx.image(`${label} · ${name}`, { width: 360, height: 270, scale, hue, style });
  }
  return views;
}

export function finishedJob(ctx: Ctx, workId: string, assetId: string, kind: JobView['kind'], agent: JobView['agent'], label: string, durationMs: number, at: string): JobView {
  return {
    id: ctx.id(),
    workId,
    assetId,
    kind,
    agent,
    label,
    attempt: 1,
    status: 'succeeded',
    statusLabel: 'Concluído',
    progress: 1,
    progressLabel: 'Concluído',
    error: null,
    cancellable: false,
    retryable: false,
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    durationMs,
  };
}

defineSeed((snapshot, ctx) => {
  const now = ctx.now();
  const assetId = ctx.id();
  const workId = ctx.id();
  const r1 = ctx.id();
  const r2 = ctx.id();
  const qaId = ctx.id();

  const views1 = drawViews(ctx, 'Estilingue v01', 1);
  const views2 = drawViews(ctx, 'Estilingue v02', 0.95);

  const base: Omit<RevisionView, 'id' | 'kind' | 'version' | 'views' | 'baseViews' | 'measurements' | 'note' | 'parentRevisionId' | 'workId' | 'latestQaRunId' | 'isCurrent'> = {
    assetId,
    attempt: 1,
    state: 'approved',
    stateLabel: 'Aprovada',
    sheetId: null,
    blendDigest: ctx.digest(),
    glbDigest: null,
    cameraLabel: 'Câmera do projeto',
    parts: [],
    provenance: [],
    limitations: [],
    warnings: [],
    acknowledged: [],
    staleReason: null,
    manifestHash: ctx.digest(),
    canApprove: false,
    blockers: [],
    createdAt: now,
    approvedAt: now,
  };

  snapshot.assets.push({
    id: assetId,
    name: 'Estilingue do gnomo',
    family: 'slingshot',
    origin: 'example',
    originNote: 'Cena de exemplo que acompanha o VultorStudio. Uso livre para testes.',
    sourceName: 'gnomo_estilingue_exemplo.blend',
    sourceDigest: ctx.digest(),
    inspectionState: 'ready',
    inspection: {
      blender: 'Blender de teste',
      unit: { system: 'METRIC', scaleLength: 1, mmPerUnit: 1000 },
      frame: 1,
      camera: 'Camera',
      objects: [
        { name: 'Estilingue', type: 'MESH', parent: null, editable: true, reasons: [], materials: ['Madeira', 'Couro'], triangles: 1840, vertices: 960, dimensionsMm: [96, 24, 180], thumbDigest: null, role: 'candidate' },
        { name: 'Elástico', type: 'MESH', parent: 'Estilingue', editable: true, reasons: [], materials: ['Borracha'], triangles: 320, vertices: 180, dimensionsMm: [80, 6, 60], thumbDigest: null, role: 'candidate' },
        {
          name: 'Gnomo',
          type: 'MESH',
          parent: null,
          editable: false,
          reasons: [{ code: 'protected', message: 'Faz parte do personagem e deve ficar intacto.' }],
          materials: ['Pele', 'Roupa'],
          triangles: 12400,
          vertices: 6400,
          dimensionsMm: [420, 300, 900],
          thumbDigest: null,
          role: 'protected',
        },
      ],
      anchors: [{ name: 'Empunhadura', worldMm: [0, 0, 620], nearestMesh: 'Estilingue', distanceMm: 0 }],
      impediments: [],
    },
    target: 'Estilingue',
    anchor: { kind: 'object', name: 'Empunhadura' },
    head: { activeSheetId: null, approvedRevisionId: r2, versionCounter: 2, lockVersion: 3 },
    thumbDigest: views2.camera ?? null,
    createdAt: now,
    updatedAt: now,
  });

  snapshot.revisions.push(
    {
      ...base,
      id: r1,
      workId: null,
      kind: 'baseline',
      version: 1,
      parentRevisionId: null,
      views: views1,
      baseViews: {},
      measurements: { height_mm: 180, width_mm: 96, depth_mm: 24, triangles: 1840 },
      latestQaRunId: null,
      isCurrent: false,
      note: 'Versão inicial registrada ao abrir a cena de exemplo.',
    },
    {
      ...base,
      id: r2,
      workId,
      kind: 'scale',
      version: 2,
      parentRevisionId: r1,
      blendDigest: ctx.digest(),
      manifestHash: ctx.digest(),
      views: views2,
      baseViews: views1,
      measurements: { height_mm: 171, width_mm: 91.2, depth_mm: 22.8, triangles: 1840, factor: 0.95 },
      latestQaRunId: qaId,
      isCurrent: true,
      note: 'Estilingue reduzido em 5% com a empunhadura fixa na mão.',
    },
  );

  snapshot.qaRuns.push({
    id: qaId,
    revisionId: r2,
    attempt: 1,
    mode: 'scale',
    verdict: 'pass',
    verdictLabel: 'Aprovado',
    candidateHash: ctx.digest(),
    rulesHash: ctx.digest(),
    blender: 'Blender de teste',
    error: null,
    checks: [
      { ruleId: 'scale.factor', label: 'Fator de escala do alvo', expected: 0.95, measured: 0.95, unit: '×', limit: 0.001, mandatory: true, verdict: 'pass', verdictLabel: 'Aprovado', evidence: 'Dimensões do alvo antes e depois.', action: '' },
      { ruleId: 'anchor.drift', label: 'Deslocamento da empunhadura', expected: 0, measured: 0.02, unit: 'mm', limit: 0.1, mandatory: true, verdict: 'pass', verdictLabel: 'Aprovado', evidence: 'Posição da âncora antes e depois.', action: '' },
      { ruleId: 'protected.unchanged', label: 'Objetos protegidos sem alteração', expected: 0, measured: 0, unit: 'objetos', limit: 0, mandatory: true, verdict: 'pass', verdictLabel: 'Aprovado', evidence: 'Hash de malha de cada objeto protegido.', action: '' },
    ],
    measurements: { height_mm: 171, factor: 0.95 },
    notes: [],
    durationMs: 2100,
    createdAt: now,
  });

  snapshot.works.push({
    id: workId,
    assetId,
    kind: 'scale',
    title: 'Reduzir o estilingue em 5%',
    state: 'approved',
    stateLabel: 'Aprovado',
    agent: 'qa',
    blockReason: null,
    actions: [],
    attempts: 1,
    corrections: 0,
    correctionsLeft: 2,
    plan: null,
    currentRevisionId: r2,
    jobIds: [],
    createdAt: now,
    updatedAt: now,
  });

  const jobs = [
    finishedJob(ctx, workId, assetId, 'scale', 'modelagem', 'Aplicar escala em cópia', 3200, now),
    finishedJob(ctx, workId, assetId, 'render', 'modelagem', 'Renderizar vistas', 5400, now),
    finishedJob(ctx, workId, assetId, 'qa_scale', 'qa', 'Validar em processo separado', 2100, now),
  ];
  snapshot.jobs.push(...jobs);
  const work = snapshot.works[snapshot.works.length - 1];
  if (work) work.jobIds = jobs.map((job) => job.id);

  snapshot.history.push(
    { id: ctx.id(), assetId, revisionId: r1, sheetId: null, kind: 'approve', kindLabel: 'Versão inicial registrada', comment: '', region: null, actor: 'Dados de exemplo', createdAt: now },
    { id: ctx.id(), assetId, revisionId: r2, sheetId: null, kind: 'approve', kindLabel: 'Aprovada', comment: 'Empunhadura no lugar.', region: null, actor: 'Dados de exemplo', createdAt: now },
  );

  jobs.forEach((job, index) => {
    snapshot.journal.push({
      id: snapshot.journal.length + 1,
      workId,
      jobId: job.id,
      step: job.label,
      attempt: 1,
      outcome: 'Concluído',
      durationMs: job.durationMs,
      consumption: index === 1 ? '9 vistas' : 'local, sem custo',
      errorCode: '',
      detail: 'Dados de exemplo da ponte de teste.',
      createdAt: now,
    });
  });
});
