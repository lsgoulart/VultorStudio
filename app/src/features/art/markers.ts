/**
 * Matemática dos marcos da ficha. Tudo em coordenadas normalizadas (0..1) sobre a imagem intrínseca,
 * origem no canto superior esquerdo. A tela só converte clique e teclado em posição: nenhuma regra
 * de aprovação vive aqui.
 */
import type { PointKey, SheetPayload, Vec2 } from '@/bridge/types';

export const POINT_KEYS: PointKey[] = ['top', 'bottom', 'leftTip', 'rightTip', 'fork', 'grip'];

export const POINT_LABELS: Record<PointKey, string> = {
  top: 'Topo',
  bottom: 'Base',
  leftTip: 'Ponta esquerda',
  rightTip: 'Ponta direita',
  fork: 'Bifurcação',
  grip: 'Empunhadura',
};

export interface Frame {
  width: number;
  height: number;
}

/** Retângulo na tela, em pixels CSS (como `getBoundingClientRect`). */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Passos do teclado, em pixels da imagem intrínseca. */
export const STEP_PX = 1;
export const BIG_STEP_PX = 10;

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Seis casas bastam para um pixel em 2048 px e mantêm a ficha estável entre gravações. */
export function roundNorm(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * Clique na tela → ponto normalizado. `image` é o retângulo real da imagem exibida
 * (`getBoundingClientRect`), que já traz ajuste ao painel, tamanho real e deslocamento.
 * Fora da imagem devolve nulo.
 */
export function clientToNorm(clientX: number, clientY: number, image: Box): Vec2 | null {
  if (!(image.width > 0 && image.height > 0)) return null;
  const x = (clientX - image.left) / image.width;
  const y = (clientY - image.top) / image.height;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return [roundNorm(x), roundNorm(y)];
}

export function normToPx(point: Vec2, frame: Frame): Vec2 {
  return [point[0] * frame.width, point[1] * frame.height];
}

/** Pixel da imagem intrínseca → ponto normalizado, preso dentro da imagem. */
export function pxToNorm(px: Vec2, frame: Frame): Vec2 {
  if (!(frame.width > 0 && frame.height > 0)) return [0, 0];
  return [roundNorm(clamp01(px[0] / frame.width)), roundNorm(clamp01(px[1] / frame.height))];
}

/** Seta do teclado → deslocamento em pixels. Shift usa o passo maior. Outras teclas devolvem nulo. */
export function keyDelta(key: string, shift: boolean): Vec2 | null {
  const step = shift ? BIG_STEP_PX : STEP_PX;
  switch (key) {
    case 'ArrowLeft':
      return [-step, 0];
    case 'ArrowRight':
      return [step, 0];
    case 'ArrowUp':
      return [0, -step];
    case 'ArrowDown':
      return [0, step];
    default:
      return null;
  }
}

/** Move o ponto em pixels inteiros da imagem intrínseca, sem sair da imagem. */
export function nudge(point: Vec2, delta: Vec2, frame: Frame): Vec2 {
  const px = normToPx(point, frame);
  return pxToNorm([Math.round(px[0]) + delta[0], Math.round(px[1]) + delta[1]], frame);
}

/** Posição em pixels inteiros, para exibir e para o ajuste numérico. */
export function pointPx(point: Vec2, frame: Frame): Vec2 {
  const px = normToPx(point, frame);
  return [Math.round(px[0]), Math.round(px[1])];
}

export function describePoint(point: Vec2 | undefined, frame: Frame): string {
  if (!point) return 'não marcado';
  const [x, y] = pointPx(point, frame);
  return `x ${x} px · y ${y} px`;
}

export const CENTER: Vec2 = [0.5, 0.5];

/** Próximo marco ainda sem posição, na ordem da ficha, começando depois de `after`. */
export function nextUnset(points: SheetPayload['points'], after: PointKey | null = null): PointKey | null {
  const start = after ? POINT_KEYS.indexOf(after) + 1 : 0;
  for (let offset = 0; offset < POINT_KEYS.length; offset += 1) {
    const key = POINT_KEYS[(start + offset) % POINT_KEYS.length]!;
    if (!points[key]) return key;
  }
  return null;
}

/** Segmentos de guia entre marcos já colocados, para o desenho da silhueta sobre a imagem. */
export function guideSegments(points: SheetPayload['points']): { from: Vec2; to: Vec2; kind: 'height' | 'arm' | 'span' }[] {
  const pairs: [PointKey, PointKey, 'height' | 'arm' | 'span'][] = [
    ['top', 'bottom', 'height'],
    ['leftTip', 'rightTip', 'span'],
    ['leftTip', 'fork', 'arm'],
    ['rightTip', 'fork', 'arm'],
  ];
  const out: { from: Vec2; to: Vec2; kind: 'height' | 'arm' | 'span' }[] = [];
  for (const [a, b, kind] of pairs) {
    const from = points[a];
    const to = points[b];
    if (from && to) out.push({ from, to, kind });
  }
  return out;
}
