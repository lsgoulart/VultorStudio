import { defineStore } from 'pinia';
import { ref } from 'vue';
import type { StudioError } from '@/bridge/types';

export interface Toast {
  id: number;
  tone: 'info' | 'bad';
  message: string;
  /** Segunda linha: ação sugerida ou detalhe. */
  detail: string | null;
}

const INFO_MS = 4200;
const ERROR_MS = 9000;

export const useToasts = defineStore('toasts', () => {
  const items = ref<Toast[]>([]);
  let nextId = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  function dismiss(id: number) {
    const timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
    items.value = items.value.filter((t) => t.id !== id);
  }

  function push(tone: Toast['tone'], message: string, detail: string | null = null): number {
    // Mensagem idêntica já visível: renova o tempo em vez de empilhar.
    const same = items.value.find((t) => t.tone === tone && t.message === message && t.detail === detail);
    const id = same ? same.id : nextId++;
    if (!same) items.value = [...items.value.slice(-3), { id, tone, message, detail }];
    const old = timers.get(id);
    if (old) clearTimeout(old);
    timers.set(
      id,
      setTimeout(() => dismiss(id), tone === 'bad' ? ERROR_MS : INFO_MS),
    );
    return id;
  }

  function info(message: string, detail: string | null = null) {
    return push('info', message, detail);
  }

  function error(error: StudioError) {
    return push('bad', error.message, error.action);
  }

  function clear() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    items.value = [];
  }

  return { items, info, error, dismiss, clear };
});
