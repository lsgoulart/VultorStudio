/**
 * Ponte de teste (__VULTOR_MOCK_BRIDGE__). Só entra pelo alias do Vite quando `VITE_BRIDGE=mock`
 * no servidor de desenvolvimento usado pelo Playwright. A build recusa essa variável e
 * `scripts/verify-dist.mjs` falha se este arquivo aparecer em `dist/`.
 */
import type { Bridge, ChangeEvent, CommandName, Commands, Digest, PickPurpose, Selection } from '@/bridge/types';
import { controls, ctx, dispatch, emit, readBlob, rememberPick, resetState, SENTINEL, state, studioError, subscribe } from './core';

// Cada arquivo em `handlers/` registra os comandos da sua área ao ser carregado.
import.meta.glob('./handlers/*.ts', { eager: true });

const PICK_LABELS: Record<PickPurpose, string> = {
  blend: 'cena_de_teste.blend',
  image: 'referencia_de_teste.png',
  export_dir: 'Pasta de teste\\Exportações',
  blender_exe: 'Pasta de teste\\blender.exe',
  csv_dir: 'Pasta de teste\\Relatórios',
};

const mockBridge: Bridge = {
  call<K extends CommandName>(command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']> {
    return dispatch(command, payload);
  },

  blob(_projectId: string, digest: Digest, maxSide = 0): Promise<Blob> {
    return readBlob(digest, maxSide);
  },

  async pick(purpose: PickPurpose): Promise<Selection | null> {
    const planned = controls.nextPick;
    controls.nextPick = undefined;
    const selection = planned !== undefined ? planned : { token: `pick-${ctx.id()}`, label: PICK_LABELS[purpose], bytes: purpose === 'export_dir' || purpose === 'csv_dir' ? null : 1024 };
    if (selection) rememberPick(selection.token, selection.label);
    return selection;
  },

  async reveal(projectId: string, exportId: string): Promise<void> {
    controls.reveals.push({ projectId, exportId });
  },

  async onChange(handler: (event: ChangeEvent) => void): Promise<() => void> {
    return subscribe(handler);
  },
};

/** Ganchos para os testes de interface. Não existem fora da ponte de teste. */
const hooks = {
  sentinel: SENTINEL,
  controls,
  state,
  reset: resetState,
  /** Faz a próxima chamada do comando falhar com um erro tipado. */
  failNext(command: CommandName, message = 'Falha simulada pelo teste.', action: string | null = 'Tente de novo.', code = 'test_failure') {
    controls.failNext[command] = studioError(code, message, action, true);
  },
  /** Chamadas recebidas pela ponte, para conferir envio único e reuso de requestId. */
  callsTo(command: CommandName) {
    return controls.calls.filter((call) => call.command === command);
  },
  setConnector(kind: 'blender' | 'comfyui' | 'ollama', patch: Partial<(typeof state.connectors)[number]>) {
    const connector = state.connectors.find((c) => c.kind === kind);
    if (connector) Object.assign(connector, patch);
  },
  /** Emite um evento como se viesse do núcleo (outro projeto, seq repetido, lacuna). */
  emit(event: ChangeEvent) {
    emit(event);
  },
  /** Executa um comando direto na ponte, para preparar cenários sem passar pela tela. */
  run<K extends CommandName>(command: K, payload: Commands[K]['in']) {
    return dispatch(command, payload);
  },
};

export type MockHooks = typeof hooks;

declare global {
  interface Window {
    __vultorMock?: MockHooks;
  }
}

window.__vultorMock = hooks;

export default mockBridge;
