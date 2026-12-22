/** Cores da ficha: amostra do pixel real da imagem e valor manual `#RRGGBB` (sRGB). */
import type { Vec2 } from '@/bridge/types';
import { roundNorm } from './markers';

/** Pixels RGBA em linha, como `ImageData`. */
export interface PixelSource {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

function channel(value: number): string {
  return Math.min(255, Math.max(0, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();
}

export function toHex(r: number, g: number, b: number): string {
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** Aceita `#rrggbb` ou `rrggbb`, com espaços em volta. Devolve `#RRGGBB` ou nulo. */
export function normalizeHex(text: string): string | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(text.trim());
  return match ? `#${match[1]!.toUpperCase()}` : null;
}

/** Ponto normalizado → pixel inteiro da imagem. A borda direita e a inferior caem no último pixel. */
export function pixelCoords(at: Vec2, width: number, height: number): [number, number] {
  const x = Math.min(width - 1, Math.max(0, Math.floor(at[0] * width)));
  const y = Math.min(height - 1, Math.max(0, Math.floor(at[1] * height)));
  return [x, y];
}

/** Cor de um pixel RGBA. Pixel totalmente transparente não tem cor para amostrar. */
export function colorFromRgba(rgba: ArrayLike<number>, offset = 0): string | null {
  const alpha = rgba[offset + 3];
  if (alpha === undefined || alpha === 0) return null;
  return toHex(rgba[offset] ?? 0, rgba[offset + 1] ?? 0, rgba[offset + 2] ?? 0);
}

export interface Sample {
  color: string;
  at: Vec2;
}

/** Amostra o pixel real sob o ponto. Nulo fora da imagem, sem imagem ou em pixel transparente. */
export function samplePixel(source: PixelSource, at: Vec2): Sample | null {
  if (!(source.width > 0 && source.height > 0)) return null;
  if (!at.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return null;
  const [x, y] = pixelCoords(at, source.width, source.height);
  const color = colorFromRgba(source.data, (y * source.width + x) * 4);
  return color ? { color, at: [roundNorm(at[0]), roundNorm(at[1])] } : null;
}
