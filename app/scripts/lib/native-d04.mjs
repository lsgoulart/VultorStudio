// D04 no executável de uso: o processo do aplicativo é derrubado com o Blender trabalhando num projeto
// descartável. Depois de reabrir, a etapa é retomada uma vez, a base continua intacta e nenhum Blender
// do aplicativo fica rodando sozinho. Só o processo aberto pelo próprio ensaio é encerrado.
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect } from '@playwright/test';

const PROJECT = 'Gnome Wars · ensaio de queda';
const BLENDER_KINDS = ['scale', 'render', 'qa_scale'];

/** Processos do Blender cuja linha de comando aponta para a pasta descartável deste ensaio. */
function blenderOf(marker) {
  const run = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='blender.exe'\" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress"], { encoding: 'utf8', timeout: 30_000 });
  if (run.status !== 0) throw new Error(`não consegui listar os processos do Blender: ${run.stderr}`);
  const text = run.stdout.trim();
  const list = text ? [JSON.parse(text)].flat() : [];
  return list.filter((p) => String(p.CommandLine ?? '').includes(marker));
}

export async function crashD04(ctx) {
  const { step, shot, settle, snapshot, read, until, gotoArea, send, answerQuestions, summary, REQUEST_B, marker, crash, open } = ctx;
  const page = () => ctx.page();
  const state = {};

  await step('D04 · projeto descartável com um ajuste entregue ao Blender', async () => {
    await page().evaluate(() => {
      window.location.hash = '#/';
    });
    await page().getByRole('button', { name: 'Criar projeto de exemplo' }).first().click();
    const dialog = page().getByRole('dialog');
    await dialog.getByLabel('Nome do projeto').fill(PROJECT);
    await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
    await expect(page().locator('nav[aria-label="Áreas do projeto"]')).toBeVisible({ timeout: 60_000 });
    state.projectId = (await read('list_projects', {})).find((p) => p.name === PROJECT)?.id;
    if (!state.projectId) throw new Error('o projeto descartável não aparece na lista do núcleo');
    const ready = await until('inspeção da cena de exemplo', async () => {
      const s = await snapshot(state.projectId);
      return s.assets[0]?.inspectionState === 'ready' && !s.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? s : null;
    }, 180_000);
    state.asset = ready.assets[0];
    state.baseRevisionId = state.asset.head?.approvedRevisionId ?? null;
    state.revisionsBefore = ready.revisions.length;
    await gotoArea(state.projectId, 'gestor');
    await send(REQUEST_B);
    await sleep(800);
    await answerQuestions(state.projectId, [/Estilingue|VS_Prop/i, /Empunhadura|VS_Grip|apoio/i]);
    return `“${PROJECT}”: base ${state.asset.sourceDigest.slice(0, 12)}…, ${state.revisionsBefore} versão(ões) antes do pedido`;
  });

  await step('D04 · derrubar o aplicativo com o Blender trabalhando', async () => {
    const running = await until('uma etapa do Blender em execução', async () => {
      const s = await snapshot(state.projectId);
      const job = s.jobs.find((j) => BLENDER_KINDS.includes(j.kind) && j.status === 'running');
      return job ? { job, snap: s } : null;
    }, 120_000, 150);
    state.killed = running.job;
    const alive = await until('processo do Blender desta pasta', async () => {
      const list = blenderOf(marker);
      return list.length ? list : null;
    }, 20_000, 200);
    const pid = await crash();
    await sleep(2500);
    const orphans = blenderOf(marker);
    if (orphans.length) throw new Error(`o Blender continuou rodando depois da queda do aplicativo: processo(s) ${orphans.map((p) => p.ProcessId).join(', ')}`);
    summary.facts.d04 = { killedPid: pid, during: { kind: state.killed.kind, attempt: state.killed.attempt, label: state.killed.label }, blenderProcessesBefore: alive.length, blenderProcessesAfter: 0 };
    return `aplicativo (processo ${pid}) encerrado à força durante “${state.killed.label}”; ${alive.length} processo(s) do Blender desta pasta antes, nenhum depois`;
  });

  await step('D04 · reabrir: a etapa é retomada uma vez e a base continua intacta', async () => {
    await open();
    await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${PROJECT},`) }).click();
    await expect(page()).toHaveURL(new RegExp(`#/p/${state.projectId}/`), { timeout: 60_000 });
    const snap = await until('candidata pronta depois da queda', async () => {
      const s = await snapshot(state.projectId);
      const work = s.works.find((w) => w.kind === 'scale');
      if (work && ['failed', 'qa_failed', 'cancelled', 'blocked'].includes(work.state)) throw new Error(`o trabalho parou em ${work.state}: ${work.blockReason ?? ''}`);
      return work?.state === 'in_review' ? s : null;
    }, 300_000);
    const old = snap.jobs.find((j) => j.id === state.killed.id);
    if (old?.status !== 'interrupted' || old.error?.code !== 'job_interrupted') throw new Error(`a etapa derrubada ficou como ${old?.status} (${old?.error?.code ?? 'sem erro'})`);
    const again = snap.jobs.filter((j) => j.kind === state.killed.kind && j.workId === state.killed.workId && j.id !== state.killed.id);
    if (again.length !== 1 || again[0].attempt !== state.killed.attempt + 1 || again[0].status !== 'succeeded') throw new Error(`esperava uma única nova tentativa concluída de “${state.killed.kind}”; há ${JSON.stringify(again.map((j) => [j.attempt, j.status]))}`);
    const work = snap.works.find((w) => w.kind === 'scale');
    const candidates = snap.revisions.filter((r) => r.workId === work.id);
    if (candidates.length !== 1 || snap.revisions.length !== state.revisionsBefore + 1) throw new Error(`a queda duplicou versões: ${snap.revisions.length} no projeto, ${candidates.length} do trabalho`);
    const asset = snap.assets[0];
    if (asset.sourceDigest !== state.asset.sourceDigest) throw new Error('o arquivo de origem mudou depois da queda');
    if ((asset.head?.approvedRevisionId ?? null) !== state.baseRevisionId) throw new Error('a versão aprovada mudou sem decisão do diretor');
    const qa = snap.qaRuns.find((q) => q.revisionId === candidates[0].id);
    if (qa?.verdict !== 'pass') throw new Error(`o laudo depois da queda não aprovou: ${qa?.verdict}`);
    const m = candidates[0].measurements;
    if (Math.abs(m.afterHeightMm - 144) > 1 || m.anchorErrorMm > 2) throw new Error(`medidas fora do esperado depois da queda: ${JSON.stringify(m)}`);
    Object.assign(summary.facts.d04, { recoveredAttempt: again[0].attempt, heightMm: m.afterHeightMm, revisions: snap.revisions.length });
    await gotoArea(state.projectId, 'mapa');
    await settle();
    await shot('d04-depois-da-queda');
    return `“${old.label}” ficou interrompida e a tentativa ${again[0].attempt} terminou; uma candidata só, ${m.afterHeightMm.toFixed(3)} mm, laudo aprovado, base e versão aprovada iguais`;
  });
}
