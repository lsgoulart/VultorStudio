<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import IconButton from './IconButton.vue';

/**
 * Diálogo modal nativo. `showModal()` prende o foco e torna o resto da página inerte;
 * Esc fecha pelo evento `cancel`; o foco volta para quem abriu.
 * Com o diálogo aberto o resto da página fica inerte, inclusive os avisos (toasts):
 * erros de uma ação feita dentro do diálogo devem aparecer dentro dele.
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    size?: 'md' | 'detail' | 'wide';
    /** Impede fechar por Esc ou clique fora enquanto uma operação está em curso. */
    locked?: boolean;
  }>(),
  { size: 'md', locked: false },
);

const emit = defineEmits<{ 'update:open': [value: boolean] }>();

const el = ref<HTMLDialogElement | null>(null);
const titleId = useId();
let opener: HTMLElement | null = null;

function show() {
  const dialog = el.value;
  if (!dialog || dialog.open) return;
  if (!opener) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  dialog.scrollTop = 0;
}

function hide() {
  const dialog = el.value;
  if (!dialog) return;
  if (dialog.open) {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  const target = opener;
  opener = null;
  if (target && document.contains(target)) void nextTick(() => target.focus());
}

function requestClose() {
  if (!props.locked) emit('update:open', false);
}

function onCancel(event: Event) {
  // Esc: o estado é do componente pai, então o fechamento passa por `update:open`.
  event.preventDefault();
  requestClose();
}

function onNativeClose() {
  // O navegador pode fechar o diálogo mesmo com `cancel` prevenido (segundo Esc seguido).
  if (!props.open) return;
  if (props.locked) show();
  else emit('update:open', false);
}

function onBackdrop(event: MouseEvent) {
  const dialog = el.value;
  if (!dialog || event.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) requestClose();
}

watch(
  () => props.open,
  (open) => {
    if (open) show();
    else hide();
  },
);

onMounted(() => {
  if (props.open) show();
});

onBeforeUnmount(() => {
  const dialog = el.value;
  if (dialog?.open && typeof dialog.close === 'function') dialog.close();
});
</script>

<template>
  <dialog
    ref="el"
    :class="{ detail: size === 'detail', compareView: size === 'wide' }"
    :aria-labelledby="titleId"
    @cancel="onCancel"
    @close="onNativeClose"
    @click="onBackdrop"
  >
    <div class="sectionTitle">
      <h2 :id="titleId">{{ title }}</h2>
      <IconButton icon="close" label="Fechar" :disabled="locked" @click="requestClose" />
    </div>
    <slot v-if="open" />
    <div v-if="$slots.actions && open" class="end"><slot name="actions" /></div>
  </dialog>
</template>
