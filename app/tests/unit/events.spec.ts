import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Snapshot } from '@/bridge/types';
import { classifyEvent, useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import { fake } from './helpers/fakeBridge';
import { changeEvent, job, snapshot, studioError } from './helpers/factories';

async function openProject(lastSeq = 5, extra: Partial<Snapshot> = {}) {
  fake.on('open_project', ({ projectId }) => snapshot(projectId, lastSeq, extra));
  const studio = useStudio();
  await studio.open('p1');
  return studio;
}

describe('classifyEvent', () => {
  it('ignora evento de outro projeto e quando não há projeto aberto', () => {
    expect(classifyEvent('p1', 5, changeEvent('p2', 6))).toBe('foreign');
    expect(classifyEvent(null, 0, changeEvent('p1', 1))).toBe('foreign');
  });

  it('trata seq repetido ou antigo como duplicado', () => {
    expect(classifyEvent('p1', 5, changeEvent('p1', 5))).toBe('duplicate');
    expect(classifyEvent('p1', 5, changeEvent('p1', 3))).toBe('duplicate');
  });

  it('distingue o próximo seq de uma lacuna', () => {
    expect(classifyEvent('p1', 5, changeEvent('p1', 6))).toBe('next');
    expect(classifyEvent('p1', 5, changeEvent('p1', 7))).toBe('gap');
    expect(classifyEvent('p1', 0, changeEvent('p1', 1))).toBe('next');
  });

  it('reconhece o aviso sem projeto (conectores) só quando há projeto aberto', () => {
    expect(classifyEvent('p1', 5, changeEvent('*', 0))).toBe('global');
    expect(classifyEvent(null, 0, changeEvent('*', 0))).toBe('foreign');
  });
});

describe('store do projeto: eventos studio:change', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    fake.reset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    useStudio().close();
    vi.useRealTimers();
  });

  it('assina os eventos antes de ler o primeiro snapshot', async () => {
    let listenersAtRead = -1;
    fake.on('open_project', ({ projectId }) => {
      listenersAtRead = fake.listenerCount;
      return snapshot(projectId, 5);
    });
    const studio = useStudio();
    await studio.open('p1');
    expect(listenersAtRead).toBe(1);
    expect(studio.status).toBe('ready');
    expect(studio.lastSeq).toBe(5);
    expect(studio.snapshot?.project.id).toBe('p1');
  });

  it('agrupa eventos em sequência em uma única releitura', async () => {
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 8));
    fake.emit(changeEvent('p1', 6));
    fake.emit(changeEvent('p1', 7));
    fake.emit(changeEvent('p1', 8));
    expect(fake.callsTo('get_snapshot')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
    expect(studio.snapshot?.lastSeq).toBe(8);
  });

  it('não adia a releitura para sempre sob eventos contínuos', async () => {
    await openProject(0);
    let seq = 0;
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, seq));
    for (let i = 0; i < 12; i += 1) {
      seq += 1;
      fake.emit(changeEvent('p1', seq));
      await vi.advanceTimersByTimeAsync(80);
    }
    expect(fake.callsTo('get_snapshot').length).toBeGreaterThanOrEqual(1);
  });

  it('relê na hora quando há lacuna de seq', async () => {
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 9));
    fake.emit(changeEvent('p1', 9));
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(studio.snapshot?.lastSeq).toBe(9);
    expect(studio.lastSeq).toBe(9);
  });

  it('ignora eventos de outro projeto', async () => {
    await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 6));
    fake.emit(changeEvent('p2', 6));
    fake.emit(changeEvent('p2', 40));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.callsTo('get_snapshot')).toHaveLength(0);
  });

  it('aviso de conectores relê o projeto aberto sem mexer na sequência', async () => {
    // Regressão: a detecção inicial termina depois de o projeto abrir e a tela ficava em "Não testado".
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 5));
    fake.emit(changeEvent('*', 0, { entity: 'connector', id: '*', state: 'detected' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
    // A sequência do projeto não andou: o próximo evento dele ainda é o seguinte, não uma repetição.
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 6));
    fake.emit(changeEvent('p1', 6));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.callsTo('get_snapshot')).toHaveLength(2);
    expect(studio.snapshot?.project.id).toBe('p1');
  });

  it('ignora seq duplicado', async () => {
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 5));
    fake.emit(changeEvent('p1', 5));
    fake.emit(changeEvent('p1', 2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.callsTo('get_snapshot')).toHaveLength(0);
    expect(studio.lastSeq).toBe(5);
  });

  it('relê de novo quando o snapshot lido está atrás do evento recebido', async () => {
    const studio = await openProject(5);
    const answers = [5, 6];
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, answers.shift() ?? 6));
    fake.emit(changeEvent('p1', 6));
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.callsTo('get_snapshot')).toHaveLength(2);
    expect(studio.snapshot?.lastSeq).toBe(6);
  });

  it('não deixa um snapshot antigo sobrescrever um mais novo', async () => {
    const studio = await openProject(5, { assets: [] });
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 3, { journal: [{ id: 1, workId: null, jobId: null, step: 'velho', attempt: 1, outcome: '', durationMs: null, consumption: '', errorCode: '', detail: '', createdAt: '2026-12-22T10:00:00Z' }] }));
    await studio.refresh();
    expect(studio.snapshot?.lastSeq).toBe(5);
    expect(studio.snapshot?.journal).toHaveLength(0);
  });

  it('aplica o progresso de um job no lugar, mesmo antes da releitura', async () => {
    const studio = await openProject(5, { jobs: [job('j1', { progress: 0.1 })] });
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 6, { jobs: [job('j1', { progress: 0.5 })] }));
    fake.emit(changeEvent('p1', 6, { entity: 'job', id: 'j1', progress: 0.5 }));
    expect(studio.snapshot?.jobs[0]?.progress).toBe(0.5);
    // Tique de progresso com seq repetido ainda atualiza a barra, sem reler.
    fake.emit(changeEvent('p1', 6, { entity: 'job', id: 'j1', progress: 0.7 }));
    expect(studio.snapshot?.jobs[0]?.progress).toBe(0.7);
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
  });

  it('cancela a escuta ao fechar e ignora eventos depois disso', async () => {
    const studio = await openProject(5);
    expect(fake.listenerCount).toBe(1);
    studio.close();
    expect(fake.listenerCount).toBe(0);
    expect(studio.snapshot).toBeNull();
    studio.handleEvent(changeEvent('p1', 6));
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.callsTo('get_snapshot')).toHaveLength(0);
  });

  it('descarta a leitura atrasada de um projeto que já foi trocado', async () => {
    let releaseFirst: (value: Snapshot) => void = () => undefined;
    fake.on('open_project', ({ projectId }) => {
      if (projectId === 'p1') return new Promise<Snapshot>((resolve) => (releaseFirst = resolve));
      return snapshot(projectId, 2);
    });
    const studio = useStudio();
    const first = studio.open('p1');
    await vi.advanceTimersByTimeAsync(0);
    await studio.open('p2');
    releaseFirst(snapshot('p1', 9));
    await first;
    expect(studio.projectId).toBe('p2');
    expect(studio.snapshot?.project.id).toBe('p2');
    expect(studio.lastSeq).toBe(2);
    expect(fake.listenerCount).toBe(1);
  });

  it('mostra erro de abertura sem inventar estado', async () => {
    fake.on('open_project', () => {
      throw studioError('project_missing', { message: 'Projeto não encontrado.' });
    });
    const studio = useStudio();
    await studio.open('p1');
    expect(studio.status).toBe('error');
    expect(studio.loadError?.code).toBe('project_missing');
    expect(studio.snapshot).toBeNull();
  });

  it('depois de uma falha de comando avisa com mensagem e ação e relê o snapshot', async () => {
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 5));
    fake.on('cancel_job', () => {
      throw studioError('job_finished', { message: 'O trabalho já terminou.', action: 'Atualize a fila.' });
    });
    await expect(studio.run('cancel_job', { jobId: 'j1' })).rejects.toMatchObject({ code: 'job_finished' });
    const toasts = useToasts();
    expect(toasts.items).toHaveLength(1);
    expect(toasts.items[0]).toMatchObject({ tone: 'bad', message: 'O trabalho já terminou.', detail: 'Atualize a fila.' });
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
  });

  it('falha silenciosa relê o snapshot sem aviso na tela', async () => {
    const studio = await openProject(5);
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 5));
    fake.on('save_draft', () => {
      throw studioError('io');
    });
    await expect(studio.query('save_draft', { projectId: 'p1', text: 'oi' }, { silent: true })).rejects.toMatchObject({ code: 'io' });
    expect(useToasts().items).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
  });

  it('guarda o estado de interface por projeto ao sair e voltar', async () => {
    fake.on('open_project', ({ projectId }) => snapshot(projectId, 1));
    const studio = useStudio();
    await studio.open('p1');
    studio.ui.map.zoom = 1.25;
    studio.ui.map.selected = 'modelagem';
    studio.ui.map.tab = 'lista';
    await studio.open('p2');
    expect(studio.ui.map.zoom).toBe(1);
    expect(studio.ui.map.selected).toBeNull();
    studio.close();
    await studio.open('p1');
    expect(studio.ui.map).toEqual({ tab: 'lista', selected: 'modelagem', zoom: 1.25 });
  });
});
