/**
 * Leitura do laudo de QA. Funções puras: formato, ordem e destaque.
 * O veredito de cada regra e do laudo vem do núcleo; a tela não recalcula nada.
 */
import type { QaCheckView, QaRunView, RevisionState, RevisionView, Snapshot } from '@/bridge/types';
import { assetRevisions } from '@/features/modeling/production';
import { formatInteger, formatNumber, plural } from '@/ui/format';

const DASH = '—';

/** Número de uma regra no formato da unidade: milímetros com duas casas, razão com até quatro, contagens inteiras. */
export function formatCheckNumber(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return DASH;
  if (unit === 'mm') return formatNumber(value, 2);
  if (unit === 'razão' || unit === '×') return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return Number.isInteger(value) ? formatInteger(value) : formatNumber(value, 2);
}

/** Número com a unidade: "8,00 mm", "0,90 razão", "3/255", "2 defeitos". */
export function withUnit(value: number | null | undefined, unit: string): string {
  const text = formatCheckNumber(value, unit);
  if (text === DASH || !unit) return text;
  return unit.startsWith('/') ? `${text}${unit}` : `${text} ${unit}`;
}

/** Regras reprovadas, com as obrigatórias primeiro. */
export function failedChecks(run: QaRunView | null | undefined): QaCheckView[] {
  if (!run) return [];
  return run.checks.filter((check) => check.verdict === 'fail').sort((a, b) => Number(b.mandatory) - Number(a.mandatory));
}

export function inconclusiveChecks(run: QaRunView | null | undefined): QaCheckView[] {
  return run ? run.checks.filter((check) => check.verdict === 'inconclusive') : [];
}

/** Falha técnica: o validador não chegou a avaliar a candidata. Não é reprovação. */
export function isTechnicalFailure(run: QaRunView | null | undefined): boolean {
  return run?.verdict === 'error';
}

/** Frase da regra em destaque: "Deslocamento do apoio: medido 8,00 mm · limite 2,00 mm · esperado 0,00 mm". */
export function checkHeadline(check: QaCheckView): string {
  const parts = [`medido ${withUnit(check.measured, check.unit)}`];
  if (check.limit !== null) parts.push(`limite ${withUnit(check.limit, check.unit)}`);
  if (check.expected !== null) parts.push(`esperado ${withUnit(check.expected, check.unit)}`);
  return `${check.label}: ${parts.join(' · ')}`;
}

/** Contagem em texto do que o laudo traz. */
export function runSummary(run: QaRunView): string {
  if (isTechnicalFailure(run)) return 'Falha técnica: a candidata não foi avaliada.';
  const total = run.checks.length;
  if (!total) return 'O laudo não traz verificações.';
  const passed = run.checks.filter((check) => check.verdict === 'pass').length;
  const failed = failedChecks(run).length;
  const open = inconclusiveChecks(run).length;
  const tail = [failed ? plural(failed, 'reprovada', 'reprovadas') : '', open ? plural(open, 'inconclusiva', 'inconclusivas') : ''].filter(Boolean).join(' e ');
  return `${passed} de ${plural(total, 'verificação passou', 'verificações passaram')}${tail ? ` · ${tail}` : ''}`;
}

/** Estados em que o núcleo aceita verificar de novo a mesma candidata (`run_qa`). */
const VERIFIABLE: readonly RevisionState[] = ['candidate', 'qa_failed', 'qa_error', 'in_review'];

/** "Revalidar": mesma candidata, novo processo de QA. O núcleo confere de novo; aqui só se evita o pedido que ele recusaria. */
export function revalidateGate(revision: RevisionView, running: boolean): { enabled: boolean; reason: string | null } {
  if (running) return { enabled: false, reason: 'A verificação desta versão está em andamento.' };
  if (!VERIFIABLE.includes(revision.state)) return { enabled: false, reason: `Esta versão está em “${revision.stateLabel}” e não pode ser verificada agora.` };
  return { enabled: true, reason: null };
}

export const QA_MODE_LABELS: Record<QaRunView['mode'], string> = {
  scale: 'Ajuste de escala',
  create: 'Criação da peça',
};

/** Laudo mais recente de uma versão. */
export function latestRun(snapshot: Snapshot | null, revision: RevisionView | null | undefined): QaRunView | null {
  if (!snapshot || !revision) return null;
  const runs = snapshot.qaRuns.filter((run) => run.revisionId === revision.id);
  return runs.find((run) => run.id === revision.latestQaRunId) ?? runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.attempt - a.attempt)[0] ?? null;
}

export interface QaHistoryEntry {
  run: QaRunView;
  revision: RevisionView;
}

/**
 * Histórico de QA em torno de uma versão: todos os laudos das versões do mesmo trabalho
 * (cada correção gera outra versão), do mais recente para o mais antigo.
 */
export function qaHistory(snapshot: Snapshot | null, revision: RevisionView | null | undefined): QaHistoryEntry[] {
  if (!snapshot || !revision) return [];
  const related = new Map(
    snapshot.revisions.filter((item) => item.id === revision.id || (revision.workId !== null && item.workId === revision.workId)).map((item) => [item.id, item]),
  );
  return snapshot.qaRuns
    .filter((run) => related.has(run.revisionId))
    .map((run) => ({ run, revision: related.get(run.revisionId)! }))
    .sort((a, b) => b.run.createdAt.localeCompare(a.run.createdAt) || b.revision.version - a.revision.version || b.run.attempt - a.run.attempt);
}

/**
 * Versão que a tela de Qualidade mostra: a pedida na rota, a atual do trabalho pedido,
 * a mais nova produzida pelo estúdio ou, por fim, a mais nova da peça.
 */
export function pickQaRevision(snapshot: Snapshot | null, assetId: string | null | undefined, want: { revisionId?: string | null; workId?: string | null } = {}): RevisionView | null {
  const revisions = assetRevisions(snapshot, assetId);
  if (!snapshot || !revisions.length) return null;
  const asked = revisions.find((revision) => revision.id === want.revisionId);
  if (asked) return asked;
  const work = snapshot.works.find((item) => item.id === want.workId && item.assetId === assetId);
  const current = revisions.find((revision) => revision.id === work?.currentRevisionId);
  if (current) return current;
  const produced = revisions.find((revision) => revision.kind !== 'baseline');
  return produced ?? revisions.find((revision) => revision.latestQaRunId !== null) ?? revisions[0] ?? null;
}
