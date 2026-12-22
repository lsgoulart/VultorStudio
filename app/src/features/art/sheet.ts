/**
 * Ficha do conceito na tela: montagem do payload, comparação com o que está gravado e o motivo
 * exibido quando a aprovação está indisponível. As regras (pendências, medidas derivadas, travas)
 * são do núcleo: aqui só se lê `SheetView.missing`, `derived` e `state`.
 */
import type { AssetView, MaterialKey, PointKey, SheetPayload, SheetView } from '@/bridge/types';
import { stableStringify } from '@/stores/calls';
import { formatNumber } from '@/ui/format';
import type { Tone } from '@/ui/tones';
import { POINT_KEYS, POINT_LABELS, type Frame } from './markers';

export const MATERIAL_KEYS: MaterialKey[] = ['wood', 'leather', 'metal', 'gem', 'band'];

export const MATERIAL_LABELS: Record<MaterialKey, string> = {
  wood: 'Madeira',
  leather: 'Couro',
  metal: 'Metal',
  gem: 'Gema',
  band: 'Elástico',
};

/** Limites de digitação iguais aos do núcleo, para o campo avisar antes do envio. */
export const SHEET_LIMITS = {
  preserve: 20,
  notes: 50,
  text: 400,
  rights: 600,
  triangles: { min: 100, max: 5000 },
  slots: { min: 1, max: 5 },
  gripRadiusMm: { min: 2, max: 40 },
  pouchDepthMm: { min: 1, max: 40 },
} as const;

type Family = AssetView['family'];

/** Ficha vazia para uma imagem recém-escolhida (mesmos valores de partida do núcleo). */
export function blankPayload(frame: Frame, family: Family): SheetPayload {
  return {
    recipe: family === 'slingshot' ? 'slingshot.v1' : null,
    view: 'front',
    annotationFrame: { width: frame.width, height: frame.height },
    points: {},
    heightMm: null,
    materials: {},
    inferred: { gripRadiusMm: 9, pouchDepthMm: 7 },
    preserve: [],
    notes: [],
    rights: '',
    budget: { triangles: 5000, slots: 5 },
  };
}

/** Cópia simples: o payload é JSON puro e pode estar dentro de um objeto reativo. */
export function clonePayload(payload: SheetPayload): SheetPayload {
  return JSON.parse(JSON.stringify(payload)) as SheetPayload;
}

/**
 * Ficha de partida para outra imagem da mesma peça. O que pertence à peça acompanha (altura,
 * estimados, características fixas, orçamento e cores digitadas). O que pertence à imagem não
 * acompanha: marcos, amostras de cor, notas por região e a declaração de direitos.
 */
export function seedPayload(frame: Frame, family: Family, previous: SheetPayload | null): SheetPayload {
  const next = blankPayload(frame, family);
  if (!previous) return next;
  next.heightMm = previous.heightMm;
  next.inferred = { ...previous.inferred };
  next.preserve = [...previous.preserve];
  next.budget = { ...previous.budget };
  for (const key of MATERIAL_KEYS) {
    const entry = previous.materials[key];
    if (entry && entry.source === 'manual') next.materials[key] = { color: entry.color, source: 'manual', at: null };
  }
  return next;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Ficha pronta para enviar: quadro igual ao da imagem, receita pela família e textos aparados. */
export function buildPayload(draft: SheetPayload, frame: Frame, family: Family): SheetPayload {
  const points: SheetPayload['points'] = {};
  for (const key of POINT_KEYS) {
    const point = draft.points[key];
    if (point) points[key] = [point[0], point[1]];
  }
  const materials: SheetPayload['materials'] = {};
  for (const key of MATERIAL_KEYS) {
    const entry = draft.materials[key];
    if (entry) materials[key] = { color: entry.color, source: entry.source, at: entry.at ? [entry.at[0], entry.at[1]] : null };
  }
  return {
    recipe: family === 'slingshot' ? 'slingshot.v1' : null,
    view: 'front',
    annotationFrame: { width: frame.width, height: frame.height },
    points,
    heightMm: finiteOrNull(draft.heightMm),
    materials,
    inferred: { gripRadiusMm: draft.inferred.gripRadiusMm, pouchDepthMm: draft.inferred.pouchDepthMm },
    preserve: draft.preserve.map((line) => line.trim()).filter(Boolean),
    notes: draft.notes.map((note) => ({ at: note.at ? ([note.at[0], note.at[1]] as [number, number]) : null, text: note.text.trim() })).filter((note) => note.text),
    rights: draft.rights.trim(),
    budget: { triangles: draft.budget.triangles, slots: draft.budget.slots },
  };
}

/** Texto estável da ficha, para saber se há alteração ainda não gravada. */
export function payloadKey(payload: SheetPayload): string {
  return stableStringify(payload);
}

/** Problema de digitação que impede o envio (número vazio ou inválido). Faixas e regras ficam com o núcleo. */
export function payloadProblem(draft: SheetPayload): string | null {
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
  if (draft.heightMm !== null && !(number(draft.heightMm) && draft.heightMm > 0)) return 'A altura precisa ser um número maior que zero.';
  if (!number(draft.inferred.gripRadiusMm)) return 'Preencha o raio estimado da pega.';
  if (!number(draft.inferred.pouchDepthMm)) return 'Preencha a profundidade estimada da bolsa.';
  if (!Number.isInteger(draft.budget.triangles)) return 'Preencha o orçamento de triângulos com um número inteiro.';
  if (!Number.isInteger(draft.budget.slots)) return 'Preencha o orçamento de materiais com um número inteiro.';
  return null;
}

/**
 * Ficha gravada que serve de base para uma imagem: o rascunho em aberto, senão a aprovada,
 * senão a mais recente já substituída (só como ponto de partida de uma nova revisão).
 */
export function sheetForConcept(sheets: SheetView[], assetId: string, conceptId: string): SheetView | null {
  const mine = sheets.filter((sheet) => sheet.assetId === assetId && sheet.conceptId === conceptId).sort((a, b) => b.revision - a.revision);
  return mine.find((sheet) => sheet.state === 'draft') ?? mine.find((sheet) => sheet.state === 'approved') ?? mine[0] ?? null;
}

/** Revisão aprovada em vigor para a peça, se houver. */
export function approvedSheet(sheets: SheetView[], asset: Pick<AssetView, 'id' | 'head'>): SheetView | null {
  const mine = sheets.filter((sheet) => sheet.assetId === asset.id && sheet.state === 'approved');
  return mine.find((sheet) => sheet.id === asset.head.activeSheetId) ?? mine.sort((a, b) => b.revision - a.revision)[0] ?? null;
}

/**
 * Destino da gravação. Rascunho em aberto: atualiza com a revisão que a tela leu por último.
 * Sem ficha, ficha aprovada ou substituída: cria uma nova revisão; a aprovada continua valendo.
 */
export function saveTarget(sheet: SheetView | null, baseLock: number): { sheetId: string | null; expectedRevision: number } {
  if (sheet && sheet.state === 'draft') return { sheetId: sheet.id, expectedRevision: baseLock };
  return { sheetId: null, expectedRevision: 0 };
}

export interface ApproveContext {
  /** A imagem escolhida está disponível. */
  conceptReady: boolean;
  /** Ficha gravada ligada à imagem escolhida. */
  sheet: SheetView | null;
  /** Há edição local ainda não gravada. */
  dirty: boolean;
}

/**
 * Motivo em PT-BR de "Aprovar conceito e enviar à Modelagem" estar indisponível, ou nulo quando pode.
 * A liberação vem do núcleo (`missing` vazio em ficha em rascunho). A tela só acrescenta o que
 * garante que o aprovado é exatamente o que está sendo exibido.
 */
export function approveBlockReason(context: ApproveContext): string | null {
  if (!context.conceptReady) return 'Escolha uma opção disponível para marcar e aprovar.';
  const sheet = context.sheet;
  if (!sheet) return 'Salve a ficha desta opção para o estúdio conferir as pendências.';
  if (sheet.state === 'approved' && !context.dirty) return 'Esta revisão já está aprovada. Para mudar, edite e salve: isso cria uma nova revisão.';
  if (context.dirty) return 'Há alterações não salvas na ficha. Salve antes de aprovar.';
  if (sheet.state === 'superseded') return 'Esta revisão foi substituída por outra. Salve para criar uma nova revisão a partir dela.';
  const first = sheet.missing[0];
  if (first) {
    const rest = sheet.missing.length - 1;
    return rest > 0 ? `${first.message} Há mais ${rest} ${rest === 1 ? 'pendência' : 'pendências'} na ficha.` : first.message;
  }
  return null;
}

/** Cor do estado da ficha. O texto do estado vem do núcleo. */
export function sheetTone(state: SheetView['state']): Tone {
  return state === 'approved' ? 'ok' : state === 'draft' ? 'review' : 'neutral';
}

export interface MeasureRow {
  label: string;
  value: string;
}

function mm(value: number | null | undefined, digits = 1): string {
  return value === null || value === undefined || !Number.isFinite(value) ? '—' : `${formatNumber(value, digits)} mm`;
}

/** Escala com até quatro casas, sem zeros sobrando: "0,2 mm/px", "0,1333 mm/px". */
function scale(mmPerPx: number | null | undefined): string {
  if (mmPerPx === null || mmPerPx === undefined || !Number.isFinite(mmPerPx)) return '—';
  return `${mmPerPx.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 4 })} mm/px`;
}

/** Medidas calculadas pelo núcleo, prontas para exibir. Vazio enquanto o núcleo não devolve `derived`. */
export function derivedRows(sheet: Pick<SheetView, 'derived' | 'payload'> | null): MeasureRow[] {
  if (!sheet?.derived) return [];
  return [
    { label: 'Altura informada', value: mm(sheet.payload.heightMm) },
    { label: 'Escala da imagem', value: scale(sheet.derived.mmPerPx) },
    { label: 'Vão entre as pontas', value: mm(sheet.derived.spanMm) },
  ];
}

/** Posição de cada marco em mm, a partir da empunhadura (x para a direita, y para cima). */
export function pointRows(sheet: Pick<SheetView, 'derived'> | null): { key: PointKey; label: string; x: string; y: string }[] {
  const derived = sheet?.derived;
  if (!derived) return [];
  return POINT_KEYS.filter((key) => derived.pointsMm[key]).map((key) => {
    const [x, y] = derived.pointsMm[key]!;
    return { key, label: POINT_LABELS[key], x: formatNumber(x, 1), y: formatNumber(y, 1) };
  });
}

export interface CompareRow {
  label: string;
  previous: string;
  next: string;
  changed: boolean;
}

/** Medida anterior (revisão aprovada em vigor) ao lado da nova, para conferir antes de confirmar. */
export function compareRows(previous: SheetView | null, next: SheetView): CompareRow[] {
  const row = (label: string, read: (sheet: SheetView) => string): CompareRow => {
    const after = read(next);
    const before = previous ? read(previous) : '—';
    return { label, previous: before, next: after, changed: previous !== null && before !== after };
  };
  const rows: CompareRow[] = [
    row('Altura', (s) => mm(s.payload.heightMm)),
    row('Escala da imagem', (s) => scale(s.derived?.mmPerPx)),
    row('Vão entre as pontas', (s) => mm(s.derived?.spanMm)),
  ];
  for (const key of MATERIAL_KEYS) rows.push(row(`Cor · ${MATERIAL_LABELS[key]}`, (s) => s.payload.materials[key]?.color ?? '—'));
  rows.push(row('Raio da pega (estimado)', (s) => mm(s.payload.inferred.gripRadiusMm)));
  rows.push(row('Profundidade da bolsa (estimada)', (s) => mm(s.payload.inferred.pouchDepthMm)));
  rows.push(row('Triângulos (até)', (s) => formatNumber(s.payload.budget.triangles, 0)));
  rows.push(row('Materiais (até)', (s) => formatNumber(s.payload.budget.slots, 0)));
  return rows;
}
