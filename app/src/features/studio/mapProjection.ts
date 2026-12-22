/**
 * Projeção do mapa do estúdio a partir do snapshot. Sem filtro, o estado de cada nó é o que o núcleo
 * devolveu. Com filtro de peça, a tela mostra só os itens daquela peça e o pior estado entre eles,
 * na ordem definida no contrato (bloqueado, aguardando, em produção, concluído, disponível).
 */
import type { AgentId, JobView, MapEdge, MapItem, MapNode, NodeState, PendingDecision } from '@/bridge/types';
import { NODE_STATE_LABEL, NODE_STATE_ORDER } from '@/ui/tones';

export interface NodeProjection {
  id: AgentId;
  name: string;
  role: string;
  state: NodeState;
  stateLabel: string;
  activity: string;
  items: MapItem[];
}

/** O que pede atenção vem primeiro na lista de peças de uma área; o que já terminou fica por último. */
function byUrgency(items: MapItem[]): MapItem[] {
  return [...items].sort((a, b) => NODE_STATE_ORDER.indexOf(a.state) - NODE_STATE_ORDER.indexOf(b.state));
}

export function projectNodes(nodes: MapNode[], assetFilter: string | null): NodeProjection[] {
  return nodes.map((node) => {
    if (!assetFilter) return { id: node.id, name: node.name, role: node.role, state: node.state, stateLabel: node.stateLabel, activity: node.activity, items: byUrgency(node.items) };
    const items = byUrgency(node.items.filter((item) => item.assetId === assetFilter));
    const state = NODE_STATE_ORDER.find((candidate) => items.some((item) => item.state === candidate)) ?? 'idle';
    const lead = items.find((item) => item.state === state);
    return { id: node.id, name: node.name, role: node.role, state, stateLabel: NODE_STATE_LABEL[state], activity: lead?.label ?? 'Sem trabalho desta peça', items };
  });
}

/** Com filtro, o sinal de atividade só vale para arestas que citam a peça (ou que não citam peça nenhuma). */
export function projectEdges(edges: MapEdge[], assetFilter: string | null): MapEdge[] {
  if (!assetFilter) return edges;
  return edges.map((edge) => ({ ...edge, active: edge.active && (!edge.assetIds.length || edge.assetIds.includes(assetFilter)) }));
}

export function filterDecisions(decisions: PendingDecision[], assetFilter: string | null): PendingDecision[] {
  return assetFilter ? decisions.filter((decision) => !decision.assetId || decision.assetId === assetFilter) : decisions;
}

const ACTIVE: ReadonlySet<JobView['status']> = new Set(['queued', 'running']);

/** Fila para o painel: em curso primeiro (na ordem de criação), depois os mais recentes. */
export function orderJobs(jobs: JobView[], assetFilter: string | null, finishedLimit: number): { active: JobView[]; finished: JobView[]; hidden: number } {
  const mine = assetFilter ? jobs.filter((job) => job.assetId === assetFilter) : jobs;
  const active = mine.filter((job) => ACTIVE.has(job.status)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const done = mine.filter((job) => !ACTIVE.has(job.status)).sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));
  return { active, finished: done.slice(0, finishedLimit), hidden: Math.max(0, done.length - finishedLimit) };
}

/** Geometria fixa do fluxo em linha: Gestor, Arte, Modelagem e Qualidade. Coordenadas no viewBox 1000 × 400. */
export interface Wire {
  key: string;
  d: string;
  dashed: boolean;
  /** Posição do rótulo em porcentagem do quadro, quando o trecho comporta texto. */
  label: { x: number; y: number } | null;
}

const WIRES: Record<string, Wire> = {
  'gestor>arte:flow': { key: 'gestor>arte:flow', d: 'M180 200 H227', dashed: false, label: null },
  'arte>modelagem:flow': { key: 'arte>modelagem:flow', d: 'M447 200 H493', dashed: false, label: null },
  'modelagem>qa:flow': { key: 'modelagem>qa:flow', d: 'M713 200 H760', dashed: false, label: null },
  'gestor>modelagem:reuse': { key: 'gestor>modelagem:reuse', d: 'M100 200 V60 Q100 40 120 40 H583 Q603 40 603 60 V200', dashed: true, label: { x: 35, y: 10 } },
  'qa>gestor:return': { key: 'qa>gestor:return', d: 'M870 200 V340 Q870 360 850 360 H120 Q100 360 100 340 V200', dashed: false, label: { x: 48.5, y: 90 } },
};

export function wireFor(edge: MapEdge): Wire | null {
  return WIRES[`${edge.from}>${edge.to}:${edge.kind}`] ?? null;
}
