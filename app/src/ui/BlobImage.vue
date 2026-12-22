<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import type { Digest } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { acquireBlobUrl, releaseBlobUrl } from './blobUrls';
import VIcon from './VIcon.vue';

/**
 * Imagem do projeto pelo digest. Carrega por `bridge.blob`, nunca por caminho ou protocolo de arquivo.
 * `maxSide` 0 pede o tamanho real. Sem digest, mostra o slot `empty`.
 */
const props = withDefaults(
  defineProps<{
    digest: Digest | null;
    alt: string;
    maxSide?: number;
    /** Projeto dono da imagem. Padrão: projeto aberto. */
    projectId?: string | null;
  }>(),
  { maxSide: 0, projectId: null },
);

const emit = defineEmits<{ load: [event: Event] }>();

const studio = useStudio();
const src = ref<string | null>(null);
const failed = ref(false);
let held: { projectId: string; digest: Digest; maxSide: number } | null = null;
let generation = 0;

function drop() {
  if (held) releaseBlobUrl(held.projectId, held.digest, held.maxSide);
  held = null;
}

async function load() {
  const run = ++generation;
  drop();
  src.value = null;
  failed.value = false;
  const projectId = props.projectId ?? studio.projectId;
  if (!props.digest || !projectId) return;
  const want = { projectId, digest: props.digest, maxSide: props.maxSide };
  held = want;
  try {
    const url = await acquireBlobUrl(want.projectId, want.digest, want.maxSide);
    if (run === generation) src.value = url;
  } catch {
    if (run === generation) failed.value = true;
  }
}

watch(() => [props.digest, props.maxSide, props.projectId, studio.projectId], load, { immediate: true });

onBeforeUnmount(() => {
  generation += 1;
  drop();
});
</script>

<template>
  <img v-if="src" :src="src" :alt="alt" draggable="false" @load="emit('load', $event)" />
  <span v-else-if="failed" class="blobFallback" role="img" :aria-label="`${alt}: imagem indisponível`" title="Imagem indisponível"><VIcon name="alert" /></span>
  <slot v-else-if="!digest" name="empty">
    <span class="blobFallback" aria-hidden="true"><VIcon name="image" /></span>
  </slot>
  <span v-else class="blobFallback" role="img" :aria-label="`${alt}: carregando`"><VIcon name="image" /></span>
</template>

<style scoped>
.blobFallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-height: 34px;
  color: #8f8ca3;
}
</style>
