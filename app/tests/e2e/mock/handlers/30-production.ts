/**
 * Ponte de teste: conectores, fila (cancelar, repetir, revalidar), biblioteca (restaurar, exportar),
 * piloto e diário. Imita o formato do contrato; nada aqui testa serviços ou arquivos de verdade.
 */
import type { ConnectorKind, ConnectorView, DecisionView, ExportView, JobView, PilotPair, PilotRun, PilotView, Snapshot } from '@/bridge/types';
import { controls, defineDeriver, defineHandlers, resolvePick, studioError, type Ctx } from '../core';
import { revalidate, runAttempt, settleConceptWork } from '../pipeline';

// ───────────────────────── Conectores ─────────────────────────

const DEFAULT_ENDPOINT: Record<ConnectorKind, string> = {
  blender: 'blender.exe (detecção automática)',
  comfyui: 'http://127.0.0.1:8188',
  ollama: 'http://127.0.0.1:11434',
};

const WHEN_OK: Record<ConnectorKind, Pick<ConnectorView, 'version' | 'capabilities' | 'models'>> = {
  blender: { version: 'Blender de teste', capabilities: ['Inspecionar cena', 'Aplicar escala em cópia', 'Construir estilingue', 'Renderizar vistas', 'Validar em processo separado'], models: [] },
  comfyui: { version: 'ComfyUI de teste', capabilities: ['Gerar imagens de conceito (texto para imagem)', 'Variações com semente fixa'], models: ['estudio_teste_a.safetensors', 'estudio_teste_b.safetensors'] },
  ollama: { version: 'Ollama de teste', capabilities: ['Planejar pedidos em linguagem natural'], models: ['modelo-teste:7b', 'modelo-teste:3b'] },
};

const WHEN_MISSING: Record<ConnectorKind, Pick<ConnectorView, 'problem' | 'solution' | 'fallbacks'>> = {
  blender: { problem: 'O Blender não foi encontrado.', solution: 'Escolha o executável do Blender e clique em Testar.', fallbacks: ['Conversar com o Gestor e preparar conceitos'] },
  comfyui: { problem: 'Nenhum ComfyUI respondeu neste endereço.', solution: 'Abra o ComfyUI neste computador e clique em Testar.', fallbacks: ['Importar uma imagem como conceito', 'Usar o esboço geométrico (sem IA)'] },
  ollama: { problem: 'Nenhum Ollama respondeu neste endereço.', solution: 'Abra o Ollama neste computador e clique em Testar.', fallbacks: ['Modo guiado (sem LLM)'] },
};

/**
 * "Serviço no ar" do cenário de teste: `__vultorMock.state.extra.services = { comfyui: true }`.
 * Sem valor definido, o teste repete o estado atual do conector.
 */
function serviceUp(ctx: Ctx, connector: ConnectorView): boolean {
  const services = (ctx.state.extra.services ?? {}) as Partial<Record<ConnectorKind, boolean>>;
  return services[connector.kind] ?? connector.status === 'ok';
}

function probe(ctx: Ctx, kind: ConnectorKind): ConnectorView {
  const connector = ctx.state.connectors.find((c) => c.kind === kind);
  if (!connector) return ctx.fail('connector_missing', 'Conector desconhecido.', null);
  if (serviceUp(ctx, connector)) {
    const ok = WHEN_OK[kind];
    const models = connector.models.length ? connector.models : ok.models;
    Object.assign(connector, {
      status: 'ok',
      statusLabel: 'Disponível',
      version: connector.version ?? ok.version,
      capabilities: connector.capabilities.length ? connector.capabilities : ok.capabilities,
      models,
      selectedModel: connector.selectedModel && models.includes(connector.selectedModel) ? connector.selectedModel : (models[0] ?? null),
      problem: null,
      solution: null,
    });
  } else {
    Object.assign(connector, { status: 'missing', statusLabel: 'Não encontrado', version: null, capabilities: [], models: [], ...WHEN_MISSING[kind] });
  }
  connector.lastTestAt = ctx.now();
  return connector;
}

/** Os conectores são do aplicativo: avisa todos os projetos abertos nesta ponte. */
function touchAll(ctx: Ctx, kind: ConnectorKind): void {
  for (const projectId of Object.keys(ctx.state.projects)) ctx.touch(projectId, 'connector', kind, 'changed');
}

// ───────────────────────── Fila ─────────────────────────

function findJob(ctx: Ctx, snapshot: Snapshot, jobId: string): JobView {
  const job = snapshot.jobs.find((j) => j.id === jobId);
  if (!job) return ctx.fail('job_missing', 'Este passo não existe mais.', 'Atualize a tela.');
  return job;
}

function stopJob(ctx: Ctx, snapshot: Snapshot, job: JobView): void {
  Object.assign(job, { status: 'cancelled', statusLabel: 'Cancelado', progressLabel: 'Cancelado', cancellable: false, retryable: job.kind !== 'concept', finishedAt: ctx.now() });
  snapshot.journal.push({
    id: snapshot.journal.length + 1,
    workId: job.workId,
    jobId: job.id,
    step: job.label,
    attempt: job.attempt,
    outcome: 'Cancelado',
    durationMs: null,
    consumption: 'local, sem custo',
    errorCode: 'cancelled',
    detail: 'Cancelado pelo diretor.',
    createdAt: ctx.now(),
  });
  const concept = snapshot.concepts.find((c) => c.jobId === job.id);
  if (concept && (concept.state === 'queued' || concept.state === 'generating')) Object.assign(concept, { state: 'cancelled', stateLabel: 'Cancelada' });
}

function cancelWorkState(ctx: Ctx, snapshot: Snapshot, workId: string | null): void {
  const work = snapshot.works.find((w) => w.id === workId);
  if (!work) return;
  const revision = snapshot.revisions.find((r) => r.id === work.currentRevisionId);
  if (revision && (revision.state === 'building' || revision.state === 'candidate')) Object.assign(revision, { state: 'cancelled', stateLabel: 'Cancelada', canApprove: false });
  Object.assign(work, { state: 'cancelled', stateLabel: 'Cancelado', blockReason: null, actions: [], updatedAt: ctx.now() });
}

// ───────────────────────── Exportação ─────────────────────────

function finishExport(ctx: Ctx, projectId: string, exportId: string): void {
  ctx.after(400, () => {
    const snapshot = ctx.state.projects[projectId];
    const item = snapshot?.exports.find((e) => e.id === exportId);
    if (!snapshot || !item || item.state !== 'pending') return;
    item.finishedAt = ctx.now();
    if (controls.nextOutcome === 'export_fail') {
      controls.nextOutcome = undefined;
      item.state = 'failed';
      item.stateLabel = 'Cópia falhou';
      item.error = studioError('export_copy_failed', 'A cópia para a pasta de destino não terminou.', 'Confira o espaço e o acesso à pasta e use "Repetir cópia".', true);
    } else {
      item.state = 'done';
      item.stateLabel = 'Exportada';
      item.error = null;
      item.manifestHash = snapshot.revisions.find((r) => r.id === item.revisionId)?.manifestHash ?? ctx.digest();
    }
    ctx.touch(projectId, 'export', exportId, item.state);
  });
}

// Exportação que falhou fica como decisão pendente até a cópia ser repetida.
defineDeriver((snapshot) => {
  for (const item of snapshot.exports) {
    if (item.state !== 'failed') continue;
    const revision = snapshot.revisions.find((r) => r.id === item.revisionId);
    const asset = snapshot.assets.find((a) => a.id === revision?.assetId);
    snapshot.decisions.push({
      id: `dec-export-${item.id}`,
      kind: 'export_pending',
      title: `Exportação pendente: ${asset?.name ?? 'peça'} v${String(revision?.version ?? 0).padStart(2, '0')}`,
      detail: item.error?.message ?? 'A cópia não terminou.',
      agent: 'gestor',
      assetId: asset?.id ?? null,
      workId: null,
      route: { area: 'biblioteca', ...(asset ? { assetId: asset.id } : {}) },
    });
  }
});

// ───────────────────────── Piloto ─────────────────────────

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Redução por par = 100 × (direto − estúdio) / direto, com tempo ativo. Mediana dos pares válidos, nunca média. */
function summarize(runs: PilotRun[]): PilotView {
  const pairIds = [...new Set(runs.map((run) => run.pairId))].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  const pairs: PilotPair[] = pairIds.map((pairId) => {
    const direct = runs.filter((run) => run.pairId === pairId && run.mode === 'direto');
    const studio = runs.filter((run) => run.pairId === pairId && run.mode === 'estudio');
    const directSeconds = direct.length === 1 ? direct[0]!.activeSeconds : null;
    const studioSeconds = studio.length === 1 ? studio[0]!.activeSeconds : null;
    let reason: string | null = null;
    if (direct.length > 1 || studio.length > 1) reason = 'Há mais de uma sessão do mesmo modo neste par.';
    else if (!direct.length) reason = 'Falta a sessão do modo direto.';
    else if (!studio.length) reason = 'Falta a sessão do modo estúdio.';
    else if (directSeconds === null || studioSeconds === null) reason = 'Tempo ativo ausente em uma das sessões.';
    else if (directSeconds === 0) reason = 'Tempo ativo do modo direto igual a zero.';
    const valid = reason === null;
    return { pairId, directSeconds, studioSeconds, reductionPct: valid ? (100 * (directSeconds! - studioSeconds!)) / directSeconds! : null, valid, reason };
  });
  const valid = pairs.filter((pair) => pair.valid).map((pair) => pair.reductionPct!);
  const synthetic = runs.some((run) => run.synthetic);
  return {
    runs,
    pairs,
    medianReductionPct: median(valid),
    syntheticOnly: runs.length > 0 && runs.every((run) => run.synthetic),
    note: !runs.length
      ? 'Sem sessões registradas.'
      : synthetic
        ? 'Resumo calculado com sessões marcadas como teste.'
        : valid.length < 3
          ? 'Com menos de três pares válidos o piloto ainda não dá sinal.'
          : 'Um criador e três pares dão só um sinal inicial.',
  };
}

function csvDest(token: string | null, fileName: string): string {
  return `${token ? resolvePick(token) : 'Pasta do projeto\\relatórios'}\\${fileName}`;
}

defineHandlers({
  probe_connector: ({ kind }, ctx) => {
    const connector = probe(ctx, kind);
    touchAll(ctx, kind);
    return connector;
  },

  configure_connector: ({ kind, selectionToken, baseUrl, model }, ctx) => {
    const connector = ctx.state.connectors.find((c) => c.kind === kind);
    if (!connector) return ctx.fail('connector_missing', 'Conector desconhecido.', null);
    if (kind === 'blender') {
      connector.endpoint = selectionToken ? resolvePick(selectionToken) : DEFAULT_ENDPOINT.blender;
    } else {
      const url = (baseUrl ?? '').trim();
      if (url && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?\/?$/.test(url)) {
        ctx.fail('endpoint_not_loopback', 'Só endereços deste computador são aceitos (127.0.0.1 ou localhost).', 'Use, por exemplo, ' + DEFAULT_ENDPOINT[kind] + '.');
      }
      connector.endpoint = url ? url.replace(/\/$/, '') : DEFAULT_ENDPOINT[kind];
      if (model !== null && connector.models.length && !connector.models.includes(model)) {
        ctx.fail('model_missing', `O modelo "${model}" não está instalado neste serviço.`, 'Escolha um dos modelos listados.');
      }
      connector.selectedModel = model;
    }
    probe(ctx, kind);
    touchAll(ctx, kind);
    return connector;
  },

  cancel_job: ({ projectId, jobId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const job = findJob(ctx, snapshot, jobId);
    if (job.status !== 'queued' && job.status !== 'running') ctx.fail('job_not_active', 'Este passo já terminou.', null);
    stopJob(ctx, snapshot, job);
    const work = snapshot.works.find((w) => w.id === job.workId);
    if (work?.kind === 'concept') settleConceptWork(ctx, projectId, work.id);
    else cancelWorkState(ctx, snapshot, job.workId);
    ctx.touch(projectId, 'job', jobId, 'cancelled');
    // No ComfyUI o cancelamento é um pedido: a geração remota pode terminar mesmo assim.
    return { status: job.status, remoteMayFinish: job.kind === 'concept' };
  },

  retry_job: ({ projectId, jobId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const job = findJob(ctx, snapshot, jobId);
    if (!job.retryable) ctx.fail('job_not_retryable', 'Este passo não pode ser repetido.', null);
    const work = snapshot.works.find((w) => w.id === job.workId);
    const before = new Set(snapshot.jobs.map((j) => j.id));
    if ((job.kind === 'qa_scale' || job.kind === 'qa_create') && work?.currentRevisionId) {
      job.retryable = false;
      return { jobId: revalidate(ctx, projectId, work.currentRevisionId).id };
    }
    if (!work || work.kind === 'concept') return ctx.fail('retry_unavailable', 'A ponte de teste só repete passos de trabalhos de modelagem.', null);
    job.retryable = false;
    runAttempt(ctx, projectId, work.id);
    const created = snapshot.jobs.find((j) => !before.has(j.id));
    return { jobId: created?.id ?? jobId };
  },

  retry_work: ({ projectId, workId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const work = snapshot.works.find((w) => w.id === workId);
    if (!work) return ctx.fail('work_missing', 'Este trabalho não existe mais.', 'Atualize a tela.');
    if (work.kind === 'concept') return ctx.fail('retry_unavailable', 'Conceitos são gerados de novo na Direção de Arte.', null);
    if (!['qa_failed', 'failed', 'interrupted', 'cancelled', 'rejected', 'stale'].includes(work.state)) {
      ctx.fail('work_not_retryable', 'Este trabalho não está em um estado que aceita nova tentativa.', null);
    }
    if (work.state === 'qa_failed') {
      if (work.correctionsLeft <= 0) ctx.fail('corrections_exhausted', 'O limite de duas correções deste trabalho foi atingido.', 'Reveja o pedido com o Gestor.');
      work.corrections += 1;
      work.correctionsLeft -= 1;
    }
    for (const job of snapshot.jobs) if (job.workId === workId) job.retryable = false;
    const revision = runAttempt(ctx, projectId, workId);
    return { workId, revisionId: revision?.id ?? null };
  },

  cancel_work: ({ projectId, workId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const work = snapshot.works.find((w) => w.id === workId);
    if (!work) return ctx.fail('work_missing', 'Este trabalho não existe mais.', 'Atualize a tela.');
    for (const job of snapshot.jobs) {
      if (job.workId === workId && (job.status === 'queued' || job.status === 'running')) stopJob(ctx, snapshot, job);
    }
    cancelWorkState(ctx, snapshot, workId);
    ctx.touch(projectId, 'work', workId, 'cancelled');
    return { state: work.state };
  },

  run_qa: ({ projectId, revisionId }, ctx) => ({ jobId: revalidate(ctx, projectId, revisionId).id }),

  get_report: ({ projectId, qaRunId }, ctx) => {
    const run = ctx.project(projectId).qaRuns.find((r) => r.id === qaRunId);
    if (!run) return ctx.fail('report_missing', 'Laudo não encontrado.', 'Atualize a tela.');
    return run;
  },

  restore_revision: ({ projectId, assetId, revisionId, expectedRevision }, ctx) => {
    const snapshot = ctx.project(projectId);
    const asset = snapshot.assets.find((a) => a.id === assetId);
    const revision = snapshot.revisions.find((r) => r.id === revisionId && r.assetId === assetId);
    if (!asset || !revision) return ctx.fail('revision_missing', 'Versão não encontrada nesta peça.', 'Atualize a tela.');
    if (asset.head.lockVersion !== expectedRevision) ctx.fail('stale_revision', 'A peça mudou desde que esta tela foi aberta.', 'Confira a versão atual e tente de novo.', true);
    if (revision.state !== 'approved') ctx.fail('revision_not_approved', 'Só versões aprovadas podem ser restauradas.', null);
    if (asset.head.approvedRevisionId === revisionId) ctx.fail('already_current', 'Esta já é a versão atual.', null);
    for (const item of snapshot.revisions) if (item.assetId === assetId) item.isCurrent = item.id === revisionId;
    asset.head = { ...asset.head, approvedRevisionId: revisionId, lockVersion: asset.head.lockVersion + 1 };
    asset.thumbDigest = revision.views.camera ?? asset.thumbDigest;
    asset.updatedAt = ctx.now();
    const decision: DecisionView = {
      id: ctx.id(),
      assetId,
      revisionId,
      sheetId: null,
      kind: 'restore',
      kindLabel: 'Restaurada como versão atual',
      comment: '',
      region: null,
      actor: 'Diretor',
      createdAt: ctx.now(),
    };
    snapshot.history.push(decision);
    ctx.touch(projectId, 'asset', assetId, 'restored');
    return { decision, head: asset.head };
  },

  export_release: ({ projectId, revisionId, selectionToken }, ctx) => {
    const snapshot = ctx.project(projectId);
    const revision = snapshot.revisions.find((r) => r.id === revisionId);
    const asset = snapshot.assets.find((a) => a.id === revision?.assetId);
    if (!revision || !asset) return ctx.fail('revision_missing', 'Versão não encontrada.', 'Atualize a tela.');
    if (revision.state !== 'approved') ctx.fail('revision_not_approved', 'Só versões aprovadas podem ser exportadas.', 'Aprove a versão no comparador antes de exportar.');
    const base = selectionToken ? resolvePick(selectionToken) : (snapshot.project.exportDirLabel ?? 'Pasta padrão de exportações');
    const folder = `${asset.name.replace(/[^\p{L}\p{N}]+/gu, '_')}_v${String(revision.version).padStart(2, '0')}_${snapshot.exports.length + 1}`;
    const item: ExportView = {
      id: ctx.id(),
      revisionId,
      state: 'pending',
      stateLabel: 'Copiando',
      destLabel: `${base}\\${folder}`,
      manifestHash: null,
      error: null,
      createdAt: ctx.now(),
      finishedAt: null,
    };
    snapshot.exports.push(item);
    finishExport(ctx, projectId, item.id);
    ctx.touch(projectId, 'export', item.id, 'pending');
    return item;
  },

  retry_export: ({ projectId, exportId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const item = snapshot.exports.find((e) => e.id === exportId);
    if (!item) return ctx.fail('export_missing', 'Exportação não encontrada.', 'Atualize a tela.');
    if (item.state !== 'failed') ctx.fail('export_not_failed', 'Esta exportação não precisa ser repetida.', null);
    Object.assign(item, { state: 'pending', stateLabel: 'Copiando', error: null, finishedAt: null });
    finishExport(ctx, projectId, item.id);
    ctx.touch(projectId, 'export', item.id, 'pending');
    return item;
  },

  save_pilot_run: ({ projectId, run }, ctx) => {
    const snapshot = ctx.project(projectId);
    if (!run.pairId.trim()) ctx.fail('pair_required', 'Informe o par desta sessão.', 'Use o mesmo identificador nas duas sessões do par.');
    if (run.activeSeconds !== null && run.activeSeconds < 0) ctx.fail('time_invalid', 'O tempo ativo não pode ser negativo.', null);
    const runs = snapshot.pilot.runs;
    const existing = run.id ? runs.find((r) => r.id === run.id) : undefined;
    if (run.id && !existing) ctx.fail('run_missing', 'Esta sessão não existe mais.', 'Atualize a tela.');
    const saved: PilotRun = { ...run, pairId: run.pairId.trim(), id: existing?.id ?? ctx.id(), createdAt: existing?.createdAt ?? ctx.now() };
    snapshot.pilot = summarize(existing ? runs.map((r) => (r.id === saved.id ? saved : r)) : [...runs, saved]);
    ctx.touch(projectId, 'pilot', saved.id, 'saved');
    return saved;
  },

  delete_pilot_run: ({ projectId, runId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const rest = snapshot.pilot.runs.filter((r) => r.id !== runId);
    const removed = rest.length < snapshot.pilot.runs.length;
    if (removed) {
      snapshot.pilot = summarize(rest);
      ctx.touch(projectId, 'pilot', runId, 'removed');
    }
    return { removed };
  },

  export_pilot_csv: ({ projectId, selectionToken }, ctx) => {
    const snapshot = ctx.project(projectId);
    if (!snapshot.pilot.runs.length) ctx.fail('pilot_empty', 'Não há sessões do piloto para exportar.', 'Registre uma sessão primeiro.');
    return { destLabel: csvDest(selectionToken, 'piloto.csv'), rows: snapshot.pilot.runs.length };
  },

  export_journal_csv: ({ projectId, selectionToken }, ctx) => {
    const snapshot = ctx.project(projectId);
    if (!snapshot.journal.length) ctx.fail('journal_empty', 'O diário deste projeto ainda está vazio.', null);
    return { destLabel: csvDest(selectionToken, 'diario.csv'), rows: snapshot.journal.length };
  },
});
