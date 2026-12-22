/**
 * O que a tela oferece para uma versão. A regra é do núcleo: "Aprovar" segue `canApprove`, os motivos vêm
 * de `blockers` e cada comando é conferido de novo no Rust. Aqui só se traduz o estado em texto e se
 * evita oferecer o que o núcleo recusaria de qualquer forma.
 */
import type { DecisionView, RevisionState, RevisionView } from '@/bridge/types';

export interface Gate {
  enabled: boolean;
  /** Motivo em PT-BR quando a ação está indisponível. */
  reason: string | null;
}

/** Estados em que o núcleo aceita "Pedir ajuste" e "Rejeitar". */
const REVIEWABLE: readonly RevisionState[] = ['in_review', 'qa_failed', 'qa_error'];
/** Estados em que o núcleo aceita reconhecer um aviso. */
const ACKNOWLEDGEABLE: readonly RevisionState[] = ['candidate', 'in_review', 'qa_failed', 'qa_error'];
/** Limite de caracteres do comentário de uma decisão. */
export const MAX_COMMENT = 600;

/** Explica o estado de uma versão que não está em revisão. Nulo quando ela espera a decisão do diretor. */
export function stateNote(revision: RevisionView): string | null {
  switch (revision.state) {
    case 'in_review':
      return null;
    case 'approved':
      return revision.isCurrent
        ? 'Esta é a versão aprovada que vale na biblioteca.'
        : 'Versão aprovada anterior. Outra versão vale na biblioteca agora; para voltar a esta, use Restaurar na Biblioteca.';
    case 'rejected':
      return 'Você rejeitou esta versão. Ela fica no histórico e não pode mais ser aprovada.';
    case 'changes_requested':
      return 'Você pediu ajuste nesta versão. A próxima tentativa sai da base intacta, não desta candidata.';
    case 'stale':
      return revision.staleReason ?? 'Esta versão ficou desatualizada: a base, o conceito ou as regras mudaram depois dela.';
    case 'cancelled':
      return 'A produção desta versão foi cancelada.';
    case 'failed':
      return 'A produção desta versão falhou. Não há candidata para decidir.';
    case 'building':
      return 'Esta versão ainda está em produção.';
    case 'candidate':
      return 'A candidata espera a verificação independente.';
    case 'qa_failed':
      return 'O QA reprovou esta versão e a aprovação fica bloqueada. Você pode inspecionar o que falhou, pedir ajuste ou rejeitar. A correção a partir da base é pedida na Qualidade.';
    case 'qa_error':
      return 'A verificação teve falha técnica e não avaliou esta versão. Não é reprovação: revalide na Qualidade.';
    default:
      return 'Esta versão não está em revisão.';
  }
}

/** A versão não aceita mais nenhuma decisão: a tela fica em somente leitura. */
export function isReadOnly(revision: RevisionView): boolean {
  return !REVIEWABLE.includes(revision.state);
}

/** "Aprovar versão": habilitado só quando o núcleo diz `canApprove`. */
export function approveGate(revision: RevisionView): Gate {
  if (revision.canApprove) return { enabled: true, reason: null };
  if (revision.blockers.length) return { enabled: false, reason: revision.blockers.join(' ') };
  return { enabled: false, reason: stateNote(revision) ?? 'O núcleo ainda não liberou esta versão para aprovação.' };
}

/** "Pedir ajuste" e "Rejeitar": versão em revisão, reprovada pelo QA ou com falha técnica no QA. */
export function decisionGate(revision: RevisionView): Gate {
  return REVIEWABLE.includes(revision.state) ? { enabled: true, reason: null } : { enabled: false, reason: stateNote(revision) };
}

/** "Li e entendi": enquanto a versão ainda pode chegar à decisão. */
export function acknowledgeGate(revision: RevisionView): Gate {
  return ACKNOWLEDGEABLE.includes(revision.state) ? { enabled: true, reason: null } : { enabled: false, reason: stateNote(revision) };
}

/** Última decisão registrada para a versão, entre os tipos pedidos. */
export function lastDecision(history: DecisionView[], revisionId: string, kinds: DecisionView['kind'][]): DecisionView | null {
  const matches = history.filter((decision) => decision.revisionId === revisionId && kinds.includes(decision.kind));
  return matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}
