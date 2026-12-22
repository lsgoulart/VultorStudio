<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { Region, RevisionView } from '@/bridge/types';
import { REVISION_KIND_LABELS, measurementRows, orderedViews, queryText, viewLabel } from '@/features/modeling/production';
import { latestRun } from '@/features/qa/report';
import { areaRoute, routeFor } from '@/router/areas';
import { useStudio, type CompareMode } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import BlobImage from '@/ui/BlobImage.vue';
import EmptyState from '@/ui/EmptyState.vue';
import IconButton from '@/ui/IconButton.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import VTabs, { type TabItem } from '@/ui/VTabs.vue';
import { formatDateTime, versionLabel } from '@/ui/format';
import { qaTone, revisionTone } from '@/ui/tones';
import CompareStage, { type StageSide } from './CompareStage.vue';
import DecisionPanel from './DecisionPanel.vue';
import MeasureTable from './MeasureTable.vue';
import { compareKind, normalizeView, overlayReason, regionText, stepZoom, zoomAt, zoomLabel, type ViewState } from './compareMath';
import { decisionGate, isReadOnly, lastDecision, stateNote } from './decision';

/**
 * Comparador: referência e versão exibida com a mesma câmera, medidas antes e depois, avisos, pendências
 * e a decisão do diretor. Sem parâmetro de rota, lista as versões do projeto.
 */
const studio = useStudio();
const toasts = useToasts();
const route = useRoute();
const router = useRouter();

const projectId = computed(() => studio.projectId ?? '');

const wantedId = computed(() => {
  const param = route.params.revisionId;
  if (typeof param === 'string' && param) return param;
  return queryText(route.query.revisionId) ?? studio.workById(queryText(route.query.workId))?.currentRevisionId ?? null;
});
const revision = computed(() => studio.revisionById(wantedId.value));
const asset = computed(() => studio.assetById(revision.value?.assetId));
const parent = computed(() => studio.revisionById(revision.value?.parentRevisionId));
const sheet = computed(() => studio.sheetById(revision.value?.sheetId));
const qaRun = computed(() => latestRun(studio.snapshot, revision.value));

// ───────────────────────── Lista de versões ─────────────────────────

const filterAsset = computed(() => studio.assetById(studio.ui.assetFilter));
const scope = computed<RevisionView[]>(() => {
  const filter = filterAsset.value?.id;
  return (studio.snapshot?.revisions ?? []).filter((item) => !filter || item.assetId === filter);
});
const newestFirst = (a: RevisionView, b: RevisionView) => b.createdAt.localeCompare(a.createdAt) || b.version - a.version;
const waiting = computed(() => scope.value.filter((item) => item.state === 'in_review').sort(newestFirst));
const others = computed(() => scope.value.filter((item) => item.state !== 'in_review').sort(newestFirst));

function open(item: RevisionView) {
  void router.push(areaRoute(projectId.value, 'comparador', item.id));
}

// ───────────────────────── Imagens comparadas ─────────────────────────

const kind = computed(() => (revision.value ? compareKind(revision.value, !!sheet.value?.imageDigest) : 'single'));
const views = computed(() => (revision.value ? orderedViews(revision.value.views) : []));
const viewName = computed(() => {
  const stored = studio.ui.comparator.view;
  return stored && views.value.includes(stored) ? stored : (views.value[0] ?? '');
});
const version = computed(() => (revision.value ? versionLabel(revision.value.version) : ''));

const sideA = computed<StageSide | null>(() => {
  const item = revision.value;
  if (!item || !viewName.value) return null;
  if (kind.value === 'versions') {
    const digest = item.baseViews[viewName.value];
    if (!digest) return null;
    const base = parent.value ? ` ${versionLabel(parent.value.version)}` : '';
    return { digest, tag: `A · Base${base}`, alt: `Base${base} de ${asset.value?.name ?? 'peça'}, vista ${viewLabel(viewName.value)}` };
  }
  if (kind.value === 'concept' && sheet.value) return { digest: sheet.value.imageDigest, tag: 'A · Conceito 2D', alt: `Imagem de conceito aprovada de ${asset.value?.name ?? 'peça'}` };
  return null;
});

const sideB = computed<StageSide>(() => {
  const item = revision.value;
  const what = kind.value === 'concept' ? 'Modelo 3D' : item?.state === 'approved' ? 'Versão' : 'Candidata';
  return {
    digest: item?.views[viewName.value] ?? null,
    tag: `B · ${what} ${version.value}`,
    alt: `${what} ${version.value} de ${asset.value?.name ?? 'peça'}, vista ${viewLabel(viewName.value)}`,
  };
});

const noReference = computed(() => {
  if (sideA.value) return null;
  return kind.value === 'versions' ? 'A base não tem esta vista.' : 'Esta versão não tem referência para comparar.';
});
const modeItems = computed<TabItem<CompareMode>[]>(() => [
  { id: 'lado', label: 'Lado a lado', reason: noReference.value },
  { id: 'ab', label: 'A/B', reason: noReference.value },
  { id: 'sobreposicao', label: 'Sobreposição', reason: overlayReason(kind.value, viewName.value, !!sideA.value) },
]);
/** Modo em uso: o guardado, se esta vista permitir; senão, lado a lado. */
const mode = computed<CompareMode>(() => {
  const stored = studio.ui.comparator.mode;
  return modeItems.value.some((item) => item.id === stored && !item.reason) ? stored : 'lado';
});
const overlayNote = computed(() => (kind.value === 'concept' ? (modeItems.value.find((item) => item.id === 'sobreposicao')?.reason ?? null) : null));

const sideItems = computed<TabItem<'a' | 'b'>[]>(() => [
  { id: 'a', label: sideA.value?.tag ?? 'A' },
  { id: 'b', label: sideB.value.tag },
]);

const view = computed<ViewState>(() => ({ zoom: studio.ui.comparator.zoom, panX: studio.ui.comparator.panX, panY: studio.ui.comparator.panY }));

function setView(next: ViewState) {
  Object.assign(studio.ui.comparator, normalizeView(next));
}
function setMode(next: CompareMode) {
  studio.ui.comparator.mode = next;
}
function setViewName(event: Event) {
  studio.ui.comparator.view = (event.target as HTMLSelectElement).value;
}
function setSide(side: 'a' | 'b') {
  studio.ui.comparator.showB = side === 'b';
}

const savedDivider = (studio.ui.area.comparador as { divider?: unknown } | undefined)?.divider;
const divider = ref(typeof savedDivider === 'number' ? savedDivider : 0.5);
watch(divider, (value) => {
  studio.ui.area.comparador = { divider: value };
});
function onDividerInput(event: Event) {
  divider.value = Number((event.target as HTMLInputElement).value) / 100;
}

// ───────────────────────── Região marcada ─────────────────────────

const marking = ref(false);
const region = ref<Region | null>(null);
watch(
  () => revision.value?.id,
  () => {
    marking.value = false;
    region.value = null;
  },
);

const deciding = computed(() => (revision.value ? decisionGate(revision.value) : { enabled: false, reason: null }));
const note = computed(() => (revision.value ? stateNote(revision.value) : null));
const readOnly = computed(() => !!revision.value && isReadOnly(revision.value));
const noteTone = computed(() => (revision.value?.state === 'approved' ? 'good' : revision.value?.state === 'qa_failed' ? 'bad' : 'warn'));
const previousDecision = computed(() => (revision.value && studio.snapshot ? lastDecision(studio.snapshot.history, revision.value.id, ['reject', 'request_changes']) : null));

/** Região desenhada sobre a imagem B: a que está sendo marcada ou a do último pedido de ajuste desta versão. */
const shownRegion = computed(() => {
  const current = region.value ?? (deciding.value.enabled ? null : (previousDecision.value?.region ?? null));
  return current && current.view === viewName.value ? current : null;
});
const regionSummary = computed(() => (region.value ? regionText(region.value, viewLabel(region.value.view)) : null));

function toggleMarking() {
  marking.value = !marking.value;
  // A região é marcada sobre a imagem B: no modo A/B ela precisa estar à mostra.
  if (marking.value) studio.ui.comparator.showB = true;
}
function clearRegion() {
  region.value = null;
}

// ───────────────────────── Medidas e navegação ─────────────────────────

const rows = computed(() => {
  const item = revision.value;
  if (!item) return [];
  const reference = kind.value === 'concept' && sheet.value ? { heightMm: sheet.value.payload.heightMm, spanMm: sheet.value.derived?.spanMm } : {};
  return measurementRows(item.measurements, parent.value?.measurements ?? null, reference);
});
const beforeLabel = computed(() => {
  if (kind.value === 'concept') return 'Ficha aprovada';
  return parent.value ? `Antes · ${versionLabel(parent.value.version)}` : 'Antes';
});
const afterLabel = computed(() => (kind.value === 'concept' ? `Modelo 3D · ${version.value}` : `Depois · ${version.value}`));

const qaRoute = computed(() => {
  const item = revision.value;
  return item ? routeFor(projectId.value, { area: 'qualidade', assetId: item.assetId, revisionId: item.id, ...(item.workId ? { workId: item.workId } : {}) }) : null;
});
const modelingRoute = computed(() => {
  const item = revision.value;
  return item ? routeFor(projectId.value, { area: 'modelagem', assetId: item.assetId, ...(item.workId ? { workId: item.workId } : {}) }) : null;
});

/** Tentativa encerrada: a região de rascunho já foi junto com o pedido (ou não vale mais). */
function onDecided() {
  marking.value = false;
  region.value = null;
}

function onApproved() {
  toasts.info(`Versão ${version.value} aprovada.`, 'Ela passa a valer na biblioteca.');
  void router.push(areaRoute(projectId.value, 'biblioteca'));
}
</script>

<template>
  <!-- Sem versão escolhida: lista do projeto. -->
  <template v-if="!wantedId">
    <div class="sectionBar">
      <RouterLink class="link as-button row" :to="areaRoute(projectId, 'mapa')"><VIcon name="network" />Mapa do estúdio</RouterLink>
    </div>
    <div class="areaTitle">
      <h1>Comparador</h1>
      <p>Escolha a versão para comparar com a referência, conferir as medidas e decidir. A aprovação é sempre sua.</p>
    </div>

    <div v-if="filterAsset" class="info row filterNote">
      <span class="fill">Mostrando só as versões de {{ filterAsset.name }}.</span>
      <VButton variant="link" @click="studio.setAssetFilter(null)">Mostrar todas as peças</VButton>
    </div>

    <EmptyState
      v-if="!scope.length"
      icon="compare"
      title="Nenhuma versão para comparar"
      text="As versões aparecem aqui quando a Modelagem produz uma candidata. Peça um ajuste ou uma peça nova ao Gestor, ou importe uma cena do Blender na Modelagem."
    >
      <RouterLink class="btn as-button" :to="areaRoute(projectId, 'modelagem')">Abrir a Modelagem</RouterLink>
      <VButton variant="primary" icon="chat" @click="studio.askManager()">Falar com o Gestor</VButton>
    </EmptyState>

    <template v-else>
      <section aria-labelledby="review-waiting">
        <div class="sectionTitle">
          <h2 id="review-waiting">Esperando a sua decisão <span class="count">{{ waiting.length }}</span></h2>
        </div>
        <p v-if="!waiting.length" class="panel empty">Nenhuma versão espera a sua decisão agora.</p>
        <ul v-else class="tiles" aria-label="Versões esperando a sua decisão">
          <li v-for="item in waiting" :key="item.id" class="panel waitingTile">
            <div class="row tileHead">
              <div class="miniProp"><BlobImage :digest="item.views.camera ?? item.views.front ?? null" :alt="`${studio.assetById(item.assetId)?.name ?? 'Peça'} ${versionLabel(item.version)}`" :max-side="256" /></div>
              <div class="vgroup fill">
                <b>{{ studio.assetById(item.assetId)?.name ?? 'Peça' }} · {{ versionLabel(item.version) }}</b>
                <small>{{ REVISION_KIND_LABELS[item.kind] }} · tentativa {{ item.attempt }}</small>
                <StatePill :label="item.stateLabel" :tone="revisionTone(item.state)" />
              </div>
            </div>
            <VButton variant="primary" icon="compare" :aria-label="`Comparar e decidir: ${studio.assetById(item.assetId)?.name ?? 'peça'} ${versionLabel(item.version)}`" @click="open(item)">Comparar e decidir</VButton>
          </li>
        </ul>
      </section>

      <section v-if="others.length" aria-labelledby="review-others" class="otherVersions">
        <div class="sectionTitle">
          <h2 id="review-others">Outras versões <span class="count">{{ others.length }}</span></h2>
        </div>
        <ul class="list" aria-label="Outras versões do projeto">
          <li v-for="item in others" :key="item.id" class="jobRow">
            <span class="tag">{{ versionLabel(item.version) }}</span>
            <span class="vgroup">
              <b>{{ studio.assetById(item.assetId)?.name ?? 'Peça' }} · {{ REVISION_KIND_LABELS[item.kind] }}</b>
              <small>
                <StatePill :label="item.stateLabel" :tone="revisionTone(item.state)" />
                <template v-if="item.isCurrent"> · vale na biblioteca</template> · {{ formatDateTime(item.createdAt) }}
              </small>
            </span>
            <VButton icon="eye" :aria-label="`Abrir ${studio.assetById(item.assetId)?.name ?? 'peça'} ${versionLabel(item.version)} no comparador`" @click="open(item)">Abrir</VButton>
          </li>
        </ul>
      </section>
    </template>
  </template>

  <!-- Versão pedida não existe neste projeto. -->
  <EmptyState v-else-if="!revision || !asset" icon="alert" title="Versão não encontrada" text="Esta versão não existe neste projeto. Ela pode ser de outro projeto ou o endereço está incompleto.">
    <RouterLink class="btn as-button" :to="areaRoute(projectId, 'comparador')">Ver as versões do projeto</RouterLink>
  </EmptyState>

  <template v-else>
    <div class="sectionBar">
      <RouterLink class="link as-button row" :to="areaRoute(projectId, 'mapa')"><VIcon name="network" />Mapa do estúdio</RouterLink>
      <span aria-hidden="true">·</span>
      <RouterLink class="link as-button" :to="areaRoute(projectId, 'comparador')">Todas as versões</RouterLink>
      <StatePill :label="revision.stateLabel" :tone="revisionTone(revision.state)" />
    </div>
    <div class="areaTitle">
      <h1>{{ asset.name }} · {{ version }}</h1>
      <p>
        {{ REVISION_KIND_LABELS[revision.kind] }} · tentativa {{ revision.attempt }}
        <template v-if="revision.isCurrent"> · vale na biblioteca</template>
        <template v-if="revision.note"> · {{ revision.note }}</template>
      </p>
    </div>

    <div v-if="note" class="info readOnly" :class="noteTone" role="status">
      <b v-if="readOnly">Somente leitura. </b>{{ note }}
      <template v-if="previousDecision">
        <span class="quote">{{ previousDecision.kindLabel }} em {{ formatDateTime(previousDecision.createdAt) }}: “{{ previousDecision.comment }}”</span>
        <span v-if="previousDecision.region" class="quote">{{ regionText(previousDecision.region, viewLabel(previousDecision.region.view)) }}.</span>
      </template>
    </div>

    <section class="panel compare" aria-labelledby="review-compare">
      <h2 id="review-compare" class="vh">Comparação de imagens</h2>
      <div class="controls">
        <VTabs :items="modeItems" :model-value="mode" label="Modo de comparação" @update:model-value="setMode" />
        <label class="viewPick">
          <span>Vista</span>
          <select :value="viewName" :disabled="views.length < 2" aria-label="Vista exibida" @change="setViewName">
            <option v-for="name in views" :key="name" :value="name">{{ viewLabel(name) }}</option>
          </select>
        </label>
        <div class="zoomBar" role="group" aria-label="Zoom das duas imagens">
          <IconButton icon="minus" label="Afastar" :disabled="view.zoom <= 1" @click="setView(zoomAt(view, stepZoom(view.zoom, -1)))" />
          <output aria-live="polite">{{ zoomLabel(view.zoom) }}</output>
          <IconButton icon="plus" label="Aproximar" @click="setView(zoomAt(view, stepZoom(view.zoom, 1)))" />
          <IconButton icon="expand" label="Enquadrar a imagem inteira" :disabled="view.zoom <= 1" @click="setView({ zoom: 1, panX: 0, panY: 0 })" />
        </div>
      </div>

      <p v-if="!views.length" class="info" role="status">Esta versão ainda não tem vistas renderizadas.</p>
      <template v-else>
        <p class="cameraLine">
          <template v-if="kind === 'versions'"><VIcon name="eye" />Mesma câmera, luz e exposição nas duas imagens: {{ revision.cameraLabel }}.</template>
          <template v-else-if="kind === 'concept'"><VIcon name="info" />Conceito 2D ao lado do modelo 3D. Câmera do modelo: {{ revision.cameraLabel }}.</template>
          <template v-else><VIcon name="info" />{{ noReference }} Câmera: {{ revision.cameraLabel }}.</template>
        </p>
        <p v-if="overlayNote" class="muted cameraLine">{{ overlayNote }}</p>

        <CompareStage
          :mode="mode"
          :a="sideA"
          :b="sideB"
          :view="view"
          :show-b="studio.ui.comparator.showB"
          :divider="divider"
          :marking="marking"
          :region="shownRegion"
          :view-name="viewName"
          @update:view="setView"
          @update:divider="divider = $event"
          @update:region="region = $event"
        />

        <div class="under">
          <VTabs v-if="mode === 'ab' && sideA" :items="sideItems" :model-value="studio.ui.comparator.showB ? 'b' : 'a'" label="Imagem exibida" @update:model-value="setSide" />
          <label v-if="mode === 'sobreposicao' && sideA" class="rangeLabel dividerRange">
            Divisor
            <input type="range" min="0" max="100" step="1" :value="Math.round(divider * 100)" aria-label="Posição do divisor entre A e B" @input="onDividerInput" />
            <b>{{ Math.round(divider * 100) }}%</b>
          </label>
          <div class="row markRow">
            <VButton icon="edit" :aria-pressed="marking" :class="{ active: marking }" :reason="deciding.reason" @click="toggleMarking">{{ marking ? 'Concluir marcação' : 'Marcar região' }}</VButton>
            <VButton v-if="region" variant="link" @click="clearRegion">Remover a região</VButton>
          </div>
        </div>
        <p v-if="marking" class="hint" role="status">
          Arraste sobre a imagem B para marcar o trecho. Pelo teclado, com a imagem em foco: setas movem a região e Shift + setas mudam o tamanho.
        </p>
        <p v-if="regionSummary" class="hint" role="status">{{ regionSummary }}.</p>
        <p class="hint">Ctrl + roda do mouse aproxima no ponto sob o ponteiro. Arraste para deslocar. As duas imagens se movem juntas.</p>
      </template>
    </section>

    <div class="splitMain">
      <div class="stack sections">
        <section class="panel" aria-labelledby="review-measures">
          <h2 id="review-measures">Medidas</h2>
          <MeasureTable :rows="rows" :caption="kind === 'concept' ? 'Ficha aprovada e modelo 3D' : 'Antes e depois'" :before-label="beforeLabel" :after-label="afterLabel" />
        </section>

        <section v-if="revision.limitations.length" class="panel" aria-labelledby="review-limits">
          <h2 id="review-limits">Limitações desta versão</h2>
          <ul class="bullets">
            <li v-for="item in revision.limitations" :key="item">{{ item }}</li>
          </ul>
        </section>

        <section class="panel" aria-labelledby="review-qa">
          <div class="between">
            <h2 id="review-qa">Validação</h2>
            <StatePill v-if="qaRun" :label="qaRun.verdictLabel" :tone="qaTone(qaRun.verdict)" />
          </div>
          <p v-if="qaRun">Laudo da tentativa {{ qaRun.attempt }} de QA, de {{ formatDateTime(qaRun.createdAt) }}.</p>
          <p v-else>Esta versão ainda não tem laudo de QA.</p>
          <div class="end">
            <RouterLink v-if="modelingRoute" class="btn as-button" :to="modelingRoute"><VIcon name="box" />Abrir na Modelagem</RouterLink>
            <RouterLink v-if="qaRoute" class="btn as-button" :to="qaRoute"><VIcon name="review" />Detalhar validação</RouterLink>
          </div>
        </section>
      </div>

      <DecisionPanel :revision="revision" :asset="asset" :region="region" :region-summary="regionSummary" @approved="onApproved" @decided="onDecided" />
    </div>
  </template>
</template>

<style scoped>
.filterNote {
  margin-top: 0;
}
.waitingTile .tileHead {
  gap: 14px;
  align-items: center;
}
.waitingTile .miniProp {
  width: 74px;
  height: 74px;
}
.otherVersions {
  margin-top: 26px;
}
.otherVersions .jobRow small {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.readOnly {
  margin-top: 0;
}
.readOnly .quote {
  display: block;
  margin-top: 6px;
  color: #e9d9b6;
}
.compare {
  padding: 18px;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  margin-bottom: 12px;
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
  min-width: 190px;
  padding: 7px 32px 7px 11px;
}
.controls .zoomBar {
  margin-left: auto;
}
.cameraLine {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  margin: 0 0 10px;
}
.cameraLine svg {
  width: 16px;
  height: 16px;
  color: #c1adfd;
}
.under {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 16px;
  margin-top: 12px;
}
.dividerRange {
  flex: 1 1 240px;
  margin: 0;
  font-size: 0.86rem;
}
.markRow {
  margin-left: auto;
}
.markRow .active {
  background: #a391ff1f;
  color: #c2b3ff;
  border-color: #7667aa;
}
.hint {
  padding: 6px 0 0;
}
.sections {
  gap: 15px;
}
.sections h2 {
  margin-bottom: 12px;
}
.sections .end {
  margin-top: 14px;
}
.bullets {
  display: grid;
  gap: 6px;
  padding-left: 18px;
  list-style: disc;
  font-size: 0.9rem;
  color: #c9cad6;
}
@media (max-width: 640px) {
  .controls .zoomBar,
  .markRow {
    margin-left: 0;
  }
  .viewPick select {
    min-width: 150px;
  }
}
</style>
