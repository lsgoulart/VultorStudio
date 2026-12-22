<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { describeError } from '@/bridge/errors';
import type { PointKey, Vec2 } from '@/bridge/types';
import BlobImage from '@/ui/BlobImage.vue';
import StatePill from '@/ui/StatePill.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { conceptTone } from '@/ui/tones';
import { useArtDesk } from './desk';
import { canStop, isActive, retryPlan } from './generate';
import { clientToNorm, describePoint, guideSegments, keyDelta, POINT_KEYS, POINT_LABELS } from './markers';
import { MATERIAL_KEYS, MATERIAL_LABELS } from './sheet';

/**
 * Imagem grande da opção escolhida, com a origem sempre visível. Os marcos ficam sobre a imagem em
 * coordenadas normalizadas: o clique é convertido pelo retângulo real da imagem exibida, então vale
 * igual no modo ajustado e no tamanho real com deslocamento.
 */
defineProps<{ dropping: boolean }>();
const emit = defineEmits<{ compare: [] }>();
const desk = useArtDesk();

const zoom = ref<'fit' | 'actual'>('fit');
const scroller = ref<HTMLElement | null>(null);
const frameEl = ref<HTMLElement | null>(null);
const hover = ref<{ at: Vec2; color: string | null } | null>(null);

const concept = computed(() => desk.selected);
const job = computed(() => desk.selectedJob);
const active = computed(() => (concept.value ? isActive(concept.value) : false));
const progress = computed(() => Math.round(Math.min(1, Math.max(0, job.value?.progress ?? 0)) * 100));
const plan = computed(() => (concept.value ? retryPlan(concept.value, job.value) : null));
const readyCount = computed(() => desk.concepts.filter((item) => item.state === 'ready').length);

const frameStyle = computed(() => {
  const frame = desk.frame;
  if (!frame) return {};
  if (zoom.value === 'actual') return { width: `${frame.width}px`, height: `${frame.height}px` };
  return { aspectRatio: `${frame.width} / ${frame.height}`, width: `min(100%, calc((var(--art-stage-h) - 2 * var(--art-stage-pad)) * ${(frame.width / frame.height).toFixed(5)}))` };
});

const markers = computed(() => {
  const points = desk.draft?.payload.points ?? {};
  return POINT_KEYS.flatMap((key, index) => {
    const at = points[key];
    return at ? [{ key, index, at, label: POINT_LABELS[key] }] : [];
  });
});
const samples = computed(() =>
  MATERIAL_KEYS.flatMap((key) => {
    const entry = desk.draft?.payload.materials[key];
    return entry?.at ? [{ key, at: entry.at, color: entry.color, label: MATERIAL_LABELS[key] }] : [];
  }),
);
const notes = computed(() => (desk.draft?.payload.notes ?? []).flatMap((note, index) => (note.at ? [{ index, at: note.at }] : [])));
const guides = computed(() => guideSegments(desk.draft?.payload.points ?? {}));

const toolHint = computed(() => {
  const tool = desk.tool;
  if (!tool) return null;
  if (tool.kind === 'point') return `Clique na imagem para marcar ${POINT_LABELS[tool.key]} (${POINT_KEYS.indexOf(tool.key) + 1} de ${POINT_KEYS.length}).`;
  if (tool.kind === 'sample') return `Clique na imagem para tirar a cor de ${MATERIAL_LABELS[tool.material]} do pixel real.`;
  return 'Clique na imagem no ponto que a nota descreve.';
});

const varyReason = computed(() => {
  const current = concept.value;
  if (!current) return 'Escolha uma opção.';
  if (current.origin !== 'comfyui' || !current.promptOriginal.trim()) return 'Só opções geradas por IA têm texto para variar. Importações e esboços não passam pelo gerador.';
  return desk.generatorReason;
});
const seedReason = computed(() => (concept.value?.seed ? null : 'Esta opção não tem semente: não foi gerada por IA.'));
const compareReason = computed(() => (readyCount.value < 2 ? 'É preciso ter duas opções disponíveis para comparar.' : null));
const undoReason = computed(() => (desk.undoStack.length ? null : 'Nenhuma marcação ou cor para desfazer.'));
const stopReason = computed(() => (concept.value && canStop(concept.value, job.value) ? null : 'Esta geração não pode mais ser parada.'));

function percent(at: Vec2) {
  return { left: `${at[0] * 100}%`, top: `${at[1] * 100}%` };
}

function box() {
  return frameEl.value?.getBoundingClientRect() ?? null;
}

// ───── Clique, deslocamento no tamanho real e prévia do conta-gotas ─────

let press: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null;
let panned = false;

function onPointerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  press = { id: event.pointerId, x: event.clientX, y: event.clientY, left: scroller.value?.scrollLeft ?? 0, top: scroller.value?.scrollTop ?? 0, moved: false };
  panned = false;
}

function onPointerMove(event: PointerEvent) {
  if (press && press.id === event.pointerId && zoom.value === 'actual' && scroller.value) {
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    // Só vira deslocamento depois de um movimento claro: um clique trêmulo continua sendo clique.
    if (!press.moved && Math.hypot(dx, dy) > 4) press.moved = true;
    if (press.moved) {
      scroller.value.scrollLeft = press.left - dx;
      scroller.value.scrollTop = press.top - dy;
    }
  }
  const rect = box();
  if (desk.tool?.kind === 'sample' && rect) {
    const at = clientToNorm(event.clientX, event.clientY, rect);
    hover.value = at ? { at, color: desk.peekColor(at) } : null;
  }
}

function onPointerUp(event: PointerEvent) {
  if (press?.id !== event.pointerId) return;
  panned = press.moved;
  press = null;
}

function onClick(event: MouseEvent) {
  if (panned) {
    panned = false;
    return;
  }
  const rect = box();
  if (!desk.tool || !rect) return;
  const at = clientToNorm(event.clientX, event.clientY, rect);
  if (at) desk.placeAt(at);
}

// ───── Marcos: arrasto e teclado ─────

let dragging: { key: PointKey; id: number } | null = null;

function onMarkerDown(event: PointerEvent, key: PointKey) {
  if (event.button !== 0) return;
  event.stopPropagation();
  dragging = { key, id: event.pointerId };
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  desk.activePoint = key;
}

function onMarkerMove(event: PointerEvent) {
  const rect = box();
  if (!dragging || dragging.id !== event.pointerId || !rect) return;
  // Fora da imagem o marco para na borda.
  const x = Math.min(rect.left + rect.width, Math.max(rect.left, event.clientX));
  const y = Math.min(rect.top + rect.height, Math.max(rect.top, event.clientY));
  const at = clientToNorm(x, y, rect);
  if (at) desk.dragPoint(dragging.key, at);
}

function onMarkerUp(event: PointerEvent) {
  if (dragging?.id === event.pointerId) dragging = null;
}

function onMarkerKey(event: KeyboardEvent, key: PointKey) {
  const delta = keyDelta(event.key, event.shiftKey);
  if (delta) {
    event.preventDefault();
    desk.nudgePoint(key, delta);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    event.preventDefault();
    desk.removePoint(key);
    scroller.value?.focus();
  }
}

function markerLabel(key: PointKey, at: Vec2): string {
  return `Marco ${POINT_LABELS[key]}: ${desk.frame ? describePoint(at, desk.frame) : ''}. Setas movem 1 px; com Shift, 10 px. Delete remove.`;
}

watch(
  () => desk.focusMarker,
  async (key) => {
    if (!key) return;
    await nextTick();
    frameEl.value?.querySelector<HTMLElement>(`[data-marker="${key}"]`)?.focus();
    desk.focusMarker = null;
  },
);

watch(
  () => desk.tool,
  (tool) => {
    hover.value = null;
    // Em tela estreita a ficha fica abaixo: ao armar uma ferramenta, a imagem volta para a vista.
    if (tool) scroller.value?.scrollIntoView({ block: 'nearest' });
  },
);

watch(
  () => concept.value?.id,
  () => {
    hover.value = null;
    if (scroller.value) Object.assign(scroller.value, { scrollLeft: 0, scrollTop: 0 });
  },
);
</script>

<template>
  <section class="panel artStagePanel" aria-label="Opção escolhida">
    <div class="stageHead">
      <div class="row" style="flex-wrap: wrap; gap: 8px 12px">
        <h2>{{ concept ? desk.labelOf(concept) : 'Opção escolhida' }}</h2>
        <StatePill v-if="concept" :label="concept.stateLabel" :tone="conceptTone(concept.state)" />
        <small v-if="desk.frame">{{ desk.frame.width }} × {{ desk.frame.height }} px</small>
      </div>
      <div v-if="desk.ready" class="row" style="flex-wrap: wrap; gap: 8px">
        <div class="tabs" role="group" aria-label="Zoom da imagem">
          <button type="button" :class="{ selected: zoom === 'fit' }" :aria-pressed="zoom === 'fit'" @click="zoom = 'fit'">Ajustar</button>
          <button type="button" :class="{ selected: zoom === 'actual' }" :aria-pressed="zoom === 'actual'" @click="zoom = 'actual'">Tamanho real</button>
        </div>
        <VButton icon="undo" :reason="undoReason" @click="desk.undo()">Desfazer</VButton>
        <VButton icon="compare" :reason="compareReason" @click="emit('compare')">Comparar</VButton>
      </div>
    </div>

    <p v-if="toolHint" class="toolHint" role="status">
      <VIcon name="flag" />
      <span class="fill">{{ toolHint }}</span>
      <button type="button" class="link" @click="desk.tool = null">Parar</button>
    </p>

    <div class="stage artStage" :class="{ dropping }">
      <span v-if="concept" class="tag">{{ concept.originLabel }}</span>

      <div
        v-if="concept && desk.ready"
        ref="scroller"
        class="artScroller"
        :class="{ actual: zoom === 'actual', armed: !!desk.tool, sampling: desk.tool?.kind === 'sample' }"
        :tabindex="zoom === 'actual' ? 0 : -1"
        role="group"
        :aria-label="zoom === 'actual' ? 'Imagem em tamanho real. Arraste ou use as setas para deslocar.' : 'Imagem ajustada ao painel'"
      >
        <div
          ref="frameEl"
          class="artFrame"
          :style="frameStyle"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointerleave="hover = null"
          @click="onClick"
        >
          <BlobImage :digest="concept.digest" :alt="`${desk.labelOf(concept)} de ${desk.asset.name}. ${concept.originLabel}`" :max-side="0" />
          <svg class="guides" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <line v-for="(line, index) in guides" :key="index" :class="line.kind" :x1="line.from[0]" :y1="line.from[1]" :x2="line.to[0]" :y2="line.to[1]" />
          </svg>
          <span v-for="sample in samples" :key="sample.key" class="samplePin" :style="{ ...percent(sample.at), background: sample.color }" :title="`Amostra de ${sample.label}: ${sample.color}`" aria-hidden="true"></span>
          <span v-for="note in notes" :key="note.index" class="notePin" :style="percent(note.at)" :title="`Nota ${note.index + 1}`" aria-hidden="true">{{ note.index + 1 }}</span>
          <button
            v-for="marker in markers"
            :key="marker.key"
            type="button"
            class="marker"
            :class="{ active: desk.activePoint === marker.key }"
            :style="percent(marker.at)"
            :data-marker="marker.key"
            :aria-label="markerLabel(marker.key, marker.at)"
            :title="marker.label"
            @pointerdown="onMarkerDown($event, marker.key)"
            @pointermove="onMarkerMove"
            @pointerup="onMarkerUp"
            @pointercancel="onMarkerUp"
            @click.stop="desk.activePoint = marker.key"
            @focus="desk.activePoint = marker.key"
            @keydown="onMarkerKey($event, marker.key)"
          >
            <span>{{ marker.index + 1 }}</span>
          </button>
          <span v-if="hover" class="loupe" :style="percent(hover.at)" aria-hidden="true">
            <i :style="{ background: hover.color ?? 'transparent' }"></i>{{ hover.color ?? 'carregando…' }}
          </span>
        </div>
      </div>

      <div v-else-if="concept && active" class="stageState" role="status">
        <VIcon name="clock" />
        <b>{{ concept.stateLabel }}</b>
        <div class="progress" style="width: min(260px, 80%)" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="progress" :aria-label="`Progresso de ${desk.labelOf(concept)}`"><i :style="{ width: `${progress}%` }"></i></div>
        <small>{{ job?.progressLabel || 'Aguardando o servidor de imagem' }}</small>
        <VButton icon="stop" :busy="desk.stop.busy" :reason="stopReason" @click="desk.stop.run(concept)">Parar</VButton>
      </div>

      <div v-else-if="concept" class="stageState" role="status">
        <VIcon name="alert" />
        <b>{{ concept.stateLabel }}</b>
        <p v-if="concept.error">{{ describeError(concept.error) }}</p>
        <p v-else>Esta opção não tem imagem.</p>
        <VButton v-if="plan?.mode === 'retry_job'" icon="refresh" :busy="desk.repeat.busy" @click="desk.repeat.run(concept)">Repetir</VButton>
        <VButton
          v-else-if="plan"
          icon="refresh"
          :busy="desk.repeat.busy"
          :reason="desk.generatorReason"
          @click="desk.repeat.run(concept)"
        >
          Gerar de novo
        </VButton>
        <small v-if="plan?.mode === 'regenerate'">Gerar de novo pede outra imagem com o mesmo texto e a mesma semente. Esta opção continua no histórico.</small>
        <small>As outras opções continuam disponíveis.</small>
      </div>

      <div v-else class="stageState">
        <VIcon name="image" />
        <b>Nenhuma opção ainda</b>
        <p>Gere com o ComfyUI local, importe uma referência ou desenhe um esboço geométrico. Também vale arrastar ou colar uma imagem aqui.</p>
      </div>

      <div v-if="dropping" class="dropHint" aria-hidden="true">Solte a imagem para importar como referência</div>
    </div>

    <p v-if="desk.ready && zoom === 'actual'" class="hint" style="padding-left: 0">Tamanho real: arraste a imagem ou use as barras de rolagem para deslocar.</p>

    <div v-if="concept" class="stageActions">
      <VButton icon="spark" :busy="desk.vary.busy" :reason="varyReason" @click="desk.vary.run(concept)">Variar</VButton>
      <VButton icon="copy" :reason="seedReason" @click="desk.reuseSeed(concept)">Reutilizar semente</VButton>
      <VButton v-if="concept.origin === 'comfyui'" icon="edit" @click="desk.reuseParams(concept)">Reutilizar parâmetros</VButton>
    </div>
    <p v-if="concept?.origin === 'comfyui'" class="hint" style="padding-left: 0">
      Variar repete o texto desta opção com outra semente ({{ desk.form.count }} {{ desk.form.count === 1 ? 'opção' : 'opções' }}). É geração por texto: a imagem não é enviada ao gerador.
    </p>
    <p v-if="desk.optionError" class="err" role="alert">{{ describeError(desk.optionError) }}</p>
    <p v-if="desk.sampling.error" class="err" role="alert">{{ describeError(desk.sampling.error) }}</p>
  </section>
</template>

<style scoped>
.artStagePanel {
  padding: 16px;
}
.stageHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  margin-bottom: 12px;
}
.stageHead h2 {
  margin: 0;
}
.toolHint {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 10px;
  padding: 9px 12px;
  border-radius: 9px;
  background: #a391ff1f;
  color: #dcd3ff;
  font-size: 0.89rem;
}
.toolHint svg {
  width: 16px;
  height: 16px;
}
.artStage {
  --art-stage-h: clamp(300px, calc(100dvh - 320px), 680px);
  /* Margem em volta da imagem: um marco na borda continua inteiro, com o número visível. */
  --art-stage-pad: 24px;
  display: flex;
  flex-direction: column;
}
/* A origem fica em uma faixa acima da imagem: sempre visível e sem cobrir pixels que podem ser marcados. */
.artStage > .tag {
  position: static;
  align-self: flex-start;
  margin: 10px 10px 8px;
  white-space: normal;
}
.artStage.dropping {
  outline: 2px dashed var(--accent);
  outline-offset: -2px;
}
.artScroller {
  display: flex;
  max-height: var(--art-stage-h);
  padding: var(--art-stage-pad);
  overflow: hidden;
}
.artScroller.actual {
  overflow: auto;
}
.artScroller.actual .artFrame {
  cursor: grab;
}
.artScroller.armed .artFrame {
  cursor: crosshair;
}
/* Com ferramenta armada o clique vai para a imagem, mesmo em cima de um marco. */
.artScroller.armed .marker {
  pointer-events: none;
}
.artFrame {
  position: relative;
  flex: none;
  margin: auto;
  touch-action: pan-x pan-y;
  user-select: none;
}
.artFrame :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
}
.guides {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
.guides line {
  stroke: #ffffffb0;
  stroke-width: 1.5;
  stroke-dasharray: 5 4;
  vector-effect: non-scaling-stroke;
}
.guides line.span {
  stroke: #b4a2ff;
}
.marker {
  position: absolute;
  width: 30px;
  height: 30px;
  margin: -15px 0 0 -15px;
  border-radius: 50%;
  cursor: grab;
  touch-action: none;
  z-index: 2;
}
.marker:hover,
.marker:active {
  filter: none;
  transform: none;
}
.marker::before,
.marker::after {
  content: '';
  position: absolute;
  background: #fff;
  box-shadow: 0 0 0 1px #000c;
}
.marker::before {
  left: calc(50% - 0.5px);
  top: 4px;
  bottom: 4px;
  width: 1px;
}
.marker::after {
  top: calc(50% - 0.5px);
  left: 4px;
  right: 4px;
  height: 1px;
}
.marker > span {
  position: absolute;
  left: 62%;
  bottom: 62%;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  font-size: 0.7rem;
  font-weight: 700;
  line-height: 1;
  background: #b4a2ff;
  color: #19142d;
  box-shadow: 0 0 0 1px #000a;
}
.marker.active > span {
  background: #fff;
}
.marker:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 1px;
  box-shadow: 0 0 0 4px #19142dcc;
}
.samplePin,
.notePin {
  position: absolute;
  pointer-events: none;
  z-index: 1;
}
.samplePin {
  width: 12px;
  height: 12px;
  margin: -6px 0 0 -6px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 0 0 1px #000c;
}
.notePin {
  min-width: 18px;
  height: 18px;
  margin: -9px 0 0 -9px;
  padding: 0 4px;
  border-radius: 4px;
  display: grid;
  place-items: center;
  font-size: 0.7rem;
  font-weight: 700;
  background: #ffcb96;
  color: #2a1a05;
  box-shadow: 0 0 0 1px #000a;
}
.loupe {
  position: absolute;
  transform: translate(14px, 14px);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 6px;
  background: #101118f2;
  border: 1px solid #ffffff40;
  font-size: 0.76rem;
  white-space: nowrap;
  pointer-events: none;
  z-index: 3;
}
.loupe i {
  width: 14px;
  height: 14px;
  border-radius: 3px;
  border: 1px solid #ffffff80;
}
.stageState {
  min-height: min(var(--art-stage-h), 340px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 44px 24px 28px;
  text-align: center;
}
.stageState > svg {
  width: 28px;
  height: 28px;
  color: #8f8ca3;
}
.stageState p {
  max-width: 460px;
  margin: 0;
  color: #cfcfda;
}
.dropHint {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  text-align: center;
  background: #0e0f12cc;
  color: #dcd3ff;
  font-weight: 600;
  z-index: 4;
  pointer-events: none;
}
.stageActions {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  margin-top: 14px;
}
</style>
