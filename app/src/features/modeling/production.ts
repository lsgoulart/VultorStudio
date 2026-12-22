/**
 * Leitura dos dados de produção (peça, trabalho, versão) compartilhada por Modelagem, Qualidade e Comparador.
 * Funções puras: só escolhem rótulo, ordem e formato. Estado e regra vêm do núcleo.
 */
import type { AnchorRef, AssetView, InspectedObject, JobView, MaterialKey, RevisionView, SheetView, Snapshot, WorkView } from '@/bridge/types';
import { formatInteger, formatNumber } from '@/ui/format';
import type { Tone } from '@/ui/tones';

const DASH = '—';

// ───────────────────────── Vistas ─────────────────────────

const VIEW_LABELS: Record<string, string> = {
  camera: 'Câmera do projeto',
  front: 'Frente',
  side: 'Lado',
  three_quarter: 'Três quartos',
  clay_front: 'Frente em cinza',
  clay_side: 'Lado em cinza',
  clay_three_quarter: 'Três quartos em cinza',
  flat_front: 'Frente em cores chapadas',
  silhouette: 'Silhueta',
  game_iso: 'Câmera de jogo isométrica',
};
const VIEW_ORDER = Object.keys(VIEW_LABELS);

/** Nome de vista desconhecido aparece como veio, sem inventar rótulo. */
export function viewLabel(name: string): string {
  return VIEW_LABELS[name] ?? name;
}

/** Vistas na ordem de leitura: as conhecidas primeiro, as demais em ordem alfabética. */
export function orderedViews(views: Record<string, unknown>): string[] {
  const names = Object.keys(views);
  const known = VIEW_ORDER.filter((name) => names.includes(name));
  const other = names.filter((name) => !VIEW_ORDER.includes(name)).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  return [...known, ...other];
}

export type ViewGroupId = 'material' | 'clay' | 'reading';

export function viewGroup(name: string): ViewGroupId {
  if (name.startsWith('clay_')) return 'clay';
  if (name === 'flat_front' || name === 'silhouette') return 'reading';
  return 'material';
}

const GROUP_LABELS: Record<ViewGroupId, string> = { material: 'Material', clay: 'Cinza', reading: 'Leitura' };

/** Grupos de vistas que existem nesta versão: material, cinza (sem cor) e leitura (chapado e silhueta). */
export function groupedViews(views: Record<string, unknown>): { id: ViewGroupId; label: string; names: string[] }[] {
  const ordered = orderedViews(views);
  return (Object.keys(GROUP_LABELS) as ViewGroupId[])
    .map((id) => ({ id, label: GROUP_LABELS[id], names: ordered.filter((name) => viewGroup(name) === id) }))
    .filter((group) => group.names.length > 0);
}

// ───────────────────────── Medidas ─────────────────────────

export type MeasureUnit = 'mm' | 'ratio' | 'count' | 'mm2' | 'mm3' | 'plain';

export function formatMeasure(value: number | null | undefined, unit: MeasureUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  switch (unit) {
    case 'mm':
      return `${formatNumber(value, 2)} mm`;
    case 'mm2':
      return `${formatNumber(value, 0)} mm²`;
    case 'mm3':
      return `${formatNumber(value, 0)} mm³`;
    case 'count':
      return formatInteger(value);
    case 'ratio':
      return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    default:
      return value.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  }
}

interface MeasureDef {
  label: string;
  unit: MeasureUnit;
  /** A mesma chave na versão de base é o "antes" desta medida. */
  compare: boolean;
}

/** Medidas que o núcleo grava em `RevisionView.measurements` (escala e criação). */
const MEASURES: Record<string, MeasureDef> = {
  factor: { label: 'Fator pedido', unit: 'ratio', compare: false },
  ratio: { label: 'Razão medida pelo QA', unit: 'ratio', compare: false },
  anchorErrorMm: { label: 'Deslocamento do apoio', unit: 'mm', compare: false },
  vertexErrorMaxMm: { label: 'Erro máximo por vértice', unit: 'mm', compare: false },
  glbHeightMm: { label: 'Altura no GLB reimportado', unit: 'mm', compare: false },
  trianglesGlb: { label: 'Triângulos no GLB reimportado', unit: 'count', compare: false },
  heightMm: { label: 'Altura', unit: 'mm', compare: true },
  spanMm: { label: 'Vão entre as pontas', unit: 'mm', compare: true },
  widthMm: { label: 'Largura', unit: 'mm', compare: true },
  depthMm: { label: 'Profundidade', unit: 'mm', compare: true },
  triangles: { label: 'Triângulos', unit: 'count', compare: true },
  vertices: { label: 'Vértices', unit: 'count', compare: true },
  slots: { label: 'Materiais na malha', unit: 'count', compare: true },
  components: { label: 'Partes separadas na entrega', unit: 'count', compare: true },
  componentsWelded: { label: 'Partes separadas com vértices coincidentes unidos', unit: 'count', compare: true },
  volumeMm3: { label: 'Volume', unit: 'mm3', compare: true },
  surfaceAreaMm2: { label: 'Área de superfície', unit: 'mm2', compare: true },
  uvArea: { label: 'Área usada na UV', unit: 'plain', compare: true },
  uvDensityPxPerM512: { label: 'Densidade de textura (px por metro em 512)', unit: 'plain', compare: true },
};

/** Pares antes e depois que o núcleo grava na própria candidata de um ajuste. */
const PAIRS: { key: string; label: string; unit: MeasureUnit; before: string; after: string }[] = [
  { key: 'targetHeight', label: 'Altura do alvo', unit: 'mm', before: 'beforeHeightMm', after: 'afterHeightMm' },
  { key: 'targetHeightQa', label: 'Altura do alvo medida pelo QA', unit: 'mm', before: 'baseHeightMm', after: 'candidateHeightMm' },
  { key: 'targetTriangles', label: 'Triângulos do alvo', unit: 'count', before: 'trianglesBase', after: 'trianglesCandidate' },
  { key: 'targetVertices', label: 'Vértices do alvo', unit: 'count', before: 'verticesBase', after: 'verticesCandidate' },
];

export interface MeasureRow {
  key: string;
  label: string;
  unit: MeasureUnit;
  before: number | null;
  after: number | null;
  /** `after − before`, quando os dois existem. */
  delta: number | null;
  deltaPct: number | null;
  /** Falso para chave que esta tela não conhece: o rótulo é a própria chave. */
  known: boolean;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function row(key: string, label: string, unit: MeasureUnit, before: number | null, after: number | null, known: boolean): MeasureRow {
  const delta = before !== null && after !== null ? after - before : null;
  const deltaPct = delta !== null && before !== null && before !== 0 ? (delta / before) * 100 : null;
  return { key, label, unit, before, after, delta, deltaPct, known };
}

/**
 * Linhas da tabela de medidas de uma versão.
 * `candidate`: medidas da versão exibida. `base`: medidas da versão de base, usadas só quando a mesma chave
 * existe nas duas. `reference`: valores de referência por chave (por exemplo, a altura da ficha aprovada).
 */
export function measurementRows(
  candidate: Record<string, number>,
  base: Record<string, number> | null = null,
  reference: Record<string, number | null | undefined> = {},
): MeasureRow[] {
  const rows: MeasureRow[] = [];
  const used = new Set<string>();

  for (const pair of PAIRS) {
    const before = finite(candidate[pair.before]);
    const after = finite(candidate[pair.after]);
    if (before === null && after === null) continue;
    used.add(pair.before).add(pair.after);
    rows.push(row(pair.key, pair.label, pair.unit, before, after, true));
  }

  for (const [key, def] of Object.entries(MEASURES)) {
    const after = finite(candidate[key]);
    if (after === null) continue;
    used.add(key);
    const before = finite(reference[key]) ?? (def.compare ? finite(base?.[key]) : null);
    rows.push(row(key, def.label, def.unit, before, after, true));
  }

  const unknown = Object.keys(candidate)
    .filter((key) => !used.has(key) && finite(candidate[key]) !== null)
    .sort((a, b) => a.localeCompare(b));
  for (const key of unknown) rows.push(row(key, key, 'plain', finite(base?.[key]), finite(candidate[key]), false));
  return rows;
}

/** Diferença em texto: "−16,00 mm (−10,0%)", "+2 (+0,1%)" ou "sem mudança". */
export function formatDelta(item: Pick<MeasureRow, 'delta' | 'deltaPct' | 'unit'>): string {
  if (item.delta === null) return DASH;
  if (item.delta === 0) return 'sem mudança';
  const sign = item.delta > 0 ? '+' : '−';
  const amount = `${sign}${formatMeasure(Math.abs(item.delta), item.unit)}`;
  if (item.deltaPct === null) return amount;
  return `${amount} (${item.deltaPct > 0 ? '+' : '−'}${formatNumber(Math.abs(item.deltaPct), 1)}%)`;
}

// ───────────────────────── De onde veio cada valor ─────────────────────────

const SOURCE_LABELS: Record<string, string> = {
  ficha: 'Ficha aprovada',
  amostra: 'Amostra de cor da imagem',
  estimado: 'Estimado pelo estúdio',
  receita: 'Receita do estúdio',
  pedido: 'Pedido ao Gestor',
  cena: 'Cena inspecionada',
};

/** Origem de um valor. Origem que esta tela não conhece aparece como veio do núcleo. */
export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? (source || DASH);
}

/** Valor estimado não foi medido na referência: a tela marca para o diretor conferir. */
export function isEstimated(source: string): boolean {
  return source === 'estimado';
}

const PARAM_LABELS: Record<string, string> = {
  heightMm: 'Altura',
  points: 'Pontos marcados',
  'materials.wood': 'Cor da madeira',
  'materials.leather': 'Cor do couro',
  'materials.metal': 'Cor do metal',
  'materials.gem': 'Cor da gema',
  'materials.band': 'Cor do elástico',
  gripRadiusMm: 'Raio da empunhadura',
  pouchDepthMm: 'Profundidade da bolsa',
  armRadiusMm: 'Raio dos braços',
  ornamentos: 'Ornamentos',
  'metallic/roughness': 'Metal e rugosidade',
  'fator de escala': 'Fator de escala',
  alvo: 'Alvo',
  apoio: 'Apoio',
};

export function paramLabel(param: string): string {
  return PARAM_LABELS[param] ?? (param || DASH);
}

// ───────────────────────── Peça, inspeção e apoio ─────────────────────────

/**
 * O apoio é sempre um ponto de referência medido na cena.
 * A tela nunca afirma que o encaixe na mão do personagem foi verificado.
 */
export function anchorText(anchor: AnchorRef | null | undefined): string {
  if (!anchor) return 'Sem apoio definido';
  if (anchor.kind === 'object') return `Ponto de referência “${anchor.name}”`;
  const [x, y, z] = anchor.pointMm;
  return `Ponto de referência “${anchor.label}” em X ${formatNumber(x, 2)} · Y ${formatNumber(y, 2)} · Z ${formatNumber(z, 2)} mm`;
}

/** Número digitado em PT-BR ("12,5" ou "12.5"). Vazio, texto ou valor fora do alcance do núcleo devolve null. */
export function parseMm(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace('−', '-').replace(',', '.');
  if (!/^[-+]?\d+(\.\d+)?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) && Math.abs(value) < 1e7 ? value : null;
}

/** Monta o apoio por ponto em milímetros a partir do que foi digitado. `reason` diz o que falta. */
export function worldAnchor(coords: readonly [string, string, string], label: string): { anchor: AnchorRef | null; reason: string | null } {
  const point = coords.map(parseMm);
  if (point.some((value) => value === null)) return { anchor: null, reason: 'Informe X, Y e Z em milímetros, só com números.' };
  const name = label.trim();
  if (!name) return { anchor: null, reason: 'Dê um nome ao ponto de referência.' };
  return { anchor: { kind: 'world', pointMm: point as [number, number, number], label: name }, reason: null };
}

/** Dois apoios apontam para o mesmo lugar (o nome do ponto em milímetros também conta). */
export function sameAnchor(a: AnchorRef | null | undefined, b: AnchorRef | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind === 'object') return b.kind === 'object' && a.name === b.name;
  return b.kind === 'world' && a.label === b.label && a.pointMm.every((value, index) => value === b.pointMm[index]);
}

export const ANCHOR_EXPLANATION =
  'O apoio é um ponto de referência medido na cena. A escala acontece em torno dele e o QA mede quanto ele se deslocou. O estúdio não verifica o encaixe na mão do personagem.';

export const INSPECTION_LABELS: Record<AssetView['inspectionState'], string> = {
  none: 'Sem inspeção',
  pending: 'Inspeção em andamento',
  ready: 'Cena inspecionada',
  failed: 'A inspeção falhou',
  blocked: 'Cena com impedimento',
};

export function inspectionTone(state: AssetView['inspectionState']): Tone {
  switch (state) {
    case 'pending':
      return 'info';
    case 'ready':
      return 'ok';
    case 'failed':
      return 'bad';
    case 'blocked':
      return 'warn';
    default:
      return 'neutral';
  }
}

export const ORIGIN_LABELS: Record<AssetView['origin'], string> = {
  created: 'Criada no estúdio',
  imported: 'Importada do Blender',
  example: 'Cena de exemplo',
};

export const REVISION_KIND_LABELS: Record<RevisionView['kind'], string> = {
  baseline: 'Versão inicial',
  create: 'Criação',
  scale: 'Ajuste de escala',
};

export const WORK_KIND_LABELS: Record<WorkView['kind'], string> = {
  concept: 'Conceito',
  create: 'Criação da peça',
  scale: 'Ajuste de escala',
};

export const ROLE_LABELS: Record<'candidate' | 'protected', string> = {
  candidate: 'Candidato a alvo',
  protected: 'Protegido',
};

const OBJECT_TYPE_LABELS: Record<string, string> = {
  MESH: 'Malha',
  EMPTY: 'Ponto vazio',
  CAMERA: 'Câmera',
  LIGHT: 'Luz',
  ARMATURE: 'Esqueleto',
  CURVE: 'Curva',
};

export function objectTypeLabel(type: string): string {
  return OBJECT_TYPE_LABELS[type] ?? type;
}

/** Objetos da cena em árvore: cada pai seguido dos filhos, na ordem da inspeção. Pai ausente ou ciclo vira raiz. */
export function objectTree(objects: readonly InspectedObject[]): { object: InspectedObject; depth: number }[] {
  const names = new Set(objects.map((object) => object.name));
  const out: { object: InspectedObject; depth: number }[] = [];
  const seen = new Set<string>();
  const visit = (object: InspectedObject, depth: number) => {
    if (seen.has(object.name)) return;
    seen.add(object.name);
    out.push({ object, depth });
    for (const child of objects) if (child.parent === object.name) visit(child, depth + 1);
  };
  for (const object of objects) if (object.parent === null || !names.has(object.parent)) visit(object, 0);
  // Sobra só quem está em ciclo de parentesco: entra como raiz para não sumir da lista.
  for (const object of objects) visit(object, 0);
  return out;
}

export const MATERIAL_LABELS: Record<MaterialKey, string> = {
  wood: 'Madeira',
  leather: 'Couro',
  metal: 'Metal',
  gem: 'Gema',
  band: 'Elástico',
};

/** "96,0 × 24,0 × 180,0 mm" (largura × profundidade × altura, como a inspeção mede). */
export function dimensionsText(dims: readonly number[]): string {
  return `${dims.map((value) => formatNumber(value, 1)).join(' × ')} mm`;
}

// ───────────────────────── Seleções sobre o snapshot ─────────────────────────

/** Versões da peça, da mais nova para a mais antiga. */
export function assetRevisions(snapshot: Snapshot | null, assetId: string | null | undefined): RevisionView[] {
  if (!snapshot || !assetId) return [];
  return snapshot.revisions.filter((revision) => revision.assetId === assetId).sort((a, b) => b.version - a.version || b.attempt - a.attempt);
}

/** Trabalhos de modelagem da peça (criação e ajuste), do mais recente para o mais antigo. */
export function assetWorks(snapshot: Snapshot | null, assetId: string | null | undefined): WorkView[] {
  if (!snapshot || !assetId) return [];
  return snapshot.works.filter((work) => work.assetId === assetId && work.kind !== 'concept').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Etapas da fila de um trabalho, na ordem em que entraram. */
export function workJobs(snapshot: Snapshot | null, work: WorkView): JobView[] {
  if (!snapshot) return [];
  const byId = new Map(snapshot.jobs.map((job) => [job.id, job]));
  const listed = work.jobIds.map((id) => byId.get(id)).filter((job): job is JobView => !!job);
  const extra = snapshot.jobs.filter((job) => job.workId === work.id && !work.jobIds.includes(job.id));
  return [...listed, ...extra];
}

const OPEN_STATES: ReadonlySet<WorkView['state']> = new Set(['awaiting_info', 'ready', 'running', 'validating', 'in_review', 'qa_failed', 'blocked', 'interrupted', 'failed']);

/** Trabalho que ainda pede atenção: em curso, esperando decisão ou parado com saída possível. */
export function isOpenWork(work: WorkView): boolean {
  return OPEN_STATES.has(work.state);
}

/**
 * Motivo que impede "Iniciar modelagem", ou null quando o núcleo aceitaria o pedido.
 * Mesma ordem de conferência do núcleo: família, ficha aprovada e ativa, ficha completa, trabalho já aberto.
 */
export function startModelReason(asset: AssetView, sheet: SheetView | null | undefined, works: readonly WorkView[]): string | null {
  if (!sheet) return 'Esta peça ainda não tem ficha aprovada. Aprove um conceito em Arte.';
  if (asset.family !== 'slingshot' || sheet.payload.recipe !== 'slingshot.v1') return 'Atlas, nesta versão, só constrói a família estilingue. Esta peça fica com a referência de arte guardada.';
  if (sheet.state !== 'approved' || asset.head.activeSheetId !== sheet.id || !sheet.packageHash) return 'A Modelagem só recebe a ficha aprovada e ativa desta peça.';
  if (sheet.missing.length || !sheet.derived) return 'A ficha aprovada está incompleta.';
  const open = works.some((work) => work.kind === 'create' && work.assetId === asset.id && work.plan?.reference.sheetId === sheet.id && isOpenWork(work));
  return open ? 'A construção a partir desta ficha já está em andamento ou aguardando a sua decisão.' : null;
}

const ACTIVE_JOB: ReadonlySet<JobView['status']> = new Set(['queued', 'running']);

export function isActiveJob(job: JobView): boolean {
  return ACTIVE_JOB.has(job.status);
}

/** Primeiro texto de uma consulta de rota (`?workId=...`). */
export function queryText(value: unknown): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' && first ? first : null;
}
