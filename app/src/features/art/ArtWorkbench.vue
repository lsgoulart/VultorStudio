<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { describeError } from '@/bridge/errors';
import type { AssetView } from '@/bridge/types';
import { areaRoute, routeFor } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import DeptMark from '@/ui/DeptMark.vue';
import IconButton from '@/ui/IconButton.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import VIcon from '@/ui/VIcon.vue';
import VTabs from '@/ui/VTabs.vue';
import { formatDate } from '@/ui/format';
import { workTone } from '@/ui/tones';
import { useMediaQuery } from '@/ui/useMediaQuery';
import ArtApproveDialog from './ArtApproveDialog.vue';
import ArtCompareDialog from './ArtCompareDialog.vue';
import ArtGenerator from './ArtGenerator.vue';
import ArtInspector from './ArtInspector.vue';
import ArtNewAsset from './ArtNewAsset.vue';
import ArtOptions from './ArtOptions.vue';
import ArtProvenance from './ArtProvenance.vue';
import ArtSketchDialog from './ArtSketchDialog.vue';
import ArtStage from './ArtStage.vue';
import { provideArtDesk } from './desk';
import { carriesFiles, imageFrom } from './intake';
import type { SideTab } from './session';
import { sheetTone } from './sheet';

/**
 * Mesa da Direção de Arte para uma peça. Em tela larga são três colunas (gerar, opção, ficha);
 * quando não cabe, gerar e ficha viram abas ao lado da imagem e, no estreito, abaixo dela.
 */
const props = defineProps<{ asset: AssetView }>();

const studio = useStudio();
const toasts = useToasts();
const router = useRouter();
const desk = provideArtDesk(computed(() => props.asset));

const wide = useMediaQuery('(min-width: 1360px)');
const tabs: { id: SideTab; label: string }[] = [
  { id: 'gerar', label: 'Gerar' },
  { id: 'ficha', label: 'Ficha' },
];
const tab = computed<SideTab>({
  get: () => desk.session.tab,
  set: (value) => {
    desk.session.tab = value;
  },
});

const approveOpen = ref(false);
const compareOpen = ref(false);
const sketchOpen = ref(false);
const newOpen = ref(false);

const FAMILY_LABEL: Record<AssetView['family'], string> = { slingshot: 'Estilingue', generic: 'Outra peça' };
const slingshot = computed(() => props.asset.family === 'slingshot');
const approveLabel = computed(() => (slingshot.value ? 'Aprovar conceito e enviar à Modelagem' : 'Aprovar conceito'));

// ───── Peça: trocar, renomear, criar ─────

const renaming = ref(false);
const newName = ref('');
const nameInput = ref<HTMLInputElement | null>(null);

async function startRename() {
  newName.value = props.asset.name;
  desk.rename.error = null;
  renaming.value = true;
  await nextTick();
  nameInput.value?.select();
}

async function submitRename() {
  if (newName.value.trim() === props.asset.name) {
    renaming.value = false;
    return;
  }
  if (await desk.rename.run(newName.value)) renaming.value = false;
}

function openAsset(id: string) {
  newOpen.value = false;
  void router.push(areaRoute(desk.projectId, 'arte', id));
}

function onSwitch(event: Event) {
  const id = (event.target as HTMLSelectElement).value;
  if (id && id !== props.asset.id) openAsset(id);
}

// ───── Trabalho de arte e aviso do Gestor ─────

/** Saídas indicadas pelo núcleo para um trabalho bloqueado ou com falha, menos as que apontam para esta tela. */
const workExits = computed(() => (desk.work?.actions ?? []).filter((action) => action.route && action.route.area !== 'arte'));
const workStuck = computed(() => desk.work !== null && (desk.work.state === 'blocked' || desk.work.state === 'failed') && !!desk.work.blockReason);

/** Aviso de limite do Gestor depois da aprovação de uma peça que não segue para a Modelagem. */
const limitNote = computed(() => {
  const approved = desk.activeApproved;
  if (slingshot.value || !approved?.approvedAt) return null;
  const since = approved.approvedAt;
  return (studio.snapshot?.thread.messages ?? []).filter((message) => message.author === 'manager' && message.kind === 'limit' && message.assetId === props.asset.id && message.createdAt >= since).at(-1) ?? null;
});

// ───── Importar por arrastar ou colar ─────

const dropping = ref(false);
let dragDepth = 0;

function modalOpen(): boolean {
  return document.querySelector('dialog[open]') !== null;
}

async function importFile(file: File) {
  await desk.importing.run(file);
  // O painel "Gerar" pode estar em outra aba: o aviso garante que a recusa seja vista.
  if (desk.importing.error) toasts.error(desk.importing.error);
}

function onDragEnter(event: DragEvent) {
  if (!carriesFiles(event.dataTransfer) || modalOpen()) return;
  dragDepth += 1;
  dropping.value = true;
}

function onDragOver(event: DragEvent) {
  if (!carriesFiles(event.dataTransfer) || modalOpen()) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}

function onDragLeave() {
  if (!dropping.value) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropping.value = false;
}

function onDrop(event: DragEvent) {
  dragDepth = 0;
  dropping.value = false;
  if (!carriesFiles(event.dataTransfer) || modalOpen()) return;
  event.preventDefault();
  // Sem imagem entre os arquivos, o primeiro arquivo segue para receber a recusa com o motivo.
  const file = imageFrom(event.dataTransfer) ?? event.dataTransfer?.files[0] ?? null;
  if (file) void importFile(file);
}

function onPaste(event: ClipboardEvent) {
  const target = event.target instanceof Element ? event.target : null;
  if (modalOpen() || target?.closest('.composer')) return;
  const file = imageFrom(event.clipboardData);
  if (!file) return;
  // Em um campo de texto, colar texto continua sendo colar texto.
  const editing = target?.closest('input, textarea, [contenteditable="true"]');
  if (editing && Array.from(event.clipboardData?.types ?? []).includes('text/plain')) return;
  event.preventDefault();
  void importFile(file);
}

/** Esc solta a ferramenta armada (marco, conta-gotas ou nota), de onde quer que o foco esteja. */
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && desk.tool && !modalOpen()) desk.tool = null;
}

// ───── Altura das colunas laterais ─────

const deskEl = ref<HTMLElement | null>(null);
const gridEl = ref<HTMLElement | null>(null);
let fitFrame = 0;
let fitObserver: ResizeObserver | null = null;

/**
 * As colunas laterais rolam por dentro e ficam presas sob a barra do topo. Antes de a página rolar a
 * grade começa mais abaixo: a altura das colunas acompanha a posição real da grade, para o rodapé da
 * ficha ("Salvar ficha") terminar sempre acima do atalho do Gestor.
 */
function fitColumns() {
  cancelAnimationFrame(fitFrame);
  fitFrame = requestAnimationFrame(() => {
    const grid = gridEl.value;
    if (grid) grid.style.setProperty('--art-grid-top', `${Math.round(grid.getBoundingClientRect().top)}px`);
  });
}

onMounted(() => {
  document.addEventListener('paste', onPaste);
  document.addEventListener('keydown', onKeydown);
  window.addEventListener('scroll', fitColumns, { passive: true });
  window.addEventListener('resize', fitColumns);
  if (deskEl.value) {
    // O que fica acima da grade muda de altura (avisos, renomear): a posição é medida de novo.
    fitObserver = new ResizeObserver(fitColumns);
    fitObserver.observe(deskEl.value);
  }
  fitColumns();
});
onBeforeUnmount(() => {
  document.removeEventListener('paste', onPaste);
  document.removeEventListener('keydown', onKeydown);
  window.removeEventListener('scroll', fitColumns);
  window.removeEventListener('resize', fitColumns);
  fitObserver?.disconnect();
  cancelAnimationFrame(fitFrame);
});
</script>

<template>
  <div ref="deskEl" class="artDesk" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <div class="sectionBar">
      <RouterLink class="link as-button" :to="areaRoute(desk.projectId, 'mapa')"><VIcon name="network" style="width: 15px; height: 15px" />Mapa do estúdio</RouterLink>
      <StatePill v-if="desk.work" :label="desk.work.stateLabel" :tone="workTone(desk.work.state)" />
    </div>
    <div class="row areaTitle">
      <DeptMark agent="arte" />
      <div class="fill">
        <h1>Direção de Arte</h1>
        <small>Iris · conceito, ficha de medidas e cores, aprovação</small>
      </div>
    </div>

    <section class="panel artTop" aria-label="Peça e aprovação do conceito">
      <div class="pieceCol">
        <form v-if="renaming" class="renameForm" @submit.prevent="submitRename">
          <label class="vh" for="art-rename">Nome da peça</label>
          <input id="art-rename" ref="nameInput" v-model="newName" maxlength="80" autocomplete="off" @keydown.esc.prevent="renaming = false" />
          <VButton variant="primary" type="submit" :busy="desk.rename.busy">Salvar nome</VButton>
          <VButton :disabled="desk.rename.busy" @click="renaming = false">Cancelar</VButton>
          <p v-if="desk.rename.error" class="err" role="alert">{{ describeError(desk.rename.error) }}</p>
        </form>
        <div v-else class="pieceLine">
          <h2>{{ asset.name }}</h2>
          <span class="tag">{{ FAMILY_LABEL[asset.family] }}</span>
          <IconButton icon="edit" label="Renomear a peça" @click="startRename" />
        </div>

        <div class="sheetLine">
          <template v-if="desk.savedSheet">
            <span>Ficha r{{ desk.savedSheet.revision }}</span>
            <StatePill :label="desk.savedSheet.stateLabel" :tone="sheetTone(desk.savedSheet.state)" />
          </template>
          <span v-else>Ficha ainda não salva para a opção escolhida</span>
          <small v-if="desk.activeApproved && desk.activeApproved.id !== desk.savedSheet?.id">
            Em vigor: r{{ desk.activeApproved.revision }}, aprovada em {{ formatDate(desk.activeApproved.approvedAt) }}
          </small>
          <small v-else-if="!desk.activeApproved">Nenhum conceito aprovado para esta peça</small>
        </div>

        <div class="pieceTools">
          <label v-if="studio.assets.length > 1" class="switch">
            <span>Trocar de peça</span>
            <select :value="asset.id" @change="onSwitch">
              <option v-for="item in studio.assets" :key="item.id" :value="item.id">{{ item.name }}</option>
            </select>
          </label>
          <VButton icon="plus" @click="newOpen = true">Nova peça</VButton>
        </div>
      </div>

      <div class="approveCol">
        <VButton variant="primary" icon="check" :reason="desk.approveReason" @click="approveOpen = true">{{ approveLabel }}</VButton>
        <p v-if="desk.approveReason" class="reason">{{ desk.approveReason }}</p>
        <p v-else class="reason ok">Ficha sem pendências. A aprovação pede uma conferência antes de confirmar.</p>
        <p v-if="!slingshot" class="reason">Peça fora da família estilingue: o conceito aprovado fica como referência.</p>
      </div>
    </section>

    <div v-if="workStuck && desk.work" class="info warn artBanner" role="status">
      <p>
        <b>{{ desk.work.stateLabel }}.</b>
        {{ desk.work.blockReason }}
      </p>
      <div class="actions">
        <RouterLink v-for="action in workExits" :key="action.label" class="btn as-button" :to="routeFor(desk.projectId, action.route!)">{{ action.label }}</RouterLink>
      </div>
    </div>

    <div v-if="limitNote" class="info artBanner" role="status">
      <p>
        <b>Gestor:</b>
        {{ limitNote.text }}
      </p>
    </div>

    <div ref="gridEl" class="artGrid" :class="{ cols3: wide }">
      <div v-if="!wide" class="sideTabs">
        <VTabs v-model="tab" :items="tabs" label="Painel lateral da Direção de Arte" />
      </div>
      <div v-show="wide || tab === 'gerar'" class="genCol">
        <ArtGenerator @sketch="sketchOpen = true" />
      </div>
      <div class="mainCol">
        <ArtStage class="mainStage" :dropping="dropping" @compare="compareOpen = true" />
        <ArtOptions class="mainOptions" />
        <ArtProvenance class="mainProvenance" />
      </div>
      <div v-show="wide || tab === 'ficha'" class="sheetCol">
        <ArtInspector />
      </div>
    </div>

    <ArtApproveDialog v-model:open="approveOpen" />
    <ArtCompareDialog v-model:open="compareOpen" />
    <ArtSketchDialog v-model:open="sketchOpen" />
    <VDialog v-model:open="newOpen" title="Nova peça">
      <ArtNewAsset @created="openAsset($event.id)" />
    </VDialog>
  </div>
</template>

<style scoped>
.artTop {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 380px);
  gap: 14px 24px;
  padding: 16px 18px;
  align-items: start;
  overflow: visible;
}
.pieceCol {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.pieceLine {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}
.pieceLine h2 {
  margin: 0;
  font-size: 1.3rem;
  min-width: 0;
}
.renameForm {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.renameForm input {
  flex: 1 1 220px;
  min-width: 0;
  width: auto;
}
.renameForm .err {
  flex-basis: 100%;
  margin: 0;
}
.sheetLine {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-size: 0.92rem;
}
.pieceTools {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}
.switch {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.86rem;
  color: var(--muted);
  min-width: 0;
}
.switch span {
  white-space: nowrap;
}
.switch select {
  min-width: 0;
  max-width: 240px;
  padding-block: 8px;
}
.approveCol {
  display: grid;
  gap: 6px;
  justify-items: end;
  text-align: right;
}
.approveCol .primary {
  max-width: 100%;
  white-space: normal;
  text-align: center;
}
.reason {
  margin: 0;
  font-size: 0.86rem;
  color: #edc17e;
}
.reason.ok {
  color: #8fe3c6;
}
.artBanner {
  margin: 14px 0 0;
}
.artBanner p {
  margin: 0;
}
.artBanner .actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.artBanner .actions:empty {
  display: none;
}

.artGrid {
  --art-top: 82px;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 348px);
  grid-template-areas:
    'main tabs'
    'main side';
  grid-template-rows: auto 1fr;
  gap: 12px 16px;
  margin-top: 16px;
  align-items: start;
}
/* O nome não pode ser "wide": essa classe é global (imagem larga do protótipo) e limita a altura. */
.artGrid.cols3 {
  grid-template-columns: minmax(0, 268px) minmax(0, 1fr) minmax(0, 324px);
  grid-template-areas: 'gen main sheet';
  grid-template-rows: auto;
}
.sideTabs {
  grid-area: tabs;
  position: sticky;
  top: var(--art-top);
  z-index: 2;
}
.sideTabs :deep(.tabs) {
  display: flex;
}
.sideTabs :deep(.tabs button) {
  flex: 1;
}
.genCol,
.sheetCol {
  grid-area: side;
  position: sticky;
  top: calc(var(--art-top) + 50px);
  /* --art-grid-top é a posição medida da grade na janela; presa, vale o topo fixo. */
  max-height: calc(100dvh - max(var(--art-grid-top, 0px), var(--art-top)) - 50px - max(var(--foot), 16px));
  overflow: auto;
  border-radius: 12px;
  min-width: 0;
}
.artGrid.cols3 .genCol,
.artGrid.cols3 .sheetCol {
  top: var(--art-top);
  max-height: calc(100dvh - max(var(--art-grid-top, 0px), var(--art-top)) - max(var(--foot), 16px));
}
.artGrid.cols3 .genCol {
  grid-area: gen;
}
.artGrid.cols3 .sheetCol {
  grid-area: sheet;
}
.mainCol {
  grid-area: main;
  display: grid;
  gap: 16px;
  min-width: 0;
}

@media (max-width: 810px) {
  .artTop {
    grid-template-columns: minmax(0, 1fr);
  }
  .approveCol {
    justify-items: stretch;
    text-align: left;
  }
  .artGrid {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas: none;
    grid-template-rows: none;
    gap: 14px;
  }
  /* No estreito a ordem é imagem, opções, abas com o painel e proveniência. */
  .mainCol {
    display: contents;
  }
  .sideTabs,
  .genCol,
  .sheetCol {
    grid-area: auto;
  }
  .mainStage {
    order: 1;
  }
  .mainOptions {
    order: 2;
  }
  .sideTabs {
    order: 3;
    position: static;
  }
  .genCol,
  .sheetCol {
    order: 4;
    position: static;
    max-height: none;
    overflow: visible;
  }
  .mainProvenance {
    order: 5;
  }
}
</style>
