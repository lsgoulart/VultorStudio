/**
 * Ponte de teste: simulação dos trabalhos (fila, tentativas, candidata, QA, conceitos).
 * Imita só o formato e a ordem dos estados do contrato. Não executa Blender, ComfyUI nem QA.
 * Os handlers de qualquer área podem importar estas funções.
 */
import type { AgentId, ConceptView, Digest, JobKind, JobView, MessageView, PlanView, QaCheckView, QaRunView, RevisionView, RouteRef, Snapshot, WorkView } from '@/bridge/types';
import { controls, studioError, type Ctx } from './core';

const VIEW_NAMES = ['camera', 'front', 'side', 'three_quarter', 'clay_front', 'clay_side', 'clay_three_quarter', 'flat_front', 'silhouette'] as const;

interface PipelineExtra {
  /** Escala de desenho de cada versão, para a candidata aparecer menor ou maior que a base. */
  drawScale: Record<string, number>;
  /** Dados de cada trabalho para repetir a tentativa. */
  specs: Record<string, { factor: number | null; sheetId: string | null; baseRevisionId: string | null }>;
}

function extra(ctx: Ctx): PipelineExtra {
  return (ctx.state.extra.pipeline ??= { drawScale: {}, specs: {} }) as PipelineExtra;
}

function takeOutcome(kind: 'qa_fail' | 'job_fail'): boolean {
  if (controls.nextOutcome !== kind) return false;
  controls.nextOutcome = undefined;
  return true;
}

/** Mensagem do Gestor na conversa. Só o Gestor responde. */
export function say(ctx: Ctx, snapshot: Snapshot, message: Partial<MessageView> & Pick<MessageView, 'kind' | 'text'>): MessageView {
  const full: MessageView = {
    id: ctx.id(),
    author: 'manager',
    mentions: [],
    attachments: [],
    plan: null,
    question: null,
    workId: null,
    assetId: null,
    route: null,
    createdAt: ctx.now(),
    ...message,
  };
  snapshot.thread.messages.push(full);
  return full;
}

function log(ctx: Ctx, snapshot: Snapshot, job: JobView, outcome: string, errorCode = ''): void {
  snapshot.journal.push({
    id: snapshot.journal.length + 1,
    workId: job.workId,
    jobId: job.id,
    step: job.label,
    attempt: job.attempt,
    outcome,
    durationMs: job.durationMs,
    consumption: 'local, sem custo',
    errorCode,
    detail: 'Passo simulado pela ponte de teste.',
    createdAt: ctx.now(),
  });
}

export function addJob(ctx: Ctx, snapshot: Snapshot, job: { workId: string | null; assetId: string | null; kind: JobKind; agent: AgentId; label: string; attempt: number }): JobView {
  const created: JobView = {
    id: ctx.id(),
    ...job,
    status: 'queued',
    statusLabel: 'Na fila',
    progress: 0,
    progressLabel: 'Aguardando',
    error: null,
    cancellable: true,
    retryable: false,
    createdAt: ctx.now(),
    startedAt: null,
    finishedAt: null,
    durationMs: null,
  };
  snapshot.jobs.push(created);
  const work = snapshot.works.find((w) => w.id === job.workId);
  if (work) work.jobIds.push(created.id);
  return created;
}

/** Roda um job simulado com tiques de progresso. `done(false)` quando falha; cancelado ou interrompido não chama `done`. */
export function runJob(ctx: Ctx, projectId: string, jobId: string, durationMs: number, done: (ok: boolean) => void): void {
  const find = () => ctx.state.projects[projectId]?.jobs.find((j) => j.id === jobId);
  const job = find();
  if (!job) return;
  job.status = 'running';
  job.statusLabel = 'Em produção';
  job.startedAt = ctx.now();
  job.progressLabel = 'Iniciando';
  ctx.touch(projectId, 'job', jobId, 'running', 0);

  const steps = 4;
  for (let step = 1; step <= steps; step += 1) {
    ctx.after((durationMs * step) / steps, () => {
      const current = find();
      const snapshot = ctx.state.projects[projectId];
      if (!current || !snapshot || current.status !== 'running') return;
      if (step < steps) {
        current.progress = step / steps;
        current.progressLabel = `${Math.round(current.progress * 100)}%`;
        ctx.touch(projectId, 'job', jobId, 'running', current.progress);
        return;
      }
      const failed = takeOutcome('job_fail');
      current.finishedAt = ctx.now();
      current.durationMs = durationMs;
      current.cancellable = false;
      if (failed) {
        current.status = 'failed';
        current.statusLabel = 'Falhou';
        // Conceito que falha é gerado de novo pela Direção de Arte, não pela fila.
        current.retryable = current.kind !== 'concept';
        current.error = studioError('worker_failed', 'O passo terminou com erro.', 'Tente de novo. O arquivo original não foi alterado.', true);
        log(ctx, snapshot, current, 'Falhou', 'worker_failed');
      } else {
        current.status = 'succeeded';
        current.statusLabel = 'Concluído';
        current.progress = 1;
        current.progressLabel = 'Concluído';
        log(ctx, snapshot, current, 'Concluído');
      }
      ctx.touch(projectId, 'job', jobId, current.status, current.progress);
      done(!failed);
    });
  }
}

function drawViews(ctx: Ctx, label: string, scale: number): Record<string, Digest> {
  const views: Record<string, Digest> = {};
  for (const name of VIEW_NAMES) {
    const style = name.startsWith('clay') ? 'clay' : name === 'flat_front' ? 'flat' : name === 'silhouette' ? 'silhouette' : 'shape';
    views[name] = ctx.image(`${label} · ${name}`, { width: 360, height: 270, scale, style });
  }
  return views;
}

function setWork(work: WorkView, state: WorkView['state'], stateLabel: string, agent: AgentId, patch: Partial<WorkView> = {}): void {
  Object.assign(work, { state, stateLabel, agent, blockReason: null, actions: [], updatedAt: new Date().toISOString() }, patch);
}

function qaChecks(mode: 'scale' | 'create', factor: number | null, failing: boolean): QaCheckView[] {
  const pass = { verdict: 'pass', verdictLabel: 'Aprovado' } as const;
  const fail = { verdict: 'fail', verdictLabel: 'Reprovado' } as const;
  if (mode === 'scale') {
    const expected = factor ?? 1;
    return [
      { ruleId: 'scale.factor', label: 'Fator de escala do alvo', expected, measured: expected, unit: '×', limit: 0.001, mandatory: true, ...pass, evidence: 'Dimensões do alvo antes e depois.', action: '' },
      {
        ruleId: 'anchor.drift',
        label: 'Deslocamento da empunhadura',
        expected: 0,
        measured: failing ? 3.4 : 0.02,
        unit: 'mm',
        limit: 0.1,
        mandatory: true,
        ...(failing ? fail : pass),
        evidence: 'Posição da âncora antes e depois.',
        action: failing ? 'Corrigir e revalidar: a empunhadura saiu da mão.' : '',
      },
      { ruleId: 'protected.unchanged', label: 'Objetos protegidos sem alteração', expected: 0, measured: 0, unit: 'objetos', limit: 0, mandatory: true, ...pass, evidence: 'Hash de malha de cada objeto protegido.', action: '' },
    ];
  }
  return [
    { ruleId: 'create.height', label: 'Altura total', expected: 180, measured: failing ? 196 : 180.4, unit: 'mm', limit: 2, mandatory: true, ...(failing ? fail : pass), evidence: 'Caixa delimitadora da peça.', action: failing ? 'Corrigir e revalidar: altura fora do limite.' : '' },
    { ruleId: 'create.triangles', label: 'Triângulos dentro do orçamento', expected: 4000, measured: 2860, unit: 'triângulos', limit: 0, mandatory: true, ...pass, evidence: 'Contagem da malha avaliada.', action: '' },
    { ruleId: 'create.manifold', label: 'Malha fechada', expected: 0, measured: 0, unit: 'arestas abertas', limit: 0, mandatory: true, ...pass, evidence: 'Arestas sem par na malha.', action: '' },
  ];
}

function runQaOn(ctx: Ctx, projectId: string, work: WorkView | null, revision: RevisionView, attempt: number, after: (passed: boolean) => void): JobView {
  const snapshot = ctx.project(projectId);
  const mode = revision.kind === 'create' ? 'create' : 'scale';
  const job = addJob(ctx, snapshot, { workId: work?.id ?? null, assetId: revision.assetId, kind: mode === 'scale' ? 'qa_scale' : 'qa_create', agent: 'qa', label: 'Validar em processo separado', attempt });
  runJob(ctx, projectId, job.id, 500, (ok) => {
    const live = ctx.state.projects[projectId];
    const rev = live?.revisions.find((r) => r.id === revision.id);
    if (!live || !rev) return;
    if (!ok) {
      live.qaRuns.push({
        id: ctx.id(),
        revisionId: rev.id,
        attempt,
        mode,
        verdict: 'error',
        verdictLabel: 'Falha técnica',
        candidateHash: ctx.digest(),
        rulesHash: ctx.digest(),
        blender: 'Blender de teste',
        error: studioError('qa_worker_failed', 'O validador terminou com erro.', 'Revalide a mesma candidata.', true),
        checks: [],
        measurements: {},
        notes: ['Falha técnica não é reprovação: a candidata não foi avaliada.'],
        durationMs: 500,
        createdAt: ctx.now(),
      });
      rev.latestQaRunId = live.qaRuns[live.qaRuns.length - 1]!.id;
      rev.state = 'qa_error';
      rev.stateLabel = 'Falha técnica no QA';
      after(false);
      return;
    }
    const failing = takeOutcome('qa_fail');
    const factor = typeof rev.measurements.factor === 'number' ? rev.measurements.factor : null;
    const run: QaRunView = {
      id: ctx.id(),
      revisionId: rev.id,
      attempt,
      mode,
      verdict: failing ? 'fail' : 'pass',
      verdictLabel: failing ? 'Reprovado' : 'Aprovado',
      candidateHash: ctx.digest(),
      rulesHash: ctx.digest(),
      blender: 'Blender de teste',
      error: null,
      checks: qaChecks(mode, factor, failing),
      measurements: { ...rev.measurements },
      notes: [],
      durationMs: 500,
      createdAt: ctx.now(),
    };
    live.qaRuns.push(run);
    rev.latestQaRunId = run.id;
    if (failing) {
      rev.state = 'qa_failed';
      rev.stateLabel = 'Reprovada no QA';
      rev.canApprove = false;
      rev.blockers = ['O QA reprovou uma verificação obrigatória.'];
    } else {
      rev.state = 'in_review';
      rev.stateLabel = 'Em revisão';
      rev.canApprove = rev.warnings.every((w) => rev.acknowledged.includes(w.code));
      rev.blockers = rev.canApprove ? [] : ['Reconheça os avisos antes de aprovar.'];
    }
    after(!failing);
  });
  return job;
}

/** Nova tentativa do trabalho a partir da base intacta. */
export function runAttempt(ctx: Ctx, projectId: string, workId: string): RevisionView | null {
  const snapshot = ctx.project(projectId);
  const work = snapshot.works.find((w) => w.id === workId);
  const asset = snapshot.assets.find((a) => a.id === work?.assetId);
  if (!work || !asset || work.kind === 'concept') return null;
  const store = extra(ctx);
  const spec = store.specs[work.id] ?? { factor: null, sheetId: null, baseRevisionId: null };
  const base = snapshot.revisions.find((r) => r.id === spec.baseRevisionId) ?? null;
  const mode = work.kind === 'scale' ? 'scale' : 'create';

  work.attempts += 1;
  setWork(work, 'running', 'Em produção', 'modelagem');
  asset.head.versionCounter += 1;
  const revision: RevisionView = {
    id: ctx.id(),
    assetId: asset.id,
    workId: work.id,
    kind: mode,
    version: asset.head.versionCounter,
    attempt: work.attempts,
    state: 'building',
    stateLabel: 'Em construção',
    parentRevisionId: base?.id ?? null,
    sheetId: spec.sheetId,
    blendDigest: null,
    glbDigest: null,
    views: {},
    baseViews: base?.views ?? {},
    cameraLabel: base ? base.cameraLabel : 'Estúdio (câmera temporária idêntica)',
    measurements: {},
    parts: mode === 'create' ? [{ name: 'Cabo', kind: 'malha', material: 'Madeira', editable: 'sim' }, { name: 'Forquilha', kind: 'malha', material: 'Madeira', editable: 'sim' }, { name: 'Elástico', kind: 'curva', material: 'Borracha', editable: 'sim' }] : [],
    provenance: mode === 'create' ? [{ param: 'Altura', value: '180 mm', source: 'ficha' }, { param: 'Cor da madeira', value: '#8a5a2b', source: 'amostra' }, { param: 'Raio do cabo', value: '11 mm', source: 'estimado' }] : [],
    limitations: mode === 'create' ? ['Peça construída por receita paramétrica: formas simples, sem escultura.'] : [],
    warnings: [],
    acknowledged: [],
    staleReason: null,
    manifestHash: null,
    latestQaRunId: null,
    isCurrent: false,
    canApprove: false,
    blockers: ['A candidata ainda não passou pelo QA.'],
    note: work.title,
    createdAt: ctx.now(),
    approvedAt: null,
  };
  snapshot.revisions.push(revision);
  work.currentRevisionId = revision.id;

  const fail = (reason: string) => {
    const live = ctx.state.projects[projectId];
    const w = live?.works.find((x) => x.id === workId);
    const r = live?.revisions.find((x) => x.id === revision.id);
    if (!live || !w) return;
    if (r) {
      r.state = 'failed';
      r.stateLabel = 'Falhou';
    }
    setWork(w, 'failed', 'Falhou', 'modelagem', { blockReason: reason, actions: [{ label: 'Nova tentativa', command: 'retry_work', route: { area: 'modelagem', assetId: w.assetId, workId: w.id } }] });
    say(ctx, live, { kind: 'error', text: `O trabalho "${w.title}" falhou: ${reason}`, workId: w.id, assetId: w.assetId, route: { area: 'modelagem', assetId: w.assetId, workId: w.id } });
    ctx.touch(projectId, 'work', workId, 'failed');
  };

  const first = addJob(ctx, snapshot, { workId, assetId: asset.id, kind: mode === 'scale' ? 'scale' : 'build', agent: 'modelagem', label: mode === 'scale' ? 'Aplicar escala em cópia' : 'Construir estilingue', attempt: work.attempts });
  runJob(ctx, projectId, first.id, 600, (ok) => {
    if (!ok) return fail('O passo de modelagem terminou com erro. O arquivo original não foi alterado.');
    const live = ctx.project(projectId);
    const rev = live.revisions.find((r) => r.id === revision.id);
    if (!rev) return;
    const baseScale = base ? (store.drawScale[base.id] ?? 1) : 1;
    const scale = baseScale * (spec.factor ?? 1);
    store.drawScale[rev.id] = scale;
    const height = Math.round(180 * scale * 10) / 10;
    rev.measurements = { height_mm: height, width_mm: Math.round(96 * scale * 10) / 10, depth_mm: Math.round(24 * scale * 10) / 10, triangles: mode === 'scale' ? 1840 : 2860, ...(spec.factor === null ? {} : { factor: spec.factor }) };
    rev.blendDigest = ctx.digest();
    rev.manifestHash = ctx.digest();
    rev.state = 'candidate';
    rev.stateLabel = 'Candidata';
    const render = addJob(ctx, live, { workId, assetId: asset.id, kind: 'render', agent: 'modelagem', label: 'Renderizar vistas', attempt: work.attempts });
    runJob(ctx, projectId, render.id, 500, (rendered) => {
      if (!rendered) return fail('A renderização das vistas terminou com erro.');
      const now = ctx.project(projectId);
      const r = now.revisions.find((x) => x.id === revision.id);
      const w = now.works.find((x) => x.id === workId);
      if (!r || !w) return;
      r.views = drawViews(ctx, `${asset.name} v${String(r.version).padStart(2, '0')}`, scale);
      setWork(w, 'validating', 'Em validação', 'qa');
      ctx.touch(projectId, 'work', workId, 'validating');
      runQaOn(ctx, projectId, w, r, w.attempts, (passed) => {
        const end = ctx.project(projectId);
        const done = end.works.find((x) => x.id === workId);
        if (!done) return;
        const route: RouteRef = { area: 'comparador', assetId: done.assetId, workId, revisionId: revision.id };
        if (passed) {
          setWork(done, 'in_review', 'Em revisão', 'qa', { actions: [{ label: 'Comparar versões', command: null, route }] });
          say(ctx, end, { kind: 'handoff', text: `A candidata de "${done.title}" passou pelo QA e espera a sua revisão.`, workId, assetId: done.assetId, route });
        } else {
          const failedRev = end.revisions.find((x) => x.id === revision.id);
          const technical = failedRev?.state === 'qa_error';
          const qaRoute: RouteRef = { area: 'qualidade', assetId: done.assetId, workId, revisionId: revision.id };
          setWork(done, technical ? 'failed' : 'qa_failed', technical ? 'Falha técnica no QA' : 'Reprovado no QA', 'qa', {
            blockReason: technical ? 'O validador terminou com erro. A candidata não foi avaliada.' : 'O QA reprovou uma verificação obrigatória.',
            actions: [{ label: 'Ver laudo', command: null, route: qaRoute }],
          });
          say(ctx, end, { kind: 'status', text: technical ? `O QA de "${done.title}" teve falha técnica. Revalide a candidata.` : `O QA reprovou a candidata de "${done.title}". Veja o laudo.`, workId, assetId: done.assetId, route: qaRoute });
        }
        ctx.touch(projectId, 'work', workId, done.state);
      });
    });
    ctx.touch(projectId, 'revision', rev.id, 'candidate');
  });
  ctx.touch(projectId, 'work', workId, 'running');
  return revision;
}

export interface WorkSpec {
  assetId: string;
  kind: 'create' | 'scale';
  title: string;
  plan: PlanView | null;
  /** Escala: fator aplicado ao alvo. */
  factor?: number | null;
  /** Criação: ficha aprovada. */
  sheetId?: string | null;
  /** Versão de base. Padrão: a versão aprovada atual da peça. */
  baseRevisionId?: string | null;
}

/** Cria o registro do trabalho sem iniciar. `initial` muda o estado de partida (por exemplo, aguardando resposta). */
export function createWork(ctx: Ctx, projectId: string, spec: Omit<WorkSpec, 'kind'> & { kind: WorkView['kind'] }, initial: Partial<WorkView> = {}): WorkView {
  const snapshot = ctx.project(projectId);
  const asset = snapshot.assets.find((a) => a.id === spec.assetId);
  if (!asset) ctx.fail('asset_missing', 'Peça não encontrada.', 'Atualize a tela e tente de novo.');
  const now = ctx.now();
  const work: WorkView = {
    id: ctx.id(),
    assetId: spec.assetId,
    kind: spec.kind,
    title: spec.title,
    state: 'ready',
    stateLabel: 'Na fila',
    agent: 'modelagem',
    blockReason: null,
    actions: [],
    attempts: 0,
    corrections: 0,
    correctionsLeft: 2,
    plan: spec.plan,
    currentRevisionId: null,
    jobIds: [],
    createdAt: now,
    updatedAt: now,
    ...initial,
  };
  snapshot.works.push(work);
  setWorkSpec(ctx, work.id, { factor: spec.factor ?? null, sheetId: spec.sheetId ?? null, baseRevisionId: spec.baseRevisionId ?? asset?.head.approvedRevisionId ?? null });
  return work;
}

/** Guarda os dados que `runAttempt` usa em cada tentativa do trabalho. */
export function setWorkSpec(ctx: Ctx, workId: string, spec: { factor: number | null; sheetId: string | null; baseRevisionId: string | null }): void {
  extra(ctx).specs[workId] = spec;
}

/** Cria um trabalho de modelagem e começa a primeira tentativa (modelagem, vistas, QA, revisão). */
export function startWork(ctx: Ctx, projectId: string, spec: WorkSpec): WorkView {
  const work = createWork(ctx, projectId, spec);
  runAttempt(ctx, projectId, work.id);
  return work;
}

/** Revalida a mesma candidata em novo processo de QA. Devolve o job criado. */
export function revalidate(ctx: Ctx, projectId: string, revisionId: string): JobView {
  const snapshot = ctx.project(projectId);
  const revision = snapshot.revisions.find((r) => r.id === revisionId);
  if (!revision) return ctx.fail('revision_missing', 'Versão não encontrada.', 'Atualize a tela e tente de novo.');
  const work = snapshot.works.find((w) => w.id === revision.workId) ?? null;
  const attempt = snapshot.qaRuns.filter((run) => run.revisionId === revisionId).length + 1;
  if (work) setWork(work, 'validating', 'Em validação', 'qa');
  const job = runQaOn(ctx, projectId, work, revision, attempt, (passed) => {
    const live = ctx.project(projectId);
    const w = live.works.find((x) => x.id === work?.id);
    if (w) {
      const route: RouteRef = { area: passed ? 'comparador' : 'qualidade', assetId: w.assetId, workId: w.id, revisionId };
      if (passed) setWork(w, 'in_review', 'Em revisão', 'qa', { actions: [{ label: 'Comparar versões', command: null, route }] });
      else setWork(w, 'qa_failed', 'Reprovado no QA', 'qa', { blockReason: 'O QA reprovou uma verificação obrigatória.', actions: [{ label: 'Ver laudo', command: null, route }] });
    }
    ctx.touch(projectId, 'revision', revisionId, passed ? 'in_review' : 'qa_failed');
  });
  ctx.touch(projectId, 'job', job.id, 'queued');
  return job;
}

export interface ConceptBatchSpec {
  assetId: string;
  prompt: string;
  negative: string;
  count: number;
  seed: string | null;
  width: number;
  height: number;
  parentConceptId: string | null;
  /** Trabalho de conceito que acompanha o lote, quando o pedido veio do Gestor. */
  workId?: string | null;
}

/** Fecha o trabalho de conceito quando não resta job ativo: com imagem pronta vai à escolha do diretor; sem nenhuma, falha. */
export function settleConceptWork(ctx: Ctx, projectId: string, workId: string | null | undefined): void {
  const snapshot = ctx.state.projects[projectId];
  const work = snapshot?.works.find((w) => w.id === workId);
  if (!snapshot || !work || work.kind !== 'concept' || work.state !== 'running') return;
  const jobs = snapshot.jobs.filter((j) => j.workId === work.id && j.kind === 'concept');
  if (jobs.some((j) => j.status === 'queued' || j.status === 'running')) return;
  const route: RouteRef = { area: 'arte', assetId: work.assetId, workId: work.id };
  if (snapshot.concepts.some((c) => c.state === 'ready' && jobs.some((j) => j.id === c.jobId))) {
    setWork(work, 'in_review', 'Aguardando escolha', 'arte', { actions: [{ label: 'Escolher conceito', command: null, route }] });
    say(ctx, snapshot, { kind: 'handoff', text: `As imagens de "${work.title}" estão prontas. Escolha uma e marque as medidas.`, workId: work.id, assetId: work.assetId, route });
  } else {
    setWork(work, 'failed', 'Falhou', 'arte', { blockReason: 'Nenhuma imagem deste pedido ficou pronta.', actions: [{ label: 'Gerar de novo na Direção de Arte', command: null, route }] });
    say(ctx, snapshot, { kind: 'error', text: `Nenhuma imagem de "${work.title}" ficou pronta. Gere de novo na Direção de Arte.`, workId: work.id, assetId: work.assetId, route });
  }
}

/** Simula um lote de conceitos no ComfyUI. Rejeita quando o conector não está disponível. */
export function startConceptBatch(ctx: Ctx, projectId: string, spec: ConceptBatchSpec): { batchId: string; conceptIds: string[]; jobIds: string[] } {
  const snapshot = ctx.project(projectId);
  const comfy = ctx.state.connectors.find((c) => c.kind === 'comfyui');
  if (!comfy || comfy.status !== 'ok') {
    ctx.fail('comfyui_unavailable', 'O ComfyUI não está disponível.', 'Teste o conector em Conectores, importe uma imagem ou use o esboço geométrico.', true);
  }
  const count = Math.min(4, Math.max(1, Math.round(spec.count)));
  const batchId = ctx.id();
  const conceptIds: string[] = [];
  const jobIds: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const job = addJob(ctx, snapshot, { workId: spec.workId ?? null, assetId: spec.assetId, kind: 'concept', agent: 'arte', label: `Gerar conceito ${index + 1} de ${count}`, attempt: 1 });
    const seed = spec.seed ? String(BigInt(spec.seed) + BigInt(index)) : String(1000 + snapshot.concepts.length);
    const concept: ConceptView = {
      id: ctx.id(),
      assetId: spec.assetId,
      batchId,
      variantIndex: index,
      origin: 'comfyui',
      originLabel: 'Gerada por IA · ComfyUI',
      state: 'queued',
      stateLabel: 'Na fila',
      digest: null,
      width: null,
      height: null,
      seed,
      promptOriginal: spec.prompt,
      promptEffective: [spec.prompt, snapshot.project.style].filter(Boolean).join(', '),
      negative: [spec.negative, snapshot.project.exclusions].filter(Boolean).join(', '),
      provenance: { provedor: 'ComfyUI (simulado pela ponte de teste)', versao: comfy?.version ?? null, checkpoint: snapshot.project.checkpoint ?? comfy?.selectedModel ?? null, grafo: ctx.digest().slice(0, 16), passos: 20, custo: 'desconhecido' },
      error: null,
      jobId: job.id,
      parentConceptId: spec.parentConceptId,
      durationMs: null,
      createdAt: ctx.now(),
    };
    snapshot.concepts.push(concept);
    conceptIds.push(concept.id);
    jobIds.push(job.id);

    ctx.after(150 * index, () => {
      const live = ctx.state.projects[projectId];
      const current = live?.concepts.find((c) => c.id === concept.id);
      const queued = live?.jobs.find((j) => j.id === job.id);
      if (!live || !current || !queued || queued.status !== 'queued') return;
      current.state = 'generating';
      current.stateLabel = 'Gerando';
      runJob(ctx, projectId, job.id, 600, (ok) => {
        const end = ctx.state.projects[projectId];
        const item = end?.concepts.find((c) => c.id === concept.id);
        if (!end || !item) return;
        if (ok) {
          item.state = 'ready';
          item.stateLabel = 'Pronta';
          item.digest = ctx.image(`Conceito ${index + 1}`, { width: spec.width > spec.height ? 512 : 384, height: spec.height > spec.width ? 512 : 384, hue: (28 + index * 70) % 360 });
          item.width = spec.width;
          item.height = spec.height;
          item.durationMs = 600;
        } else {
          item.state = 'failed';
          item.stateLabel = 'Falhou';
          item.error = studioError('comfyui_failed', 'A geração desta imagem falhou.', 'Gere de novo esta variação.', true);
        }
        settleConceptWork(ctx, projectId, spec.workId);
        ctx.touch(projectId, 'concept', concept.id, item.state);
      });
    });
  }
  ctx.touch(projectId, 'concept', batchId, 'queued');
  return { batchId, conceptIds, jobIds };
}
