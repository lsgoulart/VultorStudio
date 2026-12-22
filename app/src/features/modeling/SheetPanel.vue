<script setup lang="ts">
import { computed } from 'vue';
import type { AssetView, MaterialKey } from '@/bridge/types';
import { routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { formatInteger, shortHash } from '@/ui/format';
import { useAction } from '@/ui/useAction';
import { MATERIAL_LABELS, assetWorks, formatMeasure, startModelReason } from './production';

/**
 * Referência da peça: a ficha aprovada em Arte, com as medidas e cores que a Modelagem recebe,
 * e o pedido "Iniciar modelagem" quando ainda não há construção aberta a partir dela.
 */
const props = defineProps<{ asset: AssetView }>();

const studio = useStudio();
const toasts = useToasts();

const projectId = computed(() => studio.projectId ?? '');
const sheet = computed(() => studio.sheetById(props.asset.head.activeSheetId));
const works = computed(() => assetWorks(studio.snapshot, props.asset.id));
const reason = computed(() => startModelReason(props.asset, sheet.value, works.value));
/** Já houve construção a partir desta ficha que não está mais aberta. */
const previous = computed(() => works.value.find((work) => work.kind === 'create' && work.plan?.reference.sheetId === sheet.value?.id) ?? null);

const colors = computed(() => {
  const materials = sheet.value?.payload.materials ?? {};
  return (Object.keys(MATERIAL_LABELS) as MaterialKey[])
    .filter((key) => materials[key])
    .map((key) => ({ key, label: MATERIAL_LABELS[key], color: materials[key]!.color, source: materials[key]!.source === 'amostra' ? 'amostra da imagem' : 'escolhida à mão' }));
});

const artRoute = computed(() => routeFor(projectId.value, { area: 'arte', assetId: props.asset.id }));

const start = useAction(async () => {
  if (!sheet.value) return;
  try {
    await studio.run('start_model', { assetId: props.asset.id, sheetId: sheet.value.id });
    toasts.info('Modelagem iniciada.', 'Atlas constrói a peça a partir da ficha aprovada. Acompanhe em "Trabalhos".');
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  }
});
</script>

<template>
  <section class="panel" aria-labelledby="model-sheet">
    <div class="between">
      <h2 id="model-sheet">Referência da peça</h2>
      <span v-if="sheet" class="tag" :class="sheet.state === 'approved' ? 'ready' : 'wait'">Ficha r{{ sheet.revision }} · {{ sheet.stateLabel }}</span>
    </div>

    <template v-if="!sheet">
      <p class="muted">
        Esta peça não tem ficha aprovada. A ficha nasce em Arte, quando você aprova um conceito com as medidas e as cores marcadas. Peça importada do Blender usa a própria cena como referência.
      </p>
      <div class="end">
        <RouterLink class="btn as-button" :to="artRoute"><VIcon name="image" />Abrir a Arte desta peça</RouterLink>
      </div>
    </template>

    <template v-else>
      <div class="sheetGrid">
        <div class="stage sheetImage">
          <span class="tag">Conceito 2D aprovado</span>
          <BlobImage :digest="sheet.imageDigest" :alt="`Imagem de conceito aprovada de ${asset.name}`" :max-side="720" />
        </div>
        <div class="fill">
          <dl class="kv">
            <dt>Altura</dt>
            <dd>{{ formatMeasure(sheet.payload.heightMm, 'mm') }}</dd>
            <dt>Vão entre as pontas</dt>
            <dd>{{ formatMeasure(sheet.derived?.spanMm, 'mm') }}</dd>
            <dt>Orçamento</dt>
            <dd>{{ formatInteger(sheet.payload.budget.triangles) }} triângulos · {{ formatInteger(sheet.payload.budget.slots) }} materiais</dd>
            <dt>Raio da empunhadura</dt>
            <dd>{{ formatMeasure(sheet.payload.inferred.gripRadiusMm, 'mm') }} <span class="tag wait">Estimado</span></dd>
            <dt>Profundidade da bolsa</dt>
            <dd>{{ formatMeasure(sheet.payload.inferred.pouchDepthMm, 'mm') }} <span class="tag wait">Estimado</span></dd>
            <dt>Origem e direitos</dt>
            <dd>{{ sheet.payload.rights || 'Não informado' }}</dd>
            <dt>Pacote da ficha</dt>
            <dd class="hashText" :title="sheet.packageHash ?? undefined">{{ shortHash(sheet.packageHash) }}</dd>
          </dl>
          <ul v-if="colors.length" class="colors" aria-label="Cores da ficha">
            <li v-for="item in colors" :key="item.key">
              <i :style="{ background: item.color }" aria-hidden="true"></i>
              <span class="vgroup">
                <b>{{ item.label }}</b>
                <small class="mono">{{ item.color.toUpperCase() }}</small>
                <small>{{ item.source }}</small>
              </span>
            </li>
          </ul>
        </div>
      </div>
      <p class="versionNote">A ficha só traz a vista de frente. Verso, profundidade e espessuras são estimados pelo estúdio e aparecem marcados em cada versão.</p>
      <p v-if="previous && !reason" class="info" role="status">Já existe uma construção a partir desta ficha: “{{ previous.title }}” ({{ previous.stateLabel }}). Iniciar de novo cria outra versão candidata.</p>
      <div class="end">
        <RouterLink class="btn as-button" :to="artRoute"><VIcon name="image" />Abrir a ficha em Arte</RouterLink>
        <VButton variant="primary" icon="play" :busy="start.busy.value" :reason="reason" @click="start.run()">Iniciar modelagem</VButton>
      </div>
    </template>
  </section>
</template>

<style scoped>
.sheetGrid {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 18px;
  margin-top: 12px;
  align-items: start;
}
.sheetImage {
  height: clamp(200px, 30vh, 320px);
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
}
.sheetImage :deep(img) {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  padding: 10px;
}
.kv {
  margin-top: 0;
}
.kv .tag {
  margin-left: 6px;
}
.colors {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(128px, 1fr));
  gap: 10px;
  margin-top: 14px;
}
.colors li {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.colors i {
  width: 34px;
  height: 34px;
  border-radius: 8px;
  border: 1px solid #ffffff2e;
  flex: none;
}
.colors b {
  font-size: 0.86rem;
}
.colors small {
  font-size: 0.76rem;
}
.info {
  margin: 12px 0 0;
}
@media (max-width: 760px) {
  .sheetGrid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
