/** Ponte de teste: projetos (lista, criação, abertura, renomear, duplicar, ajustes). */
import type { ProjectKind, ProjectSummary, Snapshot } from '@/bridge/types';
import { defineHandlers, derive, readSnapshot, resolvePick, runSeeds, type Ctx } from '../core';

function summary(snapshot: Snapshot): ProjectSummary {
  derive(snapshot);
  const { id, name, kind, createdAt, updatedAt, openedAt, lockVersion, assetCount, pendingDecisions, activeJobs } = snapshot.project;
  return { id, name, kind, createdAt, updatedAt, openedAt, lockVersion, assetCount, pendingDecisions, activeJobs };
}

function newProject(ctx: Ctx, name: string, kind: ProjectKind): Snapshot {
  const now = ctx.now();
  return {
    project: {
      id: ctx.id(),
      name,
      kind,
      createdAt: now,
      updatedAt: now,
      openedAt: null,
      lockVersion: 1,
      assetCount: 0,
      pendingDecisions: 0,
      activeJobs: 0,
      style: '',
      exclusions: '',
      exportDirLabel: null,
      planner: { mode: 'guided', model: null },
      checkpoint: null,
    },
    lastSeq: 0,
    assets: [],
    works: [],
    jobs: [],
    nodes: [],
    edges: [],
    decisions: [],
    thread: { id: ctx.id(), messages: [], draft: { text: '', updatedAt: null }, pendingAttachments: [] },
    concepts: [],
    sheets: [],
    revisions: [],
    qaRuns: [],
    history: [],
    exports: [],
    connectors: [],
    pilot: { runs: [], pairs: [], medianReductionPct: null, syntheticOnly: false, note: 'Sem sessões registradas.' },
    journal: [],
  };
}

function cleanName(ctx: Ctx, raw: string): string {
  const name = raw.trim();
  if (!name) ctx.fail('name_required', 'Dê um nome ao projeto.', 'Escreva um nome e tente de novo.');
  if (name.length > 80) ctx.fail('name_too_long', 'O nome do projeto passa de 80 caracteres.', 'Use um nome mais curto.');
  return name;
}

function expectRevision(ctx: Ctx, snapshot: Snapshot, expected: number): void {
  if (snapshot.project.lockVersion !== expected) {
    ctx.fail('stale_revision', 'O projeto mudou desde que esta tela foi aberta.', 'Confira os dados atualizados e tente de novo.', true);
  }
}

defineHandlers({
  list_projects: (_payload, ctx) =>
    Object.values(ctx.state.projects)
      .map(summary)
      .sort((a, b) => (b.openedAt ?? b.createdAt).localeCompare(a.openedAt ?? a.createdAt)),

  create_project: ({ name, example }, ctx) => {
    const snapshot = newProject(ctx, cleanName(ctx, name), example ? 'example' : 'normal');
    if (example) runSeeds(snapshot);
    ctx.state.projects[snapshot.project.id] = snapshot;
    return summary(snapshot);
  },

  open_project: ({ projectId }, ctx) => {
    ctx.project(projectId).project.openedAt = ctx.now();
    return readSnapshot(projectId);
  },

  get_snapshot: ({ projectId }) => readSnapshot(projectId),

  rename_project: ({ projectId, name, expectedRevision }, ctx) => {
    const snapshot = ctx.project(projectId);
    expectRevision(ctx, snapshot, expectedRevision);
    snapshot.project.name = cleanName(ctx, name);
    snapshot.project.lockVersion += 1;
    ctx.touch(projectId, 'project', projectId, 'renamed');
    return summary(snapshot);
  },

  duplicate_project: ({ projectId, name }, ctx) => {
    const source = ctx.project(projectId);
    const copy = structuredClone(source);
    const now = ctx.now();
    copy.project = { ...copy.project, id: ctx.id(), name: name ? cleanName(ctx, name) : `${source.project.name} (cópia de teste)`, kind: 'test_copy', createdAt: now, updatedAt: now, openedAt: null, lockVersion: 1 };
    copy.lastSeq = 0;
    ctx.state.projects[copy.project.id] = copy;
    return summary(copy);
  },

  update_project: ({ projectId, expectedRevision, style, exclusions, planner, checkpoint }, ctx) => {
    const snapshot = ctx.project(projectId);
    expectRevision(ctx, snapshot, expectedRevision);
    Object.assign(snapshot.project, { style, exclusions, planner, checkpoint });
    snapshot.project.lockVersion += 1;
    ctx.touch(projectId, 'project', projectId, 'updated');
    return structuredClone(snapshot.project);
  },

  set_export_dir: ({ projectId, selectionToken }, ctx) => {
    const snapshot = ctx.project(projectId);
    snapshot.project.exportDirLabel = resolvePick(selectionToken);
    snapshot.project.lockVersion += 1;
    ctx.touch(projectId, 'project', projectId, 'updated');
    return structuredClone(snapshot.project);
  },
});
