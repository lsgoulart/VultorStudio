<script setup lang="ts">
import { computed } from 'vue';
import type { AssetView } from '@/bridge/types';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import { formatNumber } from '@/ui/format';
import { useAction } from '@/ui/useAction';
import JobList from './JobList.vue';
import { INSPECTION_LABELS, assetRevisions, inspectionTone, isActiveJob } from './production';

/** Estado da inspeção da cena: versão do Blender, unidade, câmera, impedimentos e pontos de referência. */
const props = defineProps<{ asset: AssetView }>();

const studio = useStudio();
const toasts = useToasts();

const inspection = computed(() => props.asset.inspection);
const jobs = computed(() => (studio.snapshot?.jobs ?? []).filter((job) => job.assetId === props.asset.id && job.kind === 'inspect'));
const active = computed(() => jobs.value.filter(isActiveJob));
/** Última inspeção que não terminou bem, enquanto a peça continuar nesse estado. */
const lastFailed = computed(() => (props.asset.inspectionState === 'failed' ? ([...jobs.value].reverse().find((job) => job.status === 'failed' || job.status === 'interrupted') ?? null) : null));
const hasScene = computed(() => !!props.asset.sourceDigest || assetRevisions(studio.snapshot, props.asset.id).some((revision) => revision.blendDigest));

const reason = computed(() => {
  if (!hasScene.value) return 'Esta peça ainda não tem cena 3D para inspecionar.';
  if (active.value.length || props.asset.inspectionState === 'pending') return 'A inspeção desta peça já está em andamento.';
  return null;
});

const inspect = useAction(async () => {
  try {
    await studio.run('inspect_source', { assetId: props.asset.id });
    toasts.info('Inspeção na fila.', 'A cena é só lida: nada é alterado.');
  } catch {
    // O aviso com a mensagem e a ação já foi mostrado pelo store, que também releu o estado.
  }
});

const emptyText = computed(() => {
  switch (props.asset.inspectionState) {
    case 'pending':
      return 'A cena está sendo lida. O resultado aparece aqui quando a inspeção terminar.';
    case 'failed':
      return 'A última inspeção não terminou. A cena não foi alterada.';
    default:
      return hasScene.value ? 'Esta cena ainda não foi inspecionada.' : 'Esta peça ainda não tem cena 3D. Ela nasce quando a Modelagem constrói a peça a partir da ficha aprovada, ou quando você importa um .blend.';
  }
});
</script>

<template>
  <section class="panel" aria-labelledby="model-inspection">
    <div class="between">
      <h2 id="model-inspection">Inspeção da cena</h2>
      <StatePill :label="INSPECTION_LABELS[asset.inspectionState]" :tone="inspectionTone(asset.inspectionState)" />
    </div>

    <JobList v-if="active.length" :jobs="active" label="Inspeção em andamento" />
    <div v-if="lastFailed" class="info bad" role="alert">
      <b>A inspeção falhou.</b>
      <template v-if="lastFailed.error"> {{ lastFailed.error.message }} {{ lastFailed.error.action }}</template>
    </div>

    <p v-if="!inspection" class="muted">{{ emptyText }}</p>
    <template v-else>
      <ul v-if="inspection.impediments.length" class="impediments" aria-label="Impedimentos da cena">
        <li v-for="item in inspection.impediments" :key="item.code" class="info warn"><b>Impedimento.</b> {{ item.message }}</li>
      </ul>
      <dl class="kv">
        <dt>Blender</dt>
        <dd>{{ inspection.blender }}</dd>
        <dt>Unidade</dt>
        <dd>{{ formatNumber(inspection.unit.mmPerUnit, 0) }} mm por unidade da cena</dd>
        <dt>Quadro</dt>
        <dd>{{ inspection.frame }}</dd>
        <dt>Câmera</dt>
        <dd>{{ inspection.camera ?? 'A cena não tem câmera: o estúdio usa uma câmera temporária, igual para base e candidata.' }}</dd>
        <dt>Objetos</dt>
        <dd>{{ inspection.objects.length }}</dd>
      </dl>

      <h3>Pontos de referência da cena</h3>
      <p v-if="!inspection.anchors.length" class="muted">A cena não tem pontos de referência (objetos vazios). Você pode informar um ponto em milímetros em "Alvo e apoio".</p>
      <ul v-else class="anchors" aria-label="Pontos de referência da cena">
        <li v-for="anchor in inspection.anchors" :key="anchor.name">
          <b>{{ anchor.name }}</b>
          <small>
            X {{ formatNumber(anchor.worldMm[0], 1) }} · Y {{ formatNumber(anchor.worldMm[1], 1) }} · Z {{ formatNumber(anchor.worldMm[2], 1) }} mm<template v-if="anchor.nearestMesh">
              · a {{ formatNumber(anchor.distanceMm, 1) }} mm de {{ anchor.nearestMesh }}</template
            >
          </small>
        </li>
      </ul>
    </template>

    <div class="end">
      <VButton icon="refresh" :busy="inspect.busy.value" :reason="reason" @click="inspect.run()">Inspecionar de novo</VButton>
    </div>
  </section>
</template>

<style scoped>
h3 {
  font-size: 0.92rem;
  margin: 18px 0 8px;
}
.impediments {
  display: grid;
  gap: 8px;
  margin-bottom: 6px;
}
.impediments .info,
.info.bad {
  margin: 0 0 10px;
}
.anchors {
  display: grid;
  gap: 8px;
}
.anchors li {
  display: grid;
  gap: 2px;
  padding: 10px 12px;
  border-radius: 9px;
  background: #ffffff07;
  font-size: 0.88rem;
}
</style>
