import type { ConceptView, ConnectorView, ExportView, JobStatus, NodeState, QaVerdict, RevisionState, WorkState } from '@/bridge/types';

/** Tom visual de um estado. O texto do estado vem sempre do núcleo; o tom só escolhe a cor. */
export type Tone = 'neutral' | 'info' | 'review' | 'ok' | 'warn' | 'bad' | 'queued';

export const NODE_STATE_ORDER: NodeState[] = ['blocked', 'waiting', 'working', 'done', 'idle'];

export const NODE_STATE_LABEL: Record<NodeState, string> = {
  idle: 'Disponível',
  working: 'Em produção',
  waiting: 'Aguardando você',
  blocked: 'Bloqueado',
  done: 'Concluído',
};

export function nodeTone(state: NodeState): Tone {
  switch (state) {
    case 'working':
      return 'info';
    case 'waiting':
      return 'review';
    case 'blocked':
      return 'warn';
    case 'done':
      return 'ok';
    default:
      return 'neutral';
  }
}

export function workTone(state: WorkState): Tone {
  switch (state) {
    case 'running':
    case 'validating':
      return 'info';
    case 'in_review':
    case 'awaiting_info':
      return 'review';
    case 'approved':
      return 'ok';
    case 'ready':
      return 'queued';
    case 'blocked':
    case 'interrupted':
    case 'stale':
      return 'warn';
    case 'qa_failed':
    case 'failed':
    case 'rejected':
      return 'bad';
    default:
      return 'neutral';
  }
}

export function jobTone(status: JobStatus): Tone {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'running':
      return 'info';
    case 'succeeded':
      return 'ok';
    case 'failed':
      return 'bad';
    case 'interrupted':
      return 'warn';
    default:
      return 'neutral';
  }
}

export function revisionTone(state: RevisionState): Tone {
  switch (state) {
    case 'building':
    case 'candidate':
      return 'info';
    case 'in_review':
      return 'review';
    case 'approved':
      return 'ok';
    case 'qa_failed':
    case 'qa_error':
    case 'failed':
    case 'rejected':
      return 'bad';
    case 'stale':
    case 'changes_requested':
      return 'warn';
    default:
      return 'neutral';
  }
}

export function qaTone(verdict: QaVerdict | 'pass' | 'fail' | 'inconclusive'): Tone {
  switch (verdict) {
    case 'pass':
      return 'ok';
    case 'fail':
      return 'bad';
    case 'error':
      return 'warn';
    default:
      return 'queued';
  }
}

export function connectorTone(status: ConnectorView['status']): Tone {
  switch (status) {
    case 'ok':
      return 'ok';
    case 'missing':
      return 'warn';
    case 'error':
      return 'bad';
    default:
      return 'neutral';
  }
}

export function exportTone(state: ExportView['state']): Tone {
  return state === 'done' ? 'ok' : state === 'failed' ? 'bad' : 'queued';
}

export function conceptTone(state: ConceptView['state']): Tone {
  switch (state) {
    case 'queued':
      return 'queued';
    case 'generating':
      return 'info';
    case 'ready':
      return 'ok';
    case 'failed':
      return 'bad';
    case 'interrupted':
      return 'warn';
    default:
      return 'neutral';
  }
}
