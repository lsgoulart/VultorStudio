import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';
import type { Area } from '@/bridge/types';
import { AREAS } from './areas';

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'projetos',
    component: () => import('@/features/workspace/ProjectsView.vue'),
    meta: { title: 'Projetos' },
  },
  {
    path: '/p/:projectId',
    component: () => import('@/features/studio/ProjectShell.vue'),
    children: [
      { path: '', redirect: (to) => ({ name: 'mapa', params: { projectId: String(to.params.projectId) } }) },
      ...AREAS.map(
        (def): RouteRecordRaw => ({
          path: def.path,
          name: def.area,
          component: def.component,
          meta: { title: def.title, area: def.area, composer: def.composer },
        }),
      ),
    ],
  },
  { path: '/:rest(.*)*', redirect: '/' },
];

export const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior(to, from) {
    // Trocar de área volta ao topo. Mudança só de parâmetro ou consulta mantém a posição.
    if (to.name === from.name) return false;
    return { top: 0 };
  },
});

router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : '';
  document.title = title ? `${title} · VultorStudio` : 'VultorStudio';
});

declare module 'vue-router' {
  interface RouteMeta {
    title?: string;
    area?: Area;
    composer?: 'full' | 'compact';
  }
}
