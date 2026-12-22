<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue';
import { useToasts } from '@/stores/toasts';
import IconButton from './IconButton.vue';

/**
 * Avisos curtos. O contêiner usa `popover="manual"` para ficar na camada superior,
 * acima de diálogos modais. Onde a API não existe, cai para posição fixa comum.
 */
const toasts = useToasts();
const host = ref<HTMLElement | null>(null);
const plain = ref(false);

function restack() {
  const el = host.value;
  if (!el) return;
  if (typeof el.showPopover !== 'function') {
    plain.value = true;
    return;
  }
  try {
    if (el.matches(':popover-open')) el.hidePopover();
    if (toasts.items.length) el.showPopover();
  } catch {
    plain.value = true;
  }
}

onMounted(restack);
watch(
  () => toasts.items.map((t) => t.id).join(','),
  () => void nextTick(restack),
);
</script>

<template>
  <div ref="host" class="toastHost" :class="{ plain }" popover="manual">
    <div v-for="toast in toasts.items" :key="toast.id" class="toast" :class="{ bad: toast.tone === 'bad' }" :role="toast.tone === 'bad' ? 'alert' : 'status'">
      <span class="fill">
        {{ toast.message }}
        <small v-if="toast.detail">{{ toast.detail }}</small>
      </span>
      <IconButton icon="close" label="Dispensar aviso" @click="toasts.dismiss(toast.id)" />
    </div>
  </div>
</template>
