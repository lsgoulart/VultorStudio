import { ref, type Ref } from 'vue';
import { toStudioError } from '@/bridge/errors';
import type { StudioError } from '@/bridge/types';

export interface Action<A extends unknown[], R> {
  busy: Ref<boolean>;
  error: Ref<StudioError | null>;
  /** Executa uma vez por vez. Devolve `undefined` se já estava em curso ou se falhou (veja `error`). */
  run: (...args: A) => Promise<R | undefined>;
}

/**
 * Envolve uma ação assíncrona de tela: impede reentrada (duplo clique), expõe `busy` para
 * desabilitar o controle e guarda o erro tipado para exibição junto do formulário.
 */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>): Action<A, R> {
  const busy = ref(false);
  const error = ref<StudioError | null>(null);

  async function run(...args: A): Promise<R | undefined> {
    if (busy.value) return undefined;
    busy.value = true;
    error.value = null;
    try {
      return await fn(...args);
    } catch (raw) {
      error.value = toStudioError(raw);
      return undefined;
    } finally {
      busy.value = false;
    }
  }

  return { busy, error, run };
}
