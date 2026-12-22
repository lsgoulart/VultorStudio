/**
 * Mesa de trabalho da Direção de Arte para uma peça: opções, opção escolhida, edição da ficha e as
 * ações que falam com o núcleo. Os componentes da área só leem e chamam o que está aqui.
 *
 * A edição da ficha é uma cópia local por opção. Ela só volta a seguir o que está gravado quando não
 * há alteração pendente, e `expectedRevision` é sempre o `lockVersion` da última leitura ou gravação
 * feita por esta tela: se a ficha mudou em outro lugar, o núcleo recusa e a edição continua aqui.
 */
import { computed, inject, provide, reactive, ref, watch, type ComputedRef, type InjectionKey } from 'vue';
import { useRouter } from 'vue-router';
import { bridge } from '@/bridge';
import { localError } from '@/bridge/errors';
import type { AssetView, ConceptView, JobView, MaterialKey, PointKey, SheetView, SketchParams, StudioError, Vec2, WorkView } from '@/bridge/types';
import { routeFor } from '@/router/areas';
import { newRequestId } from '@/stores/calls';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import { useAction } from '@/ui/useAction';
import { normalizeHex, samplePixel, type PixelSource } from './color';
import {
  checkpointInUse,
  comfyConnector,
  defaultForm,
  FORMAT_PRESETS,
  formProblem,
  generatorBlock,
  inputFromForm,
  originalNegative,
  presetById,
  presetForSize,
  repeatParams,
  retryPlan,
  stopNotice,
  type BatchParams,
  type GenerateInput,
} from './generate';
import { fileProblem, fileToBase64, readPixels } from './intake';
import { CENTER, nextUnset, nudge, pxToNorm, type Frame } from './markers';
import { artSession, type SheetDraft } from './session';
import { approvedSheet, approveBlockReason, buildPayload, clonePayload, payloadKey, payloadProblem, saveTarget, seedPayload, sheetForConcept } from './sheet';

/** O que o próximo clique na imagem faz. */
export type Tool = { kind: 'point'; key: PointKey } | { kind: 'sample'; material: MaterialKey } | { kind: 'note' } | null;

const UNDO_LIMIT = 60;

function frameOf(concept: ConceptView | null): Frame | null {
  return concept && concept.width && concept.height ? { width: concept.width, height: concept.height } : null;
}

export function createArtDesk(asset: ComputedRef<AssetView>) {
  const studio = useStudio();
  const toasts = useToasts();
  const router = useRouter();
  const session = artSession(studio.ui.area);
  // A mesa é criada por peça (o componente pai usa a peça como chave).
  const assetId = asset.value.id;
  session.forms[assetId] ??= defaultForm();
  // Lido de volta pela sessão para ser o objeto reativo, não o literal recém-criado.
  const form = session.forms[assetId];

  const projectId = computed(() => studio.projectId ?? '');
  const concepts = computed<ConceptView[]>(() => (studio.snapshot?.concepts ?? []).filter((concept) => concept.assetId === assetId));
  const sheets = computed<SheetView[]>(() => (studio.snapshot?.sheets ?? []).filter((sheet) => sheet.assetId === assetId));

  function jobOf(concept: ConceptView | null): JobView | null {
    if (!concept?.jobId) return null;
    return studio.snapshot?.jobs.find((job) => job.id === concept.jobId) ?? null;
  }

  function labelOf(concept: ConceptView): string {
    return `Opção ${concepts.value.findIndex((item) => item.id === concept.id) + 1}`;
  }

  // ───── Opção escolhida ─────

  const selected = computed<ConceptView | null>(() => {
    const list = concepts.value;
    const wanted = list.find((concept) => concept.id === session.selected[assetId]);
    if (wanted) return wanted;
    // Sem escolha nesta sessão: a opção da ficha em andamento, senão a aprovada, senão a pronta mais recente.
    const draftSheet = sheets.value.find((sheet) => sheet.state === 'draft');
    const active = sheets.value.find((sheet) => sheet.id === asset.value.head.activeSheetId);
    return (
      list.find((concept) => concept.id === draftSheet?.conceptId) ??
      list.find((concept) => concept.id === active?.conceptId) ??
      [...list].reverse().find((concept) => concept.state === 'ready') ??
      list.at(-1) ??
      null
    );
  });

  const tool = ref<Tool>(null);
  const activePoint = ref<PointKey | null>(null);
  /** Índice da nota recém-criada, para o inspetor levar o foco ao texto. */
  const focusNote = ref<number | null>(null);
  /** Marco que deve receber o foco na imagem (colocado pelo teclado). */
  const focusMarker = ref<PointKey | null>(null);

  function select(conceptId: string) {
    session.selected[assetId] = conceptId;
    tool.value = null;
    activePoint.value = null;
  }

  const frame = computed(() => frameOf(selected.value));
  const ready = computed(() => selected.value?.state === 'ready' && !!selected.value.digest && frame.value !== null);
  const selectedJob = computed(() => jobOf(selected.value));

  // ───── Ficha da opção escolhida ─────

  const savedSheet = computed<SheetView | null>(() => (selected.value ? sheetForConcept(sheets.value, assetId, selected.value.id) : null));
  const activeApproved = computed(() => approvedSheet(sheets.value, asset.value));

  function keyOf(draft: SheetDraft, at: Frame): string {
    return payloadKey(buildPayload(draft.payload, at, asset.value.family));
  }

  function freshDraft(concept: ConceptView, at: Frame): SheetDraft {
    const saved = sheetForConcept(sheets.value, assetId, concept.id);
    if (saved) {
      const draft: SheetDraft = { payload: clonePayload(saved.payload), baseSheetId: saved.id, baseLock: saved.lockVersion, savedKey: '' };
      draft.savedKey = keyOf(draft, at);
      return draft;
    }
    // Ficha nova: o que é da peça (altura, estimados, orçamento) acompanha; o que é da imagem, não.
    const other = sheets.value.find((sheet) => sheet.state === 'draft') ?? activeApproved.value;
    const draft: SheetDraft = { payload: seedPayload(at, asset.value.family, other?.payload ?? null), baseSheetId: null, baseLock: 0, savedKey: '' };
    draft.savedKey = keyOf(draft, at);
    return draft;
  }

  const draft = computed<SheetDraft | null>(() => (selected.value && ready.value ? (session.drafts[selected.value.id] ?? null) : null));
  const dirty = computed(() => (draft.value && frame.value ? keyOf(draft.value, frame.value) !== draft.value.savedKey : false));

  function isDirty(concept: ConceptView): boolean {
    const local = session.drafts[concept.id];
    const at = frameOf(concept);
    return !!local && !!at && keyOf(local, at) !== local.savedKey;
  }

  /** A ficha gravada não é mais a que serviu de base para a edição local. */
  const baseMoved = computed(() => {
    const local = draft.value;
    if (!local) return false;
    const saved = savedSheet.value;
    return (saved?.id ?? null) !== local.baseSheetId || (saved !== null && saved.lockVersion !== local.baseLock);
  });

  const undoStack = reactive<string[]>([]);
  let lastNudge: { key: string; at: number } | null = null;
  let undoOwner: string | undefined;

  watch(
    [() => selected.value?.id, ready, () => savedSheet.value?.id, () => savedSheet.value?.lockVersion],
    ([id]) => {
      if (id !== undoOwner) {
        // "Desfazer" vale para a opção em edição: trocar de opção começa outra pilha.
        undoOwner = id;
        undoStack.length = 0;
        lastNudge = null;
      }
      const concept = selected.value;
      const at = frame.value;
      if (!concept || !at || !ready.value) return;
      const local = session.drafts[concept.id];
      // Sem edição pendente, a cópia local segue o que está gravado. Com edição pendente, ela fica como está.
      if (!local || (keyOf(local, at) === local.savedKey && baseMoved.value)) session.drafts[concept.id] = freshDraft(concept, at);
    },
    { immediate: true },
  );

  /** Altera marcos ou cores guardando o estado anterior para "Desfazer". Movimentos seguidos do mesmo marco contam como um. */
  function mark(change: (local: SheetDraft) => void, coalesce: string | null = null) {
    const local = draft.value;
    if (!local) return;
    const now = Date.now();
    const repeated = coalesce !== null && lastNudge !== null && lastNudge.key === coalesce && now - lastNudge.at < 1500;
    if (!repeated) {
      undoStack.push(JSON.stringify({ points: local.payload.points, materials: local.payload.materials }));
      if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    }
    lastNudge = coalesce === null ? null : { key: coalesce, at: now };
    change(local);
  }

  function undo() {
    const local = draft.value;
    const previous = undoStack.pop();
    if (!local || !previous) return;
    const state = JSON.parse(previous) as Pick<SheetDraft['payload'], 'points' | 'materials'>;
    local.payload.points = state.points;
    local.payload.materials = state.materials;
    lastNudge = null;
  }

  function armPoint(key: PointKey) {
    tool.value = { kind: 'point', key };
    activePoint.value = key;
  }

  /** Começa a marcação em sequência pelo primeiro marco ainda sem posição. */
  function armNextPoint() {
    const local = draft.value;
    if (!local) return;
    armPoint(nextUnset(local.payload.points) ?? 'top');
  }

  function setPoint(key: PointKey, at: Vec2) {
    mark((local) => {
      local.payload.points[key] = at;
    });
    activePoint.value = key;
  }

  /** Caminho pelo teclado: o marco entra no centro da imagem e recebe o foco para as setas. */
  function centerPoint(key: PointKey) {
    setPoint(key, [CENTER[0], CENTER[1]]);
    tool.value = null;
    focusMarker.value = key;
  }

  /** Arrasto do marco com o ponteiro. O arrasto inteiro conta como uma alteração para "Desfazer". */
  function dragPoint(key: PointKey, at: Vec2) {
    mark((local) => {
      local.payload.points[key] = at;
    }, `drag:${key}`);
  }

  function nudgePoint(key: PointKey, delta: Vec2) {
    const at = frame.value;
    const current = draft.value?.payload.points[key];
    if (!at || !current) return;
    mark((local) => {
      local.payload.points[key] = nudge(current, delta, at);
    }, `nudge:${key}`);
  }

  /** Ajuste numérico: posição em pixels da imagem intrínseca. */
  function setPointPx(key: PointKey, px: Vec2) {
    const at = frame.value;
    if (!at || !px.every(Number.isFinite)) return;
    mark((local) => {
      local.payload.points[key] = pxToNorm([Math.round(px[0]), Math.round(px[1])], at);
    }, `px:${key}`);
  }

  function removePoint(key: PointKey) {
    if (!draft.value?.payload.points[key]) return;
    mark((local) => {
      delete local.payload.points[key];
    });
  }

  // ───── Cores ─────

  const pixels = new Map<string, Promise<PixelSource>>();
  const loadedPixels = ref<{ digest: string; source: PixelSource } | null>(null);

  function pixelsOf(digest: string): Promise<PixelSource> {
    let pending = pixels.get(digest);
    if (!pending) {
      // Tamanho real (`maxSide` 0): a amostra é do pixel da imagem, não de uma miniatura.
      pending = bridge.blob(projectId.value, digest, 0).then(readPixels);
      pixels.clear();
      pixels.set(digest, pending);
      pending.then(
        (source) => {
          if (pixels.get(digest) === pending) loadedPixels.value = { digest, source };
        },
        () => pixels.delete(digest),
      );
    }
    return pending;
  }

  /** Cor sob o ponto, se os pixels da imagem escolhida já estiverem carregados. Para a prévia do conta-gotas. */
  function peekColor(at: Vec2): string | null {
    const loaded = loadedPixels.value;
    if (!loaded || loaded.digest !== selected.value?.digest) return null;
    return samplePixel(loaded.source, at)?.color ?? null;
  }

  function armSample(material: MaterialKey) {
    tool.value = { kind: 'sample', material };
    sampling.error.value = null;
    const digest = selected.value?.digest;
    if (digest) void pixelsOf(digest).catch(() => undefined);
  }

  const sampling = useAction(async (material: MaterialKey, at: Vec2) => {
    const digest = selected.value?.digest;
    if (!digest) return;
    let source: PixelSource;
    try {
      source = await pixelsOf(digest);
    } catch {
      throw localError('pixels_unavailable', 'Não foi possível ler os pixels desta imagem.', 'Tente de novo ou digite a cor pelo valor #RRGGBB.');
    }
    const sample = samplePixel(source, at);
    if (!sample) throw localError('sample_empty', 'Este ponto da imagem é transparente e não tem cor para amostrar.', 'Clique em outro ponto ou digite a cor pelo valor.');
    mark((local) => {
      local.payload.materials[material] = { color: sample.color, source: 'amostra', at: sample.at };
    });
    tool.value = null;
  });

  /** Cor digitada. Devolve falso quando o texto não é `#RRGGBB`. */
  function setManualColor(material: MaterialKey, text: string): boolean {
    const color = normalizeHex(text);
    if (!color) return false;
    if (draft.value?.payload.materials[material]?.color === color) return true;
    mark((local) => {
      local.payload.materials[material] = { color, source: 'manual', at: null };
    });
    return true;
  }

  function clearColor(material: MaterialKey) {
    if (!draft.value?.payload.materials[material]) return;
    mark((local) => {
      delete local.payload.materials[material];
    });
  }

  // ───── Notas ─────

  function addNote(at: Vec2 | null) {
    const local = draft.value;
    if (!local) return;
    local.payload.notes.push({ at, text: '' });
    focusNote.value = local.payload.notes.length - 1;
  }

  /** Clique na imagem com uma ferramenta armada. */
  function placeAt(at: Vec2) {
    const current = tool.value;
    const local = draft.value;
    if (!current || !local) return;
    if (current.kind === 'point') {
      setPoint(current.key, at);
      const next = nextUnset(local.payload.points, current.key);
      tool.value = next ? { kind: 'point', key: next } : null;
    } else if (current.kind === 'sample') {
      void sampling.run(current.material, at);
    } else {
      addNote(at);
      tool.value = null;
    }
  }

  // ───── Gravação e aprovação ─────

  const save = useAction(async (overwrite = false) => {
    const concept = selected.value;
    const at = frame.value;
    const local = draft.value;
    if (!concept || !at || !local) return;
    const problem = payloadProblem(local.payload);
    if (problem) throw localError('invalid_input', problem, 'Corrija o campo e salve de novo.');
    if (overwrite) {
      // Decisão explícita do diretor: a edição local passa a partir da ficha gravada agora.
      local.baseSheetId = savedSheet.value?.id ?? null;
      local.baseLock = savedSheet.value?.lockVersion ?? 0;
    }
    const payload = buildPayload(local.payload, at, asset.value.family);
    const base = sheets.value.find((sheet) => sheet.id === local.baseSheetId) ?? null;
    const sheet = await studio.run('save_markup', { assetId, conceptId: concept.id, ...saveTarget(base, local.baseLock), payload }, { silent: true });
    local.baseSheetId = sheet.id;
    local.baseLock = sheet.lockVersion;
    local.savedKey = payloadKey(payload);
    await studio.refresh();
  });

  /** A edição local diverge de uma ficha que mudou em outro lugar: o diretor escolhe qual vale. */
  const conflict = computed(() => !save.busy.value && ((dirty.value && baseMoved.value) || save.error.value?.code === 'conflict'));

  function discardEdits() {
    const concept = selected.value;
    const at = frame.value;
    if (!concept || !at) return;
    session.drafts[concept.id] = freshDraft(concept, at);
    undoStack.length = 0;
    save.error.value = null;
  }

  const approveReason = computed(() => approveBlockReason({ conceptReady: ready.value, sheet: savedSheet.value, dirty: dirty.value }));

  const approve = useAction(async (sheetId: string, expectedRevision: number) => {
    const result = await studio.run('approve_concept', { assetId, sheetId, expectedRevision }, { silent: true });
    await studio.refresh();
    if (result.workId) await router.push(routeFor(projectId.value, { area: 'modelagem', assetId, workId: result.workId }));
    return result;
  });

  // ───── Gerador ─────

  const connector = computed(() => comfyConnector(studio.snapshot?.connectors));
  const generatorReason = computed(() => generatorBlock(connector.value));
  const checkpoint = computed(() => checkpointInUse(studio.project, connector.value));

  async function request(input: GenerateInput, params: BatchParams) {
    const made = await studio.run('generate_concepts', input, { silent: true });
    session.batchParams[made.batchId] = params;
    const first = made.conceptIds[0];
    if (first) select(first);
    await studio.refresh();
    return made;
  }

  const generate = useAction(async () => {
    const problem = formProblem(form);
    if (problem) throw localError('invalid_input', problem);
    const input = inputFromForm(assetId, form);
    await request(input, { negative: input.negative, width: input.width, height: input.height });
  });

  function paramsOf(concept: ConceptView): BatchParams {
    const known = concept.batchId ? session.batchParams[concept.batchId] : undefined;
    return repeatParams(concept, concepts.value, known, studio.project?.exclusions ?? '', presetById(form.presetId) ?? FORMAT_PRESETS[0]!);
  }

  /** Mesmo texto e formato, semente nova. É texto para imagem: a imagem escolhida não vai para o gerador. */
  const vary = useAction(async (concept: ConceptView) => {
    const params = paramsOf(concept);
    await request({ assetId, prompt: concept.promptOriginal, negative: params.negative, count: form.count, seed: null, width: params.width, height: params.height, parentConceptId: concept.id }, params);
  });

  const repeat = useAction(async (concept: ConceptView) => {
    const plan = retryPlan(concept, jobOf(concept));
    if (!plan) return;
    if (plan.mode === 'retry_job') {
      await studio.run('retry_job', { jobId: plan.jobId }, { silent: true });
      await studio.refresh();
      return;
    }
    const params = paramsOf(concept);
    await request({ assetId, prompt: concept.promptOriginal, negative: params.negative, count: 1, seed: concept.seed, width: params.width, height: params.height, parentConceptId: concept.parentConceptId }, params);
  });

  const stop = useAction(async (concept: ConceptView) => {
    const job = jobOf(concept);
    if (!job) return;
    const notice = stopNotice(await studio.run('cancel_job', { jobId: job.id }, { silent: true }));
    toasts.info(notice.message, notice.detail ?? undefined);
    await studio.refresh();
  });

  const optionError = computed<StudioError | null>(() => vary.error.value ?? repeat.error.value ?? stop.error.value);

  function clearOptionError() {
    vary.error.value = null;
    repeat.error.value = null;
    stop.error.value = null;
  }

  function reuseSeed(concept: ConceptView) {
    if (concept.seed) form.seed = concept.seed;
  }

  /** Leva texto, semente, formato e negativo da opção para o formulário, para gerar de novo mudando um parâmetro. */
  function reuseParams(concept: ConceptView) {
    const known = concept.batchId ? session.batchParams[concept.batchId] : undefined;
    form.prompt = concept.promptOriginal;
    form.negative = known?.negative ?? originalNegative(concept.negative, studio.project?.exclusions ?? '');
    form.seed = concept.seed ?? '';
    const preset = presetForSize(known?.width ?? concept.width, known?.height ?? concept.height);
    if (preset) form.presetId = preset.id;
  }

  // ───── Importação e esboço ─────

  const importing = useAction(async (file: File | null) => {
    let made: ConceptView;
    if (file) {
      const problem = fileProblem(file);
      if (problem) throw localError('invalid_input', problem.message, problem.action);
      const dataBase64 = await fileToBase64(file);
      // Conteúdo grande: a intenção identifica o pedido, sem entrar inteira na chave.
      made = await studio.run('import_concept', { assetId, selectionToken: null, name: file.name || null, dataBase64 }, { silent: true, intent: `importar:${newRequestId()}` });
    } else {
      const selection = await bridge.pick('image');
      if (!selection) return;
      made = await studio.run('import_concept', { assetId, selectionToken: selection.token, name: null, dataBase64: null }, { silent: true });
    }
    select(made.id);
    await studio.refresh();
    toasts.info('Referência importada.', made.originLabel);
  });

  const sketching = useAction(async (params: SketchParams, pngBase64: string) => {
    const made = await studio.run('save_sketch', { assetId, params, pngBase64 }, { silent: true, intent: `esboco:${newRequestId()}` });
    select(made.id);
    await studio.refresh();
    return made;
  });

  // ───── Peça e trabalho de arte ─────

  const rename = useAction(async (name: string) => {
    const renamed = await studio.run('rename_asset', { assetId, name }, { silent: true });
    await studio.refresh();
    return renamed;
  });

  const work = computed<WorkView | null>(() => (studio.snapshot?.works ?? []).filter((item) => item.assetId === assetId && item.kind === 'concept').at(-1) ?? null);

  return reactive({
    asset,
    projectId,
    session,
    form,
    concepts,
    sheets,
    selected,
    selectedJob,
    frame,
    ready,
    savedSheet,
    activeApproved,
    draft,
    dirty,
    conflict,
    tool,
    activePoint,
    focusNote,
    focusMarker,
    undoStack,
    connector,
    generatorReason,
    checkpoint,
    approveReason,
    optionError,
    work,
    save,
    approve,
    generate,
    vary,
    repeat,
    stop,
    importing,
    sketching,
    sampling,
    rename,
    select,
    jobOf,
    labelOf,
    isDirty,
    undo,
    armPoint,
    armNextPoint,
    setPoint,
    centerPoint,
    dragPoint,
    nudgePoint,
    setPointPx,
    removePoint,
    armSample,
    peekColor,
    setManualColor,
    clearColor,
    addNote,
    placeAt,
    discardEdits,
    clearOptionError,
    reuseSeed,
    reuseParams,
  });
}

export type ArtDesk = ReturnType<typeof createArtDesk>;

const DESK: InjectionKey<ArtDesk> = Symbol('art-desk');

export function provideArtDesk(asset: ComputedRef<AssetView>): ArtDesk {
  const desk = createArtDesk(asset);
  provide(DESK, desk);
  return desk;
}

export function useArtDesk(): ArtDesk {
  const desk = inject(DESK);
  if (!desk) throw new Error('A mesa da Direção de Arte só existe dentro de ArtWorkbench.');
  return desk;
}
