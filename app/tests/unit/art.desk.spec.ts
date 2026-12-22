import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import type { SheetPayload, Snapshot } from '@/bridge/types';
import { createArtDesk, type ArtDesk } from '@/features/art/desk';
import type * as Intake from '@/features/art/intake';
import { useStudio } from '@/stores/studio';
import { useToasts } from '@/stores/toasts';
import { kitPayload } from './helpers/artCoreMirror';
import { comfy, concept, sheet } from './helpers/artFactories';
import { fake } from './helpers/fakeBridge';
import { asset, job, projectDetail, snapshot, studioError } from './helpers/factories';

// Imagem 10 × 10 de uma cor só, no lugar da decodificação por Canvas (que o jsdom não tem).
vi.mock('@/features/art/intake', async (original) => {
  const flat = new Uint8ClampedArray(4 * 100);
  for (let i = 0; i < 100; i += 1) flat.set([0x99, 0x54, 0x2d, 255], i * 4);
  return { ...(await original<typeof Intake>()), readPixels: vi.fn(async () => ({ data: flat, width: 10, height: 10 })) };
});

interface Bench {
  desk: ArtDesk;
  router: Router;
  /** Troca o estado que o núcleo de teste devolve e relê. */
  serve: (patch: Partial<Snapshot>) => Promise<void>;
}

let wrapper: VueWrapper | null = null;

async function bench(initial: Partial<Snapshot> = {}): Promise<Bench> {
  const pinia = createPinia();
  setActivePinia(pinia);
  let seq = 1;
  let current = snapshot('p1', seq, { project: projectDetail('p1', { exclusions: 'texto' }), assets: [asset('a1')], connectors: [comfy()], ...initial });
  fake.on('open_project', () => current);
  fake.on('get_snapshot', () => current);
  const studio = useStudio();
  await studio.open('p1');

  const Blank = () => h('div');
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/p/:projectId/arte/:assetId?', name: 'arte', component: Blank },
      { path: '/p/:projectId/modelagem/:assetId?', name: 'modelagem', component: Blank },
    ],
  });
  await router.push('/p/p1/arte/a1');
  await router.isReady();

  let desk!: ArtDesk;
  const Host = defineComponent({
    setup() {
      desk = createArtDesk(computed(() => studio.assetById('a1')!));
      return () => h('div');
    },
  });
  wrapper = mount(Host, { global: { plugins: [pinia, router] } });

  return {
    desk,
    router,
    serve: async (patch) => {
      seq += 1;
      current = { ...current, ...patch, lastSeq: seq };
      await studio.refresh();
      await flushPromises();
    },
  };
}

beforeEach(() => fake.reset());

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  useStudio().close();
});

describe('mesa de arte: opção escolhida', () => {
  it('sem escolha, abre a opção da ficha em andamento, depois a aprovada, depois a pronta mais recente', async () => {
    const list = [concept('c1'), concept('c2'), concept('c3', { state: 'failed', stateLabel: 'Falhou', digest: null, width: null, height: null })];
    const { desk, serve } = await bench({ concepts: list });
    expect(desk.selected?.id).toBe('c2');
    expect(desk.labelOf(list[2]!)).toBe('Opção 3');

    await serve({ assets: [asset('a1', { head: { activeSheetId: 's1', approvedRevisionId: null, versionCounter: 0, lockVersion: 2 } })], sheets: [sheet('s1', kitPayload(), { state: 'approved', conceptId: 'c1' })] });
    expect(desk.selected?.id).toBe('c1');

    desk.select('c3');
    expect(desk.selected?.id).toBe('c3');
    expect(desk.ready).toBe(false);
    expect(desk.draft).toBeNull();
    expect(desk.approveReason).toBe('Escolha uma opção disponível para marcar e aprovar.');
  });
});

describe('mesa de arte: repetir, variar e parar', () => {
  const failed = concept('c1', { state: 'failed', stateLabel: 'Falhou', digest: null, width: null, height: null, negative: 'borrado, texto' });

  it('repetir usa retry_job quando o núcleo marca o passo como repetível', async () => {
    const { desk } = await bench({ concepts: [failed], jobs: [job('j1', { kind: 'concept', status: 'failed', retryable: true, cancellable: false })] });
    fake.on('retry_job', () => ({ jobId: 'j2' }));
    await desk.repeat.run(failed);
    expect(desk.repeat.error).toBeNull();
    expect(fake.callsTo('retry_job')).toHaveLength(1);
    expect(fake.callsTo('retry_job')[0]?.payload).toMatchObject({ projectId: 'p1', jobId: 'j1' });
    expect(fake.callsTo('generate_concepts')).toHaveLength(0);
  });

  it('sem passo repetível, pede uma nova opção com o mesmo texto, a mesma semente e o negativo digitado', async () => {
    const { desk } = await bench({ concepts: [failed], jobs: [job('j1', { kind: 'concept', status: 'failed', retryable: false, cancellable: false })] });
    fake.on('generate_concepts', () => ({ batchId: 'b2', conceptIds: ['c9'], jobIds: ['j9'] }));
    await desk.repeat.run(failed);
    expect(fake.callsTo('retry_job')).toHaveLength(0);
    expect(fake.callsTo('generate_concepts')[0]?.payload).toMatchObject({ assetId: 'a1', prompt: 'estilingue de madeira', negative: 'borrado', count: 1, seed: '42', width: 512, height: 512, parentConceptId: null });
    // A opção que falhou continua na lista; a nova passa a ser a escolhida.
    expect(desk.concepts.map((item) => item.id)).toEqual(['c1']);
    expect(desk.session.selected.a1).toBe('c9');
  });

  it('variar repete o texto com semente nova e a opção de origem, sem enviar imagem', async () => {
    const source = concept('c1', { width: 768, height: 576, negative: 'borrado, texto' });
    const { desk } = await bench({ concepts: [source] });
    fake.on('generate_concepts', () => ({ batchId: 'b2', conceptIds: ['c7', 'c8'], jobIds: ['j7', 'j8'] }));
    desk.form.count = 3;
    await desk.vary.run(source);
    const payload = fake.callsTo('generate_concepts')[0]?.payload ?? {};
    expect(payload).toMatchObject({ prompt: 'estilingue de madeira', negative: 'borrado', count: 3, seed: null, width: 768, height: 576, parentConceptId: 'c1' });
    expect(Object.keys(payload).sort()).toEqual(['assetId', 'count', 'height', 'negative', 'parentConceptId', 'projectId', 'prompt', 'requestId', 'seed', 'width']);
  });

  it('parar chama cancel_job e avisa que o resultado tardio do servidor não será usado', async () => {
    const running = concept('c1', { state: 'generating', stateLabel: 'Gerando', digest: null, width: null, height: null });
    const { desk } = await bench({ concepts: [running], jobs: [job('j1', { kind: 'concept', status: 'running', cancellable: true })] });
    fake.on('cancel_job', () => ({ status: 'running', remoteMayFinish: true }));
    await desk.stop.run(running);
    expect(fake.callsTo('cancel_job')[0]?.payload).toMatchObject({ jobId: 'j1' });
    const toast = useToasts().items.at(-1);
    expect(toast?.message).toContain('Parada pedida');
    expect(toast?.detail).toBe('O servidor de imagem ainda pode terminar esta imagem. O resultado tardio não será usado.');
  });

  it('falha tipada da geração fica no formulário com a ação do erro', async () => {
    const { desk } = await bench();
    desk.form.prompt = 'estilingue';
    fake.on('generate_concepts', () => {
      throw studioError('comfy_unreachable', { message: 'O ComfyUI não respondeu em http://127.0.0.1:8188.', action: 'Inicie o ComfyUI local e teste em Conectores.' });
    });
    await desk.generate.run();
    expect(desk.generate.error?.code).toBe('comfy_unreachable');
    expect(desk.generate.error?.action).toBe('Inicie o ComfyUI local e teste em Conectores.');
    // Erro exibido junto do formulário: sem aviso duplicado.
    expect(useToasts().items).toHaveLength(0);
  });

  it('não envia formulário com problema de digitação', async () => {
    const { desk } = await bench();
    await desk.generate.run();
    expect(desk.generate.error?.message).toBe('Escreva o prompt para gerar.');
    expect(fake.callsTo('generate_concepts')).toHaveLength(0);
  });

  it('gerador indisponível com o motivo do conector', async () => {
    const { desk } = await bench({ connectors: [comfy({ status: 'missing', statusLabel: 'Não encontrado', problem: 'O ComfyUI não respondeu.', solution: 'Inicie o ComfyUI e teste em Conectores.' })] });
    expect(desk.generatorReason).toBe('O ComfyUI não respondeu. Inicie o ComfyUI e teste em Conectores.');
  });
});

describe('mesa de arte: marcos, cores e desfazer', () => {
  it('marca os seis pontos em sequência e solta a ferramenta no fim', async () => {
    const { desk } = await bench({ concepts: [concept('c1')] });
    desk.armNextPoint();
    const order: string[] = [];
    const points = kitPayload().points;
    for (const key of ['top', 'bottom', 'leftTip', 'rightTip', 'fork', 'grip'] as const) {
      expect(desk.tool).toEqual({ kind: 'point', key });
      order.push(key);
      desk.placeAt(points[key]!);
    }
    expect(order).toHaveLength(6);
    expect(desk.tool).toBeNull();
    expect(desk.draft?.payload.points).toEqual(points);
    expect(desk.dirty).toBe(true);
  });

  it('teclado move o marco sem sair da imagem e desfazer volta o movimento inteiro', async () => {
    const { desk } = await bench({ concepts: [concept('c1')] });
    desk.centerPoint('top');
    expect(desk.draft?.payload.points.top).toEqual([0.5, 0.5]);
    expect(desk.focusMarker).toBe('top');
    for (let i = 0; i < 40; i += 1) desk.nudgePoint('top', [0, -10]);
    expect(desk.draft?.payload.points.top).toEqual([0.5, 0.1]);
    for (let i = 0; i < 30; i += 1) desk.nudgePoint('top', [0, -10]);
    expect(desk.draft?.payload.points.top).toEqual([0.5, 0]);
    desk.setPointPx('top', [245, 150]);
    expect(desk.draft?.payload.points.top).toEqual([0.245, 0.15]);
    desk.undo();
    expect(desk.draft?.payload.points.top).toEqual([0.5, 0]);
    desk.undo();
    expect(desk.draft?.payload.points.top).toEqual([0.5, 0.5]);
    desk.undo();
    expect(desk.draft?.payload.points.top).toBeUndefined();
    expect(desk.undoStack).toHaveLength(0);
  });

  it('conta-gotas lê o pixel da imagem em tamanho real e registra onde amostrou', async () => {
    const { desk } = await bench({ concepts: [concept('c1')] });
    desk.armSample('wood');
    expect(fake.blobRequests.at(-1)).toMatchObject({ digest: 'd'.repeat(64), maxSide: 0 });
    desk.placeAt([0.5, 0.6]);
    await flushPromises();
    expect(desk.draft?.payload.materials.wood).toEqual({ color: '#99542D', source: 'amostra', at: [0.5, 0.6] });
    expect(desk.tool).toBeNull();
    expect(desk.peekColor([0.1, 0.1])).toBe('#99542D');
  });

  it('valor manual fica marcado como manual; texto inválido não muda nada', async () => {
    const { desk } = await bench({ concepts: [concept('c1')] });
    expect(desk.setManualColor('metal', 'b78648')).toBe(true);
    expect(desk.draft?.payload.materials.metal).toEqual({ color: '#B78648', source: 'manual', at: null });
    expect(desk.setManualColor('metal', 'dourado')).toBe(false);
    expect(desk.draft?.payload.materials.metal?.color).toBe('#B78648');
    desk.clearColor('metal');
    expect(desk.draft?.payload.materials.metal).toBeUndefined();
    desk.undo();
    expect(desk.draft?.payload.materials.metal?.color).toBe('#B78648');
  });
});

describe('mesa de arte: salvar e conflito de revisão', () => {
  function answerSave(lock: { value: number }) {
    fake.on('save_markup', (input) => sheet(input.sheetId ?? 's1', input.payload, { conceptId: input.conceptId, lockVersion: lock.value }));
  }

  it('cria a ficha com o quadro da imagem e depois atualiza com a revisão lida por último', async () => {
    const { desk, serve } = await bench({ concepts: [concept('c1', { width: 800, height: 1200 })] });
    const lock = { value: 0 };
    answerSave(lock);
    desk.setPoint('top', [0.5, 0.1]);
    await desk.save.run();
    const first = fake.callsTo('save_markup')[0]?.payload as { sheetId: unknown; expectedRevision: unknown; conceptId: unknown; payload: SheetPayload };
    expect(first).toMatchObject({ assetId: 'a1', conceptId: 'c1', sheetId: null, expectedRevision: 0 });
    expect(first.payload.annotationFrame).toEqual({ width: 800, height: 1200 });
    expect(first.payload.recipe).toBe('slingshot.v1');
    expect(first.payload.points).toEqual({ top: [0.5, 0.1] });
    expect(desk.dirty).toBe(false);

    await serve({ sheets: [sheet('s1', first.payload, { lockVersion: 0 })] });
    expect(desk.savedSheet?.id).toBe('s1');
    expect(desk.conflict).toBe(false);

    lock.value = 1;
    desk.draft!.payload.heightMm = 160;
    expect(desk.dirty).toBe(true);
    await desk.save.run();
    expect(fake.callsTo('save_markup')[1]?.payload).toMatchObject({ sheetId: 's1', expectedRevision: 0 });

    lock.value = 2;
    desk.draft!.payload.rights = 'Arte própria.';
    await desk.save.run();
    expect(fake.callsTo('save_markup')[2]?.payload).toMatchObject({ sheetId: 's1', expectedRevision: 1 });
  });

  it('ficha mudou em outro lugar: a edição local fica, o núcleo recusa e o diretor escolhe', async () => {
    const saved = sheet('s1', kitPayload(), { lockVersion: 0 });
    const { desk, serve } = await bench({ concepts: [concept('c1')], sheets: [saved] });
    desk.draft!.payload.heightMm = 170;

    const elsewhere = kitPayload();
    elsewhere.heightMm = 150;
    await serve({ sheets: [sheet('s1', elsewhere, { lockVersion: 4 })] });
    expect(desk.conflict).toBe(true);
    expect(desk.draft?.payload.heightMm).toBe(170);

    fake.on('save_markup', (input) => {
      if (input.expectedRevision !== 4) throw studioError('conflict', { message: 'A ficha mudou desde que esta tela foi carregada. Sua edição não foi gravada.', action: 'Recarregue o estado e tente de novo.' });
      return sheet('s1', input.payload, { lockVersion: 5 });
    });
    await desk.save.run();
    expect(fake.callsTo('save_markup')[0]?.payload).toMatchObject({ sheetId: 's1', expectedRevision: 0 });
    expect(desk.save.error?.code).toBe('conflict');
    expect(desk.conflict).toBe(true);
    expect(desk.draft?.payload.heightMm).toBe(170);

    await desk.save.run(true);
    const forced = fake.callsTo('save_markup')[1]?.payload as { expectedRevision: number; payload: SheetPayload };
    expect(forced.expectedRevision).toBe(4);
    expect(forced.payload.heightMm).toBe(170);
    expect(desk.save.error).toBeNull();
    expect(desk.dirty).toBe(false);
  });

  it('"usar a ficha gravada" descarta a edição local e segue o que está no projeto', async () => {
    const { desk, serve } = await bench({ concepts: [concept('c1')], sheets: [sheet('s1', kitPayload(), { lockVersion: 0 })] });
    desk.draft!.payload.heightMm = 170;
    const elsewhere = kitPayload();
    elsewhere.heightMm = 150;
    await serve({ sheets: [sheet('s1', elsewhere, { lockVersion: 4 })] });
    desk.discardEdits();
    expect(desk.draft?.payload.heightMm).toBe(150);
    expect(desk.conflict).toBe(false);
    expect(desk.dirty).toBe(false);
  });

  it('sem edição pendente, a cópia local acompanha a ficha gravada', async () => {
    const { desk, serve } = await bench({ concepts: [concept('c1')], sheets: [sheet('s1', kitPayload(), { lockVersion: 0 })] });
    expect(desk.draft?.payload.heightMm).toBe(160);
    const elsewhere = kitPayload();
    elsewhere.heightMm = 150;
    await serve({ sheets: [sheet('s1', elsewhere, { lockVersion: 1 })] });
    expect(desk.draft?.payload.heightMm).toBe(150);
    expect(desk.conflict).toBe(false);
  });

  it('editar ficha aprovada cria nova revisão e a aprovada continua em vigor', async () => {
    const approved = sheet('s1', kitPayload(), { state: 'approved', stateLabel: 'Aprovada', lockVersion: 3 });
    const { desk } = await bench({
      assets: [asset('a1', { head: { activeSheetId: 's1', approvedRevisionId: null, versionCounter: 0, lockVersion: 2 } })],
      concepts: [concept('c1')],
      sheets: [approved],
    });
    expect(desk.approveReason).toContain('já está aprovada');
    desk.draft!.payload.heightMm = 179.2;
    fake.on('save_markup', (input) => sheet('s2', input.payload, { revision: 2, lockVersion: 0 }));
    await desk.save.run();
    expect(fake.callsTo('save_markup')[0]?.payload).toMatchObject({ sheetId: null, expectedRevision: 0 });
    expect(desk.activeApproved?.id).toBe('s1');
  });

  it('campo numérico vazio não chega ao núcleo', async () => {
    const { desk } = await bench({ concepts: [concept('c1')] });
    (desk.draft!.payload.budget as { triangles: unknown }).triangles = '';
    await desk.save.run();
    expect(desk.save.error?.message).toBe('Preencha o orçamento de triângulos com um número inteiro.');
    expect(fake.callsTo('save_markup')).toHaveLength(0);
  });
});

describe('mesa de arte: aprovar', () => {
  it('habilita só com a ficha gravada sem pendências e sem edição local', async () => {
    const complete = sheet('s1', kitPayload());
    const { desk } = await bench({ concepts: [concept('c1')], sheets: [complete] });
    expect(desk.approveReason).toBeNull();
    desk.draft!.payload.heightMm = 161;
    expect(desk.approveReason).toBe('Há alterações não salvas na ficha. Salve antes de aprovar.');
  });

  it('com workId do núcleo, vai para a Modelagem da peça', async () => {
    const complete = sheet('s1', kitPayload());
    const { desk, router } = await bench({ concepts: [concept('c1')], sheets: [complete] });
    fake.on('approve_concept', () => ({ sheet: { ...complete, state: 'approved', stateLabel: 'Aprovada' }, workId: 'w9' }));
    await desk.approve.run('s1', 0);
    expect(fake.callsTo('approve_concept')[0]?.payload).toMatchObject({ assetId: 'a1', sheetId: 's1', expectedRevision: 0 });
    expect(router.currentRoute.value.name).toBe('modelagem');
    expect(router.currentRoute.value.params.assetId).toBe('a1');
    expect(router.currentRoute.value.query.workId).toBe('w9');
  });

  it('sem workId (peça fora da família estilingue), fica em Arte', async () => {
    const complete = sheet('s1', kitPayload());
    const { desk, router } = await bench({ concepts: [concept('c1')], sheets: [complete] });
    fake.on('approve_concept', () => ({ sheet: { ...complete, state: 'approved', stateLabel: 'Aprovada' }, workId: null }));
    const result = await desk.approve.run('s1', 0);
    expect(result?.workId).toBeNull();
    expect(router.currentRoute.value.name).toBe('arte');
  });

  it('recusa do núcleo fica no erro da ação e não navega', async () => {
    const complete = sheet('s1', kitPayload());
    const { desk, router } = await bench({ concepts: [concept('c1')], sheets: [complete] });
    fake.on('approve_concept', () => {
      throw studioError('conflict', { message: 'A ficha mudou desde que esta tela foi carregada. Nada foi aprovado.' });
    });
    expect(await desk.approve.run('s1', 0)).toBeUndefined();
    expect(desk.approve.error?.message).toBe('A ficha mudou desde que esta tela foi carregada. Nada foi aprovado.');
    expect(router.currentRoute.value.name).toBe('arte');
  });
});

describe('mesa de arte: importar e esboçar', () => {
  const imported = concept('c5', { origin: 'import', originLabel: 'Importada · sem IA', batchId: null, jobId: null, seed: null, promptOriginal: '', promptEffective: '', negative: '' });

  it('por seleção de arquivo, envia só o token', async () => {
    const { desk } = await bench();
    fake.nextPick = { token: 'tok-1', label: 'ref.png', bytes: 10 };
    fake.on('import_concept', () => imported);
    await desk.importing.run(null);
    expect(fake.pickRequests).toEqual(['image']);
    expect(fake.callsTo('import_concept')[0]?.payload).toMatchObject({ assetId: 'a1', selectionToken: 'tok-1', name: null, dataBase64: null });
    expect(desk.session.selected.a1).toBe('c5');
  });

  it('seleção cancelada não chama o núcleo nem mostra erro', async () => {
    const { desk } = await bench();
    await desk.importing.run(null);
    expect(fake.callsTo('import_concept')).toHaveLength(0);
    expect(desk.importing.error).toBeNull();
  });

  it('por arrastar ou colar, envia o conteúdo em base64 com o nome do arquivo', async () => {
    const { desk } = await bench();
    fake.on('import_concept', () => imported);
    await desk.importing.run(new File([new Uint8Array([1, 2, 3])], 'ref.png', { type: 'image/png' }));
    expect(fake.callsTo('import_concept')[0]?.payload).toMatchObject({ selectionToken: null, name: 'ref.png', dataBase64: 'AQID' });
  });

  it('recusa arquivo que não é imagem aceita, sem chamar o núcleo', async () => {
    const { desk } = await bench();
    await desk.importing.run(new File(['oi'], 'nota.txt', { type: 'text/plain' }));
    expect(desk.importing.error?.message).toBe('Este arquivo não é uma imagem PNG, JPEG ou WebP.');
    expect(fake.callsTo('import_concept')).toHaveLength(0);
  });

  it('esboço vai com os parâmetros e o PNG, e a opção criada passa a ser a escolhida', async () => {
    const { desk } = await bench();
    fake.on('save_sketch', () => concept('c6', { origin: 'sketch', originLabel: 'Esboço geométrico · sem IA', batchId: null, jobId: null }));
    await desk.sketching.run({ shape: 'disc', widthPct: 60, colors: { metal: '#B78648' }, note: '' }, 'UE5H');
    expect(fake.callsTo('save_sketch')[0]?.payload).toMatchObject({ assetId: 'a1', params: { shape: 'disc', widthPct: 60 }, pngBase64: 'UE5H' });
    expect(desk.session.selected.a1).toBe('c6');
  });
});
