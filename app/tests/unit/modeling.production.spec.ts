import { describe, expect, it } from 'vitest';
import {
  anchorText,
  assetRevisions,
  assetWorks,
  dimensionsText,
  formatDelta,
  formatMeasure,
  groupedViews,
  measurementRows,
  objectTree,
  orderedViews,
  paramLabel,
  parseMm,
  queryText,
  sameAnchor,
  sourceLabel,
  startModelReason,
  isEstimated,
  viewLabel,
  workJobs,
  worldAnchor,
} from '@/features/modeling/production';
import type { InspectedObject, PlanView } from '@/bridge/types';
import { asset, job, snapshot } from './helpers/factories';
import { revision, sheet, work } from './helpers/review.factories';

/** Medidas como o núcleo grava numa candidata de ajuste (exec.rs e qa_scale.py). A versão inicial não tem medidas. */
const SCALE = {
  factor: 0.9,
  beforeHeightMm: 160,
  afterHeightMm: 144,
  baseHeightMm: 160,
  candidateHeightMm: 144.0004,
  glbHeightMm: 144.0004,
  ratio: 0.9000025,
  anchorErrorMm: 0.0003,
  vertexErrorMaxMm: 0.0006,
  trianglesBase: 1840,
  trianglesCandidate: 1840,
  trianglesGlb: 1840,
  verticesBase: 960,
  verticesCandidate: 960,
};

describe('vistas de uma versão', () => {
  it('dá rótulo em português às vistas do núcleo e mantém o nome cru das desconhecidas', () => {
    expect(viewLabel('camera')).toBe('Câmera do projeto');
    expect(viewLabel('three_quarter')).toBe('Três quartos');
    expect(viewLabel('clay_side')).toBe('Lado em cinza');
    expect(viewLabel('game_iso')).toBe('Câmera de jogo isométrica');
    expect(viewLabel('top_down')).toBe('top_down');
  });

  it('ordena as vistas conhecidas na ordem de leitura e deixa as outras no fim', () => {
    expect(orderedViews({ zeta: 1, silhouette: 1, front: 1, camera: 1, alfa: 1, clay_front: 1 })).toEqual(['camera', 'front', 'clay_front', 'silhouette', 'alfa', 'zeta']);
  });

  it('separa material, cinza e leitura, sem grupo vazio', () => {
    const groups = groupedViews({ front: 1, side: 1, clay_front: 1, flat_front: 1, silhouette: 1, game_iso: 1 });
    expect(groups.map((g) => [g.label, g.names])).toEqual([
      ['Material', ['front', 'side', 'game_iso']],
      ['Cinza', ['clay_front']],
      ['Leitura', ['flat_front', 'silhouette']],
    ]);
    expect(groupedViews({ camera: 1 }).map((g) => g.id)).toEqual(['material']);
  });
});

describe('formato das medidas', () => {
  it('usa a unidade certa em português', () => {
    expect(formatMeasure(144, 'mm')).toBe('144,00 mm');
    expect(formatMeasure(0.9, 'ratio')).toBe('0,90');
    expect(formatMeasure(0.9000025, 'ratio')).toBe('0,90');
    expect(formatMeasure(0.8951, 'ratio')).toBe('0,8951');
    expect(formatMeasure(2864, 'count')).toBe('2.864');
    expect(formatMeasure(15300.4, 'mm3')).toBe('15.300 mm³');
    expect(formatMeasure(null, 'mm')).toBe('—');
    expect(formatMeasure(Number.NaN, 'count')).toBe('—');
  });

  it('descreve a diferença com sinal, unidade e percentual', () => {
    expect(formatDelta({ delta: -16, deltaPct: -10, unit: 'mm' })).toBe('−16,00 mm (−10,0%)');
    expect(formatDelta({ delta: 2, deltaPct: null, unit: 'count' })).toBe('+2');
    expect(formatDelta({ delta: 0, deltaPct: 0, unit: 'mm' })).toBe('sem mudança');
    expect(formatDelta({ delta: null, deltaPct: null, unit: 'mm' })).toBe('—');
  });
});

describe('tabela de medidas', () => {
  it('monta antes e depois com os pares gravados na própria candidata de ajuste', () => {
    const rows = measurementRows(SCALE, {});
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));

    expect(byKey.targetHeight).toMatchObject({ label: 'Altura do alvo', before: 160, after: 144, delta: -16, unit: 'mm', known: true });
    expect(byKey.targetHeight!.deltaPct).toBeCloseTo(-10, 6);
    expect(byKey.targetHeightQa).toMatchObject({ before: 160, after: 144.0004 });
    expect(byKey.targetTriangles).toMatchObject({ before: 1840, after: 1840, delta: 0 });
    expect(byKey.targetVertices).toMatchObject({ before: 960, after: 960 });
    // Medidas sem "antes": o pedido e o que o QA mediu.
    expect(byKey.factor).toMatchObject({ label: 'Fator pedido', before: null, after: 0.9, delta: null });
    expect(byKey.anchorErrorMm).toMatchObject({ label: 'Deslocamento do apoio', before: null, after: 0.0003 });
    // As chaves consumidas pelos pares não reaparecem soltas.
    expect(rows.map((r) => r.key)).not.toContain('beforeHeightMm');
    expect(rows.every((r) => r.known)).toBe(true);
    expect(rows[0]!.key).toBe('targetHeight');
  });

  it('não compara o fator pedido com o fator de um trabalho anterior', () => {
    const rows = measurementRows({ factor: 0.9 }, { factor: 0.95 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'factor', before: null, after: 0.9 });
  });

  it('na criação usa a ficha como referência e a base só para a mesma chave', () => {
    const rows = measurementRows({ heightMm: 160.2, spanMm: 101.5, triangles: 2864, slots: 5 }, { triangles: 2000 }, { heightMm: 160, spanMm: 102 });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.heightMm).toMatchObject({ label: 'Altura', before: 160, after: 160.2 });
    expect(byKey.heightMm!.delta).toBeCloseTo(0.2, 6);
    expect(byKey.spanMm).toMatchObject({ label: 'Vão entre as pontas', before: 102, after: 101.5 });
    expect(byKey.triangles).toMatchObject({ before: 2000, after: 2864 });
    expect(byKey.slots).toMatchObject({ before: null, after: 5 });
  });

  it('mostra chave desconhecida com o próprio nome, sem inventar rótulo nem unidade', () => {
    const rows = measurementRows({ height_mm: 162, novaMedida: 3 }, { height_mm: 180 });
    expect(rows).toEqual([
      expect.objectContaining({ key: 'height_mm', label: 'height_mm', known: false, before: 180, after: 162, unit: 'plain' }),
      expect.objectContaining({ key: 'novaMedida', label: 'novaMedida', known: false, before: null, after: 3 }),
    ]);
  });

  it('ignora valores que não são números finitos', () => {
    expect(measurementRows({ heightMm: Number.NaN, triangles: Number.POSITIVE_INFINITY })).toEqual([]);
  });

  it('nomeia as ilhas da malha de entrega: como exportada e com os vértices coincidentes unidos', () => {
    const byKey = Object.fromEntries(measurementRows({ components: 5, componentsWelded: 3 }).map((r) => [r.key, r]));
    expect(byKey.components).toMatchObject({ label: 'Partes separadas na entrega', unit: 'count', after: 5 });
    expect(byKey.componentsWelded).toMatchObject({ label: 'Partes separadas com vértices coincidentes unidos', unit: 'count', after: 3 });
  });
});

describe('de onde veio cada valor', () => {
  it('traduz as origens do núcleo e mantém a origem crua quando não conhece', () => {
    expect(sourceLabel('ficha')).toBe('Ficha aprovada');
    expect(sourceLabel('amostra')).toBe('Amostra de cor da imagem');
    expect(sourceLabel('estimado')).toBe('Estimado pelo estúdio');
    expect(sourceLabel('receita')).toBe('Receita do estúdio');
    expect(sourceLabel('pedido')).toBe('Pedido ao Gestor');
    expect(sourceLabel('cena')).toBe('Cena inspecionada');
    expect(sourceLabel('fonte_nova')).toBe('fonte_nova');
    expect(sourceLabel('')).toBe('—');
    expect(isEstimated('estimado')).toBe(true);
    expect(isEstimated('ficha')).toBe(false);
  });

  it('traduz os parâmetros conhecidos e mantém os demais', () => {
    expect(paramLabel('heightMm')).toBe('Altura');
    expect(paramLabel('materials.leather')).toBe('Cor do couro');
    expect(paramLabel('gripRadiusMm')).toBe('Raio da empunhadura');
    expect(paramLabel('fator de escala')).toBe('Fator de escala');
    expect(paramLabel('parametroNovo')).toBe('parametroNovo');
  });
});

describe('apoio', () => {
  it('é sempre descrito como ponto de referência, sem afirmar encaixe na mão', () => {
    const texts = [anchorText({ kind: 'object', name: 'Empunhadura' }), anchorText({ kind: 'world', pointMm: [12, -4.5, 310], label: 'Pega' }), anchorText(null)];
    expect(texts[0]).toBe('Ponto de referência “Empunhadura”');
    expect(texts[1]).toBe('Ponto de referência “Pega” em X 12,00 · Y -4,50 · Z 310,00 mm');
    expect(texts[2]).toBe('Sem apoio definido');
    for (const text of texts) expect(text.toLowerCase()).not.toMatch(/mão|encaix|verificad/);
  });

  it('formata as dimensões do objeto inspecionado', () => {
    expect(dimensionsText([96, 24, 180])).toBe('96,0 × 24,0 × 180,0 mm');
  });
});

describe('seleções sobre o snapshot', () => {
  const snap = snapshot('p1', 1, {
    revisions: [revision('r1', { version: 1, kind: 'baseline', workId: null }), revision('r3', { version: 3 }), revision('r2', { version: 2 }), revision('x1', { assetId: 'a2', version: 9 })],
    works: [
      work('w-old', { createdAt: '2026-12-20T10:00:00Z' }),
      work('w-new', { createdAt: '2026-12-22T10:00:00Z', jobIds: ['j2', 'j1'] }),
      work('w-concept', { kind: 'concept' }),
      work('w-other', { assetId: 'a2' }),
    ],
    jobs: [job('j1', { workId: 'w-new' }), job('j2', { workId: 'w-new' }), job('j3', { workId: 'w-new' }), job('j9', { workId: 'w-old' })],
  });

  it('lista as versões da peça da mais nova para a mais antiga', () => {
    expect(assetRevisions(snap, 'a1').map((r) => r.id)).toEqual(['r3', 'r2', 'r1']);
    expect(assetRevisions(snap, null)).toEqual([]);
    expect(assetRevisions(null, 'a1')).toEqual([]);
  });

  it('lista só os trabalhos de modelagem da peça, do mais recente para o mais antigo', () => {
    expect(assetWorks(snap, 'a1').map((w) => w.id)).toEqual(['w-new', 'w-old']);
  });

  it('mantém a ordem da fila do trabalho e acrescenta etapas ainda não listadas', () => {
    const target = snap.works.find((w) => w.id === 'w-new')!;
    expect(workJobs(snap, target).map((j) => j.id)).toEqual(['j2', 'j1', 'j3']);
  });

  it('lê o primeiro texto de uma consulta de rota', () => {
    expect(queryText('w1')).toBe('w1');
    expect(queryText(['w2', 'w3'])).toBe('w2');
    expect(queryText('')).toBeNull();
    expect(queryText(undefined)).toBeNull();
    expect(queryText([null])).toBeNull();
  });
});

describe('objetos da cena inspecionada', () => {
  const object = (name: string, parent: string | null): InspectedObject => ({ name, type: 'MESH', parent, editable: true, reasons: [], materials: [], triangles: 12, vertices: 8, dimensionsMm: [1, 2, 3], thumbDigest: null, role: 'candidate' });

  it('mostra cada pai seguido dos filhos, na ordem da inspeção', () => {
    const tree = objectTree([object('Elástico', 'Estilingue'), object('Gnomo', null), object('Estilingue', null), object('Bolsa', 'Elástico')]);
    expect(tree.map((item) => `${item.depth}:${item.object.name}`)).toEqual(['0:Gnomo', '0:Estilingue', '1:Elástico', '2:Bolsa']);
  });

  it('não some com objeto de pai ausente nem com parentesco em ciclo', () => {
    const tree = objectTree([object('Solto', 'Fora da cena'), object('A', 'B'), object('B', 'A')]);
    expect(tree.map((item) => item.object.name).sort()).toEqual(['A', 'B', 'Solto']);
    expect(tree.find((item) => item.object.name === 'Solto')?.depth).toBe(0);
  });
});

describe('apoio por ponto em milímetros', () => {
  it('lê número com vírgula ou ponto e recusa texto', () => {
    expect(parseMm('12,5')).toBe(12.5);
    expect(parseMm(' -4.25 ')).toBe(-4.25);
    expect(parseMm('−3')).toBe(-3);
    expect(parseMm('0')).toBe(0);
    for (const bad of ['', '  ', 'abc', '1,2,3', '1e3', '12mm', '99999999']) expect(parseMm(bad)).toBeNull();
  });

  it('só monta o apoio com três coordenadas e um nome', () => {
    expect(worldAnchor(['12,5', '-4', '310'], ' Pega ')).toEqual({ anchor: { kind: 'world', pointMm: [12.5, -4, 310], label: 'Pega' }, reason: null });
    expect(worldAnchor(['12,5', '', '310'], 'Pega')).toEqual({ anchor: null, reason: 'Informe X, Y e Z em milímetros, só com números.' });
    expect(worldAnchor(['1', '2', '3'], '  ')).toEqual({ anchor: null, reason: 'Dê um nome ao ponto de referência.' });
  });

  it('compara dois apoios pelo lugar e pelo nome', () => {
    expect(sameAnchor({ kind: 'object', name: 'Empunhadura' }, { kind: 'object', name: 'Empunhadura' })).toBe(true);
    expect(sameAnchor({ kind: 'object', name: 'Empunhadura' }, { kind: 'object', name: 'Apoio' })).toBe(false);
    expect(sameAnchor({ kind: 'world', pointMm: [1, 2, 3], label: 'P' }, { kind: 'world', pointMm: [1, 2, 3], label: 'P' })).toBe(true);
    expect(sameAnchor({ kind: 'world', pointMm: [1, 2, 3], label: 'P' }, { kind: 'world', pointMm: [1, 2, 3.5], label: 'P' })).toBe(false);
    expect(sameAnchor({ kind: 'world', pointMm: [1, 2, 3], label: 'P' }, { kind: 'object', name: 'P' })).toBe(false);
    expect(sameAnchor(null, null)).toBe(true);
    expect(sameAnchor(null, { kind: 'object', name: 'P' })).toBe(false);
  });
});

describe('iniciar modelagem', () => {
  const approved = sheet('s1');
  const ready = asset('a1', { head: { activeSheetId: 's1', approvedRevisionId: null, versionCounter: 0, lockVersion: 1 } });
  const plan = (sheetId: string) => ({ reference: { sheetId, conceptId: 'c1', baseRevisionId: null, sourceDigest: null } }) as PlanView;

  it('libera quando há ficha aprovada e ativa, completa, sem construção aberta', () => {
    expect(startModelReason(ready, approved, [])).toBeNull();
    // Construção já encerrada ou de outra ficha não bloqueia.
    expect(startModelReason(ready, approved, [work('w1', { kind: 'create', state: 'approved', plan: plan('s1') }), work('w2', { kind: 'create', state: 'running', plan: plan('s0') })])).toBeNull();
    expect(startModelReason(ready, approved, [work('w3', { kind: 'scale', state: 'running', plan: plan('s1') })])).toBeNull();
  });

  it('explica cada impedimento na ordem em que o núcleo confere', () => {
    expect(startModelReason(ready, null, [])).toBe('Esta peça ainda não tem ficha aprovada. Aprove um conceito em Arte.');
    expect(startModelReason(asset('a1', { family: 'generic', head: ready.head }), approved, [])).toMatch(/só constrói a família estilingue/);
    expect(startModelReason(ready, sheet('s1', { payload: { ...approved.payload, recipe: null } }), [])).toMatch(/só constrói a família estilingue/);
    expect(startModelReason(ready, sheet('s1', { state: 'draft' }), [])).toBe('A Modelagem só recebe a ficha aprovada e ativa desta peça.');
    expect(startModelReason(ready, sheet('s2'), [])).toBe('A Modelagem só recebe a ficha aprovada e ativa desta peça.');
    expect(startModelReason(ready, sheet('s1', { packageHash: null }), [])).toBe('A Modelagem só recebe a ficha aprovada e ativa desta peça.');
    expect(startModelReason(ready, sheet('s1', { missing: [{ code: 'height', message: 'Falta a altura.' }] }), [])).toBe('A ficha aprovada está incompleta.');
    expect(startModelReason(ready, sheet('s1', { derived: null }), [])).toBe('A ficha aprovada está incompleta.');
  });

  it('bloqueia enquanto houver construção aberta a partir da mesma ficha', () => {
    for (const state of ['ready', 'running', 'validating', 'in_review', 'qa_failed', 'failed', 'interrupted'] as const) {
      expect(startModelReason(ready, approved, [work('w1', { kind: 'create', state, plan: plan('s1') })])).toBe('A construção a partir desta ficha já está em andamento ou aguardando a sua decisão.');
    }
    for (const state of ['approved', 'rejected', 'cancelled', 'stale'] as const) {
      expect(startModelReason(ready, approved, [work('w1', { kind: 'create', state, plan: plan('s1') })])).toBeNull();
    }
  });
});
