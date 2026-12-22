<script setup lang="ts" generic="T extends string">
import { ref } from 'vue';

export interface TabItem<K extends string> {
  id: K;
  label: string;
  /** Motivo em PT-BR quando a aba está indisponível. */
  reason?: string | null;
}

const props = defineProps<{ items: TabItem<T>[]; modelValue: T; label: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: T] }>();
const root = ref<HTMLElement | null>(null);

function choose(item: TabItem<T>) {
  if (!item.reason) emit('update:modelValue', item.id);
}

function onKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') return;
  const enabled = props.items.filter((i) => !i.reason);
  if (!enabled.length) return;
  event.preventDefault();
  const current = enabled.findIndex((i) => i.id === props.modelValue);
  let next = current;
  if (event.key === 'ArrowRight') next = (current + 1) % enabled.length;
  if (event.key === 'ArrowLeft') next = (current - 1 + enabled.length) % enabled.length;
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = enabled.length - 1;
  const target = enabled[next];
  if (!target) return;
  emit('update:modelValue', target.id);
  const index = props.items.indexOf(target);
  root.value?.querySelectorAll<HTMLElement>('[role="tab"]')[index]?.focus();
}
</script>

<template>
  <div ref="root" class="tabs" role="tablist" :aria-label="label" @keydown="onKey">
    <button
      v-for="item in items"
      :key="item.id"
      type="button"
      role="tab"
      :class="{ selected: item.id === modelValue }"
      :aria-selected="item.id === modelValue"
      :aria-disabled="item.reason ? 'true' : undefined"
      :title="item.reason ?? undefined"
      :tabindex="item.id === modelValue ? 0 : -1"
      @click="choose(item)"
    >
      {{ item.label }}
    </button>
  </div>
</template>
