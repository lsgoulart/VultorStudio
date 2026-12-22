import type { AgentId, Area } from '@/bridge/types';
import type { IconName } from './icons';

export interface AgentMeta {
  id: AgentId;
  /** Nome do especialista. */
  name: string;
  /** Departamento. */
  department: string;
  /** Menção curta de departamento, sem o @. Vazio para o Gestor, que recebe tudo. */
  tag: string;
  role: string;
  color: string;
  icon: IconName;
  area: Area;
  /** Desenho do robô no protótipo (0 a 3). */
  bot: number;
}

/** Identidade visual dos quatro papéis do MVP, com as cores do protótipo aprovado. */
export const AGENTS: Record<AgentId, AgentMeta> = {
  gestor: { id: 'gestor', name: 'Gestor', department: 'Gestor', tag: '', role: 'Coordenação do estúdio', color: '#b4a2ff', icon: 'spark', area: 'gestor', bot: 2 },
  arte: { id: 'arte', name: 'Iris', department: 'Direção de Arte', tag: 'Arte', role: 'Diretora de arte', color: '#f4b775', icon: 'wand', area: 'arte', bot: 1 },
  modelagem: { id: 'modelagem', name: 'Atlas', department: 'Modelagem 3D', tag: 'Modelagem', role: 'Artista 3D', color: '#ae97ff', icon: 'box', area: 'modelagem', bot: 0 },
  qa: { id: 'qa', name: 'Vega', department: 'Qualidade', tag: 'QA', role: 'Analista de QA', color: '#62d7b6', icon: 'review', area: 'qualidade', bot: 0 },
};

export const SPECIALISTS: AgentId[] = ['arte', 'modelagem', 'qa'];

export function agentMeta(id: AgentId): AgentMeta {
  return AGENTS[id];
}
