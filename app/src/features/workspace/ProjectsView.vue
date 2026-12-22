<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { describeError } from '@/bridge/errors';
import type { ProjectSummary } from '@/bridge/types';
import { areaRoute } from '@/router/areas';
import { useProjects } from '@/stores/projects';
import BrandLogo from '@/ui/BrandLogo.vue';
import EmptyState from '@/ui/EmptyState.vue';
import IconButton from '@/ui/IconButton.vue';
import VButton from '@/ui/VButton.vue';
import VDialog from '@/ui/VDialog.vue';
import { formatDateTime, plural, shortId } from '@/ui/format';
import { useAction } from '@/ui/useAction';

/** Área de trabalho: projetos recentes, criação, renomear, duplicar para teste e abrir. Sem dados de demonstração. */
const projects = useProjects();
const router = useRouter();

type DialogKind = 'create' | 'rename' | 'duplicate';
const dialog = reactive<{ kind: DialogKind | null; name: string; example: boolean; target: ProjectSummary | null }>({ kind: null, name: '', example: false, target: null });
const nameInput = ref<HTMLInputElement | null>(null);

const KIND_LABEL: Record<ProjectSummary['kind'], string> = { normal: 'Projeto', example: 'Projeto de exemplo', test_copy: 'Cópia de teste' };

const dialogTitle = computed(() => {
  if (dialog.kind === 'rename') return 'Renomear projeto';
  if (dialog.kind === 'duplicate') return 'Duplicar para teste';
  return dialog.example ? 'Criar projeto de exemplo' : 'Novo projeto';
});
const nameReason = computed(() => (dialog.name.trim() ? null : 'Dê um nome ao projeto.'));

function show(kind: DialogKind, target: ProjectSummary | null, name: string, example = false) {
  submit.error.value = null;
  Object.assign(dialog, { kind, target, name, example });
  void nextTick(() => {
    nameInput.value?.focus();
    nameInput.value?.select();
  });
}

function openProject(project: ProjectSummary) {
  void router.push(areaRoute(project.id, 'mapa'));
}

const submit = useAction(async () => {
  const name = dialog.name.trim();
  if (dialog.kind === 'create') {
    const created = await projects.create(name, dialog.example);
    dialog.kind = null;
    openProject(created);
  } else if (dialog.kind === 'rename' && dialog.target) {
    await projects.rename(dialog.target, name);
    dialog.kind = null;
  } else if (dialog.kind === 'duplicate' && dialog.target) {
    await projects.duplicate(dialog.target, name || null);
    dialog.kind = null;
  }
});

/** Identificação que separa projetos de mesmo nome: data de criação e início do id. */
function identity(project: ProjectSummary): string {
  return `criado em ${formatDateTime(project.createdAt)} · id ${shortId(project.id)}`;
}

onMounted(() => void projects.load());
</script>

<template>
  <div class="shell solo">
    <header class="topbar">
      <div class="brand row" style="padding-left: 0">
        <BrandLogo />
        <span class="word">Vultor<span>Studio</span></span>
      </div>
      <div class="tools row">
        <VButton class="narrowHide" icon="spark" @click="show('create', null, 'Projeto de exemplo', true)">Criar projeto de exemplo</VButton>
        <VButton variant="primary" icon="plus" @click="show('create', null, '')">Novo projeto</VButton>
      </div>
    </header>

    <main class="content">
      <div class="title">
        <h1>Projetos</h1>
        <p>Cada projeto guarda as próprias peças, conversas, versões e exportações. Nada passa de um projeto para outro.</p>
      </div>

      <div v-if="projects.status === 'idle' || projects.status === 'loading'" class="panel empty" role="status">Lendo os projetos…</div>

      <EmptyState v-else-if="projects.status === 'error'" icon="alert" title="Não foi possível ler os projetos" :text="projects.error ? describeError(projects.error) : ''">
        <VButton icon="refresh" @click="projects.load()">Tentar de novo</VButton>
      </EmptyState>

      <EmptyState
        v-else-if="!projects.items.length"
        icon="layers"
        title="Nenhum projeto ainda"
        text="Crie um projeto para começar. O projeto de exemplo traz a cena do estilingue que acompanha o aplicativo, para testar um ajuste sem usar arquivos seus."
      >
        <VButton variant="primary" icon="plus" @click="show('create', null, '')">Novo projeto</VButton>
        <VButton icon="spark" @click="show('create', null, 'Projeto de exemplo', true)">Criar projeto de exemplo</VButton>
      </EmptyState>

      <template v-else>
        <div class="sectionTitle">
          <h2>Recentes <span class="count">{{ projects.items.length }}</span></h2>
          <VButton class="projectsExample" icon="spark" @click="show('create', null, 'Projeto de exemplo', true)">Criar projeto de exemplo</VButton>
        </div>
        <ul class="tiles" aria-label="Projetos recentes">
          <li v-for="project in projects.items" :key="project.id" class="panel projectCard">
            <div class="between">
              <h3 class="ellipsis" :title="project.name">{{ project.name }}</h3>
              <span class="tag" :class="{ test: project.kind === 'test_copy' }">{{ KIND_LABEL[project.kind] }}</span>
            </div>
            <small>{{ identity(project) }}</small>
            <div class="chips">
              <span class="tag">{{ plural(project.assetCount, 'peça', 'peças') }}</span>
              <span class="tag" :class="{ wait: project.pendingDecisions > 0 }">{{ plural(project.pendingDecisions, 'decisão com você', 'decisões com você') }}</span>
              <span class="tag">{{ plural(project.activeJobs, 'trabalho ativo', 'trabalhos ativos') }}</span>
            </div>
            <small>{{ project.openedAt ? `Aberto pela última vez em ${formatDateTime(project.openedAt)}` : 'Ainda não aberto' }}</small>
            <div class="end" style="margin-top: auto">
              <IconButton icon="edit" :label="`Renomear ${project.name}, ${identity(project)}`" @click="show('rename', project, project.name)" />
              <IconButton icon="copy" :label="`Duplicar ${project.name} para teste, ${identity(project)}`" @click="show('duplicate', project, `${project.name} (cópia de teste)`)" />
              <VButton variant="primary" icon-end="next" :aria-label="`Abrir ${project.name}, ${identity(project)}`" @click="openProject(project)">Abrir</VButton>
            </div>
          </li>
        </ul>
      </template>
    </main>

    <VDialog :open="dialog.kind !== null" :title="dialogTitle" :locked="submit.busy.value" @update:open="dialog.kind = null">
      <form id="project-form" @submit.prevent="submit.run()">
        <p v-if="dialog.kind === 'create' && dialog.example">
          O projeto de exemplo usa a cena do estilingue que acompanha o aplicativo. Serve para testar um ajuste do início ao fim sem tocar em arquivos seus.
        </p>
        <p v-if="dialog.kind === 'duplicate'">A cópia é independente e fica marcada como cópia de teste. O projeto original não muda.</p>
        <label class="field" :style="dialog.kind === 'rename' || (dialog.kind === 'create' && !dialog.example) ? 'margin-top: 0' : ''">
          Nome do projeto
          <input ref="nameInput" v-model="dialog.name" type="text" maxlength="80" autocomplete="off" spellcheck="false" />
        </label>
        <p v-if="submit.error.value" class="err" role="alert" style="margin-top: 12px">{{ submit.error.value.message }} {{ submit.error.value.action }}</p>
      </form>
      <template #actions>
        <VButton :disabled="submit.busy.value" @click="dialog.kind = null">Cancelar</VButton>
        <VButton variant="primary" type="submit" form="project-form" :busy="submit.busy.value" :reason="nameReason">
          {{ dialog.kind === 'rename' ? 'Salvar nome' : dialog.kind === 'duplicate' ? 'Duplicar' : 'Criar e abrir' }}
        </VButton>
      </template>
    </VDialog>
  </div>
</template>

<style scoped>
.projectCard {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 190px;
}
.projectsExample {
  display: none;
}
@media (max-width: 600px) {
  .projectsExample {
    display: inline-flex;
  }
}
</style>
