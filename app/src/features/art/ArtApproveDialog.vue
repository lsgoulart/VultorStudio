<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { SheetView } from '@/bridge/types';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { useArtDesk } from './desk';
import { compareRows, MATERIAL_KEYS, MATERIAL_LABELS } from './sheet';

/**
 * Conferência antes de aprovar. A aprovação só acontece no botão de confirmar deste diálogo,
 * com a ficha e a revisão capturadas na abertura: o que o diretor confere é o que será aprovado.
 */
const open = defineModel<boolean>('open', { required: true });
const desk = useArtDesk();
const toasts = useToasts();

const target = ref<SheetView | null>(null);

watch(
  open,
  (isOpen) => {
    if (!isOpen) return;
    target.value = desk.savedSheet;
    desk.approve.error = null;
  },
  { immediate: true },
);

const concept = computed(() => desk.concepts.find((item) => item.id === target.value?.conceptId) ?? null);
/** Revisão aprovada em vigor, quando esta aprovação vai substituí-la. */
const previous = computed(() => (desk.activeApproved && desk.activeApproved.id !== target.value?.id ? desk.activeApproved : null));
const rows = computed(() => (target.value ? compareRows(previous.value, target.value) : []));
const slingshot = computed(() => desk.asset.family === 'slingshot');

const sources = computed(() => {
  const materials = target.value?.payload.materials ?? {};
  const named = (source: 'amostra' | 'manual') => MATERIAL_KEYS.filter((key) => materials[key]?.source === source).map((key) => MATERIAL_LABELS[key].toLowerCase());
  return { sampled: named('amostra'), manual: named('manual') };
});

async function confirm() {
  const sheet = target.value;
  if (!sheet) return;
  const result = await desk.approve.run(sheet.id, sheet.lockVersion);
  // Em caso de recusa o erro fica neste diálogo: o resto da página está inerte.
  if (!result) return;
  open.value = false;
  if (!result.workId) toasts.info('Conceito aprovado.', `A ficha r${result.sheet.revision} fica guardada como referência.`);
}
</script>

<template>
  <VDialog v-model:open="open" title="Aprovar conceito" size="detail" :locked="desk.approve.busy">
    <template v-if="target && concept">
      <div class="summary">
        <div class="stage shot">
          <span class="tag">{{ concept.originLabel }}</span>
          <BlobImage :digest="target.imageDigest" :alt="`${desk.labelOf(concept)} de ${desk.asset.name}`" :max-side="512" />
        </div>
        <dl class="kv">
          <dt>Peça</dt>
          <dd>{{ desk.asset.name }}</dd>
          <dt>Imagem</dt>
          <dd>{{ desk.labelOf(concept) }} · {{ target.payload.annotationFrame.width }} × {{ target.payload.annotationFrame.height }} px</dd>
          <dt>Origem</dt>
          <dd>{{ concept.originLabel }}</dd>
          <dt>Ficha</dt>
          <dd>Revisão r{{ target.revision }}{{ previous ? `, no lugar da r${previous.revision} em vigor` : '' }}</dd>
        </dl>
      </div>

      <h3>Medidas e cores</h3>
      <div class="tableWrap">
        <table class="measures">
          <caption class="vh">
            Medidas, cores, estimados e orçamento da ficha
          </caption>
          <thead>
            <tr>
              <th scope="col">Item</th>
              <th v-if="previous" scope="col">Em vigor (r{{ previous.revision }})</th>
              <th scope="col">{{ previous ? `Nova (r${target.revision})` : 'Valor' }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.label" :class="{ changed: row.changed }">
              <th scope="row">{{ row.label }}</th>
              <td v-if="previous">
                <i v-if="row.previous.startsWith('#')" class="colorDot" :style="{ background: row.previous }"></i>
                {{ row.previous }}
              </td>
              <td>
                <i v-if="row.next.startsWith('#')" class="colorDot" :style="{ background: row.next }"></i>
                {{ row.next }}
                <span v-if="row.changed" class="vh">(mudou)</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="small">
        <template v-if="sources.sampled.length">Cores por amostra da imagem: {{ sources.sampled.join(', ') }}.</template>
        <template v-if="sources.manual.length"> Cores por valor manual: {{ sources.manual.join(', ') }}.</template>
        Raio da pega e profundidade da bolsa são estimados, não medidos.
      </p>

      <h3>Características fixas</h3>
      <ul v-if="target.payload.preserve.length" class="plain">
        <li v-for="(line, index) in target.payload.preserve" :key="index">{{ line }}</li>
      </ul>
      <p v-else class="small">Nenhuma.</p>

      <h3>Direitos e origem</h3>
      <p class="notes small">{{ target.payload.rights || 'Não declarado.' }}</p>

      <p class="info">
        <template v-if="slingshot">Ao confirmar, o conceito segue para a Modelagem com esta imagem, estas medidas e estas cores, e a tela abre o trabalho de Atlas.</template>
        <template v-else>Esta peça não é da família estilingue. Ao confirmar, o conceito fica aprovado e guardado como referência; o Gestor informa o que acontece depois.</template>
        <template v-if="previous"> A revisão r{{ previous.revision }} deixa de valer e os trabalhos de modelagem que ainda usam a ficha anterior ficam marcados como desatualizados.</template>
      </p>

      <div v-if="desk.approve.error" class="info bad" role="alert">
        <p>
          <b>{{ desk.approve.error.message }}</b>
        </p>
        <p v-if="desk.approve.error.action">{{ desk.approve.error.action }}</p>
      </div>
    </template>
    <p v-else>A ficha desta opção não está mais disponível. Feche e escolha a opção de novo.</p>

    <template #actions>
      <VButton :disabled="desk.approve.busy" @click="open = false">Cancelar</VButton>
      <VButton v-if="target && concept" variant="primary" icon="check" :busy="desk.approve.busy" @click="confirm">Confirmar aprovação</VButton>
    </template>
  </VDialog>
</template>

<style scoped>
.summary {
  display: grid;
  grid-template-columns: minmax(0, 200px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.shot {
  aspect-ratio: 1;
  display: grid;
  place-items: center;
}
.shot :deep(img) {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.shot .tag {
  max-width: calc(100% - 20px);
  white-space: normal;
}
.kv {
  margin-top: 0;
}
.kv dd {
  margin: 0;
}
h3 {
  margin: 18px 0 8px;
  font-size: 0.95rem;
}
.tableWrap {
  overflow-x: auto;
}
.measures {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
}
.measures th,
.measures td {
  padding: 6px 8px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  font-weight: 400;
  vertical-align: middle;
}
.measures thead th {
  color: var(--muted);
}
.measures tr.changed td:last-child {
  color: #edc17e;
  font-weight: 600;
}
.colorDot {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  border: 1px solid #ffffff50;
  margin-right: 6px;
  vertical-align: -1px;
}
.small {
  font-size: 0.86rem;
  margin: 8px 0 0;
}
.plain {
  margin: 0;
  padding-left: 18px;
  font-size: 0.88rem;
  color: #cfcfda;
}
.info {
  margin: 16px 0 0;
}
.info p {
  margin: 0 0 6px;
}
@media (max-width: 560px) {
  .summary {
    grid-template-columns: minmax(0, 1fr);
  }
  .shot {
    max-width: 220px;
  }
}
</style>
