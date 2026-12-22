/**
 * Gerador de conceitos na tela: formulário, validação de digitação, leitura do conector e da
 * proveniência. Semente efetiva, checkpoint, prompt efetivo e falhas vêm sempre do núcleo.
 */
import type { ConceptOrigin, ConceptView, ConnectorView, Iso, JobStatus, JobView, ProjectDetail } from '@/bridge/types';
import { formatBytes, formatDateTime, formatDuration, formatInteger } from '@/ui/format';

export interface FormatPreset {
  id: string;
  label: string;
  width: number;
  height: number;
}

/** Formatos oferecidos: múltiplos de 8 entre 256 e 2048. O primeiro é o ponto de partida seguro. */
export const FORMAT_PRESETS: FormatPreset[] = [
  { id: '512x512', label: 'Quadrado · 512 × 512', width: 512, height: 512 },
  { id: '768x768', label: 'Quadrado · 768 × 768', width: 768, height: 768 },
  { id: '1024x1024', label: 'Quadrado · 1024 × 1024', width: 1024, height: 1024 },
  { id: '768x576', label: 'Paisagem 4:3 · 768 × 576', width: 768, height: 576 },
  { id: '576x768', label: 'Retrato 3:4 · 576 × 768', width: 576, height: 768 },
];

export const PROMPT_MAX = 2000;
export const NEGATIVE_MAX = 1000;
export const COUNT_MIN = 1;
export const COUNT_MAX = 4;
const SEED_MAX = 18446744073709551615n;

export interface GeneratorForm {
  prompt: string;
  negative: string;
  presetId: string;
  /** Texto do campo. Vazio pede semente aleatória ao núcleo. */
  seed: string;
  count: number;
}

export function defaultForm(): GeneratorForm {
  return { prompt: '', negative: '', presetId: FORMAT_PRESETS[0]!.id, seed: '', count: 2 };
}

export function presetById(id: string): FormatPreset | null {
  return FORMAT_PRESETS.find((preset) => preset.id === id) ?? null;
}

export function presetForSize(width: number | null, height: number | null): FormatPreset | null {
  return FORMAT_PRESETS.find((preset) => preset.width === width && preset.height === height) ?? null;
}

export function validSize(width: number, height: number): boolean {
  return [width, height].every((v) => Number.isInteger(v) && v % 8 === 0 && v >= 256 && v <= 2048);
}

export type SeedResult = { ok: true; seed: string | null } | { ok: false; message: string };

/** Semente digitada → inteiro em texto, ou nulo para aleatória. */
export function parseSeed(text: string): SeedResult {
  const clean = text.trim();
  if (!clean) return { ok: true, seed: null };
  if (!/^\d{1,20}$/.test(clean) || BigInt(clean) > SEED_MAX) {
    return { ok: false, message: 'A semente precisa ser um número inteiro sem sinal (até 18.446.744.073.709.551.615).' };
  }
  return { ok: true, seed: BigInt(clean).toString() };
}

/** Primeiro problema de digitação do formulário, ou nulo. */
export function formProblem(form: GeneratorForm): string | null {
  const prompt = form.prompt.trim();
  if (!prompt) return 'Escreva o prompt para gerar.';
  if ([...prompt].length > PROMPT_MAX) return `O prompt passa de ${formatInteger(PROMPT_MAX)} caracteres.`;
  if ([...form.negative].length > NEGATIVE_MAX) return `O negativo passa de ${formatInteger(NEGATIVE_MAX)} caracteres.`;
  if (!presetById(form.presetId)) return 'Escolha um formato da lista.';
  if (!Number.isInteger(form.count) || form.count < COUNT_MIN || form.count > COUNT_MAX) return 'A quantidade vai de 1 a 4 opções.';
  const seed = parseSeed(form.seed);
  if (!seed.ok) return seed.message;
  return null;
}

export interface GenerateInput {
  assetId: string;
  prompt: string;
  negative: string;
  count: number;
  seed: string | null;
  width: number;
  height: number;
  parentConceptId: string | null;
}

/** Pedido de geração a partir do formulário. Chame só com `formProblem(form) === null`. */
export function inputFromForm(assetId: string, form: GeneratorForm): GenerateInput {
  const preset = presetById(form.presetId) ?? FORMAT_PRESETS[0]!;
  const seed = parseSeed(form.seed);
  return {
    assetId,
    prompt: form.prompt.trim(),
    negative: form.negative.trim(),
    count: form.count,
    seed: seed.ok ? seed.seed : null,
    width: preset.width,
    height: preset.height,
    parentConceptId: null,
  };
}

export function comfyConnector(connectors: ConnectorView[] | undefined): ConnectorView | null {
  return connectors?.find((connector) => connector.kind === 'comfyui') ?? null;
}

/** Motivo de o gerador estar indisponível (texto do conector), ou nulo com o servidor de imagem pronto. */
export function generatorBlock(connector: ConnectorView | null): string | null {
  if (!connector) return 'O aplicativo não informou o conector ComfyUI. Abra Conectores para conferir.';
  if (connector.status === 'ok') return null;
  const problem = connector.problem ?? `O ComfyUI está como “${connector.statusLabel}”.`;
  const solution = connector.solution ?? 'Teste o conector em Conectores.';
  return `${problem} ${solution}`;
}

export interface CheckpointInfo {
  name: string | null;
  note: string;
}

/** Checkpoint que a tela consegue antecipar. A escolha final é do núcleo, na hora de gerar. */
export function checkpointInUse(project: Pick<ProjectDetail, 'checkpoint'> | null, connector: ConnectorView | null): CheckpointInfo {
  if (project?.checkpoint) return { name: project.checkpoint, note: 'Escolhido nos ajustes deste projeto.' };
  if (connector?.selectedModel) return { name: connector.selectedModel, note: 'Padrão do conector ComfyUI.' };
  const models = connector?.models ?? [];
  if (models.length === 1) return { name: models[0]!, note: 'Único checkpoint instalado.' };
  if (models.length > 1) return { name: null, note: `Há ${models.length} checkpoints instalados e nenhum escolhido. Escolha um antes de gerar.` };
  return { name: null, note: 'Nenhum checkpoint informado pelo ComfyUI.' };
}

export function isActive(concept: Pick<ConceptView, 'state'>): boolean {
  return concept.state === 'queued' || concept.state === 'generating';
}

export function canStop(concept: Pick<ConceptView, 'state'>, job: Pick<JobView, 'cancellable'> | null): boolean {
  return isActive(concept) && job?.cancellable === true;
}

export type RetryPlan = { mode: 'retry_job'; jobId: string } | { mode: 'regenerate' } | null;

/**
 * "Repetir" de uma opção que não ficou pronta. Quando o núcleo marca o passo como repetível, repete
 * o mesmo passo; senão, pede uma nova geração com o mesmo texto e a mesma semente.
 */
export function retryPlan(concept: Pick<ConceptView, 'state' | 'origin' | 'promptOriginal'>, job: Pick<JobView, 'id' | 'retryable'> | null): RetryPlan {
  if (concept.state !== 'failed' && concept.state !== 'cancelled' && concept.state !== 'interrupted') return null;
  if (job?.retryable) return { mode: 'retry_job', jobId: job.id };
  if (concept.origin === 'comfyui' && concept.promptOriginal.trim()) return { mode: 'regenerate' };
  return null;
}

/** Parâmetros que o `ConceptView` não traz e a tela guarda dos lotes que ela mesma pediu. */
export interface BatchParams {
  negative: string;
  width: number;
  height: number;
}

function provenanceSize(concept: ConceptView): { width: number; height: number } | null {
  const width = concept.provenance.width;
  const height = concept.provenance.height;
  return typeof width === 'number' && typeof height === 'number' ? { width, height } : null;
}

/** Junta as partes como o núcleo faz ao montar o texto efetivo: apara, tira a pontuação final e ignora vazias. */
function cleanPart(part: string): string {
  return part.trim().replace(/[.,;]+$/, '').trim();
}

/**
 * Negativo digitado pelo diretor, recuperado do negativo efetivo (digitado + exclusões do projeto).
 * O `ConceptView` só traz o efetivo: se as exclusões mudaram desde o lote, o texto volta inteiro
 * e fica visível no campo para o diretor ajustar.
 */
export function originalNegative(effective: string, exclusions: string): string {
  const tail = cleanPart(exclusions);
  const full = effective.trim();
  if (!tail) return full;
  if (full === tail) return '';
  return full.endsWith(`, ${tail}`) ? full.slice(0, full.length - tail.length - 2) : full;
}

/**
 * Negativo e formato para repetir uma opção com os mesmos parâmetros. Usa o que a tela registrou do
 * lote; sem isso, o formato vem da própria opção, de uma irmã do lote ou da proveniência, e o
 * negativo é recuperado do efetivo.
 */
export function repeatParams(concept: ConceptView, siblings: ConceptView[], known: BatchParams | undefined, exclusions: string, fallback: FormatPreset): BatchParams {
  if (known) return { ...known };
  const sized = [concept, ...siblings.filter((other) => other.batchId !== null && other.batchId === concept.batchId)].find((item) => item.width && item.height);
  const size = sized ? { width: sized.width!, height: sized.height! } : (provenanceSize(concept) ?? { width: fallback.width, height: fallback.height });
  const valid = validSize(size.width, size.height) ? size : { width: fallback.width, height: fallback.height };
  return { negative: originalNegative(concept.negative, exclusions), ...valid };
}

export interface BatchGroup {
  id: string;
  origin: ConceptOrigin;
  originLabel: string;
  createdAt: Iso;
  prompt: string;
  concepts: ConceptView[];
}

/** Lotes da peça, do mais recente para o mais antigo. Importações e esboços entram como lotes de uma opção. */
export function groupBatches(concepts: ConceptView[]): BatchGroup[] {
  const groups = new Map<string, BatchGroup>();
  for (const concept of concepts) {
    const id = concept.batchId ?? `single:${concept.id}`;
    const group = groups.get(id);
    if (group) {
      group.concepts.push(concept);
      if (concept.createdAt < group.createdAt) group.createdAt = concept.createdAt;
    } else {
      groups.set(id, { id, origin: concept.origin, originLabel: concept.originLabel, createdAt: concept.createdAt, prompt: concept.promptOriginal, concepts: [concept] });
    }
  }
  for (const group of groups.values()) group.concepts.sort((a, b) => a.variantIndex - b.variantIndex);
  return [...groups.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Resumo dos estados de um lote com os rótulos do núcleo: "1 Disponível · 1 Falhou". */
export function batchSummary(group: BatchGroup): string {
  const counts = new Map<string, number>();
  for (const concept of group.concepts) counts.set(concept.stateLabel, (counts.get(concept.stateLabel) ?? 0) + 1);
  return [...counts.entries()].map(([label, count]) => `${count} ${label}`).join(' · ');
}

export interface ProvenanceRow {
  label: string;
  value: string;
  /** Valor técnico (hash, identificador): fonte monoespaçada. */
  mono?: boolean;
}

/** O contrato tipa os valores como texto ou número, mas o núcleo também grava booleano e objeto (esboço). */
function text(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? formatInteger(value) : null;
  if (typeof value === 'boolean') return value ? 'sim' : 'não';
  if (typeof value === 'string') return value;
  return null;
}

function colorList(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const parts = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([key, color]) => `${MATERIAL_NAMES[key] ?? key} ${color}`);
  return parts.length ? parts.join(' · ') : null;
}

const MATERIAL_NAMES: Record<string, string> = { wood: 'madeira', leather: 'couro', metal: 'metal', gem: 'gema', band: 'elástico' };
const SHAPE_NAMES: Record<string, string> = { y_slingshot: 'Estilingue em Y', disc: 'Disco', bar: 'Barra' };

/** Chaves que a tela apresenta com rótulo próprio. As demais aparecem com a chave como veio. */
const KNOWN_KEYS = new Set([
  'provider',
  'provedor',
  'version',
  'versao',
  'checkpoint',
  'graphSha256',
  'grafo',
  'seed',
  'width',
  'height',
  'steps',
  'passos',
  'cfg',
  'sampler',
  'scheduler',
  'durationMs',
  'cost',
  'custo',
  'generatedAt',
  'createdAt',
  'imageSha256',
  'origin',
  'promptId',
  'fileName',
  'bytes',
  'mime',
  'ai',
  'shape',
  'widthPct',
  'colors',
  'note',
]);

/**
 * Proveniência de uma opção em linhas legíveis. Para imagem gerada, todo campo esperado aparece,
 * com "não informado" quando o núcleo não gravou. Custo ausente nunca vira zero.
 */
export function provenanceRows(concept: ConceptView): ProvenanceRow[] {
  const p = concept.provenance as Record<string, unknown>;
  const first = (...keys: string[]): unknown => keys.map((key) => p[key]).find((value) => value !== null && value !== undefined && value !== '');
  const width = typeof p.width === 'number' ? p.width : concept.width;
  const height = typeof p.height === 'number' ? p.height : concept.height;
  const duration = typeof p.durationMs === 'number' ? p.durationMs : concept.durationMs;
  const date = first('generatedAt', 'createdAt') ?? concept.createdAt;
  const seed = typeof p.seed === 'number' ? String(p.seed) : (text(p.seed) ?? concept.seed);
  const cfg = p.cfg;
  const shape = typeof p.shape === 'string' ? (SHAPE_NAMES[p.shape] ?? p.shape) : null;

  const rows: { label: string; value: string | null; mono?: boolean; always?: boolean }[] = [
    { label: 'Modo', value: text(p.origin) },
    { label: 'Gerada por IA', value: text(p.ai) },
    { label: 'Provedor', value: text(first('provider', 'provedor')), always: true },
    { label: 'Versão', value: text(first('version', 'versao')), always: true },
    { label: 'Checkpoint', value: text(p.checkpoint), always: true },
    { label: 'Hash do grafo', value: text(first('graphSha256', 'grafo')), mono: true, always: true },
    { label: 'Semente', value: seed, mono: true, always: true },
    { label: 'Resolução', value: width && height ? `${width} × ${height} px` : null, always: true },
    { label: 'Passos', value: text(first('steps', 'passos')), always: true },
    { label: 'CFG', value: typeof cfg === 'number' ? String(cfg).replace('.', ',') : text(cfg), always: true },
    { label: 'Amostrador', value: text(p.sampler) },
    { label: 'Agendador', value: text(p.scheduler) },
    { label: 'Duração', value: typeof duration === 'number' ? formatDuration(duration) : null, always: true },
    { label: 'Custo', value: text(first('cost', 'custo')), always: true },
    { label: 'Data', value: typeof date === 'string' ? formatDateTime(date) : null, always: true },
    { label: 'Hash da imagem', value: text(p.imageSha256) ?? concept.digest, mono: true, always: true },
    { label: 'Pedido no ComfyUI', value: text(p.promptId), mono: true },
    { label: 'Arquivo', value: text(p.fileName) },
    { label: 'Tipo', value: text(p.mime) },
    { label: 'Tamanho', value: typeof p.bytes === 'number' ? formatBytes(p.bytes) : null },
    { label: 'Forma', value: shape },
    { label: 'Largura do esboço', value: typeof p.widthPct === 'number' ? `${formatInteger(p.widthPct)}%` : null },
    { label: 'Cores do esboço', value: colorList(p.colors) },
    { label: 'Nota', value: text(p.note) },
  ];

  const generated = concept.origin === 'comfyui';
  const out: ProvenanceRow[] = [];
  for (const row of rows) {
    if (row.value !== null) out.push({ label: row.label, value: row.value, mono: row.mono });
    else if (generated && row.always) out.push({ label: row.label, value: 'não informado' });
  }
  for (const [key, value] of Object.entries(p)) {
    if (KNOWN_KEYS.has(key)) continue;
    const shown = text(value);
    if (shown !== null) out.push({ label: key, value: shown });
  }
  return out;
}

/**
 * Aviso depois de "Parar". Na fila, a opção é cancelada na hora. Em geração, o núcleo registra o
 * pedido e cancela quando o passo responde; o servidor de imagem ainda pode terminar por conta própria.
 */
export function stopNotice(result: { status: JobStatus; remoteMayFinish: boolean }): { message: string; detail: string | null } {
  const message = result.status === 'cancelled' ? 'Geração parada.' : 'Parada pedida. A opção é cancelada assim que o passo em andamento responder.';
  const detail = result.remoteMayFinish ? 'O servidor de imagem ainda pode terminar esta imagem. O resultado tardio não será usado.' : null;
  return { message, detail };
}

export type Shortcut = 'conectores' | 'importar' | 'esboco';

/** Atalhos oferecidos junto de uma falha tipada da geração. O texto da falha e da ação vem do erro. */
export function failureShortcuts(code: string): Shortcut[] {
  switch (code) {
    case 'comfy_unreachable':
    case 'comfy_incompatible':
      return ['conectores', 'importar', 'esboco'];
    case 'checkpoint_required':
    case 'checkpoint_missing':
      return ['conectores'];
    default:
      return [];
  }
}
