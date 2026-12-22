import { describe, expect, it } from 'vitest';
import {
  MAX_ZOOM,
  MIN_REGION,
  clampZoom,
  compareKind,
  defaultRegion,
  dividerFromPointer,
  isValidRegion,
  moveRegion,
  normalizeView,
  overlayReason,
  panBy,
  panLimit,
  pointInBox,
  regionFromPoints,
  regionText,
  resizeRegion,
  stepZoom,
  viewTransform,
  zoomAt,
  zoomLabel,
} from '@/features/review/compareMath';
import { revision } from './helpers/review.factories';

describe('zoom e deslocamento sincronizados', () => {
  it('prende o zoom entre 100% e o máximo', () => {
    expect(clampZoom(0.2)).toBe(1);
    expect(clampZoom(3)).toBe(3);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(zoomLabel(1.5)).toBe('150%');
  });

  it('só deixa deslocar o que o zoom abriu', () => {
    expect(panLimit(1)).toBe(0);
    expect(panLimit(2)).toBe(0.5);
    expect(normalizeView({ zoom: 1, panX: 0.4, panY: -0.4 })).toEqual({ zoom: 1, panX: 0, panY: 0 });
    expect(normalizeView({ zoom: 2, panX: 0.9, panY: -0.2 })).toEqual({ zoom: 2, panX: 0.5, panY: -0.2 });
    expect(panBy({ zoom: 3, panX: 0.9, panY: 0 }, 0.5, -2)).toEqual({ zoom: 3, panX: 1, panY: -1 });
  });

  it('aproxima mantendo sob o ponteiro o mesmo ponto da imagem', () => {
    const before = { zoom: 1.5, panX: 0.1, panY: -0.05 };
    const pointer = { x: 0.2, y: -0.1 };
    const after = zoomAt(before, 3, pointer.x, pointer.y);
    // Ponto da imagem sob o ponteiro = (ponteiro − deslocamento) / zoom.
    const imagePoint = (view: typeof before) => [(pointer.x - view.panX) / view.zoom, (pointer.y - view.panY) / view.zoom];
    expect(after.zoom).toBe(3);
    expect(imagePoint(after)[0]).toBeCloseTo(imagePoint(before)[0]!, 3);
    expect(imagePoint(after)[1]).toBeCloseTo(imagePoint(before)[1]!, 3);
  });

  it('volta ao enquadramento inteiro ao reduzir até 100%', () => {
    expect(zoomAt({ zoom: 4, panX: 1.2, panY: -1.3 }, 1, 0.3, 0.3)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });

  it('anda em degraus, encaixa em 100% e respeita os limites', () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1.25, -1)).toBe(1);
    expect(stepZoom(1, -1)).toBe(1);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(7.5, 1)).toBe(MAX_ZOOM);
  });

  it('gera o mesmo transform para as duas imagens', () => {
    expect(viewTransform({ zoom: 2, panX: 0.25, panY: -0.5 })).toBe('translate(25%, -50%) scale(2)');
    expect(viewTransform({ zoom: 1, panX: 3, panY: 3 })).toBe('translate(0%, 0%) scale(1)');
  });
});

describe('divisor da sobreposição', () => {
  it('segue o ponteiro dentro do palco e para nas bordas', () => {
    expect(dividerFromPointer(300, 100, 400)).toBe(0.5);
    expect(dividerFromPointer(50, 100, 400)).toBe(0);
    expect(dividerFromPointer(900, 100, 400)).toBe(1);
    expect(dividerFromPointer(120, 100, 400)).toBe(0.05);
    expect(dividerFromPointer(10, 0, 0)).toBe(0.5);
  });
});

describe('região marcada na imagem', () => {
  // Caixa da imagem na tela, já com zoom 2 e deslocamento: 800×600 a partir de (−100, 50).
  const box = { left: -100, top: 50, width: 800, height: 600 };

  it('normaliza o ponteiro pela caixa da imagem, não pela tela', () => {
    expect(pointInBox(300, 350, box)).toEqual({ x: 0.5, y: 0.5 });
    expect(pointInBox(-500, 9999, box)).toEqual({ x: 0, y: 1 });
    expect(pointInBox(10, 10, { left: 0, top: 0, width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('cria a mesma região arrastando em qualquer direção', () => {
    const a = pointInBox(100, 200, box);
    const b = pointInBox(500, 500, box);
    const expected = { view: 'front', x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    expect(regionFromPoints(a, b, 'front')).toEqual(expected);
    expect(regionFromPoints(b, a, 'front')).toEqual(expected);
  });

  it('ignora um clique ou arrasto pequeno demais', () => {
    expect(regionFromPoints({ x: 0.5, y: 0.5 }, { x: 0.505, y: 0.9 }, 'front')).toBeNull();
    expect(regionFromPoints({ x: 0.5, y: 0.5 }, { x: 0.9, y: 0.5 }, 'front')).toBeNull();
    expect(regionFromPoints({ x: 0.5, y: 0.5 }, { x: 0.5 + MIN_REGION, y: 0.5 + MIN_REGION }, 'front')).not.toBeNull();
  });

  it('mantém a região dentro da imagem ao mover e redimensionar pelo teclado', () => {
    const start = defaultRegion('side');
    expect(start).toEqual({ view: 'side', x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
    expect(moveRegion(start, 0.9, -0.9)).toMatchObject({ x: 0.5, y: 0, w: 0.5, h: 0.5 });
    expect(resizeRegion(start, 0.9, -0.9)).toMatchObject({ x: 0.25, y: 0.25, w: 0.75, h: MIN_REGION });
    expect(moveRegion(start, 0.02, 0.02)).toMatchObject({ x: 0.27, y: 0.27 });
  });

  it('valida a região antes de enviar', () => {
    expect(isValidRegion(defaultRegion('front'))).toBe(true);
    expect(isValidRegion(null)).toBe(false);
    expect(isValidRegion({ view: 'front', x: 0.8, y: 0, w: 0.5, h: 0.5 })).toBe(false);
    expect(isValidRegion({ view: 'front', x: -0.1, y: 0, w: 0.5, h: 0.5 })).toBe(false);
    expect(isValidRegion({ view: 'front', x: 0, y: 0, w: 0.001, h: 0.5 })).toBe(false);
    expect(isValidRegion({ view: '', x: 0, y: 0, w: 0.5, h: 0.5 })).toBe(false);
    expect(isValidRegion({ view: 'front', x: Number.NaN, y: 0, w: 0.5, h: 0.5 })).toBe(false);
  });

  it('descreve a região em texto', () => {
    expect(regionText({ view: 'front', x: 0.25, y: 0.1, w: 0.5, h: 0.3 }, 'Frente')).toBe('Região na vista Frente: 50% da largura por 30% da altura, a 25% da esquerda e 10% do topo');
  });
});

describe('o que se compara', () => {
  it('distingue base e candidata, conceito e modelo, e versão sem referência', () => {
    expect(compareKind(revision('r2'), false)).toBe('versions');
    expect(compareKind(revision('r5', { kind: 'create', baseViews: {} }), true)).toBe('concept');
    expect(compareKind(revision('r5', { kind: 'create', baseViews: {} }), false)).toBe('single');
    expect(compareKind(revision('r1', { kind: 'baseline', baseViews: {} }), true)).toBe('single');
  });

  it('só oferece sobreposição quando as duas imagens têm o mesmo enquadramento', () => {
    expect(overlayReason('versions', 'camera', true)).toBeNull();
    expect(overlayReason('versions', 'camera', false)).toBe('A base não tem esta vista.');
    expect(overlayReason('concept', 'front', true)).toBeNull();
    expect(overlayReason('concept', 'flat_front', true)).toBeNull();
    expect(overlayReason('concept', 'silhouette', true)).toBeNull();
    expect(overlayReason('concept', 'three_quarter', true)).toMatch(/perspectiva é diferente/);
    expect(overlayReason('concept', 'game_iso', true)).toMatch(/enquadramento do conceito/);
    expect(overlayReason('single', 'front', false)).toBe('Esta versão não tem referência para comparar.');
  });
});
