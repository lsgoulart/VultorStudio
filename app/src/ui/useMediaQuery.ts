import { onBeforeUnmount, ref, type Ref } from 'vue';

/** Acompanha uma media query, para trocar a estrutura da tela (não só o estilo) em larguras estreitas. */
export function useMediaQuery(query: string): Ref<boolean> {
  const list = typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
  const matches = ref(list?.matches ?? false);
  const update = () => {
    matches.value = list?.matches ?? false;
  };
  list?.addEventListener('change', update);
  onBeforeUnmount(() => list?.removeEventListener('change', update));
  return matches;
}
