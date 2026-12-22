<script setup lang="ts">
import { computed, reactive } from 'vue';
import type { Digest, Region } from '@/bridge/types';
import type { CompareMode } from '@/stores/studio';
import BlobImage from '@/ui/BlobImage.vue';
import { defaultRegion, dividerFromPointer, moveRegion, panBy, pointInBox, regionFromPoints, resizeRegion, stepZoom, viewTransform, zoomAt, type Point, type ViewState } from './compareMath';

/**
 * Palco do comparador. As duas imagens usam o mesmo zoom e o mesmo deslocamento, em frações da própria
 * caixa: alternar, pôr lado a lado ou sobrepor nunca muda o enquadramento.
 * A região marcada é medida sobre a caixa da imagem B (a versão exibida), não sobre a tela.
 */
export interface StageSide {
  digest: Digest | null;
  /** Rótulo visível no canto da imagem, por exemplo "A · Base v02". */
  tag: string;
  alt: string;
}

type SideId = 'a' | 'b';

const props = defineProps<{
  mode: CompareMode;
  /** Referência. Nula quando a versão não tem com o que comparar. */
  a: StageSide | null;
  b: StageSide;
  view: ViewState;
  /** No modo A/B: mostra a imagem B. */
  showB: boolean;
  /** Na sobreposição: posição do divisor, de 0 (esquerda) a 1 (direita). */
  divider: number;
  marking: boolean;
  /** Região marcada nesta vista, se houver. */
  region: Region | null;
  /** Nome da vista exibida, gravado na região. */
  viewName: string;
}>();

const emit = defineEmits<{
  'update:view': [value: ViewState];
  'update:divider': [value: number];
  'update:region': [value: Region | null];
}>();

interface Layer {
  side: SideId;
  digest: Digest | null;
  alt: string;
  clip: string | null;
}
interface Pane {
  key: string;
  label: string;
  tags: { side: SideId; text: string; right: boolean }[];
  layers: Layer[];
  /** A imagem B está neste quadro: aceita marcação de região. */
  markable: boolean;
  divider: boolean;
}

const KEY_HELP = 'Setas deslocam a imagem ampliada, mais e menos mudam o zoom, zero volta ao quadro inteiro.';

const panes = computed<Pane[]>(() => {
  const { a, b } = props;
  const layer = (side: SideId, item: StageSide, clip: string | null = null): Layer => ({ side, digest: item.digest, alt: item.alt, clip });
  if (a && props.mode === 'lado') {
    return [
      { key: 'a', label: `${a.tag}. ${KEY_HELP}`, tags: [{ side: 'a', text: a.tag, right: false }], layers: [layer('a', a)], markable: false, divider: false },
      { key: 'b', label: `${b.tag}. ${KEY_HELP}`, tags: [{ side: 'b', text: b.tag, right: false }], layers: [layer('b', b)], markable: true, divider: false },
    ];
  }
  if (a && props.mode === 'sobreposicao') {
    const cut = `inset(0 0 0 ${Math.round(props.divider * 10000) / 100}%)`;
    return [
      {
        key: 'overlay',
        label: `Sobreposição: ${a.tag} à esquerda do divisor, ${b.tag} à direita. ${KEY_HELP}`,
        tags: [
          { side: 'a', text: a.tag, right: false },
          { side: 'b', text: b.tag, right: true },
        ],
        layers: [layer('a', a), layer('b', b, cut)],
        markable: true,
        divider: true,
      },
    ];
  }
  const side: SideId = !a || props.showB ? 'b' : 'a';
  const item = side === 'b' ? b : a!;
  return [{ key: 'single', label: `${item.tag}. ${KEY_HELP}`, tags: [{ side, text: item.tag, right: false }], layers: [layer(side, item)], markable: side === 'b', divider: false }];
});

/** Proporção de cada imagem, lida quando ela carrega. A caixa da imagem tem sempre a proporção real. */
const ratio = reactive<Record<SideId, number>>({ a: 4 / 3, b: 4 / 3 });

function onLoad(event: Event, side: SideId) {
  const img = event.target as HTMLImageElement | null;
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) ratio[side] = img.naturalWidth / img.naturalHeight;
}

const transform = computed(() => viewTransform(props.view));

const regionStyle = computed(() => {
  const r = props.region;
  return r ? { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` } : undefined;
});

// ───────────────────────── Ponteiro ─────────────────────────

type Drag =
  | { kind: 'pan'; id: number; startX: number; startY: number; base: ViewState; unitW: number; unitH: number }
  | { kind: 'region'; id: number; origin: Point; box: DOMRect }
  | { kind: 'divider'; id: number; left: number; width: number };

let drag: Drag | null = null;

function capture(stage: HTMLElement, event: PointerEvent) {
  // Ambientes sem captura de ponteiro (testes) seguem sem ela.
  if (typeof stage.setPointerCapture === 'function') stage.setPointerCapture(event.pointerId);
}

function onDown(event: PointerEvent, pane: Pane) {
  if (event.button !== 0) return;
  const stage = event.currentTarget as HTMLElement;
  if (props.marking && pane.markable) {
    const fit = stage.querySelector<HTMLElement>('.fit[data-side="b"]');
    if (!fit) return;
    const box = fit.getBoundingClientRect();
    drag = { kind: 'region', id: event.pointerId, origin: pointInBox(event.clientX, event.clientY, box), box };
    capture(stage, event);
    event.preventDefault();
    return;
  }
  if (props.view.zoom <= 1) return;
  const fit = stage.querySelector<HTMLElement>('.fit');
  if (!fit) return;
  const rect = fit.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return;
  drag = { kind: 'pan', id: event.pointerId, startX: event.clientX, startY: event.clientY, base: { ...props.view }, unitW: rect.width / props.view.zoom, unitH: rect.height / props.view.zoom };
  capture(stage, event);
  event.preventDefault();
}

function onDividerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  const stage = (event.currentTarget as HTMLElement).parentElement;
  if (!stage) return;
  const rect = stage.getBoundingClientRect();
  drag = { kind: 'divider', id: event.pointerId, left: rect.left, width: rect.width };
  capture(stage, event);
  event.preventDefault();
}

function onMove(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  if (drag.kind === 'pan') {
    emit('update:view', panBy(drag.base, (event.clientX - drag.startX) / drag.unitW, (event.clientY - drag.startY) / drag.unitH));
  } else if (drag.kind === 'region') {
    const next = regionFromPoints(drag.origin, pointInBox(event.clientX, event.clientY, drag.box), props.viewName);
    if (next) emit('update:region', next);
  } else {
    emit('update:divider', dividerFromPointer(event.clientX, drag.left, drag.width));
  }
}

function onUp(event: PointerEvent) {
  if (drag && drag.id === event.pointerId) drag = null;
}

/** Ctrl + roda (ou pinça no touchpad) aproxima no ponto sob o ponteiro. Sem Ctrl a página rola normalmente. */
function onWheel(event: WheelEvent) {
  if (!event.ctrlKey && !event.metaKey) return;
  const stage = event.currentTarget as HTMLElement;
  const fit = stage.querySelector<HTMLElement>('.fit');
  if (!fit) return;
  event.preventDefault();
  const frame = stage.getBoundingClientRect();
  const rect = fit.getBoundingClientRect();
  const unitW = rect.width / props.view.zoom;
  const unitH = rect.height / props.view.zoom;
  if (!(unitW > 0) || !(unitH > 0)) return;
  const sx = (event.clientX - (frame.left + frame.width / 2)) / unitW;
  const sy = (event.clientY - (frame.top + frame.height / 2)) / unitH;
  emit('update:view', zoomAt(props.view, stepZoom(props.view.zoom, event.deltaY < 0 ? 1 : -1), sx, sy));
}

// ───────────────────────── Teclado ─────────────────────────

const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

function onKey(event: KeyboardEvent, pane: Pane) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const arrow = ARROWS[event.key];
  if (arrow && props.marking && pane.markable) {
    // Marcação pelo teclado: setas movem, Shift + setas mudam o tamanho.
    const current = props.region ?? defaultRegion(props.viewName);
    const [dx, dy] = arrow;
    emit('update:region', event.shiftKey ? resizeRegion(current, dx * 0.02, dy * 0.02) : props.region ? moveRegion(current, dx * 0.02, dy * 0.02) : current);
    event.preventDefault();
    return;
  }
  if (arrow) {
    if (props.view.zoom <= 1) return;
    // Seta para a esquerda mostra o que está à esquerda: a imagem anda para a direita.
    emit('update:view', panBy(props.view, -arrow[0] * 0.05, -arrow[1] * 0.05));
  } else if (event.key === '+' || event.key === '=') {
    emit('update:view', zoomAt(props.view, stepZoom(props.view.zoom, 1)));
  } else if (event.key === '-' || event.key === '_') {
    emit('update:view', zoomAt(props.view, stepZoom(props.view.zoom, -1)));
  } else if (event.key === '0') {
    emit('update:view', { zoom: 1, panX: 0, panY: 0 });
  } else {
    return;
  }
  event.preventDefault();
}
</script>

<template>
  <div class="cmp" :class="{ two: panes.length === 2 }">
    <div
      v-for="pane in panes"
      :key="pane.key"
      class="stage pane"
      :class="{ marking: marking && pane.markable, grab: view.zoom > 1 && !(marking && pane.markable) }"
      :data-pane="pane.key"
      role="group"
      tabindex="0"
      :aria-label="pane.label"
      @pointerdown="onDown($event, pane)"
      @pointermove="onMove"
      @pointerup="onUp"
      @pointercancel="onUp"
      @wheel="onWheel"
      @keydown="onKey($event, pane)"
    >
      <span v-for="tag in pane.tags" :key="tag.side" class="tag" :class="{ right: tag.right }" :data-tag="tag.side">{{ tag.text }}</span>
      <div v-for="layer in pane.layers" :key="layer.side" class="layer" :style="layer.clip ? { clipPath: layer.clip } : undefined">
        <div class="fit" :data-side="layer.side" :style="{ '--ar': String(ratio[layer.side]), transform }">
          <BlobImage :digest="layer.digest" :alt="layer.alt" @load="onLoad($event, layer.side)">
            <template #empty><span class="noView">Sem imagem desta vista</span></template>
          </BlobImage>
          <div v-if="layer.side === 'b' && region" class="regionBox" :style="regionStyle" data-testid="region-box"></div>
        </div>
      </div>
      <div v-if="pane.divider" class="dividerLine" :style="{ left: `${divider * 100}%` }" aria-hidden="true" data-testid="divider-handle" @pointerdown.stop="onDividerDown">
        <span></span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cmp {
  display: grid;
  gap: 10px;
}
.cmp.two {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
.pane {
  height: clamp(235px, 46vh, 560px);
  container-type: size;
  user-select: none;
}
.pane.grab {
  cursor: grab;
  touch-action: none;
}
.pane.marking {
  cursor: crosshair;
  touch-action: none;
}
.pane > .tag.right {
  left: auto;
  right: 10px;
}
.layer {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
}
/* Caixa com a proporção real da imagem, ajustada ao palco. Zoom e deslocamento atuam sobre ela. */
.fit {
  position: relative;
  width: min(100cqw, calc(100cqh * var(--ar)));
  aspect-ratio: var(--ar);
}
.fit :deep(img) {
  display: block;
  width: 100%;
  height: 100%;
  max-width: none;
}
.noView {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  color: #8f8ca3;
  font-size: 0.85rem;
  text-align: center;
  padding: 12px;
}
.regionBox {
  position: absolute;
  border: 2px solid #ffd27a;
  background: #ffd27a26;
  box-shadow: 0 0 0 1px #0009;
  pointer-events: none;
}
.dividerLine {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 26px;
  margin-left: -13px;
  z-index: 3;
  cursor: ew-resize;
  touch-action: none;
  display: grid;
  place-items: center;
}
.dividerLine::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 12px;
  width: 2px;
  background: #f4f4f7;
  box-shadow: 0 0 0 1px #0008;
}
.dividerLine span {
  position: relative;
  width: 22px;
  height: 38px;
  border-radius: 11px;
  background: #f4f4f7;
  box-shadow: 0 2px 10px #000a;
}
@media (max-width: 640px) {
  .pane {
    height: clamp(205px, 34vh, 380px);
  }
}
</style>
