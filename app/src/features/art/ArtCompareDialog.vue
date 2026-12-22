<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ConceptView } from '@/bridge/types';
import BlobImage from '@/ui/BlobImage.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import VTabs from '@/ui/VTabs.vue';
import { useArtDesk } from './desk';

/** Duas opções disponíveis lado a lado, cada uma com a sua origem. Escolher aqui só troca a opção exibida. */
const open = defineModel<boolean>('open', { required: true });
const desk = useArtDesk();

type View = 'both' | 'a' | 'b';
const views: { id: View; label: string }[] = [
  { id: 'both', label: 'Lado a lado' },
  { id: 'a', label: 'Só A' },
  { id: 'b', label: 'Só B' },
];

const view = ref<View>('both');
const aId = ref('');
const bId = ref('');

const options = computed(() => desk.concepts.filter((concept) => concept.state === 'ready' && concept.digest));
const a = computed(() => options.value.find((concept) => concept.id === aId.value) ?? null);
const b = computed(() => options.value.find((concept) => concept.id === bId.value) ?? null);
const shown = computed(() => [
  ...(view.value !== 'b' && a.value ? [{ side: 'A', concept: a.value }] : []),
  ...(view.value !== 'a' && b.value ? [{ side: 'B', concept: b.value }] : []),
]);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    const list = options.value;
    const first = list.find((concept) => concept.id === desk.selected?.id) ?? list.at(-1) ?? null;
    const others = list.filter((concept) => concept.id !== first?.id);
    // A outra ponta começa na opção da ficha aprovada em vigor, se houver; senão, na mais recente.
    const second = others.find((concept) => concept.id === desk.activeApproved?.conceptId) ?? others.at(-1) ?? null;
    aId.value = first?.id ?? '';
    bId.value = second?.id ?? '';
    view.value = 'both';
  },
  { immediate: true },
);

function facts(concept: ConceptView): string {
  const size = concept.width && concept.height ? `${concept.width} × ${concept.height} px` : 'tamanho não informado';
  return concept.seed ? `${size} · semente ${concept.seed}` : size;
}

function choose(concept: ConceptView) {
  desk.select(concept.id);
  open.value = false;
}
</script>

<template>
  <VDialog v-model:open="open" title="Comparar opções" size="wide">
    <div class="pickers">
      <label class="field">
        Opção A
        <select v-model="aId">
          <option v-for="concept in options" :key="concept.id" :value="concept.id">{{ desk.labelOf(concept) }} · {{ concept.originLabel }}</option>
        </select>
      </label>
      <label class="field">
        Opção B
        <select v-model="bId">
          <option v-for="concept in options" :key="concept.id" :value="concept.id">{{ desk.labelOf(concept) }} · {{ concept.originLabel }}</option>
        </select>
      </label>
    </div>

    <div class="row" style="margin: 14px 0 12px">
      <VTabs v-model="view" :items="views" label="Modo de comparação" />
    </div>

    <div class="comparison" :class="{ one: shown.length < 2 }">
      <figure v-for="item in shown" :key="item.side">
        <div class="stage shot">
          <span class="tag">{{ item.side }} · {{ desk.labelOf(item.concept) }} · {{ item.concept.originLabel }}</span>
          <BlobImage :digest="item.concept.digest" :alt="`Opção ${item.side}: ${desk.labelOf(item.concept)}. ${item.concept.originLabel}`" :max-side="0" />
        </div>
        <figcaption>
          <small>{{ facts(item.concept) }}</small>
          <VButton v-if="desk.selected?.id !== item.concept.id" @click="choose(item.concept)">Escolher esta opção</VButton>
          <small v-else>Opção em exibição</small>
        </figcaption>
      </figure>
    </div>
    <p v-if="a && b && a.id === b.id" class="versionNote">As duas pontas mostram a mesma opção. Escolha outra em A ou em B.</p>

    <template #actions>
      <VButton @click="open = false">Fechar</VButton>
    </template>
  </VDialog>
</template>

<style scoped>
.pickers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 0 12px;
}
.pickers .field {
  margin-top: 0;
}
figure {
  margin: 0;
  min-width: 0;
}
.shot {
  height: clamp(205px, 46vh, 520px);
  display: grid;
  place-items: center;
}
.shot :deep(img) {
  max-width: 100%;
  max-height: clamp(205px, 46vh, 520px);
  object-fit: contain;
  display: block;
}
.shot .tag {
  max-width: calc(100% - 20px);
  white-space: normal;
}
figcaption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
  min-height: 37px;
}
@media (max-width: 640px) {
  .comparison:not(.one) {
    grid-template-columns: 1fr;
  }
  .shot {
    height: clamp(160px, 30vh, 320px);
  }
  .shot :deep(img) {
    max-height: clamp(160px, 30vh, 320px);
  }
}
</style>
