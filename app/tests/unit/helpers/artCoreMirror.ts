/**
 * Espelho de teste das regras da ficha de conceito do núcleo (src-tauri/src/domain/sheet.rs).
 *
 * Existe só para os testes: a ponte de teste de interface (tests/e2e/mock/handlers/50-art.ts) usa estas
 * funções para responder como o núcleo responde, e os testes unitários conferem os valores de referência.
 * Nada daqui entra na build nem na tela: no produto, pendências e medidas vêm sempre do núcleo.
 */
import type { CodeMessage, MaterialKey, PointKey, SheetDerived, SheetPayload, Vec2 } from '@/bridge/types';

export const POINT_ORDER: PointKey[] = ['top', 'bottom', 'leftTip', 'rightTip', 'fork', 'grip'];
export const MATERIAL_ORDER: MaterialKey[] = ['wood', 'leather', 'metal', 'gem', 'band'];
export const RECIPE_SLINGSHOT = 'slingshot.v1';

const POINT_NAMES: Record<PointKey, string> = { top: 'topo', bottom: 'base', leftTip: 'ponta esquerda', rightTip: 'ponta direita', fork: 'bifurcação', grip: 'empunhadura' };
const MATERIAL_NAMES: Record<MaterialKey, string> = { wood: 'madeira', leather: 'couro', metal: 'metal', gem: 'gema', band: 'elástico' };

export interface Rejection {
  message: string;
  action: string | null;
}

/** `#RRGGBB` com sete caracteres depois de aparar. Maiúsculas e minúsculas valem. */
export function isHexColor(text: unknown): boolean {
  return typeof text === 'string' && /^#[0-9a-fA-F]{6}$/.test(text.trim());
}

function inUnit(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isPoint(value: unknown): value is Vec2 {
  return Array.isArray(value) && value.length === 2 && value.every(inUnit);
}

function hasControl(text: string): boolean {
  return [...text].some((ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return (code < 32 || (code >= 127 && code < 160)) && ch !== '\n' && ch !== '\r' && ch !== '\t';
  });
}

/** Limite de texto do núcleo: tamanho em caracteres e nada de caractere de controle. */
export function checkText(field: string, text: string, max: number): Rejection | null {
  if ([...text].length > max) return { message: `${field} excede ${max} caracteres.`, action: 'Reduza o texto e envie de novo.' };
  if (hasControl(text)) return { message: `${field} contém caracteres de controle.`, action: null };
  return null;
}

/** Recusa de formato da ficha, na mesma ordem do núcleo. Nulo quando a ficha pode ser gravada. */
export function validateShape(payload: SheetPayload, imageWidth: number, imageHeight: number, slingshot: boolean): Rejection | null {
  const bad = (why: string): Rejection => ({ message: `Ficha inválida: ${why}.`, action: null });
  const recipeOk = slingshot ? payload.recipe === RECIPE_SLINGSHOT : payload.recipe === null;
  if (!recipeOk) return bad('receita incompatível com a família da peça');
  if (payload.view !== 'front') return bad('vista não suportada');
  if (payload.annotationFrame.width !== imageWidth || payload.annotationFrame.height !== imageHeight) return bad('o quadro de anotação não corresponde às dimensões reais da imagem');
  for (const [key, point] of Object.entries(payload.points)) {
    if (!POINT_ORDER.includes(key as PointKey)) return bad('marco desconhecido');
    if (!isPoint(point)) return bad('marco fora da imagem');
  }
  const h = payload.heightMm;
  if (h !== null && !(typeof h === 'number' && Number.isFinite(h) && h > 0 && h <= 100000)) return bad('altura não é um número positivo');
  for (const [key, material] of Object.entries(payload.materials)) {
    if (!MATERIAL_ORDER.includes(key as MaterialKey)) return bad('material desconhecido');
    if (!material || !isHexColor(material.color)) return bad('cor fora do formato #RRGGBB');
    if (material.source !== 'amostra' && material.source !== 'manual') return bad('origem de cor desconhecida');
    if (material.at !== null && !isPoint(material.at)) return bad('amostra fora da imagem');
  }
  const { gripRadiusMm, pouchDepthMm } = payload.inferred;
  if (!(Number.isFinite(gripRadiusMm) && gripRadiusMm >= 2 && gripRadiusMm <= 40)) return bad('raio da pega fora de 2–40 mm');
  if (!(Number.isFinite(pouchDepthMm) && pouchDepthMm >= 1 && pouchDepthMm <= 40)) return bad('profundidade da bolsa fora de 1–40 mm');
  if (payload.preserve.length > 20 || payload.notes.length > 50) return bad('anotações demais');
  for (const text of [...payload.preserve, ...payload.notes.map((note) => note.text)]) {
    const refused = checkText('Anotação', text, 400);
    if (refused) return refused;
  }
  for (const note of payload.notes) {
    if (note.at !== null && !isPoint(note.at)) return bad('nota fora da imagem');
  }
  const rights = checkText('Direitos e origem', payload.rights, 600);
  if (rights) return rights;
  const { triangles, slots } = payload.budget;
  if (!(Number.isInteger(triangles) && triangles >= 100 && triangles <= 5000) || !(Number.isInteger(slots) && slots >= 1 && slots <= 5)) {
    return bad('orçamento fora de 100–5.000 triângulos e 1–5 materiais');
  }
  return null;
}

/** Medidas derivadas das marcações. Nulo enquanto faltar marco ou altura, ou com a base acima do topo. */
export function deriveSheet(payload: SheetPayload): SheetDerived | null {
  const h = payload.heightMm;
  if (h === null) return null;
  const points = POINT_ORDER.map((key) => payload.points[key]);
  if (points.some((point) => !point)) return null;
  const { width, height } = payload.annotationFrame;
  const px = (point: Vec2): Vec2 => [point[0] * width, point[1] * height];
  const [top, bottom, left, right, , grip] = (points as Vec2[]).map(px) as [Vec2, Vec2, Vec2, Vec2, Vec2, Vec2];
  const rise = bottom[1] - top[1];
  if (rise <= 0) return null;
  const mmPerPx = h / rise;
  const pointsMm = {} as Record<PointKey, Vec2>;
  POINT_ORDER.forEach((key, index) => {
    const q = px(points[index] as Vec2);
    pointsMm[key] = [(q[0] - grip[0]) * mmPerPx, (grip[1] - q[1]) * mmPerPx];
  });
  return { mmPerPx, spanMm: (right[0] - left[0]) * mmPerPx, pointsMm };
}

/** O que falta para aprovar, na ordem do núcleo. Vazio libera a passagem para a Modelagem. */
export function missingOf(payload: SheetPayload): CodeMessage[] {
  const out: CodeMessage[] = [];
  if (!payload.rights.trim()) out.push({ code: 'rights_missing', message: 'Declare origem e direitos de uso da imagem.' });
  if (payload.recipe !== RECIPE_SLINGSHOT) return out;
  for (const key of POINT_ORDER) {
    if (!payload.points[key]) out.push({ code: 'point_missing', message: `Marque o ponto “${POINT_NAMES[key]}” na imagem.` });
  }
  const h = payload.heightMm;
  if (h === null) out.push({ code: 'height_missing', message: 'Informe a altura da peça em mm.' });
  else if (!(h >= 40 && h <= 400)) out.push({ code: 'height_out_of_range', message: 'A altura precisa ficar entre 40 e 400 mm.' });
  for (const key of MATERIAL_ORDER) {
    if (!payload.materials[key]) out.push({ code: 'material_missing', message: `Escolha a cor de “${MATERIAL_NAMES[key]}” com o conta-gotas ou pelo valor.` });
  }
  const p = payload.points;
  if (!p.top || !p.bottom || !p.leftTip || !p.rightTip || !p.fork || !p.grip) return out;
  if (!(p.top[1] < p.fork[1] && p.fork[1] < p.grip[1] && p.grip[1] < p.bottom[1])) {
    out.push({ code: 'order_invalid', message: 'A ordem vertical precisa ser topo, bifurcação, empunhadura e base.' });
  }
  if (p.leftTip[0] >= p.rightTip[0]) out.push({ code: 'order_invalid', message: 'A ponta esquerda precisa ficar à esquerda da ponta direita.' });
  if (!(p.leftTip[1] < p.fork[1] && p.rightTip[1] < p.fork[1])) out.push({ code: 'order_invalid', message: 'As pontas precisam ficar acima da bifurcação.' });
  if (p.leftTip[1] < p.top[1] || p.rightTip[1] < p.top[1]) out.push({ code: 'order_invalid', message: 'As pontas precisam ficar abaixo do topo.' });
  if (!(p.leftTip[0] < p.fork[0] && p.fork[0] < p.rightTip[0])) out.push({ code: 'order_invalid', message: 'A bifurcação precisa ficar entre as duas pontas.' });
  const derived = deriveSheet(payload);
  if (derived && h !== null && (derived.spanMm < 0.15 * h || derived.spanMm > 2 * h)) {
    out.push({ code: 'span_impractical', message: 'O vão entre as pontas não é praticável para esta altura.' });
  }
  if (!out.length) buildable(payload, out);
  return out;
}

/** `{:.1}` do Rust com vírgula decimal. No meio exato (x,25 e x,75) o Rust arredonda para o dígito par. */
function mm1(value: number): string {
  const tie = Number.isInteger(value * 4) && !Number.isInteger(value * 2);
  const text = tie ? (Math.floor(value) + ((value * 4) % 4 === 1 ? 0.2 : 0.8)).toFixed(1) : value.toFixed(1);
  return text.replace('.', ',');
}

/**
 * Limites de construção da receita `slingshot.v1` (`buildable` no núcleo), conferidos só quando o resto
 * da ficha está em ordem. Fazem a recusa aparecer antes da aprovação, e não depois dela.
 */
function buildable(payload: SheetPayload, out: CodeMessage[]): void {
  const d = deriveSheet(payload);
  const h = payload.heightMm;
  if (!d || h === null) return;
  const r = payload.inferred.gripRadiusMm;
  const pouch = payload.inferred.pouchDepthMm;
  const arm = 0.92 * r;
  const x = (key: PointKey): number => d.pointsMm[key][0];
  const z = (key: PointKey): number => d.pointsMm[key][1];
  if (r < 0.02 * h || r > 0.11 * h) {
    out.push({ code: 'inferred_impractical', message: `O raio estimado da pega (${mm1(r)} mm) não serve para ${mm1(h)} mm de altura. Use um valor entre ${mm1(0.02 * h)} e ${mm1(0.11 * h)} mm.` });
    return;
  }
  if (pouch > 4 * r) {
    out.push({ code: 'inferred_impractical', message: `A profundidade estimada da bolsa (${mm1(pouch)} mm) passa de quatro vezes o raio da pega. Use até ${mm1(4 * r)} mm.` });
  }
  if (z('top') - Math.max(z('leftTip'), z('rightTip')) < 0.5 * arm) {
    out.push({ code: 'order_invalid', message: `O topo precisa ficar pelo menos ${mm1(0.5 * arm)} mm acima das pontas, que é meia espessura do braço estimado.` });
  }
  if (d.spanMm < 4.2 * arm) {
    out.push({
      code: 'span_impractical',
      message: `O vão de ${mm1(d.spanMm)} mm é estreito demais para dois braços com o raio estimado da pega. Abra as pontas para pelo menos ${mm1(4.2 * arm)} mm ou reduza o raio.`,
    });
  }
  if (Math.min(z('leftTip'), z('rightTip')) - z('fork') < 3 * arm) {
    out.push({ code: 'span_impractical', message: `As pontas precisam ficar pelo menos ${mm1(3 * arm)} mm acima da bifurcação para os braços abrirem.` });
  }
  const handle = Math.hypot(x('fork') - x('grip'), z('fork') - z('grip')) + Math.hypot(x('grip') - x('bottom'), z('grip') - z('bottom'));
  if (handle < 4.5 * r) {
    out.push({ code: 'inferred_impractical', message: `O cabo de ${mm1(handle)} mm é curto demais para o raio estimado da pega. Ele precisa de pelo menos ${mm1(4.5 * r)} mm, ou de um raio menor.` });
  }
  if (payload.budget.slots < 5) out.push({ code: 'budget_unreachable', message: 'A receita do estilingue usa 5 materiais. Deixe o orçamento de materiais em 5.' });
}

/** Junta textos como o núcleo monta o prompt e o negativo efetivos: apara, tira a pontuação final e não repete. */
export function joinParts(parts: string[]): string {
  const out: string[] = [];
  for (const raw of parts) {
    const part = raw.trim().replace(/[.,;]+$/, '').trim();
    if (part && !out.includes(part)) out.push(part);
  }
  return out.join(', ');
}

/** Ficha de referência do kit (examples/handoff.json): quadro 1000 × 1000, altura 160 mm. */
export function kitPayload(): SheetPayload {
  return {
    recipe: 'slingshot.v1',
    view: 'front',
    annotationFrame: { width: 1000, height: 1000 },
    points: { top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.245, 0.15], rightTip: [0.755, 0.15], fork: [0.5, 0.55], grip: [0.5, 0.7] },
    heightMm: 160,
    materials: {
      wood: { color: '#99542D', source: 'amostra', at: [0.5, 0.6] },
      leather: { color: '#673721', source: 'amostra', at: [0.5, 0.75] },
      metal: { color: '#B78648', source: 'manual', at: null },
      gem: { color: '#28A47A', source: 'manual', at: null },
      band: { color: '#E3CBAB', source: 'manual', at: null },
    },
    inferred: { gripRadiusMm: 9, pouchDepthMm: 7 },
    preserve: ['Forquilha em Y simétrica'],
    notes: [],
    rights: 'Imagem de teste criada para a ponte simulada.',
    budget: { triangles: 5000, slots: 5 },
  };
}
