<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { describeError } from '@/bridge/errors';
import type { Area } from '@/bridge/types';
import ManagerComposer from '@/features/manager/ManagerComposer.vue';
import ProjectSettingsDialog from '@/features/workspace/ProjectSettingsDialog.vue';
import { AREAS, areaRoute, type AreaDef } from '@/router/areas';
import { useStudio } from '@/stores/studio';
import BrandLogo from '@/ui/BrandLogo.vue';
import EmptyState from '@/ui/EmptyState.vue';
import IconButton from '@/ui/IconButton.vue';
import VButton from '@/ui/VButton.vue';
import VIcon from '@/ui/VIcon.vue';
import { providerLabel } from '@/ui/format';
import DecisionsDialog from './DecisionsDialog.vue';

/**
 * Moldura do projeto aberto: navegação lateral, barra superior, área de conteúdo e composer do Gestor.
 * Abre o projeto pela rota, assina os eventos pelo store e fecha tudo ao sair.
 */
const studio = useStudio();
const route = useRoute();

const main = ref<HTMLElement | null>(null);
const side = ref<HTMLElement | null>(null);
const menuOpen = ref(false);
const decisionsOpen = ref(false);
const settingsOpen = ref(false);

const projectId = computed(() => (typeof route.params.projectId === 'string' ? route.params.projectId : ''));
const current = computed<Area | undefined>(() => route.meta.area);
const project = computed(() => studio.project);
const decisions = computed(() => studio.snapshot?.decisions ?? []);

const sections = computed(() => {
  const order: AreaDef['section'][] = ['Estúdio', 'Produção', 'Projeto', 'Recursos'];
  return order.map((title) => ({ title, items: AREAS.filter((def) => def.section === title) }));
});

/** Decisões pendentes por área de destino, para o contador da navegação. */
const pendingByArea = computed(() => {
  const counts = new Map<Area, number>();
  for (const decision of decisions.value) counts.set(decision.route.area, (counts.get(decision.route.area) ?? 0) + 1);
  return counts;
});

const kindLabel = computed(() => {
  switch (project.value?.kind) {
    case 'example':
      return 'Projeto de exemplo';
    case 'test_copy':
      return 'Cópia de teste';
    default:
      return 'Projeto';
  }
});

const initials = computed(() => {
  const words = (project.value?.name ?? '').trim().split(/\s+/).filter(Boolean);
  return (words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? '').slice(0, 2)).toUpperCase();
});

const planner = computed(() => (project.value ? providerLabel(project.value.planner.mode, project.value.planner.model) : ''));

function openMenu() {
  menuOpen.value = true;
  void nextTick(() => side.value?.querySelector<HTMLElement>('a, button')?.focus());
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !menuOpen.value) return;
  menuOpen.value = false;
  // O foco estava num item do menu que acabou de sair da tela: volta a quem abriu.
  void nextTick(() => document.querySelector<HTMLElement>('header.topbar button.mobile')?.focus());
}

function skipToContent() {
  main.value?.focus();
}

watch(
  projectId,
  (id) => {
    if (id) void studio.open(id);
  },
  { immediate: true },
);
watch(
  () => route.fullPath,
  () => {
    menuOpen.value = false;
  },
);

onMounted(() => document.addEventListener('keydown', onKeydown));
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown));
// Fecha depois de os filhos desmontarem: o composer ainda grava o rascunho pendente.
onUnmounted(() => studio.close());
</script>

<template>
  <div :class="{ menu: menuOpen }">
    <button type="button" class="skip" @click="skipToContent">Pular para o conteúdo</button>

    <aside ref="side" class="side" aria-label="Navegação do projeto">
      <RouterLink class="brand row as-button" :to="areaRoute(projectId, 'mapa')" aria-label="VultorStudio, mapa do estúdio">
        <BrandLogo />
        <span class="word">Vultor<span>Studio</span></span>
      </RouterLink>

      <RouterLink class="project row as-button" :to="{ name: 'projetos' }" title="Trocar de projeto" :aria-label="`${project?.name ?? 'Projeto'}, ${kindLabel}. Trocar de projeto`">
        <span class="avatar" style="border-radius: 7px" aria-hidden="true">{{ initials }}</span>
        <span class="vgroup fill">
          <b class="ellipsis">{{ project?.name ?? 'Abrindo…' }}</b>
          <small class="ellipsis">{{ kindLabel }}</small>
        </span>
        <VIcon name="swap" />
      </RouterLink>

      <nav aria-label="Áreas do projeto">
        <template v-for="section in sections" :key="section.title">
          <div class="navLabel">{{ section.title }}</div>
          <RouterLink
            v-for="def in section.items"
            :key="def.area"
            class="nav as-button"
            :class="{ on: current === def.area }"
            :to="areaRoute(projectId, def.area)"
            :aria-current="current === def.area ? 'page' : undefined"
          >
            <VIcon :name="def.icon" />
            {{ def.title }}
            <span v-if="pendingByArea.get(def.area)" class="count">
              {{ pendingByArea.get(def.area) }}<span class="vh"> decisão(ões) pendente(s)</span>
            </span>
          </RouterLink>
        </template>
      </nav>

      <span class="spacer"></span>
      <div class="profile stack gap-0.5">
        <button type="button" class="nav" @click="settingsOpen = true"><VIcon name="settings" /> Ajustes do projeto</button>
        <RouterLink class="nav as-button" :to="{ name: 'projetos' }"><VIcon name="home" /> Todos os projetos</RouterLink>
      </div>
    </aside>
    <div class="shade" @click="menuOpen = false"></div>

    <div class="shell">
      <header class="topbar">
        <div class="crumb row">
          <IconButton class="mobile" icon="menu" label="Abrir menu de navegação" :aria-expanded="menuOpen" @click="openMenu" />
          <span class="narrowHide ellipsis">{{ project?.name }}</span>
          <VIcon name="next" class="narrowHide" />
          <b>{{ route.meta.title }}</b>
        </div>
        <div class="tools row">
          <RouterLink v-if="project" class="ghost as-button desk" :to="areaRoute(projectId, 'conectores')" :title="`Planejador do Gestor: ${planner}. Abrir conectores.`">
            <VIcon name="spark" />
            {{ planner }}
            <VIcon name="next" />
          </RouterLink>
          <span class="divider desk"></span>
          <IconButton
            icon="bell"
            :class="{ notify: decisions.length > 0 }"
            :label="decisions.length ? `Decisões com você: ${decisions.length}` : 'Decisões com você: nenhuma pendente'"
            @click="decisionsOpen = true"
          />
          <VButton variant="primary" icon="plus" :disabled="studio.status !== 'ready'" @click="studio.askManager()">Novo pedido</VButton>
        </div>
      </header>

      <main ref="main" class="content" tabindex="-1">
        <div v-if="studio.status === 'idle' || studio.status === 'loading'" class="panel empty" role="status">Abrindo o projeto…</div>
        <EmptyState
          v-else-if="studio.status === 'error'"
          icon="alert"
          title="Não foi possível abrir o projeto"
          :text="studio.loadError ? describeError(studio.loadError) : ''"
        >
          <VButton icon="refresh" @click="studio.open(projectId)">Tentar de novo</VButton>
          <RouterLink class="btn as-button" :to="{ name: 'projetos' }">Voltar aos projetos</RouterLink>
        </EmptyState>
        <template v-else>
          <div v-if="studio.refreshError" class="info bad row" role="alert" style="margin-top: 0">
            <span class="fill">O estado na tela pode estar desatualizado. {{ describeError(studio.refreshError) }}</span>
            <VButton icon="refresh" @click="studio.refresh()">Atualizar</VButton>
          </div>
          <RouterView />
        </template>
      </main>
    </div>

    <ManagerComposer v-if="studio.status === 'ready'" :key="studio.projectId ?? ''" :mode="route.meta.composer ?? 'full'" />
    <DecisionsDialog v-model:open="decisionsOpen" />
    <ProjectSettingsDialog v-if="studio.status === 'ready'" v-model:open="settingsOpen" />
  </div>
</template>
