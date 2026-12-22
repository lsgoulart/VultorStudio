/**
 * Ponte de teste: Modelagem (importar cena, inspecionar, alvo e apoio, iniciar criação) e Revisão
 * (reconhecer aviso, pedir ajuste, rejeitar, aprovar).
 *
 * Imita o contrato do núcleo Rust só o bastante para dirigir as telas: mesmos códigos de erro e textos
 * de `commands/review.rs` e `commands/assets.rs`, comparação de `head.lockVersion`, avisos que precisam
 * ser reconhecidos e aprovação idempotente. Nada aqui é evidência de integração com Rust ou Blender.
 *
 * `pipeline.ts` cria as versões sem avisos, com chaves de medida próprias e sem as ações de comando que
 * o núcleo devolve em cada trabalho. O `defineDeriver` abaixo aproxima o estado simulado do contrato:
 * avisos e medidas gravados ao fim do QA, pendências de aprovação e as ações "Corrigir e revalidar",
 * "Nova tentativa" e "Cancelar". Só acrescenta; nunca tira o que já existe.
 */
import type { AnchorRef, AssetView, DecisionView, Digest, Inspection, PlanView, Region, RevisionView, RouteRef, SheetView, Snapshot, WarningView, WorkView } from '@/bridge/types';
import { defineDeriver, defineHandlers, resolvePick, type Ctx } from '../core';
import { addJob, runJob, say, startWork } from '../pipeline';

const OPEN_WORK: ReadonlySet<WorkView['state']> = new Set(['awaiting_info', 'ready', 'running', 'validating', 'in_review', 'qa_failed', 'failed', 'blocked', 'interrupted']);
/** Estados em que o núcleo aceita pedir ajuste ou rejeitar (`close_attempt`). */
const REVIEWABLE: ReadonlySet<RevisionView['state']> = new Set(['in_review', 'qa_failed', 'qa_error']);
/** Estados em que o núcleo aceita reconhecer um aviso. */
const ACKNOWLEDGEABLE: ReadonlySet<RevisionView['state']> = new Set(['candidate', 'in_review', 'qa_failed', 'qa_error']);
/** Versões pendentes que ficam desatualizadas quando outra é aprovada (`PENDING_REVISION_STATES`). */
const PENDING: ReadonlySet<RevisionView['state']> = new Set(['building', 'candidate', 'qa_failed', 'qa_error', 'in_review']);
const MAX_COMMENT = 600;

// ───────────────────────── Espelho do núcleo: avisos, medidas, pendências e ações ─────────────────────────

function coreWarnings(snapshot: Snapshot, revision: RevisionView): WarningView[] {
  if (revision.kind === 'scale') {
    return [{ code: 'anchor_reference_only', message: 'O apoio medido é um ponto de referência. Esta cena não tem malha de mão: o encaixe na mão do personagem não foi verificado.' }];
  }
  const warnings: WarningView[] = [{ code: 'back_estimated', message: 'A ficha tem só a vista frontal. Verso, profundidade e espessuras foram estimados.' }];
  const sheet = snapshot.sheets.find((item) => item.id === revision.sheetId);
  const concept = snapshot.concepts.find((item) => item.id === sheet?.conceptId);
  if (concept?.origin !== 'comfyui') {
    warnings.push({ code: 'concept_not_ai', message: 'A referência desta peça é uma importação ou um esboço geométrico, não uma imagem gerada por IA.' });
  }
  return warnings;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Acrescenta as chaves de medida que o núcleo grava, calculadas das chaves da simulação. Nunca sobrescreve. */
function coreMeasurements(snapshot: Snapshot, revision: RevisionView): void {
  const m = revision.measurements;
  const add = (key: string, value: number | null) => {
    if (value !== null && m[key] === undefined) m[key] = value;
  };
  if (revision.kind === 'scale') {
    const base = snapshot.revisions.find((item) => item.id === revision.parentRevisionId)?.measurements ?? {};
    const before = num(base.height_mm);
    const after = num(m.height_mm);
    const drift = snapshot.qaRuns.find((run) => run.id === revision.latestQaRunId)?.checks.find((check) => check.ruleId === 'anchor.drift')?.measured ?? null;
    add('beforeHeightMm', before);
    add('afterHeightMm', after);
    add('baseHeightMm', before);
    add('candidateHeightMm', after);
    add('ratio', before && after ? Math.round((after / before) * 10000) / 10000 : null);
    add('anchorErrorMm', num(drift));
    add('trianglesBase', num(base.triangles));
    add('trianglesCandidate', num(m.triangles));
  } else if (revision.kind === 'create') {
    add('heightMm', num(m.height_mm));
    add('widthMm', num(m.width_mm));
    add('depthMm', num(m.depth_mm));
  }
}

/** Mesma ordem e mesmos textos de `review::approval_blockers`, com o que a simulação consegue conferir. */
function approvalBlockers(snapshot: Snapshot, revision: RevisionView): string[] {
  switch (revision.state) {
    case 'in_review':
      break;
    case 'building':
    case 'candidate':
      return ['A verificação independente ainda não terminou.'];
    case 'qa_failed':
      return ['Vega reprovou esta versão. A aprovação fica bloqueada até uma verificação aprovada.'];
    case 'qa_error':
      return ['A verificação teve uma falha técnica. É preciso uma verificação completa antes de aprovar.'];
    case 'failed':
      return ['A produção desta versão não foi concluída.'];
    default:
      // Aprovada, rejeitada, com ajuste pedido, desatualizada ou cancelada: sem pendências, só leitura.
      return [];
  }
  const out: string[] = [];
  const asset = snapshot.assets.find((item) => item.id === revision.assetId);
  if ((asset?.head.approvedRevisionId ?? null) !== (revision.parentRevisionId ?? null)) {
    out.push('A versão atual da peça mudou depois deste pedido. Esta tentativa ficou só no histórico.');
  }
  if (!Object.keys(revision.views).length) out.push('Faltam as vistas renderizadas para comparar.');
  const run = snapshot.qaRuns.find((item) => item.id === revision.latestQaRunId);
  if (!run) out.push('Ainda não há laudo de verificação para esta versão.');
  else if (run.verdict !== 'pass') out.push(`O laudo mais recente está como “${run.verdictLabel}”.`);
  for (const warning of revision.warnings) {
    if (!revision.acknowledged.includes(warning.code)) out.push(`Aviso ainda não reconhecido: ${warning.message}`);
  }
  return out;
}

function refreshApproval(snapshot: Snapshot, revision: RevisionView): void {
  revision.blockers = approvalBlockers(snapshot, revision);
  revision.canApprove = revision.state === 'in_review' && revision.blockers.length === 0;
}

/** Ações de comando que `snapshot.rs` devolve por estado do trabalho. Acrescenta só a que faltar. */
function coreActions(work: WorkView): void {
  if (work.kind === 'concept') return;
  const add = (label: string, command: 'retry_work' | 'cancel_work') => {
    if (!work.actions.some((action) => action.command === command)) work.actions.push({ label, command, route: null });
  };
  if (work.state === 'qa_failed') {
    if (work.correctionsLeft > 0) add('Corrigir e revalidar', 'retry_work');
  } else if (work.state === 'failed' || work.state === 'interrupted' || work.state === 'cancelled' || work.state === 'rejected') {
    add('Nova tentativa', 'retry_work');
  } else if (work.state === 'ready' || work.state === 'running' || work.state === 'validating') {
    add('Cancelar', 'cancel_work');
  }
}

defineDeriver((snapshot) => {
  for (const revision of snapshot.revisions) {
    if (revision.kind === 'baseline' || !revision.workId) continue;
    const run = snapshot.qaRuns.find((item) => item.id === revision.latestQaRunId);
    // O núcleo grava avisos e medidas quando o QA termina de avaliar (aprovando ou reprovando).
    if (PENDING.has(revision.state) && run && run.verdict !== 'error') {
      if (!revision.warnings.length) revision.warnings = coreWarnings(snapshot, revision);
      coreMeasurements(snapshot, revision);
    }
    refreshApproval(snapshot, revision);
  }
  for (const work of snapshot.works) coreActions(work);
});

// ───────────────────────── Auxiliares ─────────────────────────

function findAsset(ctx: Ctx, snapshot: Snapshot, assetId: string): AssetView {
  const asset = snapshot.assets.find((item) => item.id === assetId);
  if (!asset) return ctx.fail('asset_missing', 'Peça não encontrada.', 'Atualize a tela e tente de novo.');
  return asset;
}

function findRevision(ctx: Ctx, snapshot: Snapshot, revisionId: string): { revision: RevisionView; asset: AssetView; work: WorkView | null } {
  const revision = snapshot.revisions.find((item) => item.id === revisionId);
  if (!revision) return ctx.fail('revision_missing', 'Versão não encontrada.', 'Atualize a tela e tente de novo.');
  return { revision, asset: findAsset(ctx, snapshot, revision.assetId), work: snapshot.works.find((item) => item.id === revision.workId) ?? null };
}

function record(ctx: Ctx, snapshot: Snapshot, entry: Pick<DecisionView, 'assetId' | 'revisionId' | 'kind' | 'kindLabel' | 'comment' | 'region'>): DecisionView {
  const decision: DecisionView = { id: ctx.id(), sheetId: null, actor: 'Diretor', createdAt: ctx.now(), ...entry };
  snapshot.history.push(decision);
  return decision;
}

function setRevision(revision: RevisionView, state: RevisionView['state'], stateLabel: string): void {
  Object.assign(revision, { state, stateLabel, canApprove: false, blockers: [] });
}

function notReviewable(ctx: Ctx, revision: RevisionView): never {
  return ctx.fail('not_reviewable', `Esta versão está em “${revision.stateLabel}” e não aceita esta decisão.`, 'Recarregue o estado. O histórico foi preservado.');
}

function checkComment(ctx: Ctx, comment: string): string {
  if ([...comment].length > MAX_COMMENT) ctx.fail('invalid_input', `Comentário excede ${MAX_COMMENT} caracteres.`, 'Reduza o texto e envie de novo.');
  return comment.trim();
}

/** Encerra a tentativa sem promover, como `close_attempt`: o trabalho vai a "Rejeitado" e as etapas pendentes param. */
function closeAttempt(ctx: Ctx, snapshot: Snapshot, revision: RevisionView, work: WorkView | null, state: 'rejected' | 'changes_requested', stateLabel: string): void {
  if (!REVIEWABLE.has(revision.state)) notReviewable(ctx, revision);
  setRevision(revision, state, stateLabel);
  if (!work) return;
  const now = ctx.now();
  if (work.state !== 'approved' && work.state !== 'stale' && work.state !== 'cancelled') {
    const route: RouteRef = { area: 'modelagem', assetId: work.assetId, workId: work.id, revisionId: revision.id };
    Object.assign(work, {
      state: 'rejected',
      stateLabel: 'Rejeitado',
      agent: 'modelagem',
      blockReason: null,
      actions: [
        { label: 'Ver detalhes', command: null, route },
        { label: 'Nova tentativa', command: 'retry_work', route: null },
      ],
      updatedAt: now,
    });
  }
  for (const job of snapshot.jobs) {
    if (job.workId === work.id && (job.status === 'queued' || job.status === 'running')) {
      Object.assign(job, { status: 'cancelled', statusLabel: 'Cancelado', progressLabel: 'Cancelado', cancellable: false, finishedAt: now });
    }
  }
}

/** Mesma conferência de `check_region`: frações da imagem dentro de 0 a 1, em uma vista que a versão tem. */
function validRegion(region: Region, revision: RevisionView): boolean {
  const inside = (value: number) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
  return (
    typeof region.view === 'string' &&
    (region.view in revision.views || region.view in revision.baseViews) &&
    inside(region.x) &&
    inside(region.y) &&
    inside(region.w) &&
    inside(region.h) &&
    region.w > 0 &&
    region.h > 0 &&
    region.x + region.w <= 1 + 1e-9 &&
    region.y + region.h <= 1 + 1e-9
  );
}

// ───────────────────────── Inspeção simulada ─────────────────────────

/** Resultado de inspeção de um arquivo importado na ponte de teste. Nome com "bloqueada" simula cena com impedimento. */
function simulatedInspection(ctx: Ctx, label: string): Inspection {
  const blocked = /bloquead/i.test(label);
  const thumb = (name: string, hue: number, scale: number): Digest => ctx.image(name, { width: 160, height: 120, hue, scale });
  return {
    blender: 'Blender de teste',
    unit: { system: 'METRIC', scaleLength: 1, mmPerUnit: 1000 },
    frame: 1,
    camera: 'Camera',
    objects: [
      {
        name: 'Prop',
        type: 'MESH',
        parent: null,
        editable: !blocked,
        reasons: blocked ? [{ code: 'linked_library', message: 'Vem de biblioteca vinculada.' }] : [],
        materials: ['Madeira'],
        triangles: 1240,
        vertices: 660,
        dimensionsMm: [80, 22, 150],
        thumbDigest: thumb('Prop', 200, 1),
        role: blocked ? 'protected' : 'candidate',
      },
      {
        name: 'Alça',
        type: 'MESH',
        parent: 'Prop',
        editable: !blocked,
        reasons: blocked ? [{ code: 'linked_library', message: 'Vem de biblioteca vinculada.' }] : [],
        materials: ['Couro'],
        triangles: 260,
        vertices: 150,
        dimensionsMm: [30, 8, 60],
        thumbDigest: thumb('Alça', 320, 0.6),
        role: blocked ? 'protected' : 'candidate',
      },
      {
        name: 'Personagem',
        type: 'MESH',
        parent: 'Esqueleto',
        editable: false,
        reasons: [{ code: 'armature', message: 'Está ligada a um esqueleto.' }],
        materials: ['Pele', 'Roupa'],
        triangles: 9800,
        vertices: 5100,
        dimensionsMm: [400, 280, 880],
        thumbDigest: thumb('Personagem', 110, 1.1),
        role: 'protected',
      },
      {
        name: 'Esqueleto',
        type: 'ARMATURE',
        parent: null,
        editable: false,
        reasons: [{ code: 'not_mesh', message: 'Não é uma malha.' }],
        materials: [],
        triangles: 0,
        vertices: 0,
        dimensionsMm: [300, 200, 900],
        thumbDigest: null,
        role: 'protected',
      },
    ],
    anchors: [{ name: 'Apoio', worldMm: [12, -4, 310], nearestMesh: 'Prop', distanceMm: 0.4 }],
    impediments: blocked ? [{ code: 'external_library', message: 'A cena depende de biblioteca externa.' }] : [],
  };
}

function activeInspection(snapshot: Snapshot, assetId: string): boolean {
  return snapshot.jobs.some((job) => job.assetId === assetId && job.kind === 'inspect' && (job.status === 'queued' || job.status === 'running'));
}

/** Enfileira a inspeção. Com `baselineId`, o render das vistas da versão inicial vem em seguida. */
function runInspection(ctx: Ctx, projectId: string, assetId: string, baselineId: string | null): string {
  const snapshot = ctx.project(projectId);
  const asset = findAsset(ctx, snapshot, assetId);
  asset.inspectionState = 'pending';
  const attempt = snapshot.jobs.filter((job) => job.assetId === assetId && job.kind === 'inspect').length + 1;
  const job = addJob(ctx, snapshot, { workId: null, assetId, kind: 'inspect', agent: 'modelagem', label: 'Inspeção da cena', attempt });
  runJob(ctx, projectId, job.id, 400, (ok) => {
    const live = ctx.state.projects[projectId];
    const current = live?.assets.find((item) => item.id === assetId);
    if (!live || !current) return;
    if (!ok) {
      current.inspectionState = 'failed';
      ctx.touch(projectId, 'asset', assetId, 'inspection_failed');
      return;
    }
    // Reinspecionar um arquivo que não mudou devolve o mesmo resultado.
    const inspection = current.inspection ?? simulatedInspection(ctx, current.sourceName ?? '');
    current.inspection = inspection;
    current.inspectionState = inspection.impediments.length ? 'blocked' : 'ready';
    current.updatedAt = ctx.now();
    if (baselineId) renderBaseline(ctx, projectId, assetId, baselineId);
    ctx.touch(projectId, 'asset', assetId, current.inspectionState);
  });
  return job.id;
}

function renderBaseline(ctx: Ctx, projectId: string, assetId: string, revisionId: string): void {
  const snapshot = ctx.project(projectId);
  const job = addJob(ctx, snapshot, { workId: null, assetId, kind: 'render', agent: 'modelagem', label: 'Render das vistas', attempt: 1 });
  runJob(ctx, projectId, job.id, 400, (ok) => {
    const live = ctx.state.projects[projectId];
    const asset = live?.assets.find((item) => item.id === assetId);
    const revision = live?.revisions.find((item) => item.id === revisionId);
    if (!live || !asset || !revision || !ok) return;
    const views: Record<string, Digest> = {};
    for (const name of ['camera', 'front', 'side', 'three_quarter']) views[name] = ctx.image(`${asset.name} v01 · ${name}`, { width: 360, height: 270, hue: 200 });
    revision.views = views;
    asset.thumbDigest = views.camera ?? null;
    ctx.touch(projectId, 'revision', revisionId, 'rendered');
  });
}

function buildPlan(ctx: Ctx, asset: AssetView, sheet: SheetView): PlanView {
  const budget = sheet.payload.budget.triangles;
  return {
    id: ctx.id(),
    provider: 'guided',
    model: null,
    intent: 'build_slingshot',
    interpretation: `Construir a peça "${asset.name}" no Blender a partir da ficha aprovada (revisão ${sheet.revision}). A imagem de conceito orienta medidas e cores; ela não é aplicada sobre um plano.`,
    operation: 'Construção paramétrica do estilingue',
    agents: ['modelagem', 'qa'],
    assetId: asset.id,
    target: null,
    anchor: null,
    factor: null,
    count: null,
    prompt: null,
    invariants: ['A ficha aprovada e a imagem de conceito não mudam.', 'Verso e profundidade são estimados: a ficha só traz a vista frontal.'],
    tests: [
      { ruleId: 'create.height', label: 'Altura avaliada', unit: 'mm', expected: sheet.payload.heightMm ?? 0, limit: 1 },
      { ruleId: 'create.span', label: 'Vão entre as pontas', unit: 'mm', expected: sheet.derived?.spanMm ?? 0, limit: 2 },
      { ruleId: 'create.colors', label: 'Cores dos materiais', unit: '/255', expected: 0, limit: 2 },
      { ruleId: 'create.budget', label: 'Orçamento de triângulos', unit: 'triângulos', expected: budget, limit: budget },
    ],
    steps: [
      { agent: 'modelagem', label: 'Construir o estilingue no Blender' },
      { agent: 'modelagem', label: 'Renderizar as vistas' },
      { agent: 'qa', label: 'Verificar em processo separado' },
      { agent: 'gestor', label: 'Levar a candidata à sua revisão' },
    ],
    reference: { sheetId: sheet.id, conceptId: sheet.conceptId, baseRevisionId: null, sourceDigest: null },
    warnings: [],
  };
}

function anchorExists(inspection: Inspection, anchor: AnchorRef): boolean {
  return anchor.kind !== 'object' || inspection.anchors.some((item) => item.name === anchor.name) || inspection.objects.some((item) => item.name === anchor.name);
}

// ───────────────────────── Comandos ─────────────────────────

defineHandlers({
  import_asset: ({ projectId, selectionToken, name, originNote }, ctx) => {
    const snapshot = ctx.project(projectId);
    const label = resolvePick(selectionToken);
    if (!/\.blend$/i.test(label)) ctx.fail('not_blend', 'O arquivo escolhido não é um .blend válido.', 'Escolha um arquivo .blend salvo pelo Blender.');
    const clean = (name ?? '').trim() || label.replace(/\.blend$/i, '');
    if (clean.length > 80) ctx.fail('name_too_long', 'O nome da peça passa de 80 caracteres.', 'Use um nome mais curto.');

    const now = ctx.now();
    const assetId = ctx.id();
    const revisionId = ctx.id();
    snapshot.assets.push({
      id: assetId,
      name: clean,
      family: 'generic',
      origin: 'imported',
      originNote: originNote.trim(),
      sourceName: label,
      sourceDigest: ctx.digest(),
      inspectionState: 'pending',
      inspection: null,
      target: null,
      anchor: null,
      head: { activeSheetId: null, approvedRevisionId: revisionId, versionCounter: 1, lockVersion: 1 },
      thumbDigest: null,
      createdAt: now,
      updatedAt: now,
    });
    // Como no núcleo: a cópia do arquivo importado é a versão inicial, já aprovada e intocada.
    snapshot.revisions.push({
      id: revisionId,
      assetId,
      workId: null,
      kind: 'baseline',
      version: 1,
      attempt: 1,
      state: 'approved',
      stateLabel: 'Aprovada',
      parentRevisionId: null,
      sheetId: null,
      blendDigest: ctx.digest(),
      glbDigest: null,
      views: {},
      baseViews: {},
      cameraLabel: 'Câmera do projeto',
      measurements: {},
      parts: [],
      provenance: [],
      limitations: [],
      warnings: [],
      acknowledged: [],
      staleReason: null,
      manifestHash: ctx.digest(),
      latestQaRunId: null,
      isCurrent: true,
      canApprove: false,
      blockers: [],
      note: 'Versão inicial registrada na importação. O arquivo original não é alterado.',
      createdAt: now,
      approvedAt: now,
    });
    record(ctx, snapshot, { assetId, revisionId, kind: 'approve', kindLabel: 'Versão inicial registrada', comment: '', region: null });
    const jobId = runInspection(ctx, projectId, assetId, revisionId);
    ctx.touch(projectId, 'asset', assetId, 'imported');
    return { assetId, jobId };
  },

  inspect_source: ({ projectId, assetId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const asset = findAsset(ctx, snapshot, assetId);
    if (!asset.sourceDigest) ctx.fail('no_scene', 'Esta peça ainda não tem cena 3D para inspecionar.', 'Importe um .blend ou conclua a criação em Modelagem.');
    if (activeInspection(snapshot, assetId)) ctx.fail('work_busy', 'A inspeção desta peça já está em andamento.', 'Espere a inspeção terminar.');
    const jobId = runInspection(ctx, projectId, assetId, null);
    ctx.touch(projectId, 'asset', assetId, 'inspecting');
    return { jobId };
  },

  set_target: ({ projectId, assetId, target, anchor }, ctx) => {
    const snapshot = ctx.project(projectId);
    const asset = findAsset(ctx, snapshot, assetId);
    const inspection = asset.inspection;
    if (!inspection || asset.inspectionState !== 'ready') return ctx.fail('inspection_required', 'A cena desta peça ainda não foi inspecionada.', 'Aguarde a inspeção terminar ou repita em Modelagem.');
    const object = inspection.objects.find((item) => item.name === target);
    if (!object) return ctx.fail('target_unknown', 'O objeto escolhido não existe nesta cena.', null);
    if (!object.editable) {
      const why = object.reasons.map((reason) => reason.message).join(' ');
      return ctx.fail('target_ineligible', `“${target}” está fora do escopo de edição desta versão. ${why}`.trim(), 'Escolha um prop rígido separado. O arquivo original não foi alterado.');
    }
    if (anchor.kind === 'world' && !(anchor.pointMm.length === 3 && anchor.pointMm.every((value) => Number.isFinite(value)))) return ctx.fail('invalid_input', 'Apoio inválido.', null);
    if (!anchorExists(inspection, anchor)) return ctx.fail('anchor_unknown', 'O apoio escolhido não existe nesta cena.', null);
    asset.target = target;
    asset.anchor = anchor;
    asset.updatedAt = ctx.now();
    ctx.touch(projectId, 'asset', assetId, 'target_set');
    return asset;
  },

  start_model: ({ projectId, assetId, sheetId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const asset = findAsset(ctx, snapshot, assetId);
    const sheet = snapshot.sheets.find((item) => item.id === sheetId && item.assetId === assetId);
    if (!sheet || sheet.state !== 'approved' || asset.head.activeSheetId !== sheetId) {
      return ctx.fail('sheet_not_approved', 'A Modelagem só recebe a ficha aprovada e ativa desta peça.', 'Aprove o conceito em Arte.');
    }
    if (sheet.missing.length) return ctx.fail('sheet_incomplete', 'A ficha aprovada está incompleta.', 'Complete e aprove uma nova revisão em Arte.');
    if (asset.family !== 'slingshot' || sheet.payload.recipe !== 'slingshot.v1') {
      return ctx.fail('capability_limit', 'Atlas, nesta versão, só constrói a família estilingue. Esta peça fica com a referência de arte guardada.', 'Use a referência aprovada fora do estúdio ou peça um estilingue.');
    }
    if (snapshot.works.some((work) => work.assetId === assetId && work.kind === 'create' && OPEN_WORK.has(work.state))) {
      return ctx.fail('work_exists', 'A construção a partir desta ficha já está em andamento ou aguardando a sua decisão.', 'Acompanhe o trabalho existente no mapa.');
    }
    const work = startWork(ctx, projectId, { assetId, kind: 'create', title: `Construir: ${asset.name}`, plan: buildPlan(ctx, asset, sheet), sheetId });
    say(ctx, snapshot, {
      kind: 'status',
      text: `A Modelagem começou a construir "${asset.name}" a partir da ficha aprovada.`,
      workId: work.id,
      assetId,
      route: { area: 'modelagem', assetId, workId: work.id },
    });
    ctx.touch(projectId, 'work', work.id, work.state);
    return { workId: work.id };
  },

  acknowledge_warning: ({ projectId, revisionId, code }, ctx) => {
    const snapshot = ctx.project(projectId);
    const { revision, asset } = findRevision(ctx, snapshot, revisionId);
    if (!ACKNOWLEDGEABLE.has(revision.state)) notReviewable(ctx, revision);
    const warning = revision.warnings.find((item) => item.code === code);
    if (!warning) return ctx.fail('warning_unknown', 'Este aviso não pertence a esta versão.', null);
    if (!revision.acknowledged.includes(code)) {
      revision.acknowledged.push(code);
      record(ctx, snapshot, { assetId: asset.id, revisionId, kind: 'acknowledge', kindLabel: 'Aviso reconhecido', comment: warning.message, region: null });
      ctx.touch(projectId, 'revision', revisionId, 'acknowledged');
    }
    refreshApproval(snapshot, revision);
    return revision;
  },

  request_changes: ({ projectId, revisionId, comment, region }, ctx) => {
    const snapshot = ctx.project(projectId);
    const text = checkComment(ctx, comment);
    if (!text) return ctx.fail('invalid_input', 'Descreva o ajuste que você quer.', 'Diga o que precisa mudar e, se quiser, marque a região na imagem.');
    const { revision, asset, work } = findRevision(ctx, snapshot, revisionId);
    if (region && !validRegion(region, revision)) return ctx.fail('invalid_input', 'A região marcada não cabe em uma vista desta versão.', null);
    closeAttempt(ctx, snapshot, revision, work, 'changes_requested', 'Ajuste pedido');
    const decision = record(ctx, snapshot, { assetId: asset.id, revisionId, kind: 'request_changes', kindLabel: 'Ajuste pedido', comment: text, region: region ? { view: region.view, x: region.x, y: region.y, w: region.w, h: region.h } : null });
    const version = String(revision.version).padStart(2, '0');
    const how =
      revision.kind === 'scale'
        ? 'Para mudar o tamanho, faça um novo pedido com o valor que quer, por exemplo “reduza em 12%”. Para repetir com os mesmos parâmetros, use “Nova tentativa”.'
        : 'Para mudar forma, medidas ou cores, edite a ficha em Arte e aprove uma nova revisão. Para repetir com a mesma ficha, use “Nova tentativa”.';
    say(ctx, snapshot, {
      kind: 'status',
      text: `Registrei o ajuste pedido para “${asset.name}” v${version}${region ? ' com a região marcada' : ''}: “${text}”. Esta tentativa não será promovida e a versão atual não mudou. ${how}`,
      workId: work?.id ?? null,
      assetId: asset.id,
      route: { area: 'modelagem', assetId: asset.id, ...(work ? { workId: work.id } : {}), revisionId },
    });
    ctx.touch(projectId, 'revision', revisionId, 'changes_requested');
    return decision;
  },

  reject_revision: ({ projectId, revisionId, comment }, ctx) => {
    const snapshot = ctx.project(projectId);
    // Como no núcleo, o motivo da rejeição é opcional.
    const text = checkComment(ctx, comment);
    const { revision, asset, work } = findRevision(ctx, snapshot, revisionId);
    closeAttempt(ctx, snapshot, revision, work, 'rejected', 'Rejeitada');
    const decision = record(ctx, snapshot, { assetId: asset.id, revisionId, kind: 'reject', kindLabel: 'Versão rejeitada', comment: text, region: null });
    const version = String(revision.version).padStart(2, '0');
    say(ctx, snapshot, {
      kind: 'status',
      text: `Você rejeitou “${asset.name}” v${version}. A versão atual da biblioteca não mudou e esta tentativa fica no histórico.${text ? ` Motivo registrado: “${text}”.` : ''} Posso refazer a partir da base (“Nova tentativa”) ou receber um pedido com outro valor.`,
      workId: work?.id ?? null,
      assetId: asset.id,
      route: { area: 'modelagem', assetId: asset.id, ...(work ? { workId: work.id } : {}), revisionId },
    });
    ctx.touch(projectId, 'revision', revisionId, 'rejected');
    return decision;
  },

  approve_revision: ({ projectId, revisionId, expectedRevision }, ctx) => {
    const snapshot = ctx.project(projectId);
    const { revision, asset, work } = findRevision(ctx, snapshot, revisionId);

    // Aprovação dupla é idempotente: devolve a mesma decisão, sem novo evento no histórico.
    if (revision.state === 'approved' && asset.head.approvedRevisionId === revisionId) {
      const previous = [...snapshot.history].reverse().find((item) => item.revisionId === revisionId && item.kind === 'approve');
      if (previous) return { decision: previous, head: asset.head };
    }
    if (asset.head.lockVersion !== expectedRevision) {
      return ctx.fail('conflict', 'A peça mudou desde que esta tela foi carregada. Nada foi promovido.', 'Recarregue o estado e tente de novo.');
    }
    refreshApproval(snapshot, revision);
    if (!revision.canApprove) {
      const first = revision.blockers[0] ?? `Esta versão está em “${revision.stateLabel}”.`;
      const stale = revision.state === 'stale' || (revision.state === 'in_review' && (asset.head.approvedRevisionId ?? null) !== (revision.parentRevisionId ?? null));
      return ctx.fail(stale ? 'stale' : 'approval_blocked', `A aprovação está bloqueada. ${first}`, 'Veja as pendências no comparador. Nada foi promovido.');
    }

    const now = ctx.now();
    const reason = 'Outra versão desta peça foi aprovada. Esta tentativa partiu de uma base que não é mais a atual.';
    for (const other of snapshot.revisions) {
      if (other.assetId !== asset.id || other.id === revisionId) continue;
      other.isCurrent = false;
      // Pendentes feitas sobre a base antiga deixam de valer.
      if (!PENDING.has(other.state)) continue;
      setRevision(other, 'stale', 'Desatualizada');
      other.staleReason = reason;
      const otherWork = snapshot.works.find((item) => item.id === other.workId);
      if (otherWork && otherWork.state !== 'approved' && otherWork.state !== 'cancelled') {
        Object.assign(otherWork, { state: 'stale', stateLabel: 'Desatualizado', blockReason: reason, actions: [], updatedAt: now });
      }
    }
    Object.assign(revision, { state: 'approved', stateLabel: 'Aprovada', approvedAt: now, isCurrent: true, canApprove: false, blockers: [] });
    asset.head.approvedRevisionId = revisionId;
    asset.head.lockVersion += 1;
    asset.thumbDigest = revision.views.camera ?? revision.views.front ?? asset.thumbDigest;
    asset.updatedAt = now;
    const library: RouteRef = { area: 'biblioteca', assetId: asset.id, revisionId };
    if (work) Object.assign(work, { state: 'approved', stateLabel: 'Aprovado', blockReason: null, actions: [{ label: 'Abrir na biblioteca', command: null, route: library }], updatedAt: now });
    const decision = record(ctx, snapshot, { assetId: asset.id, revisionId, kind: 'approve', kindLabel: 'Versão aprovada', comment: '', region: null });
    say(ctx, snapshot, {
      kind: 'status',
      text: `Você aprovou “${asset.name}” v${String(revision.version).padStart(2, '0')}. Ela é a versão atual na biblioteca. As anteriores continuam no histórico e podem ser restauradas.`,
      workId: work?.id ?? null,
      assetId: asset.id,
      route: library,
    });
    ctx.touch(projectId, 'revision', revisionId, 'approved');
    return { decision, head: asset.head };
  },
});
