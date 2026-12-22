import { computed, type ComputedRef } from 'vue';
import { useStudio } from '@/stores/studio';

/** Estado de tela da Modelagem que sobrevive à navegação, guardado em `studio.ui.area.modelagem`. */
export interface ModelingUi {
  /** Vista escolhida nas versões. Vale enquanto a versão exibida tiver essa vista. */
  view: string | null;
}

const EMPTY: ModelingUi = { view: null };

export function useModelingUi(): { state: ComputedRef<ModelingUi>; patch: (change: Partial<ModelingUi>) => void } {
  const studio = useStudio();
  const state = computed(() => (studio.ui.area.modelagem as ModelingUi | undefined) ?? EMPTY);
  function patch(change: Partial<ModelingUi>) {
    studio.ui.area.modelagem = { ...state.value, ...change };
  }
  return { state, patch };
}
