<script setup lang="ts">
import { computed, useId } from 'vue';
import type { AssetView, RevisionView } from '@/bridge/types';
import MeasureTable from '@/features/review/MeasureTable.vue';
import { compareKind } from '@/features/review/compareMath';
import { stateNote } from '@/features/review/decision';
import { routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import BlobImage from '@/ui/BlobImage.vue';
import StatePill from '@/ui/StatePill.vue';
import VIcon from '@/ui/VIcon.vue';
import VTabs, { type TabItem } from '@/ui/VTabs.vue';
import { formatDateTime, formatInteger, shortHash, versionLabel } from '@/ui/format';
import { revisionTone } from '@/ui/tones';
import { REVISION_KIND_LABELS, groupedViews, isEstimated, measurementRows, paramLabel, sourceLabel, viewGroup, viewLabel, type ViewGroupId } from './production';
import { useModelingUi } from './uiState';

/**
 * Uma versão da peça na Modelagem: referência ao lado da versão, vistas em material, em cinza e de leitura,
 * medidas, partes editáveis, origem de cada valor, limitações e avisos. Só leitura: a decisão é no comparador.
 */
const props = defineProps<{ revision: RevisionView; asset: AssetView }>();

const studio = useStudio();
const ui = useModelingUi();
const titleId = useId();

const projectId = computed(() => studio.projectId ?? '');
const version = computed(() => versionLabel(props.revision.version));
const parent = computed(() => studio.revisionById(props.revision.parentRevisionId));
const sheet = computed(() => studio.sheetById(props.revision.sheetId));
const kind = computed(() => compareKind(props.revision, !!sheet.value?.imageDigest));
const note = computed(() => stateNote(props.revision));

// ───────────────────────── Vistas ─────────────────────────

const groups = computed(() => groupedViews(props.revision.views));
const viewName = computed(() => {
  const stored = ui.state.value.view;
  return stored && stored in props.revision.views ? stored : (groups.value[0]?.names[0] ?? '');
});
const group = computed<ViewGroupId>(() => (viewName.value ? viewGroup(viewName.value) : 'material'));
const groupItems = computed<TabItem<ViewGroupId>[]>(() => groups.value.map((item) => ({ id: item.id, label: item.label })));
const groupViews = computed(() => groups.value.find((item) => item.id === group.value)?.names ?? []);

function setGroup(id: ViewGroupId) {
  const first = groups.value.find((item) => item.id === id)?.names[0];
  if (first) ui.patch({ view: first });
}
function setView(event: Event) {
  ui.patch({ view: (event.target as HTMLSelectElement).value });
}

const reference = computed(() => {
  if (!viewName.value) return null;
  if (kind.value === 'versions') {
    const digest = props.revision.baseViews[viewName.value];
    if (!digest) return null;
    const base = parent.value ? ` ${versionLabel(parent.value.version)}` : '';
    return { digest, tag: `Base${base}`, alt: `Base${base} de ${props.asset.name}, vista ${viewLabel(viewName.value)}` };
  }
  if (kind.value === 'concept' && sheet.value) return { digest: sheet.value.imageDigest, tag: 'Conceito 2D', alt: `Imagem de conceito aprovada de ${props.asset.name}` };
  return null;
});
const shownTag = computed(() => (kind.value === 'concept' ? `Modelo 3D ${version.value}` : props.revision.kind === 'baseline' ? `Versão inicial ${version.value}` : `Candidata ${version.value}`));

// ───────────────────────── Medidas ─────────────────────────

const rows = computed(() => {
  const reference = kind.value === 'concept' && sheet.value ? { heightMm: sheet.value.payload.heightMm, spanMm: sheet.value.derived?.spanMm } : {};
  return measurementRows(props.revision.measurements, parent.value?.measurements ?? null, reference);
});
const beforeLabel = computed(() => (kind.value === 'concept' ? 'Ficha aprovada' : parent.value ? `Base · ${versionLabel(parent.value.version)}` : 'Base'));
const afterLabel = computed(() => (kind.value === 'concept' ? `Modelo 3D · ${version.value}` : `Esta versão · ${version.value}`));

/** Orçamento da ficha ao lado do que a malha desta versão tem. */
const budget = computed(() => {
  const limit = sheet.value?.payload.budget;
  const m = props.revision.measurements;
  if (!limit || (m.triangles === undefined && m.slots === undefined)) return null;
  return { triangles: m.triangles ?? null, maxTriangles: limit.triangles, slots: m.slots ?? null, maxSlots: limit.slots };
});

const qaRoute = computed(() => routeFor(projectId.value, { area: 'qualidade', assetId: props.asset.id, revisionId: props.revision.id, ...(props.revision.workId ? { workId: props.revision.workId } : {}) }));
const compareRoute = computed(() => routeFor(projectId.value, { area: 'comparador', assetId: props.asset.id, revisionId: props.revision.id, ...(props.revision.workId ? { workId: props.revision.workId } : {}) }));
</script>

<template>
  <article class="panel version" :aria-labelledby="titleId">
    <div class="between">
      <h3 :id="titleId">{{ version }} · {{ REVISION_KIND_LABELS[revision.kind] }}</h3>
      <span class="row pills">
        <span v-if="revision.isCurrent" class="tag ready">Vale na biblioteca</span>
        <StatePill :label="revision.stateLabel" :tone="revisionTone(revision.state)" />
      </span>
    </div>
    <p class="sub">
      Tentativa {{ revision.attempt }} · criada em {{ formatDateTime(revision.createdAt) }}<template v-if="revision.note"> · {{ revision.note }}</template>
    </p>
    <p v-if="note" class="info" :class="revision.state === 'approved' ? 'good' : revision.state === 'qa_failed' ? 'bad' : 'warn'">{{ note }}</p>

    <template v-if="viewName">
      <div class="viewBar">
        <VTabs :items="groupItems" :model-value="group" label="Tipo de vista" @update:model-value="setGroup" />
        <label class="viewPick">
          <span>Vista</span>
          <select :value="viewName" :disabled="groupViews.length < 2" :aria-label="`Vista de ${version}`" @change="setView">
            <option v-for="name in groupViews" :key="name" :value="name">{{ viewLabel(name) }}</option>
          </select>
        </label>
      </div>
      <div class="comparison" :class="{ one: !reference }">
        <div v-if="reference" class="stage turn">
          <span class="tag">{{ reference.tag }}</span>
          <BlobImage :digest="reference.digest" :alt="reference.alt" :max-side="720" />
        </div>
        <div class="stage turn">
          <span class="tag">{{ shownTag }}</span>
          <BlobImage :digest="revision.views[viewName] ?? null" :alt="`${shownTag} de ${asset.name}, vista ${viewLabel(viewName)}`" :max-side="720" />
        </div>
      </div>
      <p class="versionNote">
        Câmera: {{ revision.cameraLabel }}.
        <template v-if="kind === 'versions' && !reference"> A base não tem esta vista.</template>
        <template v-else-if="kind === 'single'"> Esta versão não tem referência para comparar.</template>
        <template v-else-if="kind === 'concept'"> O conceito é uma imagem 2D: a perspectiva só coincide nas vistas de frente.</template>
      </p>
    </template>
    <p v-else class="info" role="status">Esta versão ainda não tem vistas renderizadas.</p>

    <div v-if="budget" class="stats" aria-label="Orçamento da ficha">
      <span>
        <small>Triângulos</small>
        <b>{{ formatInteger(budget.triangles) }} de {{ formatInteger(budget.maxTriangles) }}</b>
      </span>
      <span>
        <small>Materiais na malha</small>
        <b>{{ formatInteger(budget.slots) }} de {{ formatInteger(budget.maxSlots) }}</b>
      </span>
    </div>

    <h4>Medidas</h4>
    <MeasureTable :rows="rows" :caption="kind === 'concept' ? 'Ficha aprovada e modelo 3D' : 'Base e esta versão'" :before-label="beforeLabel" :after-label="afterLabel" />

    <template v-if="revision.parts.length">
      <h4>Partes editáveis no fonte</h4>
      <div class="tableWrap" tabindex="0" role="region" :aria-label="`Partes editáveis de ${version}`">
        <table class="data">
          <thead>
            <tr>
              <th scope="col">Parte</th>
              <th scope="col">Tipo</th>
              <th scope="col">Material</th>
              <th scope="col">Editável</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="part in revision.parts" :key="part.name">
              <th scope="row" class="rowHead">{{ part.name }}</th>
              <td>{{ part.kind }}</td>
              <td>{{ part.material }}</td>
              <td>{{ part.editable }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="revision.provenance.length">
      <h4>De onde veio cada valor</h4>
      <div class="tableWrap" tabindex="0" role="region" :aria-label="`Origem dos valores de ${version}`">
        <table class="data">
          <thead>
            <tr>
              <th scope="col">Valor</th>
              <th scope="col">Usado</th>
              <th scope="col">Origem</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in revision.provenance" :key="item.param">
              <th scope="row" class="rowHead">{{ paramLabel(item.param) }}</th>
              <td>{{ item.value }}</td>
              <td>
                <span class="tag" :class="{ wait: isEstimated(item.source) }">{{ sourceLabel(item.source) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="revision.limitations.length">
      <h4>Limitações</h4>
      <ul class="bullets">
        <li v-for="item in revision.limitations" :key="item">{{ item }}</li>
      </ul>
    </template>

    <template v-if="revision.warnings.length">
      <h4>Avisos</h4>
      <ul class="warnings" :aria-label="`Avisos de ${version}`">
        <li v-for="warning in revision.warnings" :key="warning.code" class="info warn">
          {{ warning.message }}
          <span class="tag" :class="revision.acknowledged.includes(warning.code) ? 'ready' : 'wait'">
            {{ revision.acknowledged.includes(warning.code) ? 'Reconhecido' : 'Aguarda o seu reconhecimento no comparador' }}
          </span>
        </li>
      </ul>
    </template>

    <h4>Arquivos</h4>
    <dl class="kv">
      <dt>Fonte .blend</dt>
      <dd class="hashText" :title="revision.blendDigest ?? undefined">{{ shortHash(revision.blendDigest) }}</dd>
      <dt>GLB</dt>
      <dd class="hashText" :title="revision.glbDigest ?? undefined">{{ shortHash(revision.glbDigest) }}</dd>
      <dt>Manifesto</dt>
      <dd class="hashText" :title="revision.manifestHash ?? undefined">{{ shortHash(revision.manifestHash) }}</dd>
    </dl>

    <div class="end">
      <RouterLink v-if="revision.kind !== 'baseline'" class="btn as-button" :to="qaRoute" :aria-label="`Ver o laudo de ${version}`"><VIcon name="review" />Ver laudo</RouterLink>
      <RouterLink class="as-button" :class="revision.state === 'in_review' ? 'primary' : 'btn'" :to="compareRoute" :aria-label="`Abrir ${version} no comparador`">
        <VIcon name="compare" />{{ revision.state === 'in_review' ? 'Comparar e decidir' : 'Abrir no comparador' }}
      </RouterLink>
    </div>
  </article>
</template>

<style scoped>
.version h4 {
  font-size: 0.9rem;
  margin: 18px 0 8px;
}
.pills {
  gap: 8px;
  flex-wrap: wrap;
}
.sub {
  font-size: 0.84rem;
  color: var(--muted);
}
.version .info {
  margin: 10px 0 0;
}
.viewBar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  margin: 14px 0 10px;
}
.viewPick {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  color: #c5c6d0;
}
.viewPick select {
  width: auto;
  min-width: 170px;
  padding: 7px 32px 7px 11px;
}
.turn {
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
}
.turn :deep(img) {
  justify-self: center;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  padding: 10px;
}
.rowHead {
  color: #e2e2ed;
  font-size: inherit;
  font-weight: 500;
  white-space: normal;
  border-bottom: 1px solid #ffffff0d;
}
tr:last-child .rowHead {
  border-bottom: 0;
}
.bullets {
  display: grid;
  gap: 6px;
  padding-left: 18px;
  list-style: disc;
  font-size: 0.88rem;
  color: #c9cad6;
}
.warnings {
  display: grid;
  gap: 8px;
}
.warnings .info {
  margin: 0;
  display: grid;
  gap: 8px;
  justify-items: start;
}
</style>
