/**
 * Estado de tela do projeto aberto. A verdade é sempre o `Snapshot` do núcleo:
 * a interface relê depois de cada evento `studio:change` e depois de qualquer falha de comando.
 */
import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowRef } from 'vue';
import { bridge } from '@/bridge';
import { toStudioError } from '@/bridge/errors';
import type { AgentId, AssetView, ChangeEvent, Commands, RevisionView, SheetView, Snapshot, StudioError, WorkView } from '@/bridge/types';
import { revokeAllBlobUrls } from '@/ui/blobUrls';
import { createCaller, type CallOptions, type MutatingCommand, type QueryCommand, type WithoutRequestId } from './calls';
import { useToasts } from './toasts';

export type EventKind = 'foreign' | 'global' | 'duplicate' | 'next' | 'gap';

/** `projectId` do aviso que vale para qualquer projeto aberto: o estado dos conectores mudou. */
export const GLOBAL_PROJECT = '*';

/** Regra de sequência do evento `studio:change`. */
export function classifyEvent(projectId: string | null, lastSeq: number, event: ChangeEvent): EventKind {
  if (projectId && event.projectId === GLOBAL_PROJECT) return 'global';
  if (!projectId || event.projectId !== projectId) return 'foreign';
  if (event.seq <= lastSeq) return 'duplicate';
  return event.seq === lastSeq + 1 ? 'next' : 'gap';
}

export type MapTab = 'mapa' | 'lista';
export type CompareMode = 'lado' | 'ab' | 'sobreposicao';

/** Estado só de interface que precisa sobreviver à navegação, por projeto. */
export interface ProjectUiState {
  /** Filtro de peça compartilhado entre mapa e áreas. Nulo mostra todas. */
  assetFilter: string | null;
  map: { tab: MapTab; selected: AgentId | null; zoom: number };
  comparator: { mode: CompareMode; zoom: number; panX: number; panY: number; view: string | null; showB: boolean };
  /** Espaço livre para cada área guardar seleção, abas e zoom próprios. Use uma chave por área. */
  area: Record<string, unknown>;
}

export function defaultUiState(): ProjectUiState {
  return {
    assetFilter: null,
    map: { tab: 'mapa', selected: null, zoom: 1 },
    comparator: { mode: 'lado', zoom: 1, panX: 0, panY: 0, view: null, showB: true },
    area: {},
  };
}

/** Pedido para o composer: texto a inserir e foco. */
export interface ComposerRequest {
  tick: number;
  text: string | null;
}

export type RunPayload<K extends MutatingCommand> = Omit<WithoutRequestId<K>, 'projectId'> & { projectId?: string };

const DEBOUNCE_MS = 120;
const MAX_WAIT_MS = 600;
const MAX_CATCH_UP = 3;

/** Comandos que alteram estado e não pertencem a um projeto. */
const GLOBAL_COMMANDS: ReadonlySet<string> = new Set(['create_project', 'configure_connector']);

export const useStudio = defineStore('studio', () => {
  const toasts = useToasts();

  const projectId = ref<string | null>(null);
  const snapshot = shallowRef<Snapshot | null>(null);
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const loadError = ref<StudioError | null>(null);
  /** Falha ao atualizar um snapshot já carregado. A tela continua com o último estado lido. */
  const refreshError = ref<StudioError | null>(null);
  const lastSeq = ref(0);

  const uiStates = reactive(new Map<string, ProjectUiState>());
  const fallbackUi = reactive(defaultUiState());
  /** Estado de interface do projeto aberto. Criado em `open` e mantido enquanto o app estiver aberto. */
  const ui = computed<ProjectUiState>(() => {
    const id = projectId.value;
    return (id && uiStates.get(id)) || fallbackUi;
  });

  const composerRequest = ref<ComposerRequest>({ tick: 0, text: null });
  /** Peça que acompanha a próxima mensagem ao Gestor (chip de contexto do composer). */
  const composerAssetId = ref<string | null>(null);

  let generation = 0;
  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstPendingAt = 0;
  let refreshing: Promise<void> | null = null;
  let dirty = false;

  const caller = createCaller(({ error, silent }) => {
    if (!silent) toasts.error(error);
    // Depois de qualquer falha de comando a tela relê o estado.
    if (projectId.value) scheduleRefresh(silent ? DEBOUNCE_MS : 0);
  });

  /** Aceita o snapshot, a menos que seja mais antigo do que o já exibido para o mesmo projeto. */
  function apply(next: Snapshot): boolean {
    const held = snapshot.value;
    if (held && held.project.id === next.project.id && next.lastSeq < held.lastSeq) return false;
    snapshot.value = next;
    if (next.lastSeq > lastSeq.value) lastSeq.value = next.lastSeq;
    return true;
  }

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  async function open(id: string): Promise<void> {
    if (projectId.value === id && (status.value === 'ready' || status.value === 'loading')) return;
    close();
    const run = ++generation;
    if (!uiStates.has(id)) uiStates.set(id, defaultUiState());
    projectId.value = id;
    status.value = 'loading';
    try {
      // Assina antes de ler: nenhum evento entre a leitura e a assinatura se perde.
      const stop = await bridge.onChange(handleEvent);
      if (run !== generation) {
        stop();
        return;
      }
      unlisten = stop;
      const first = await bridge.call('open_project', { projectId: id });
      if (run !== generation) return;
      apply(first);
      // O filtro de peça guardado deste projeto só vale se a peça ainda existir.
      setAssetFilter(ui.value.assetFilter);
      status.value = 'ready';
      // Um evento chegou durante a abertura e o snapshot lido é anterior a ele.
      if (first.lastSeq < lastSeq.value) void refresh();
    } catch (raw) {
      if (run !== generation) return;
      loadError.value = toStudioError(raw);
      status.value = 'error';
    }
  }

  function close(): void {
    generation += 1;
    clearTimer();
    unlisten?.();
    unlisten = null;
    dirty = false;
    projectId.value = null;
    snapshot.value = null;
    status.value = 'idle';
    loadError.value = null;
    refreshError.value = null;
    lastSeq.value = 0;
    composerAssetId.value = null;
    revokeAllBlobUrls();
  }

  /** Relê o snapshot. Chamadas concorrentes são serializadas; nenhuma leitura velha sobrescreve uma nova. */
  function refresh(): Promise<void> {
    const id = projectId.value;
    if (!id) return Promise.resolve();
    if (refreshing) {
      dirty = true;
      return refreshing;
    }
    const run = generation;
    const task = (async () => {
      let rounds = 0;
      do {
        dirty = false;
        rounds += 1;
        try {
          const next = await bridge.call('get_snapshot', { projectId: id });
          if (run !== generation) return;
          apply(next);
          refreshError.value = null;
          // O snapshot lido é anterior a um evento já recebido: ler de novo.
          if (next.lastSeq < lastSeq.value) dirty = true;
        } catch (raw) {
          if (run !== generation) return;
          refreshError.value = toStudioError(raw);
          return;
        }
      } while (dirty && rounds < MAX_CATCH_UP);
    })().finally(() => {
      if (refreshing === task) refreshing = null;
    });
    refreshing = task;
    return task;
  }

  function scheduleRefresh(delay: number) {
    if (delay <= 0) {
      clearTimer();
      void refresh();
      return;
    }
    const now = Date.now();
    if (!timer) firstPendingAt = now;
    const wait = Math.max(0, Math.min(delay, firstPendingAt + MAX_WAIT_MS - now));
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void refresh();
    }, wait);
  }

  function patchProgress(event: ChangeEvent) {
    const current = snapshot.value;
    if (!current || event.progress === undefined || event.entity !== 'job') return;
    const index = current.jobs.findIndex((job) => job.id === event.id);
    if (index < 0) return;
    const jobs = current.jobs.slice();
    jobs[index] = { ...jobs[index]!, progress: event.progress };
    snapshot.value = { ...current, jobs };
  }

  function handleEvent(event: ChangeEvent) {
    const kind = classifyEvent(projectId.value, lastSeq.value, event);
    if (kind === 'foreign') return;
    if (kind === 'global') {
      // Sem sequência: só relê o snapshot do projeto aberto.
      scheduleRefresh(DEBOUNCE_MS);
      return;
    }
    patchProgress(event);
    if (kind === 'duplicate') return;
    lastSeq.value = event.seq;
    // Lacuna de sequência: relê já. Sequência normal: agrupa eventos próximos.
    scheduleRefresh(kind === 'gap' ? 0 : DEBOUNCE_MS);
  }

  /**
   * Comando que altera estado. `requestId` e o `projectId` do projeto aberto entram sozinhos.
   * Em falha: aviso com mensagem e ação (salvo `silent`), releitura do snapshot e a Promise rejeita com `StudioError`.
   */
  async function run<K extends MutatingCommand>(command: K, payload: RunPayload<K>, options: CallOptions = {}): Promise<Commands[K]['out']> {
    const scoped = projectId.value && !payload.projectId && !GLOBAL_COMMANDS.has(command);
    const input = (scoped ? { ...payload, projectId: projectId.value } : payload) as unknown as WithoutRequestId<K>;
    const out = await caller.run(command, input, options);
    if (projectId.value) scheduleRefresh(DEBOUNCE_MS);
    return out;
  }

  /** Comando de leitura (sem `requestId`). Mesmo tratamento de falha de `run`. */
  function query<K extends QueryCommand>(command: K, payload: Commands[K]['in'], options: CallOptions = {}): Promise<Commands[K]['out']> {
    return caller.query(command, payload, options);
  }

  // ───── Leitura conveniente ─────
  const project = computed(() => snapshot.value?.project ?? null);
  const assets = computed<AssetView[]>(() => snapshot.value?.assets ?? []);
  const filteredAssets = computed<AssetView[]>(() => {
    const filter = ui.value.assetFilter;
    return filter ? assets.value.filter((a) => a.id === filter) : assets.value;
  });

  function assetById(id: string | null | undefined): AssetView | null {
    return (id && assets.value.find((a) => a.id === id)) || null;
  }
  function workById(id: string | null | undefined): WorkView | null {
    return (id && snapshot.value?.works.find((w) => w.id === id)) || null;
  }
  function revisionById(id: string | null | undefined): RevisionView | null {
    return (id && snapshot.value?.revisions.find((r) => r.id === id)) || null;
  }
  function sheetById(id: string | null | undefined): SheetView | null {
    return (id && snapshot.value?.sheets.find((s) => s.id === id)) || null;
  }

  /** Filtra mapa e áreas por uma peça. A mesma peça passa a acompanhar a próxima mensagem ao Gestor. */
  function setAssetFilter(assetId: string | null) {
    ui.value.assetFilter = assetId && assetById(assetId) ? assetId : null;
    composerAssetId.value = ui.value.assetFilter;
  }

  /** Leva um assunto ao Gestor: opcionalmente insere texto, fixa a peça de contexto e foca o composer. */
  function askManager(options: { text?: string; assetId?: string | null } = {}) {
    if (options.assetId !== undefined) composerAssetId.value = options.assetId;
    composerRequest.value = { tick: composerRequest.value.tick + 1, text: options.text ?? null };
  }

  return {
    projectId,
    snapshot,
    status,
    loadError,
    refreshError,
    lastSeq,
    ui,
    composerRequest,
    composerAssetId,
    project,
    assets,
    filteredAssets,
    open,
    close,
    refresh,
    handleEvent,
    run,
    query,
    assetById,
    workById,
    revisionById,
    sheetById,
    setAssetFilter,
    askManager,
  };
});
