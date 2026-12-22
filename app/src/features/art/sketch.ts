/**
 * Esboço geométrico (sem IA): vocabulário limitado de forma, largura, cor e material, e o desenho
 * do perfil em Canvas. Não interpreta markup nem código: só palavras desta lista viram parâmetro,
 * e o que ficar de fora é devolvido para a tela dizer o limite.
 */
import type { MaterialKey, SketchParams, Vec2 } from '@/bridge/types';
import { fold } from '@/ui/format';

export type SketchShape = SketchParams['shape'];

export const SHAPE_LABELS: Record<SketchShape, string> = {
  y_slingshot: 'Estilingue em Y',
  disc: 'Disco',
  bar: 'Barra',
};

export const SKETCH_WIDTH = { min: 20, max: 100, initial: 60 } as const;
export const SKETCH_SIZE = 768;
export const SKETCH_NOTE_MAX = 300;

/** Cores de partida de cada material. O diretor edita todas. */
export const SKETCH_COLORS: Record<MaterialKey, string> = {
  wood: '#99542D',
  leather: '#673721',
  metal: '#B78648',
  gem: '#28A47A',
  band: '#E3CBAB',
};

/** Fundo cinza uniforme, como pede a prancha de produção. */
export const SKETCH_BACKGROUND = '#8E9096';

export function defaultSketch(): SketchParams {
  return { shape: 'y_slingshot', widthPct: SKETCH_WIDTH.initial, colors: { ...SKETCH_COLORS }, note: '' };
}

const SHAPE_WORDS: Record<string, SketchShape> = {
  estilingue: 'y_slingshot',
  forquilha: 'y_slingshot',
  atiradeira: 'y_slingshot',
  bodoque: 'y_slingshot',
  y: 'y_slingshot',
  disco: 'disc',
  circulo: 'disc',
  redondo: 'disc',
  redonda: 'disc',
  medalhao: 'disc',
  moeda: 'disc',
  barra: 'bar',
  bastao: 'bar',
  haste: 'bar',
  vara: 'bar',
};

const WIDTH_WORDS: Record<string, number> = {
  estreito: 35,
  estreita: 35,
  fino: 35,
  fina: 35,
  medio: 60,
  media: 60,
  largo: 85,
  larga: 85,
  grosso: 85,
  grossa: 85,
};

const MATERIAL_WORDS: Record<string, MaterialKey> = {
  madeira: 'wood',
  nogueira: 'wood',
  carvalho: 'wood',
  couro: 'leather',
  metal: 'metal',
  latao: 'metal',
  bronze: 'metal',
  ferro: 'metal',
  aco: 'metal',
  gema: 'gem',
  pedra: 'gem',
  cristal: 'gem',
  elastico: 'band',
  borracha: 'band',
};

const COLOR_WORDS: Record<string, string> = {
  vermelho: '#C0392B',
  vermelha: '#C0392B',
  azul: '#2F6DB5',
  verde: '#28A47A',
  amarelo: '#E2B93B',
  amarela: '#E2B93B',
  laranja: '#D9772B',
  roxo: '#7B4FB3',
  roxa: '#7B4FB3',
  rosa: '#D9729A',
  marrom: '#7A4A26',
  castanho: '#7A4A26',
  castanha: '#7A4A26',
  preto: '#1E1E22',
  preta: '#1E1E22',
  branco: '#F2F0EA',
  branca: '#F2F0EA',
  cinza: '#8A8D93',
  dourado: '#C9A227',
  dourada: '#C9A227',
  prateado: '#B9BCC4',
  prateada: '#B9BCC4',
  bege: '#E3CBAB',
};

/** Palavras de ligação, ignoradas sem aviso. */
const STOP_WORDS = new Set(['a', 'o', 'as', 'os', 'um', 'uma', 'de', 'do', 'da', 'dos', 'das', 'e', 'em', 'no', 'na', 'com', 'para', 'por', 'cento', 'cor', 'cores', 'forma', 'largura', 'material', 'tamanho', 'tipo', 'bem', 'muito', 'mais', 'tom']);

/** Material do corpo de cada forma: recebe a cor dita sem material ("disco vermelho"). */
export function bodyMaterial(shape: SketchShape): MaterialKey {
  return shape === 'disc' ? 'metal' : 'wood';
}

export interface SketchReading {
  /** Só o que foi reconhecido. O restante dos parâmetros fica como estava. */
  shape: SketchShape | null;
  widthPct: number | null;
  colors: Partial<Record<MaterialKey, string>>;
  /** Palavras fora do vocabulário, como foram escritas. */
  unknown: string[];
}

/** Lê uma descrição curta com o vocabulário limitado do esboço. */
export function readSketchText(input: string): SketchReading {
  const reading: SketchReading = { shape: null, widthPct: null, colors: {}, unknown: [] };
  let source = input;
  const percent = /(\d{1,3})\s*(?:%|por\s+cento)/i.exec(source);
  if (percent) {
    reading.widthPct = Math.min(SKETCH_WIDTH.max, Math.max(SKETCH_WIDTH.min, Number(percent[1])));
    source = source.replace(percent[0], ' ');
  }
  let material: MaterialKey | null = null;
  const loose: string[] = [];
  for (const word of source.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const key = fold(word);
    if (STOP_WORDS.has(key)) continue;
    if (SHAPE_WORDS[key]) {
      reading.shape = SHAPE_WORDS[key];
      material = null;
    } else if (WIDTH_WORDS[key] !== undefined) {
      if (reading.widthPct === null) reading.widthPct = WIDTH_WORDS[key];
    } else if (MATERIAL_WORDS[key]) {
      material = MATERIAL_WORDS[key];
    } else if (COLOR_WORDS[key]) {
      // Em português a cor vem depois do material: "couro azul".
      if (material) reading.colors[material] = COLOR_WORDS[key];
      else loose.push(COLOR_WORDS[key]);
      material = null;
    } else if (!reading.unknown.includes(word) && reading.unknown.length < 12) {
      reading.unknown.push(word);
    }
  }
  const body = bodyMaterial(reading.shape ?? 'y_slingshot');
  if (loose.length && !reading.colors[body]) reading.colors[body] = loose[0];
  return reading;
}

/** Aplica a leitura aos parâmetros atuais, sem apagar o que não foi mencionado. */
export function applyReading(params: SketchParams, reading: SketchReading): SketchParams {
  return {
    shape: reading.shape ?? params.shape,
    widthPct: reading.widthPct ?? params.widthPct,
    colors: { ...params.colors, ...reading.colors },
    note: params.note,
  };
}

export const SKETCH_VOCABULARY = 'forma (estilingue em Y, disco ou barra), largura (estreito, médio, largo ou um percentual), cores básicas e materiais (madeira, couro, metal, gema, elástico)';

/** Frase de limite quando a descrição pede algo que o esboço não desenha. */
export function limitMessage(unknown: string[]): string | null {
  if (!unknown.length) return null;
  const list = unknown.map((word) => `“${word}”`).join(', ');
  return `Fora do vocabulário do esboço: ${list}. O esboço geométrico só entende ${SKETCH_VOCABULARY}.`;
}

export type Primitive =
  | { kind: 'line'; from: Vec2; to: Vec2; width: number; color: string; cap: 'round' | 'butt' }
  | { kind: 'curve'; from: Vec2; control: Vec2; to: Vec2; width: number; color: string }
  | { kind: 'circle'; center: Vec2; radius: number; color: string }
  | { kind: 'ring'; center: Vec2; radius: number; width: number; color: string }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; color: string };

function color(params: SketchParams, key: MaterialKey): string {
  return params.colors[key] ?? SKETCH_COLORS[key];
}

function clampWidth(widthPct: number): number {
  return Math.min(SKETCH_WIDTH.max, Math.max(SKETCH_WIDTH.min, Number.isFinite(widthPct) ? widthPct : SKETCH_WIDTH.initial)) / 100;
}

/** Perfil frontal em primitivas, em pixels de um quadro `size` × `size`. Pura: serve ao Canvas e aos testes. */
export function sketchPrimitives(params: SketchParams, size: number): Primitive[] {
  const s = size;
  const w = clampWidth(params.widthPct);
  const wood = color(params, 'wood');
  const leather = color(params, 'leather');
  const metal = color(params, 'metal');
  const gem = color(params, 'gem');
  const band = color(params, 'band');

  if (params.shape === 'disc') {
    const radius = 0.4 * w * s;
    return [
      { kind: 'circle', center: [0.5 * s, 0.5 * s], radius, color: metal },
      { kind: 'ring', center: [0.5 * s, 0.5 * s], radius: radius * 0.72, width: radius * 0.1, color: wood },
      { kind: 'circle', center: [0.5 * s, 0.5 * s], radius: radius * 0.22, color: gem },
    ];
  }

  if (params.shape === 'bar') {
    const length = 0.8 * w * s;
    const thick = 0.1 * s;
    const left = 0.5 * s - length / 2;
    const top = 0.5 * s - thick / 2;
    const cap = Math.min(length * 0.12, 0.05 * s);
    const wrap = length * 0.3;
    return [
      { kind: 'rect', x: left, y: top, w: length, h: thick, color: wood },
      { kind: 'rect', x: 0.5 * s - wrap / 2, y: top - 0.006 * s, w: wrap, h: thick + 0.012 * s, color: leather },
      { kind: 'rect', x: left, y: top, w: cap, h: thick, color: metal },
      { kind: 'rect', x: left + length - cap, y: top, w: cap, h: thick, color: metal },
    ];
  }

  // Estilingue em Y: cabo de 0,55 a 0,90 da altura, braços até as pontas em 0,15.
  const reach = 0.4 * w * s;
  const fork: Vec2 = [0.5 * s, 0.55 * s];
  const leftTip: Vec2 = [0.5 * s - reach, 0.15 * s];
  const rightTip: Vec2 = [0.5 * s + reach, 0.15 * s];
  return [
    { kind: 'curve', from: leftTip, control: [0.5 * s, 0.36 * s], to: rightTip, width: 0.016 * s, color: band },
    { kind: 'line', from: fork, to: leftTip, width: 0.07 * s, color: wood, cap: 'round' },
    { kind: 'line', from: fork, to: rightTip, width: 0.07 * s, color: wood, cap: 'round' },
    { kind: 'line', from: [0.5 * s, 0.86 * s], to: fork, width: 0.085 * s, color: wood, cap: 'round' },
    { kind: 'line', from: [0.5 * s, 0.84 * s], to: [0.5 * s, 0.64 * s], width: 0.1 * s, color: leather, cap: 'butt' },
    { kind: 'rect', x: 0.44 * s, y: 0.62 * s, w: 0.12 * s, h: 0.02 * s, color: metal },
    { kind: 'rect', x: 0.44 * s, y: 0.84 * s, w: 0.12 * s, h: 0.02 * s, color: metal },
    { kind: 'circle', center: fork, radius: 0.032 * s, color: gem },
  ];
}

/** Subconjunto do contexto 2D usado pelo desenho. */
export type SketchContext = Pick<
  CanvasRenderingContext2D,
  'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin' | 'beginPath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'arc' | 'stroke' | 'fill' | 'fillRect'
>;

/** Desenha o esboço no contexto. Nenhum texto entra nos pixels: o rótulo "sem IA" fica na interface. */
export function drawSketch(g: SketchContext, params: SketchParams, size: number): void {
  g.fillStyle = SKETCH_BACKGROUND;
  g.fillRect(0, 0, size, size);
  g.lineJoin = 'round';
  for (const item of sketchPrimitives(params, size)) {
    g.beginPath();
    switch (item.kind) {
      case 'rect':
        g.fillStyle = item.color;
        g.fillRect(item.x, item.y, item.w, item.h);
        break;
      case 'circle':
        g.fillStyle = item.color;
        g.arc(item.center[0], item.center[1], item.radius, 0, Math.PI * 2);
        g.fill();
        break;
      case 'ring':
        g.strokeStyle = item.color;
        g.lineWidth = item.width;
        g.arc(item.center[0], item.center[1], item.radius, 0, Math.PI * 2);
        g.stroke();
        break;
      case 'line':
        g.strokeStyle = item.color;
        g.lineWidth = item.width;
        g.lineCap = item.cap;
        g.moveTo(item.from[0], item.from[1]);
        g.lineTo(item.to[0], item.to[1]);
        g.stroke();
        break;
      case 'curve':
        g.strokeStyle = item.color;
        g.lineWidth = item.width;
        g.lineCap = 'round';
        g.moveTo(item.from[0], item.from[1]);
        g.quadraticCurveTo(item.control[0], item.control[1], item.to[0], item.to[1]);
        g.stroke();
        break;
    }
  }
}

/** Parâmetros prontos para enviar: largura dentro da faixa e nota aparada. */
export function cleanSketch(params: SketchParams): SketchParams {
  const colors: Partial<Record<MaterialKey, string>> = {};
  for (const key of Object.keys(SKETCH_COLORS) as MaterialKey[]) {
    const value = params.colors[key];
    if (value) colors[key] = value.toUpperCase();
  }
  return { shape: params.shape, widthPct: Math.round(clampWidth(params.widthPct) * 100), colors, note: params.note.trim() };
}
