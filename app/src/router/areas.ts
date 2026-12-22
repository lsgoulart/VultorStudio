import type { Component } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import type { Area, RouteRef } from '@/bridge/types';
import type { IconName } from '@/ui/icons';

export interface AreaDef {
  area: Area;
  /** Caminho relativo a `/p/:projectId`. */
  path: string;
  title: string;
  icon: IconName;
  section: 'Estúdio' | 'Produção' | 'Projeto' | 'Recursos';
  /** Parâmetro de rota opcional da área. */
  param?: 'assetId' | 'revisionId';
  /** `full`: composer do Gestor fixo. `compact`: só o atalho "Falar com o Gestor". */
  composer: 'full' | 'compact';
  component: () => Promise<{ default: Component }>;
}

/**
 * Registro das áreas do projeto. Para entregar uma área basta substituir o arquivo `*View.vue`
 * apontado aqui: rota, navegação lateral e título já estão ligados.
 */
export const AREAS: AreaDef[] = [
  { area: 'mapa', path: 'mapa', title: 'Mapa do estúdio', icon: 'network', section: 'Estúdio', composer: 'full', component: () => import('@/features/studio/MapView.vue') },
  { area: 'gestor', path: 'gestor', title: 'Conversa', icon: 'chat', section: 'Estúdio', composer: 'full', component: () => import('@/features/manager/ManagerView.vue') },
  { area: 'arte', path: 'arte/:assetId?', title: 'Direção de Arte', icon: 'wand', section: 'Produção', param: 'assetId', composer: 'compact', component: () => import('@/features/art/ArtView.vue') },
  { area: 'modelagem', path: 'modelagem/:assetId?', title: 'Modelagem 3D', icon: 'box', section: 'Produção', param: 'assetId', composer: 'full', component: () => import('@/features/modeling/ModelingView.vue') },
  { area: 'qualidade', path: 'qualidade/:assetId?', title: 'Qualidade', icon: 'review', section: 'Produção', param: 'assetId', composer: 'full', component: () => import('@/features/qa/QaView.vue') },
  { area: 'comparador', path: 'comparador/:revisionId?', title: 'Comparador', icon: 'compare', section: 'Produção', param: 'revisionId', composer: 'compact', component: () => import('@/features/review/ReviewView.vue') },
  { area: 'biblioteca', path: 'biblioteca', title: 'Biblioteca', icon: 'layers', section: 'Projeto', composer: 'full', component: () => import('@/features/library/LibraryView.vue') },
  { area: 'conectores', path: 'conectores', title: 'Conectores', icon: 'plug', section: 'Recursos', composer: 'full', component: () => import('@/features/settings/ConnectorsView.vue') },
  { area: 'piloto', path: 'piloto', title: 'Piloto e diário', icon: 'timer', section: 'Recursos', composer: 'full', component: () => import('@/features/settings/PilotView.vue') },
];

export const AREA_BY_ID: Record<Area, AreaDef> = Object.fromEntries(AREAS.map((def) => [def.area, def])) as Record<Area, AreaDef>;

/** Destino de navegação para uma referência devolvida pelo núcleo. */
export function routeFor(projectId: string, ref: RouteRef): RouteLocationRaw {
  const def = AREA_BY_ID[ref.area] ?? AREA_BY_ID.mapa;
  const params: Record<string, string> = { projectId };
  const query: Record<string, string> = {};
  if (def.param === 'assetId' && ref.assetId) params.assetId = ref.assetId;
  else if (ref.assetId) query.assetId = ref.assetId;
  if (def.param === 'revisionId' && ref.revisionId) params.revisionId = ref.revisionId;
  else if (ref.revisionId) query.revisionId = ref.revisionId;
  if (ref.workId) query.workId = ref.workId;
  return { name: def.area, params, query };
}

export function areaRoute(projectId: string, area: Area, id?: string | null): RouteLocationRaw {
  const def = AREA_BY_ID[area];
  const params: Record<string, string> = { projectId };
  if (id && def.param) params[def.param] = id;
  return { name: area, params };
}
