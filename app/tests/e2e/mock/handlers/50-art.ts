/**
 * Ponte de teste: Direção de Arte.
 *
 * Espelha `src-tauri/src/commands/art.rs` e a criação e o renome de peça de `commands/assets.rs`, para o
 * Playwright dirigir a tela de Arte sem núcleo, ComfyUI nem Blender. Não gera imagem real e não é evidência
 * de integração. As regras da ficha (formato, medidas derivadas, pendências) ficam em
 * `tests/unit/helpers/artCoreMirror.ts`, onde os testes unitários conferem os valores de referência.
 *
 * O lote de imagens roda em `pipeline.ts` (`startConceptBatch`). O `defineDeriver` no fim deste arquivo leva
 * o que o lote pedido por aqui devolve para o formato do núcleo: rótulos, proveniência e imagem no tamanho pedido.
 *
 * Cenário "o ComfyUI parou depois do último teste": `__vultorMock.state.extra.services = { comfyui: false }`
 * com o conector ainda marcado como disponível. A geração falha com `comfy_unreachable`, como no núcleo.
 *
 * Diferença conhecida: `retry_job` de imagem não é simulado (o comando é de `30-production.ts`, que só
 * repete passos de modelagem). Na ponte, a tela repete uma imagem pedindo nova geração com a mesma semente.
 */
import type { ActionRef, AssetView, ConceptView, PlanView, RouteRef, SheetView, Snapshot, WorkState, WorkView } from '@/bridge/types';
import { ctx as mockCtx, defineDeriver, defineHandlers, resolvePick, type Ctx } from '../core';
import { createWork, say, startConceptBatch, startWork } from '../pipeline';
import { checkText, deriveSheet, isHexColor, joinParts, MATERIAL_ORDER, missingOf, RECIPE_SLINGSHOT, validateShape } from '../../../unit/helpers/artCoreMirror';

const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 32_000_000;
const SEED_MAX = 18446744073709551615n;

const ORIGIN_LABELS: Record<ConceptView['origin'], string> = {
  comfyui: 'Gerada por IA · ComfyUI local',
  import: 'Importada · sem IA',
  sketch: 'Esboço geométrico · sem IA',
};

const WORK_LABELS: Partial<Record<WorkState, string>> = { running: 'Em produção', in_review: 'Em revisão', approved: 'Aprovado', blocked: 'Bloqueado', failed: 'Falha técnica' };

interface BatchMeta {
  width: number;
  height: number;
  checkpoint: string;
  version: string | null;
  graph: string;
}

interface ArtExtra {
  /** Lotes pedidos por este arquivo, com o que o núcleo guarda em `concept_batches.params`. */
  batches: Record<string, BatchMeta>;
}

function extra(ctx: Ctx): ArtExtra {
  return (ctx.state.extra.art ??= { batches: {} }) as ArtExtra;
}

function notFound(ctx: Ctx, what: string): never {
  return ctx.fail('not_found', `${what} não encontrado neste projeto.`);
}

function invalid(ctx: Ctx, message: string, action: string | null = null): never {
  return ctx.fail('invalid_input', message, action);
}

function findAsset(ctx: Ctx, snapshot: Snapshot, assetId: string): AssetView {
  return snapshot.assets.find((asset) => asset.id === assetId) ?? notFound(ctx, 'Peça');
}

function checkName(ctx: Ctx, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return invalid(ctx, 'Nome da peça não pode ficar vazio.');
  if (/\p{Cc}/u.test(trimmed)) return invalid(ctx, 'Nome da peça contém caracteres de controle.');
  const refused = checkText('Nome da peça', trimmed, 80);
  if (refused) return invalid(ctx, refused.message, refused.action);
  return trimmed;
}

/** Miniatura da peça sem versão aprovada: a imagem da ficha ativa, senão a opção pronta mais recente. */
function refreshThumb(snapshot: Snapshot, asset: AssetView): void {
  if (asset.head.approvedRevisionId) return;
  const sheet = snapshot.sheets.find((item) => item.id === asset.head.activeSheetId);
  const concept = [...snapshot.concepts].reverse().find((item) => item.assetId === asset.id && item.state === 'ready');
  asset.thumbDigest = sheet?.imageDigest ?? concept?.digest ?? asset.thumbDigest;
}

// ───────────────────────── Trabalho de arte da peça ─────────────────────────

function conceptWork(snapshot: Snapshot, assetId: string): WorkView | null {
  return snapshot.works.filter((work) => work.assetId === assetId && work.kind === 'concept').at(-1) ?? null;
}

function conceptActions(work: WorkView): ActionRef[] {
  const route: RouteRef = { area: 'arte', assetId: work.assetId, workId: work.id };
  if (work.state === 'in_review') return [{ label: 'Escolher e marcar o conceito', command: null, route }];
  if (work.state === 'blocked' || work.state === 'failed') {
    return [
      { label: 'Importar referência ou esboçar em Arte', command: null, route },
      { label: 'Testar o ComfyUI em Conectores', command: null, route: { area: 'conectores' } },
    ];
  }
  return [{ label: 'Abrir em Arte', command: null, route }];
}

/** Recalcula o estado do trabalho de arte a partir das opções, das fichas e do que impede a geração (`sync_concept_work`). */
function syncConceptWork(ctx: Ctx, projectId: string, assetId: string, blocked: string | null = null): WorkView | null {
  const snapshot = ctx.project(projectId);
  const asset = findAsset(ctx, snapshot, assetId);
  const concepts = snapshot.concepts.filter((concept) => concept.assetId === assetId);
  const active = concepts.some((concept) => concept.state === 'queued' || concept.state === 'generating');
  const ready = concepts.some((concept) => concept.state === 'ready');
  const drafts = snapshot.sheets.some((sheet) => sheet.assetId === assetId && sheet.state === 'draft');
  let state: WorkState;
  let reason: string | null = null;
  if (active) state = 'running';
  else if (drafts) state = 'in_review';
  else if (asset.head.activeSheetId) state = 'approved';
  else if (ready) state = 'in_review';
  else if (blocked) {
    state = 'blocked';
    reason = blocked;
  } else if (concepts.length) {
    const last = [...concepts].reverse().find((concept) => concept.error);
    state = 'failed';
    reason = `Nenhuma imagem ficou pronta. ${last?.error?.message ?? 'As imagens não foram concluídas.'}`;
  } else {
    // Sem opção e sem impedimento novo: o que estava registrado continua valendo.
    return conceptWork(snapshot, assetId);
  }
  const work = conceptWork(snapshot, assetId) ?? createWork(ctx, projectId, { assetId, kind: 'concept', title: `Conceito de “${asset.name}”`, plan: null }, { agent: 'arte' });
  if (work.state !== state || (work.blockReason ?? '') !== (reason ?? '')) {
    Object.assign(work, { state, stateLabel: WORK_LABELS[state] ?? state, agent: 'arte', blockReason: reason, updatedAt: ctx.now() });
  }
  work.actions = conceptActions(work);
  return work;
}

/** Deixa o impedimento registrado no trabalho de arte e rejeita o comando com o mesmo erro. */
function block(ctx: Ctx, projectId: string, assetId: string, code: string, message: string, action: string): never {
  const work = syncConceptWork(ctx, projectId, assetId, `${message} ${action}`.trim());
  ctx.touch(projectId, 'work', work?.id ?? assetId, work?.state ?? 'blocked');
  return ctx.fail(code, message, action);
}

/** Checkpoint usado pelo lote: escolha do projeto, senão a do conector, senão o único instalado (`resolve_checkpoint`). */
function resolveCheckpoint(choice: string | null, installed: string[]): { name: string } | { code: string; message: string; action: string } {
  if (!installed.length) {
    return {
      code: 'checkpoint_missing',
      message: 'O ComfyUI local não tem nenhum checkpoint instalado.',
      action: 'Instale um checkpoint pelo próprio ComfyUI. O VultorStudio não baixa pesos. Enquanto isso, importe uma referência ou use o esboço geométrico.',
    };
  }
  const chosen = choice?.trim() || null;
  if (chosen) {
    if (installed.includes(chosen)) return { name: chosen };
    return { code: 'checkpoint_missing', message: `O checkpoint “${chosen}” não está instalado no ComfyUI local.`, action: 'Escolha um checkpoint instalado em Conectores ou nas configurações do projeto.' };
  }
  if (installed.length === 1) return { name: installed[0]! };
  return { code: 'checkpoint_required', message: `Há ${installed.length} checkpoints instalados e nenhum foi escolhido.`, action: 'Escolha o checkpoint em Conectores ou nas configurações do projeto.' };
}

// ───────────────────────── Imagens recebidas ─────────────────────────

interface Decoded {
  digest: string;
  width: number;
  height: number;
  mime: string;
  bytes: number;
}

function sniff(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | 'other' | null {
  const at = (offset: number, ...signature: number[]) => signature.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (at(0, 0x47, 0x49, 0x46, 0x38) || at(0, 0x42, 0x4d)) return 'other';
  return null;
}

/** Valida a imagem pelo conteúdo decodificado, nunca pelo nome, e guarda os bytes como vieram. */
async function decodeImage(ctx: Ctx, base64: string): Promise<Decoded> {
  if (base64.length > Math.floor(MAX_IMAGE_BYTES / 3) * 4 + 8) return ctx.fail('file_too_large', 'O arquivo passa do limite aceito.', 'Use um arquivo menor. O rascunho foi preservado.');
  const text = base64.trim();
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    return invalid(ctx, 'Conteúdo do arquivo inválido.');
  }
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  const bad = (why: string): never => ctx.fail('image_invalid', `Imagem recusada: ${why}.`, 'Use PNG, JPEG ou WebP íntegro de até 32 MiB e 32 megapixels.');
  if (bytes.length > MAX_IMAGE_BYTES) return ctx.fail('file_too_large', 'A imagem passa de 32 MiB.', 'Use uma imagem menor.');
  const mime = sniff(bytes);
  if (mime === null) return bad('formato desconhecido');
  if (mime === 'other') return bad('formato não suportado');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  } catch {
    return bad('arquivo truncado ou corrompido');
  }
  const { width, height } = bitmap;
  bitmap.close();
  if (!width || !height || width * height > MAX_IMAGE_PIXELS) return bad('dimensões fora do limite de 32 megapixels');
  return { digest: ctx.storeDataUrl(`data:${mime};base64,${text}`), width, height, mime, bytes: bytes.length };
}

/** Nome de exibição: só o último trecho, sem caracteres de controle, até 120 caracteres. */
function displayName(raw: string, fallback: string): string {
  const last = raw.split(/[/\\]/).at(-1) ?? '';
  const clean = [...last.replace(/\p{Cc}/gu, '')].slice(0, 120).join('').trim();
  return clean || fallback;
}

function addReadyConcept(ctx: Ctx, projectId: string, asset: AssetView, origin: 'import' | 'sketch', image: Decoded, details: Record<string, unknown>): ConceptView {
  const snapshot = ctx.project(projectId);
  const now = ctx.now();
  // O núcleo grava também booleano (`ai`) e objeto (`colors`) na proveniência, fora do tipo do contrato.
  const provenance: Record<string, unknown> = { ...details, imageSha256: image.digest, bytes: image.bytes, mime: image.mime, width: image.width, height: image.height, cost: 'nenhum', createdAt: now };
  const concept: ConceptView = {
    id: ctx.id(),
    assetId: asset.id,
    batchId: null,
    variantIndex: snapshot.concepts.filter((item) => item.assetId === asset.id && item.origin === origin).length,
    origin,
    originLabel: ORIGIN_LABELS[origin],
    state: 'ready',
    stateLabel: 'Disponível',
    digest: image.digest,
    width: image.width,
    height: image.height,
    seed: null,
    promptOriginal: '',
    promptEffective: '',
    negative: '',
    provenance: provenance as ConceptView['provenance'],
    error: null,
    jobId: null,
    parentConceptId: null,
    durationMs: null,
    createdAt: now,
  };
  snapshot.concepts.push(concept);
  refreshThumb(snapshot, asset);
  syncConceptWork(ctx, projectId, asset.id);
  ctx.touch(projectId, 'concept', concept.id, 'ready');
  return concept;
}

// ───────────────────────── Ficha e aprovação ─────────────────────────

function refreshSheet(sheet: SheetView): void {
  sheet.derived = deriveSheet(sheet.payload);
  sheet.missing = missingOf(sheet.payload);
}

/** Trabalho de criação mais recente que partiu desta ficha. */
function workOfSheet(ctx: Ctx, snapshot: Snapshot, sheetId: string): string | null {
  const specs = (ctx.state.extra.pipeline as { specs?: Record<string, { sheetId: string | null }> } | undefined)?.specs ?? {};
  return snapshot.works.filter((work) => work.kind === 'create' && specs[work.id]?.sheetId === sheetId).at(-1)?.id ?? null;
}

/** Tentativas de criação feitas com o conceito anterior deixam de valer (`stale_pending`). */
function stalePendingCreates(ctx: Ctx, snapshot: Snapshot, assetId: string): void {
  const reason = 'O conceito aprovado desta peça mudou. Esta tentativa usou a ficha anterior.';
  const now = ctx.now();
  for (const revision of snapshot.revisions) {
    if (revision.assetId !== assetId || revision.kind !== 'create' || !['building', 'candidate', 'qa_failed', 'qa_error', 'in_review'].includes(revision.state)) continue;
    Object.assign(revision, { state: 'stale', stateLabel: 'Desatualizada', staleReason: reason, canApprove: false });
    const work = snapshot.works.find((item) => item.id === revision.workId);
    if (!work) continue;
    if (work.state !== 'approved' && work.state !== 'cancelled') Object.assign(work, { state: 'stale', stateLabel: 'Desatualizado', blockReason: reason, actions: [], updatedAt: now });
    for (const job of snapshot.jobs) {
      if (job.workId === work.id && (job.status === 'queued' || job.status === 'running')) {
        Object.assign(job, { status: 'cancelled', statusLabel: 'Cancelado', progressLabel: 'Cancelado', cancellable: false, retryable: false, finishedAt: now });
      }
    }
  }
}

function mm(value: number): string {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
}

function buildPlan(ctx: Ctx, asset: AssetView, sheet: SheetView): PlanView {
  return {
    id: ctx.id(),
    provider: 'guided',
    model: null,
    intent: 'build_slingshot',
    interpretation: `@Atlas constrói “${asset.name}” a partir da ficha aprovada r${sheet.revision}: altura ${mm(sheet.payload.heightMm ?? 0)} mm, vão de ${mm(sheet.derived?.spanMm ?? 0)} mm entre as pontas e as cinco cores marcadas. Verso, profundidade e espessuras são estimados.`,
    operation: 'Construção paramétrica da família estilingue no Blender',
    agents: ['modelagem', 'qa'],
    assetId: asset.id,
    target: null,
    anchor: null,
    factor: null,
    count: null,
    prompt: null,
    invariants: ['Imagem, medidas e cores da ficha aprovada', 'Hash do pacote aprovado', 'Versão atual da biblioteca até a sua decisão'],
    tests: [],
    steps: [
      { agent: 'modelagem', label: 'Atlas constrói o estilingue com partes editáveis e a malha de entrega' },
      { agent: 'modelagem', label: 'Atlas renderiza frente, lado e ¾ em material e em cinza' },
      { agent: 'qa', label: 'Vega reabre o fonte e o GLB em outro processo e mede cada regra' },
      { agent: 'gestor', label: 'Você compara conceito, modelo e medidas e decide' },
    ],
    reference: { sheetId: sheet.id, conceptId: sheet.conceptId, baseRevisionId: asset.head.approvedRevisionId, sourceDigest: sheet.imageDigest },
    warnings: ['A ficha tem só a vista frontal: verso, profundidade e espessuras são estimados.'],
  };
}

// ───────────────────────── Comandos ─────────────────────────

defineHandlers({
  create_asset: ({ projectId, name, family }, ctx) => {
    const snapshot = ctx.project(projectId);
    const clean = checkName(ctx, name);
    if (family !== 'slingshot' && family !== 'generic') return invalid(ctx, 'Família de peça desconhecida.');
    const now = ctx.now();
    const asset: AssetView = {
      id: ctx.id(),
      name: clean,
      family,
      origin: 'created',
      originNote: '',
      sourceName: null,
      sourceDigest: null,
      inspectionState: 'none',
      inspection: null,
      target: null,
      anchor: null,
      head: { activeSheetId: null, approvedRevisionId: null, versionCounter: 0, lockVersion: 0 },
      thumbDigest: null,
      createdAt: now,
      updatedAt: now,
    };
    snapshot.assets.push(asset);
    ctx.touch(projectId, 'asset', asset.id, 'created');
    return asset;
  },

  rename_asset: ({ projectId, assetId, name }, ctx) => {
    const snapshot = ctx.project(projectId);
    const clean = checkName(ctx, name);
    const asset = findAsset(ctx, snapshot, assetId);
    asset.name = clean;
    asset.updatedAt = ctx.now();
    ctx.touch(projectId, 'asset', assetId, 'renamed');
    return asset;
  },

  generate_concepts: ({ projectId, assetId, prompt, negative, count, seed, width, height, parentConceptId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const refused = checkText('Prompt', prompt, 2000) ?? checkText('Prompt negativo', negative, 1000);
    if (refused) return invalid(ctx, refused.message, refused.action);
    if (!prompt.trim()) return invalid(ctx, 'Descreva a peça antes de gerar.');
    if (!Number.isInteger(count) || count < 1 || count > 4) return invalid(ctx, 'A quantidade precisa ficar entre 1 e 4 imagens.');
    const sideOk = (value: number) => Number.isInteger(value) && value >= 256 && value <= 2048 && value % 8 === 0;
    if (!sideOk(width) || !sideOk(height)) return invalid(ctx, 'Largura e altura precisam ser múltiplos de 8 entre 256 e 2048 px.');
    const fixedSeed = (seed ?? '').trim();
    if (fixedSeed && (!/^\d{1,20}$/.test(fixedSeed) || BigInt(fixedSeed) > SEED_MAX)) return invalid(ctx, 'A semente precisa ser um número inteiro sem sinal.');
    findAsset(ctx, snapshot, assetId);
    if (parentConceptId && snapshot.concepts.find((concept) => concept.id === parentConceptId)?.assetId !== assetId) return notFound(ctx, 'Conceito');

    // O núcleo sonda o servidor de verdade a cada pedido: o último teste do conector não basta.
    const comfy = ctx.state.connectors.find((connector) => connector.kind === 'comfyui');
    const services = (ctx.state.extra.services ?? {}) as { comfyui?: boolean };
    if (!comfy || comfy.status !== 'ok' || services.comfyui === false) {
      return block(
        ctx,
        projectId,
        assetId,
        'comfy_unreachable',
        `O ComfyUI não respondeu em ${comfy?.endpoint ?? 'http://127.0.0.1:8188'}.`,
        'Inicie o ComfyUI local e teste em Conectores. Sem ele, use “Importar referência” ou “Esboço geométrico”.',
      );
    }
    const checkpoint = resolveCheckpoint(snapshot.project.checkpoint ?? comfy.selectedModel, comfy.models);
    if ('code' in checkpoint) return block(ctx, projectId, assetId, checkpoint.code, checkpoint.message, checkpoint.action);

    const work = conceptWork(snapshot, assetId) ?? createWork(ctx, projectId, { assetId, kind: 'concept', title: `Conceito de “${findAsset(ctx, snapshot, assetId).name}”`, plan: null }, { agent: 'arte' });
    Object.assign(work, { state: 'running', stateLabel: WORK_LABELS.running, agent: 'arte', blockReason: null, updatedAt: ctx.now() });
    work.actions = conceptActions(work);

    const promptOriginal = prompt.trim();
    const made = startConceptBatch(ctx, projectId, { assetId, prompt: promptOriginal, negative, count, seed: fixedSeed || null, width, height, parentConceptId, workId: work.id });
    extra(ctx).batches[made.batchId] = { width, height, checkpoint: checkpoint.name, version: comfy.version, graph: ctx.digest() };
    const promptEffective = joinParts([promptOriginal, snapshot.project.style]);
    const negativeEffective = joinParts([negative, snapshot.project.exclusions]);
    for (const concept of snapshot.concepts) {
      if (!made.conceptIds.includes(concept.id)) continue;
      // Até a imagem ficar pronta o núcleo não tem proveniência para mostrar.
      Object.assign(concept, { originLabel: ORIGIN_LABELS.comfyui, promptOriginal, promptEffective, negative: negativeEffective, provenance: {} });
    }
    return made;
  },

  list_concepts: ({ projectId, assetId }, ctx) => {
    const snapshot = ctx.project(projectId);
    findAsset(ctx, snapshot, assetId);
    return snapshot.concepts.filter((concept) => concept.assetId === assetId);
  },

  import_concept: async ({ projectId, assetId, selectionToken, name, dataBase64 }, ctx) => {
    const asset = findAsset(ctx, ctx.project(projectId), assetId);
    let image: Decoded;
    let fileName: string;
    if (selectionToken !== null && dataBase64 === null) {
      // A caixa nativa simulada não lê arquivo: entra uma imagem de teste desenhada, com o nome escolhido.
      fileName = resolvePick(selectionToken);
      delete (ctx.state.extra.picks as Record<string, string>)[selectionToken];
      image = { digest: ctx.image('Referência importada', { width: 768, height: 768, hue: 205 }), width: 768, height: 768, mime: 'image/png', bytes: 1024 };
    } else if (selectionToken === null && dataBase64 !== null) {
      image = await decodeImage(ctx, dataBase64);
      fileName = name ?? '';
    } else {
      return invalid(ctx, 'Envie a imagem por seleção de arquivo ou por conteúdo, não os dois.');
    }
    const shown = displayName(name?.trim() ? name : fileName, 'imagem importada');
    return addReadyConcept(ctx, projectId, asset, 'import', image, { origin: 'importação', provider: 'arquivo local', fileName: shown, ai: false });
  },

  save_sketch: async ({ projectId, assetId, params, pngBase64 }, ctx) => {
    if (!['y_slingshot', 'disc', 'bar'].includes(params.shape)) {
      return ctx.fail('capability_limit', 'O esboço geométrico só conhece três formas: estilingue em Y, disco e barra.', 'Escolha uma das formas ou importe uma referência.');
    }
    if (!(Number.isFinite(params.widthPct) && params.widthPct >= 1 && params.widthPct <= 100)) return invalid(ctx, 'A largura do esboço precisa ficar entre 1% e 100%.');
    const note = checkText('Nota do esboço', params.note, 300);
    if (note) return invalid(ctx, note.message, note.action);
    for (const [key, color] of Object.entries(params.colors)) {
      if (!(MATERIAL_ORDER as string[]).includes(key) || !isHexColor(color)) return invalid(ctx, 'Cor do esboço fora do formato #RRGGBB ou material desconhecido.');
    }
    const asset = findAsset(ctx, ctx.project(projectId), assetId);
    const image = await decodeImage(ctx, pngBase64);
    if (image.mime !== 'image/png' || image.width > 2048 || image.height > 2048 || image.width < 64 || image.height < 64) {
      delete ctx.state.blobs[image.digest];
      return invalid(ctx, 'O esboço precisa ser um PNG entre 64 e 2048 px de lado.');
    }
    return addReadyConcept(ctx, projectId, asset, 'sketch', image, { origin: 'esboço geométrico', provider: 'editor local', ai: false, shape: params.shape, widthPct: params.widthPct, colors: params.colors, note: params.note.trim() });
  },

  save_markup: ({ projectId, assetId, conceptId, sheetId, expectedRevision, payload }, ctx) => {
    const snapshot = ctx.project(projectId);
    const asset = findAsset(ctx, snapshot, assetId);
    const concept = snapshot.concepts.find((item) => item.id === conceptId) ?? notFound(ctx, 'Conceito');
    if (!concept.digest || !concept.width || !concept.height || concept.assetId !== assetId || concept.state !== 'ready') {
      return ctx.fail('concept_not_ready', 'Esta opção ainda não tem imagem pronta para marcar.');
    }
    const refused = validateShape(payload, concept.width, concept.height, asset.family === 'slingshot');
    if (refused) return invalid(ctx, refused.message, refused.action);
    const now = ctx.now();
    const stored = structuredClone(payload);
    let sheet: SheetView;
    if (sheetId !== null) {
      const current = snapshot.sheets.find((item) => item.id === sheetId);
      if (!current || current.assetId !== assetId) return notFound(ctx, 'Ficha');
      if (current.state !== 'draft') {
        return ctx.fail('sheet_locked', 'Esta ficha já foi fechada e não pode ser alterada.', 'Crie uma nova revisão. A ficha aprovada continua valendo até a nova ser aprovada.');
      }
      if (current.lockVersion !== expectedRevision) {
        return ctx.fail('conflict', 'A ficha mudou desde que esta tela foi carregada. Sua edição não foi gravada.', 'Recarregue o estado e tente de novo.');
      }
      Object.assign(current, { payload: stored, conceptId, imageDigest: concept.digest, lockVersion: current.lockVersion + 1, updatedAt: now });
      sheet = current;
    } else {
      // Nova revisão: os rascunhos anteriores saem de cena; a ficha aprovada continua ativa.
      for (const old of snapshot.sheets) {
        if (old.assetId === assetId && old.state === 'draft') Object.assign(old, { state: 'superseded', stateLabel: 'Substituída', lockVersion: old.lockVersion + 1, updatedAt: now });
      }
      sheet = {
        id: ctx.id(),
        assetId,
        revision: Math.max(0, ...snapshot.sheets.filter((item) => item.assetId === assetId).map((item) => item.revision)) + 1,
        conceptId,
        state: 'draft',
        stateLabel: 'Rascunho',
        payload: stored,
        imageDigest: concept.digest,
        packageHash: null,
        derived: null,
        missing: [],
        author: 'diretor',
        lockVersion: 0,
        createdAt: now,
        updatedAt: now,
        approvedAt: null,
      };
      snapshot.sheets.push(sheet);
    }
    refreshSheet(sheet);
    syncConceptWork(ctx, projectId, assetId);
    ctx.touch(projectId, 'sheet', sheet.id, 'draft');
    return sheet;
  },

  approve_concept: ({ projectId, assetId, sheetId, expectedRevision }, ctx) => {
    const snapshot = ctx.project(projectId);
    const current = snapshot.sheets.find((item) => item.id === sheetId);
    if (!current || current.assetId !== assetId) return notFound(ctx, 'Ficha');
    const asset = findAsset(ctx, snapshot, assetId);
    // Repetir a aprovação da ficha ativa devolve o mesmo resultado, sem criar outro trabalho.
    if (current.state === 'approved' && asset.head.activeSheetId === current.id) return { sheet: current, workId: workOfSheet(ctx, snapshot, current.id) };
    if (current.state !== 'draft') return ctx.fail('sheet_locked', 'Esta ficha foi substituída por uma revisão mais nova.', 'Abra a revisão atual em Arte.');
    if (current.lockVersion !== expectedRevision) return ctx.fail('conflict', 'A ficha mudou desde que esta tela foi carregada. Nada foi aprovado.', 'Recarregue o estado e tente de novo.');
    const first = missingOf(current.payload)[0];
    if (first) return ctx.fail('sheet_incomplete', `A ficha ainda não pode ser aprovada. ${first.message}`, 'Complete as pendências listadas em Arte.');
    const concept = snapshot.concepts.find((item) => item.id === current.conceptId);
    if (!concept || concept.digest !== current.imageDigest || concept.assetId !== assetId) {
      return ctx.fail('integrity_mismatch', 'A imagem da ficha não corresponde mais à opção escolhida.', 'Escolha a opção de novo e salve a ficha.');
    }

    const now = ctx.now();
    const packageHash = ctx.digest();
    for (const old of snapshot.sheets) {
      if (old.assetId === assetId && old.state === 'approved') Object.assign(old, { state: 'superseded', stateLabel: 'Substituída', lockVersion: old.lockVersion + 1, updatedAt: now });
    }
    Object.assign(current, { state: 'approved', stateLabel: 'Aprovada', packageHash, approvedAt: now, lockVersion: current.lockVersion + 1, updatedAt: now });
    refreshSheet(current);
    asset.head.activeSheetId = current.id;
    asset.head.lockVersion += 1;
    asset.updatedAt = now;
    refreshThumb(snapshot, asset);
    snapshot.history.push({ id: ctx.id(), assetId, revisionId: null, sheetId: current.id, kind: 'approve_concept', kindLabel: 'Conceito aprovado', comment: '', region: null, actor: 'diretor', createdAt: now });
    stalePendingCreates(ctx, snapshot, assetId);
    syncConceptWork(ctx, projectId, assetId);

    let workId: string | null = null;
    if (asset.family === 'slingshot' && current.payload.recipe === RECIPE_SLINGSHOT) {
      const plan = buildPlan(ctx, asset, current);
      const work = startWork(ctx, projectId, { assetId, kind: 'create', title: `Criação de “${asset.name}” a partir da ficha r${current.revision}`, plan, sheetId: current.id });
      workId = work.id;
      say(ctx, snapshot, {
        kind: 'handoff',
        text: `Recebi o conceito aprovado de “${asset.name}” (ficha r${current.revision}, pacote ${packageHash.slice(0, 12)}…) e passei para @Atlas com a mesma imagem, medidas e cores. ${plan.interpretation}`,
        plan,
        workId,
        assetId,
        route: { area: 'modelagem', assetId, workId, ...(work.currentRevisionId ? { revisionId: work.currentRevisionId } : {}) },
      });
    } else {
      say(ctx, snapshot, {
        kind: 'limit',
        text: `Conceito de “${asset.name}” aprovado e guardado como referência (ficha r${current.revision}). Atlas, nesta versão, só constrói a família estilingue: esta peça não segue para a Modelagem e nenhum modelo foi criado.`,
        assetId,
        route: { area: 'arte', assetId },
      });
    }
    ctx.touch(projectId, 'sheet', current.id, 'approved');
    return { sheet: current, workId };
  },
});

// ───────────────────────── Formato do núcleo para o que o lote simulado devolve ─────────────────────────

defineDeriver((snapshot) => {
  const batches = (mockCtx.state.extra.art as ArtExtra | undefined)?.batches ?? {};
  for (const concept of snapshot.concepts) {
    if (concept.origin !== 'comfyui') continue;
    // Página recarregada no meio da geração: o passo fica interrompido e a opção acompanha.
    if ((concept.state === 'queued' || concept.state === 'generating') && snapshot.jobs.find((job) => job.id === concept.jobId)?.status === 'interrupted') {
      Object.assign(concept, { state: 'interrupted', stateLabel: 'Interrompida' });
    }
    const meta = concept.batchId ? batches[concept.batchId] : undefined;
    if (!meta || concept.state !== 'ready' || !concept.digest || concept.provenance.imageSha256 === concept.digest) continue;
    // O núcleo só aceita a imagem com as dimensões pedidas: redesenha no tamanho declarado.
    delete mockCtx.state.blobs[concept.digest];
    const digest = mockCtx.image(`Conceito ${concept.variantIndex + 1}`, { width: meta.width, height: meta.height, hue: (28 + concept.variantIndex * 70) % 360 });
    Object.assign(concept, {
      digest,
      stateLabel: 'Disponível',
      provenance: {
        provider: 'ComfyUI local',
        version: meta.version,
        checkpoint: meta.checkpoint,
        graphSha256: meta.graph,
        seed: concept.seed,
        width: meta.width,
        height: meta.height,
        steps: 20,
        cfg: 7,
        sampler: 'euler',
        scheduler: 'normal',
        promptId: `teste-${concept.id.slice(0, 8)}`,
        durationMs: concept.durationMs,
        cost: 'desconhecido',
        generatedAt: mockCtx.now(),
        imageSha256: digest,
        origin: 'texto para imagem',
      },
    });
    const asset = snapshot.assets.find((item) => item.id === concept.assetId);
    if (asset) refreshThumb(snapshot, asset);
  }
});
