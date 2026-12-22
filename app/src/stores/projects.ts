import { defineStore } from 'pinia';
import { ref } from 'vue';
import { toStudioError } from '@/bridge/errors';
import type { ProjectSummary, StudioError } from '@/bridge/types';
import { createCaller } from './calls';
import { useToasts } from './toasts';

/** Lista de projetos (área de trabalho). Nada aqui é inventado: lista vazia fica vazia. */
export const useProjects = defineStore('projects', () => {
  const toasts = useToasts();
  const items = ref<ProjectSummary[]>([]);
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const error = ref<StudioError | null>(null);

  const caller = createCaller(({ error: failure, command, silent }) => {
    if (command === 'list_projects') return;
    if (!silent) toasts.error(failure);
    // Depois de uma falha, a lista é relida para não mostrar estado velho.
    void load();
  });

  async function load(): Promise<void> {
    if (status.value === 'idle') status.value = 'loading';
    try {
      items.value = await caller.query('list_projects', {});
      error.value = null;
      status.value = 'ready';
    } catch (raw) {
      error.value = toStudioError(raw);
      status.value = 'error';
    }
  }

  /** As ações abaixo mostram o erro no próprio diálogo (`silent`), que é modal. */
  async function create(name: string, example: boolean): Promise<ProjectSummary> {
    const project = await caller.run('create_project', { name, example }, { silent: true });
    await load();
    return project;
  }

  async function rename(project: ProjectSummary, name: string): Promise<ProjectSummary> {
    const updated = await caller.run('rename_project', { projectId: project.id, name, expectedRevision: project.lockVersion }, { silent: true });
    await load();
    return updated;
  }

  async function duplicate(project: ProjectSummary, name: string | null): Promise<ProjectSummary> {
    const copy = await caller.run('duplicate_project', { projectId: project.id, name }, { silent: true });
    await load();
    return copy;
  }

  return { items, status, error, load, create, rename, duplicate };
});
