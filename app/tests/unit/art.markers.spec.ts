import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@/bridge/types';
import { colorFromRgba, normalizeHex, pixelCoords, samplePixel, toHex } from '@/features/art/color';
import { BIG_STEP_PX, clientToNorm, describePoint, guideSegments, keyDelta, nextUnset, nudge, pointPx, POINT_KEYS, pxToNorm, roundNorm, STEP_PX } from '@/features/art/markers';

describe('marcos: clique → ponto normalizado', () => {
  const box = { left: 100, top: 50, width: 400, height: 200 };

  it('converte o clique pelo retângulo real da imagem exibida', () => {
    expect(clientToNorm(300, 150, box)).toEqual([0.5, 0.5]);
    expect(clientToNorm(100, 50, box)).toEqual([0, 0]);
    expect(clientToNorm(500, 250, box)).toEqual([1, 1]);
    expect(clientToNorm(198, 80, box)).toEqual([0.245, 0.15]);
  });

  it('devolve nulo fora da imagem e quando a imagem não tem área', () => {
    expect(clientToNorm(99, 150, box)).toBeNull();
    expect(clientToNorm(501, 150, box)).toBeNull();
    expect(clientToNorm(300, 49, box)).toBeNull();
    expect(clientToNorm(300, 251, box)).toBeNull();
    expect(clientToNorm(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
    expect(clientToNorm(Number.NaN, 10, box)).toBeNull();
  });

  it('dá o mesmo ponto com a imagem ajustada e em tamanho real deslocada', () => {
    // Mesma imagem 1000 × 500: ajustada em 400 × 200 e em tamanho real com deslocamento de (-300, -120).
    const fit = clientToNorm(100 + 0.245 * 400, 50 + 0.15 * 200, box);
    const actual = clientToNorm(-300 + 0.245 * 1000, -120 + 0.15 * 500, { left: -300, top: -120, width: 1000, height: 500 });
    expect(fit).toEqual([0.245, 0.15]);
    expect(actual).toEqual([0.245, 0.15]);
  });

  it('guarda seis casas decimais', () => {
    expect(clientToNorm(100 + 400 / 3, 50 + 200 / 3, box)).toEqual([0.333333, 0.333333]);
    expect(roundNorm(0.12345678)).toBe(0.123457);
  });
});

describe('marcos: teclado e ajuste numérico', () => {
  const frame = { width: 1000, height: 1000 };

  it('as setas movem 1 px e Shift move o passo maior', () => {
    expect(STEP_PX).toBe(1);
    expect(BIG_STEP_PX).toBe(10);
    expect(keyDelta('ArrowLeft', false)).toEqual([-1, 0]);
    expect(keyDelta('ArrowRight', false)).toEqual([1, 0]);
    expect(keyDelta('ArrowUp', false)).toEqual([0, -1]);
    expect(keyDelta('ArrowDown', false)).toEqual([0, 1]);
    expect(keyDelta('ArrowUp', true)).toEqual([0, -10]);
    expect(keyDelta('ArrowRight', true)).toEqual([10, 0]);
    expect(keyDelta('Enter', false)).toBeNull();
    expect(keyDelta('a', true)).toBeNull();
  });

  it('move em pixels inteiros da imagem intrínseca', () => {
    expect(nudge([0.5, 0.5], [1, 0], frame)).toEqual([0.501, 0.5]);
    expect(nudge([0.5, 0.5], [0, -10], frame)).toEqual([0.5, 0.49]);
    // Ponto vindo de um clique entre pixels: o primeiro passo já cai em pixel inteiro.
    expect(nudge([0.5004, 0.5], [1, 0], frame)).toEqual([0.501, 0.5]);
  });

  it('usa a largura e a altura reais em imagem não quadrada', () => {
    const tall = { width: 800, height: 1200 };
    expect(nudge([0.5, 0.5], [1, 1], tall)).toEqual([roundNorm(401 / 800), roundNorm(601 / 1200)]);
    expect(pointPx([0.25, 0.75], tall)).toEqual([200, 900]);
  });

  it('não sai da imagem', () => {
    expect(nudge([0, 0], [-10, -10], frame)).toEqual([0, 0]);
    expect(nudge([1, 1], [10, 10], frame)).toEqual([1, 1]);
    expect(nudge([0.995, 0.002], [10, -10], frame)).toEqual([1, 0]);
    let point: Vec2 = [0.02, 0.5];
    for (let i = 0; i < 30; i += 1) point = nudge(point, [-BIG_STEP_PX, 0], frame);
    expect(point).toEqual([0, 0.5]);
  });

  it('do centro chega aos marcos da ficha de referência só com o teclado', () => {
    const press = (from: Vec2, key: string, shift: boolean, times: number): Vec2 => {
      let point = from;
      for (let i = 0; i < times; i += 1) point = nudge(point, keyDelta(key, shift)!, frame);
      return point;
    };
    expect(press([0.5, 0.5], 'ArrowUp', true, 40)).toEqual([0.5, 0.1]);
    let left = press([0.5, 0.5], 'ArrowLeft', true, 25);
    left = press(left, 'ArrowLeft', false, 5);
    left = press(left, 'ArrowUp', true, 35);
    expect(left).toEqual([0.245, 0.15]);
  });

  it('o ajuste numérico prende o valor dentro da imagem', () => {
    expect(pxToNorm([245, 150], frame)).toEqual([0.245, 0.15]);
    expect(pxToNorm([-5, 5000], frame)).toEqual([0, 1]);
    expect(pxToNorm([10, 10], { width: 0, height: 0 })).toEqual([0, 0]);
    expect(pointPx([0.245, 0.15], frame)).toEqual([245, 150]);
    expect(describePoint([0.245, 0.15], frame)).toBe('x 245 px · y 150 px');
    expect(describePoint(undefined, frame)).toBe('não marcado');
  });
});

describe('marcos: sequência e guias', () => {
  it('a marcação em sequência segue a ordem da ficha e pula o que já existe', () => {
    expect(POINT_KEYS).toEqual(['top', 'bottom', 'leftTip', 'rightTip', 'fork', 'grip']);
    expect(nextUnset({})).toBe('top');
    expect(nextUnset({ top: [0.5, 0.1] }, 'top')).toBe('bottom');
    expect(nextUnset({ top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.2, 0.1] }, 'bottom')).toBe('rightTip');
    // Depois do último, volta para o que ficou para trás.
    expect(nextUnset({ top: [0.5, 0.1], grip: [0.5, 0.7], fork: [0.5, 0.5], leftTip: [0.2, 0.1], rightTip: [0.8, 0.1] }, 'grip')).toBe('bottom');
    expect(nextUnset({ top: [0, 0], bottom: [0, 0], leftTip: [0, 0], rightTip: [0, 0], fork: [0, 0], grip: [0, 0] }, 'top')).toBeNull();
  });

  it('só desenha guia entre marcos já colocados', () => {
    expect(guideSegments({ top: [0.5, 0.1] })).toEqual([]);
    expect(guideSegments({ top: [0.5, 0.1], bottom: [0.5, 0.9] })).toEqual([{ from: [0.5, 0.1], to: [0.5, 0.9], kind: 'height' }]);
    const all = guideSegments({ top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.2, 0.1], rightTip: [0.8, 0.1], fork: [0.5, 0.5], grip: [0.5, 0.7] });
    expect(all.map((line) => line.kind)).toEqual(['height', 'span', 'arm', 'arm']);
  });
});

describe('cores: amostra do pixel real e valor manual', () => {
  // Imagem 2 × 2: vermelho, verde / azul, transparente.
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 0]);
  const source = { data, width: 2, height: 2 };

  it('lê o pixel sob o ponto e guarda onde a amostra foi tirada', () => {
    expect(samplePixel(source, [0.1, 0.1])).toEqual({ color: '#FF0000', at: [0.1, 0.1] });
    expect(samplePixel(source, [0.9, 0.1])?.color).toBe('#00FF00');
    expect(samplePixel(source, [0.2, 0.8])?.color).toBe('#0000FF');
  });

  it('a borda direita e a inferior caem no último pixel', () => {
    expect(pixelCoords([1, 1], 2, 2)).toEqual([1, 1]);
    expect(pixelCoords([0.5, 0.49], 2, 2)).toEqual([1, 0]);
    expect(pixelCoords([0.999, 0.999], 1000, 1000)).toEqual([999, 999]);
    expect(samplePixel(source, [1, 0])?.color).toBe('#00FF00');
  });

  it('pixel transparente, ponto fora da imagem e imagem vazia não têm cor', () => {
    expect(samplePixel(source, [0.9, 0.9])).toBeNull();
    expect(samplePixel(source, [1.2, 0.5])).toBeNull();
    expect(samplePixel(source, [-0.1, 0.5])).toBeNull();
    expect(samplePixel({ data: new Uint8ClampedArray(0), width: 0, height: 0 }, [0.5, 0.5])).toBeNull();
    expect(colorFromRgba([1, 2, 3], 0)).toBeNull();
  });

  it('a cor sai em #RRGGBB maiúsculo, sem arredondar para outra cor', () => {
    expect(toHex(153, 84, 45)).toBe('#99542D');
    expect(toHex(0, 0, 0)).toBe('#000000');
    expect(toHex(300, -4, 255)).toBe('#FF00FF');
    const flat = new Uint8ClampedArray(4 * 9);
    for (let i = 0; i < 9; i += 1) flat.set([0x99, 0x54, 0x2d, 255], i * 4);
    expect(samplePixel({ data: flat, width: 3, height: 3 }, [0.5, 0.6])?.color).toBe('#99542D');
  });

  it('o valor manual aceita #rrggbb com ou sem cerquilha e recusa o resto', () => {
    expect(normalizeHex('#99542d')).toBe('#99542D');
    expect(normalizeHex('  28a47a ')).toBe('#28A47A');
    expect(normalizeHex('#fff')).toBeNull();
    expect(normalizeHex('#99542G')).toBeNull();
    expect(normalizeHex('vermelho')).toBeNull();
    expect(normalizeHex('')).toBeNull();
  });
});
