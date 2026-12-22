/**
 * Matemática do comparador: zoom e deslocamento sincronizados, divisor da sobreposição e região marcada.
 * Tudo em frações da caixa da imagem, para valer igual nas duas imagens e em qualquer tamanho de tela.
 */
import type { Region, RevisionView } from '@/bridge/types';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;

export interface ViewState {
  zoom: number;
  /** Deslocamento em frações da caixa da imagem sem zoom. Zero é centralizado. */
  panX: number;
  panY: number;
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function round4(value: number): number {
  // A soma com zero evita o zero negativo, que apareceria como "-0%" no transform.
  return Math.round(value * 10000) / 10000 + 0;
}

export function clampZoom(zoom: number): number {
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

/** Quanto a imagem ampliada pode se deslocar sem abrir espaço vazio na própria caixa. */
export function panLimit(zoom: number): number {
  return (clampZoom(zoom) - 1) / 2;
}

export function normalizeView(state: ViewState): ViewState {
  const zoom = clampZoom(state.zoom);
  const limit = panLimit(zoom);
  return { zoom, panX: round4(clamp(state.panX, -limit, limit)), panY: round4(clamp(state.panY, -limit, limit)) };
}

/**
 * Muda o zoom mantendo sob o ponteiro o mesmo ponto da imagem.
 * `sx` e `sy`: posição do ponteiro em relação ao centro da caixa sem zoom, em frações da caixa.
 */
export function zoomAt(state: ViewState, nextZoom: number, sx = 0, sy = 0): ViewState {
  const current = normalizeView(state);
  const zoom = clampZoom(nextZoom);
  const px = (sx - current.panX) / current.zoom;
  const py = (sy - current.panY) / current.zoom;
  return normalizeView({ zoom, panX: sx - zoom * px, panY: sy - zoom * py });
}

/** Próximo degrau de zoom, preso aos limites e encaixado em 100% quando chega perto. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const next = clampZoom(direction > 0 ? zoom * ZOOM_STEP : zoom / ZOOM_STEP);
  return Math.abs(next - 1) < 0.03 ? 1 : Math.round(next * 100) / 100;
}

export function panBy(state: ViewState, dx: number, dy: number): ViewState {
  return normalizeView({ zoom: state.zoom, panX: state.panX + dx, panY: state.panY + dy });
}

export function zoomLabel(zoom: number): string {
  return `${Math.round(clampZoom(zoom) * 100)}%`;
}

/** `transform` CSS da caixa da imagem. O percentual do `translate` é relativo à própria caixa. */
export function viewTransform(state: ViewState): string {
  const view = normalizeView(state);
  return `translate(${round4(view.panX * 100)}%, ${round4(view.panY * 100)}%) scale(${view.zoom})`;
}

// ───────────────────────── Divisor da sobreposição ─────────────────────────

/** Posição do divisor (0 à esquerda, 1 à direita) a partir do ponteiro sobre o palco. */
export function dividerFromPointer(clientX: number, left: number, width: number): number {
  if (!(width > 0)) return 0.5;
  return round4(clamp01((clientX - left) / width));
}

// ───────────────────────── Região marcada ─────────────────────────

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Menor lado de uma região, em fração da imagem. Abaixo disso o gesto foi um clique, não uma marcação. */
export const MIN_REGION = 0.02;

/** Ponto do ponteiro dentro da caixa da imagem (já com zoom e deslocamento), normalizado e preso à imagem. */
export function pointInBox(clientX: number, clientY: number, box: Box): Point {
  if (!(box.width > 0) || !(box.height > 0)) return { x: 0, y: 0 };
  return { x: clamp01((clientX - box.left) / box.width), y: clamp01((clientY - box.top) / box.height) };
}

/** Região normalizada (0..1 sobre a imagem) entre dois pontos. Nula quando o arrasto foi pequeno demais. */
export function regionFromPoints(a: Point, b: Point, view: string): Region | null {
  const x = clamp01(Math.min(a.x, b.x));
  const y = clamp01(Math.min(a.y, b.y));
  const w = clamp01(Math.max(a.x, b.x)) - x;
  const h = clamp01(Math.max(a.y, b.y)) - y;
  if (w < MIN_REGION || h < MIN_REGION) return null;
  return { view, x: round4(x), y: round4(y), w: round4(w), h: round4(h) };
}

/** Região inicial para quem marca pelo teclado: metade central da imagem. */
export function defaultRegion(view: string): Region {
  return { view, x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
}

export function moveRegion(region: Region, dx: number, dy: number): Region {
  return { ...region, x: round4(clamp(region.x + dx, 0, 1 - region.w)), y: round4(clamp(region.y + dy, 0, 1 - region.h)) };
}

export function resizeRegion(region: Region, dw: number, dh: number): Region {
  return { ...region, w: round4(clamp(region.w + dw, MIN_REGION, 1 - region.x)), h: round4(clamp(region.h + dh, MIN_REGION, 1 - region.y)) };
}

export function isValidRegion(region: Region | null | undefined): region is Region {
  if (!region || !region.view) return false;
  const numbers = [region.x, region.y, region.w, region.h];
  if (!numbers.every((value) => Number.isFinite(value))) return false;
  const eps = 1e-6;
  return region.x >= 0 && region.y >= 0 && region.w >= MIN_REGION - eps && region.h >= MIN_REGION - eps && region.x + region.w <= 1 + eps && region.y + region.h <= 1 + eps;
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** Descrição da região em texto, para o resumo do pedido e para leitores de tela. */
export function regionText(region: Region, viewName: string): string {
  return `Região na vista ${viewName}: ${pct(region.w)} da largura por ${pct(region.h)} da altura, a ${pct(region.x)} da esquerda e ${pct(region.y)} do topo`;
}

// ───────────────────────── O que se compara ─────────────────────────

/**
 * `versions`: base e candidata com a mesma câmera. `concept`: conceito 2D ao lado do modelo 3D (primeira criação).
 * `single`: versão sem referência (versão inicial de uma cena importada).
 */
export type CompareKind = 'versions' | 'concept' | 'single';

export function compareKind(revision: Pick<RevisionView, 'kind' | 'baseViews'>, hasConceptImage: boolean): CompareKind {
  if (Object.keys(revision.baseViews).length > 0) return 'versions';
  if (revision.kind === 'create' && hasConceptImage) return 'concept';
  return 'single';
}

/** Vistas da criação rendidas no mesmo enquadramento da imagem de conceito. */
const CONCEPT_FRAMED: ReadonlySet<string> = new Set(['front', 'flat_front', 'silhouette']);

/** Motivo para não oferecer a sobreposição (nem alternar no mesmo quadro). Nulo quando ela faz sentido. */
export function overlayReason(kind: CompareKind, view: string, hasReference: boolean): string | null {
  if (kind === 'single') return 'Esta versão não tem referência para comparar.';
  if (!hasReference) return 'A base não tem esta vista.';
  if (kind === 'concept' && !CONCEPT_FRAMED.has(view)) {
    return 'A sobreposição só vale para as vistas no enquadramento do conceito: frente, cores chapadas e silhueta. Nas outras a perspectiva é diferente.';
  }
  return null;
}
