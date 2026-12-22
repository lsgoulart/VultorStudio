import { describe, expect, it } from 'vitest';
import type { SheetPayload } from '@/bridge/types';
import {
  approveBlockReason,
  approvedSheet,
  blankPayload,
  buildPayload,
  clonePayload,
  compareRows,
  derivedRows,
  payloadKey,
  payloadProblem,
  pointRows,
  saveTarget,
  seedPayload,
  sheetForConcept,
  sheetTone,
} from '@/features/art/sheet';
import { deriveSheet, joinParts, kitPayload, missingOf, validateShape } from './helpers/artCoreMirror';
import { sheet } from './helpers/artFactories';
import { asset } from './helpers/factories';

const FRAME = { width: 1000, height: 1000 };

describe('ficha: montagem do payload', () => {
  it('usa o quadro da imagem escolhida, a receita da família e a vista frontal', () => {
    const draft = kitPayload();
    draft.annotationFrame = { width: 1, height: 1 };
    draft.recipe = null;
    const built = buildPayload(draft, { width: 800, height: 1200 }, 'slingshot');
    expect(built.annotationFrame).toEqual({ width: 800, height: 1200 });
    expect(built.recipe).toBe('slingshot.v1');
    expect(built.view).toBe('front');
    expect(buildPayload(draft, FRAME, 'generic').recipe).toBeNull();
  });

  it('apara textos e descarta nota e característica vazias, mantendo o ponto da nota', () => {
    const draft = kitPayload();
    draft.preserve = ['  Forquilha em Y simétrica  ', '   ', ''];
    draft.notes = [
      { at: [0.5, 0.6], text: '  veio da madeira  ' },
      { at: [0.1, 0.1], text: '   ' },
      { at: null, text: 'geral' },
    ];
    draft.rights = '  Arte própria.  ';
    const built = buildPayload(draft, FRAME, 'slingshot');
    expect(built.preserve).toEqual(['Forquilha em Y simétrica']);
    expect(built.notes).toEqual([
      { at: [0.5, 0.6], text: 'veio da madeira' },
      { at: null, text: 'geral' },
    ]);
    expect(built.rights).toBe('Arte própria.');
  });

  it('leva marcos e cores como estão, com a origem de cada cor', () => {
    const built = buildPayload(kitPayload(), FRAME, 'slingshot');
    expect(built.points).toEqual(kitPayload().points);
    expect(built.materials.wood).toEqual({ color: '#99542D', source: 'amostra', at: [0.5, 0.6] });
    expect(built.materials.metal).toEqual({ color: '#B78648', source: 'manual', at: null });
  });

  it('altura vazia ou inválida vai como nula, nunca como zero', () => {
    const draft = kitPayload();
    draft.heightMm = Number.NaN;
    expect(buildPayload(draft, FRAME, 'slingshot').heightMm).toBeNull();
    draft.heightMm = null;
    expect(buildPayload(draft, FRAME, 'slingshot').heightMm).toBeNull();
  });

  it('o que a tela monta passa na validação de formato do núcleo', () => {
    expect(validateShape(buildPayload(kitPayload(), FRAME, 'slingshot'), 1000, 1000, true)).toBeNull();
    expect(validateShape(buildPayload(blankPayload({ width: 512, height: 768 }, 'generic'), { width: 512, height: 768 }, 'generic'), 512, 768, false)).toBeNull();
    // Quadro diferente do da imagem é recusado: por isso a tela sempre envia o da opção escolhida.
    expect(validateShape(buildPayload(kitPayload(), FRAME, 'slingshot'), 800, 1200, true)?.message).toContain('quadro de anotação');
  });

  it('a chave de comparação não depende da ordem das propriedades', () => {
    const a = buildPayload(kitPayload(), FRAME, 'slingshot');
    const b = JSON.parse(JSON.stringify(a)) as SheetPayload;
    b.points = { grip: a.points.grip, fork: a.points.fork, rightTip: a.points.rightTip, leftTip: a.points.leftTip, bottom: a.points.bottom, top: a.points.top };
    expect(payloadKey(b)).toBe(payloadKey(a));
    b.points.top = [0.5, 0.101];
    expect(payloadKey(b)).not.toBe(payloadKey(a));
  });

  it('aponta campo numérico vazio antes de enviar', () => {
    const draft = kitPayload();
    expect(payloadProblem(draft)).toBeNull();
    draft.heightMm = -3;
    expect(payloadProblem(draft)).toBe('A altura precisa ser um número maior que zero.');
    draft.heightMm = null;
    expect(payloadProblem(draft)).toBeNull();
    (draft.inferred as { gripRadiusMm: unknown }).gripRadiusMm = '';
    expect(payloadProblem(draft)).toBe('Preencha o raio estimado da pega.');
    draft.inferred.gripRadiusMm = 9;
    draft.budget.triangles = 4999.5;
    expect(payloadProblem(draft)).toBe('Preencha o orçamento de triângulos com um número inteiro.');
  });
});

describe('ficha: outra imagem da mesma peça', () => {
  it('leva o que é da peça e deixa para trás o que é da imagem', () => {
    const previous = kitPayload();
    previous.notes = [{ at: [0.5, 0.5], text: 'nó' }];
    const next = seedPayload({ width: 768, height: 768 }, 'slingshot', previous);
    expect(next.annotationFrame).toEqual({ width: 768, height: 768 });
    expect(next.heightMm).toBe(160);
    expect(next.inferred).toEqual({ gripRadiusMm: 9, pouchDepthMm: 7 });
    expect(next.preserve).toEqual(['Forquilha em Y simétrica']);
    expect(next.budget).toEqual({ triangles: 5000, slots: 5 });
    // Cores digitadas acompanham; amostras eram pixels da outra imagem.
    expect(Object.keys(next.materials).sort()).toEqual(['band', 'gem', 'metal']);
    expect(next.points).toEqual({});
    expect(next.notes).toEqual([]);
    expect(next.rights).toBe('');
  });

  it('sem ficha anterior começa em branco com os valores de partida do núcleo', () => {
    const blank = seedPayload(FRAME, 'slingshot', null);
    expect(blank).toEqual(blankPayload(FRAME, 'slingshot'));
    expect(blank.inferred).toEqual({ gripRadiusMm: 9, pouchDepthMm: 7 });
    expect(blank.budget).toEqual({ triangles: 5000, slots: 5 });
  });

  it('a cópia de edição não compartilha objetos com a ficha gravada', () => {
    const saved = kitPayload();
    const copy = clonePayload(saved);
    copy.points.top = [0.1, 0.1];
    copy.materials.wood!.color = '#000000';
    expect(saved.points.top).toEqual([0.5, 0.1]);
    expect(saved.materials.wood?.color).toBe('#99542D');
  });
});

describe('ficha: qual revisão a tela usa e para onde grava', () => {
  const draft = sheet('s2', kitPayload(), { revision: 2, state: 'draft', lockVersion: 3 });
  const approved = sheet('s1', kitPayload(), { revision: 1, state: 'approved', stateLabel: 'Aprovada', lockVersion: 2, approvedAt: '2026-12-22T11:00:00Z' });
  const old = sheet('s0', kitPayload(), { revision: 0, state: 'superseded', stateLabel: 'Substituída' });

  it('para a imagem escolhida vale o rascunho, depois a aprovada, depois a mais recente', () => {
    expect(sheetForConcept([old, approved, draft], 'a1', 'c1')?.id).toBe('s2');
    expect(sheetForConcept([old, approved], 'a1', 'c1')?.id).toBe('s1');
    expect(sheetForConcept([old], 'a1', 'c1')?.id).toBe('s0');
    expect(sheetForConcept([draft], 'a1', 'outra')).toBeNull();
    expect(sheetForConcept([draft], 'a2', 'c1')).toBeNull();
  });

  it('a revisão em vigor é a apontada pela peça', () => {
    const piece = asset('a1', { head: { activeSheetId: 's1', approvedRevisionId: null, versionCounter: 0, lockVersion: 1 } });
    expect(approvedSheet([old, approved, draft], piece)?.id).toBe('s1');
    expect(approvedSheet([old, draft], piece)).toBeNull();
  });

  it('rascunho é atualizado com a revisão lida por último', () => {
    expect(saveTarget(draft, 3)).toEqual({ sheetId: 's2', expectedRevision: 3 });
    // A tela manda o que ela leu, mesmo que a ficha já esteja em outra revisão: quem recusa é o núcleo.
    expect(saveTarget(draft, 1)).toEqual({ sheetId: 's2', expectedRevision: 1 });
  });

  it('ficha aprovada, substituída ou inexistente gera nova revisão', () => {
    expect(saveTarget(approved, 2)).toEqual({ sheetId: null, expectedRevision: 0 });
    expect(saveTarget(old, 0)).toEqual({ sheetId: null, expectedRevision: 0 });
    expect(saveTarget(null, 0)).toEqual({ sheetId: null, expectedRevision: 0 });
  });

  it('o tom acompanha o estado', () => {
    expect([sheetTone('draft'), sheetTone('approved'), sheetTone('superseded')]).toEqual(['review', 'ok', 'neutral']);
  });
});

describe('aprovação: habilitada só pelo que o núcleo devolve em missing', () => {
  const complete = sheet('s1', kitPayload());

  it('libera com rascunho gravado, sem pendências e sem edição pendente', () => {
    expect(complete.missing).toEqual([]);
    expect(approveBlockReason({ conceptReady: true, sheet: complete, dirty: false })).toBeNull();
  });

  it('mostra a primeira pendência e quantas mais existem', () => {
    const blank = sheet('s1', blankPayload(FRAME, 'slingshot'));
    expect(blank.missing.length).toBe(13);
    expect(approveBlockReason({ conceptReady: true, sheet: blank, dirty: false })).toBe('Declare origem e direitos de uso da imagem. Há mais 12 pendências na ficha.');

    const noRights = kitPayload();
    noRights.rights = '';
    expect(approveBlockReason({ conceptReady: true, sheet: sheet('s1', noRights), dirty: false })).toBe('Declare origem e direitos de uso da imagem.');

    const twoLeft = kitPayload();
    delete twoLeft.points.grip;
    delete twoLeft.materials.band;
    expect(approveBlockReason({ conceptReady: true, sheet: sheet('s1', twoLeft), dirty: false })).toBe('Marque o ponto “empunhadura” na imagem. Há mais 1 pendência na ficha.');
  });

  it('usa a mensagem do núcleo como veio, sem interpretar o código', () => {
    const odd = sheet('s1', kitPayload(), { missing: [{ code: 'regra_nova', message: 'Regra que a tela não conhece.' }] });
    expect(approveBlockReason({ conceptReady: true, sheet: odd, dirty: false })).toBe('Regra que a tela não conhece.');

    // Limite de construção da receita: o texto completo do núcleo, com a faixa permitida.
    const small = kitPayload();
    small.heightMm = 60;
    expect(approveBlockReason({ conceptReady: true, sheet: sheet('s1', small), dirty: false })).toBe(
      'O raio estimado da pega (9,0 mm) não serve para 60,0 mm de altura. Use um valor entre 1,2 e 6,6 mm.',
    );
  });

  it('pede para salvar antes: sem ficha gravada ou com edição pendente', () => {
    expect(approveBlockReason({ conceptReady: true, sheet: null, dirty: false })).toBe('Salve a ficha desta opção para o estúdio conferir as pendências.');
    expect(approveBlockReason({ conceptReady: true, sheet: complete, dirty: true })).toBe('Há alterações não salvas na ficha. Salve antes de aprovar.');
  });

  it('não aprova opção sem imagem, revisão já aprovada nem revisão substituída', () => {
    expect(approveBlockReason({ conceptReady: false, sheet: complete, dirty: false })).toBe('Escolha uma opção disponível para marcar e aprovar.');
    const approved = sheet('s1', kitPayload(), { state: 'approved' });
    expect(approveBlockReason({ conceptReady: true, sheet: approved, dirty: false })).toContain('já está aprovada');
    expect(approveBlockReason({ conceptReady: true, sheet: approved, dirty: true })).toBe('Há alterações não salvas na ficha. Salve antes de aprovar.');
    const superseded = sheet('s1', kitPayload(), { state: 'superseded' });
    expect(approveBlockReason({ conceptReady: true, sheet: superseded, dirty: false })).toContain('substituída');
  });

  it('peça fora da família estilingue só depende dos direitos', () => {
    const generic = buildPayload(blankPayload(FRAME, 'generic'), FRAME, 'generic');
    expect(missingOf(generic).map((item) => item.code)).toEqual(['rights_missing']);
    generic.rights = 'Arte própria.';
    expect(approveBlockReason({ conceptReady: true, sheet: sheet('s1', generic), dirty: false })).toBeNull();
  });
});

describe('medidas: a tela mostra o que o núcleo calculou', () => {
  it('ficha de referência do kit: 0,2 mm/px e vão de 102,0 mm', () => {
    const derived = deriveSheet(kitPayload());
    expect(derived?.mmPerPx).toBeCloseTo(0.2, 12);
    expect(derived?.spanMm).toBeCloseTo(102, 9);
    expect(derived?.pointsMm.grip).toEqual([0, 0]);
    expect(derived?.pointsMm.top[1]).toBeCloseTo(120, 9);
    expect(derived?.pointsMm.bottom[1]).toBeCloseTo(-40, 9);
    expect(derivedRows(sheet('s1', kitPayload()))).toEqual([
      { label: 'Altura informada', value: '160,0 mm' },
      { label: 'Escala da imagem', value: '0,2 mm/px' },
      { label: 'Vão entre as pontas', value: '102,0 mm' },
    ]);
  });

  it('segunda ficha de referência: vão de 114,24 mm', () => {
    const second = kitPayload();
    second.points.leftTip = [0.2144, 0.15];
    second.points.rightTip = [0.7856, 0.15];
    expect(deriveSheet(second)?.spanMm).toBeCloseTo(114.24, 9);
    expect(derivedRows(sheet('s1', second))[2]).toEqual({ label: 'Vão entre as pontas', value: '114,2 mm' });
  });

  it('imagem não quadrada usa os pixels intrínsecos', () => {
    const tall = kitPayload();
    tall.annotationFrame = { width: 800, height: 1200 };
    tall.points.leftTip = [0.25, 0.15];
    tall.points.rightTip = [0.75, 0.15];
    const derived = deriveSheet(tall);
    expect(derived?.mmPerPx).toBeCloseTo(160 / 960, 12);
    expect(derived?.spanMm).toBeCloseTo((400 * 160) / 960, 9);
    expect(derivedRows(sheet('s1', tall))[1]?.value).toBe('0,1667 mm/px');
  });

  it('sem medidas do núcleo a tela não inventa valor', () => {
    const partial = kitPayload();
    delete partial.points.grip;
    expect(deriveSheet(partial)).toBeNull();
    expect(derivedRows(sheet('s1', partial))).toEqual([]);
    expect(pointRows(sheet('s1', partial))).toEqual([]);
    expect(derivedRows(null)).toEqual([]);
  });

  it('lista os marcos em mm a partir da empunhadura', () => {
    const rows = pointRows(sheet('s1', kitPayload()));
    expect(rows.map((row) => row.key)).toEqual(['top', 'bottom', 'leftTip', 'rightTip', 'fork', 'grip']);
    expect(rows[0]).toEqual({ key: 'top', label: 'Topo', x: '0,0', y: '120,0' });
    expect(rows[2]).toEqual({ key: 'leftTip', label: 'Ponta esquerda', x: '-51,0', y: '110,0' });
  });

  it('antes de confirmar, compara a revisão em vigor com a nova', () => {
    const before = sheet('s1', kitPayload(), { state: 'approved' });
    const changed = kitPayload();
    changed.heightMm = 179.2;
    changed.materials.leather = { color: '#255EA2', source: 'manual', at: null };
    const rows = compareRows(before, sheet('s2', changed, { revision: 2 }));
    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row]));
    expect(byLabel.Altura).toEqual({ label: 'Altura', previous: '160,0 mm', next: '179,2 mm', changed: true });
    expect(byLabel['Escala da imagem']).toMatchObject({ previous: '0,2 mm/px', next: '0,224 mm/px', changed: true });
    expect(byLabel['Vão entre as pontas']).toMatchObject({ previous: '102,0 mm', next: '114,2 mm', changed: true });
    expect(byLabel['Cor · Couro']).toMatchObject({ previous: '#673721', next: '#255EA2', changed: true });
    expect(byLabel['Cor · Madeira']).toMatchObject({ previous: '#99542D', next: '#99542D', changed: false });
    expect(byLabel['Raio da pega (estimado)']).toMatchObject({ next: '9,0 mm', changed: false });
    // Sem revisão anterior nada aparece como mudança.
    expect(compareRows(null, sheet('s2', changed)).every((row) => row.previous === '—' && !row.changed)).toBe(true);
  });
});

describe('espelho das regras do núcleo usado pela ponte de teste', () => {
  it('lista toda pendência da ficha em branco, na ordem do núcleo', () => {
    const missing = missingOf(blankPayload({ width: 512, height: 512 }, 'slingshot'));
    expect(missing[0]?.code).toBe('rights_missing');
    expect(missing.filter((item) => item.code === 'point_missing')).toHaveLength(6);
    expect(missing.filter((item) => item.code === 'material_missing')).toHaveLength(5);
    expect(missing.some((item) => item.code === 'height_missing')).toBe(true);
    expect(missingOf(kitPayload())).toEqual([]);
  });

  it('recusa altura fora da faixa, ordem trocada e vão impraticável', () => {
    const low = kitPayload();
    low.heightMm = 20;
    expect(missingOf(low).map((item) => item.code)).toContain('height_out_of_range');

    const flipped = kitPayload();
    flipped.points.leftTip = [0.755, 0.15];
    flipped.points.rightTip = [0.245, 0.15];
    expect(missingOf(flipped).map((item) => item.message)).toContain('A ponta esquerda precisa ficar à esquerda da ponta direita.');

    const narrow = kitPayload();
    narrow.points.leftTip = [0.49, 0.15];
    narrow.points.rightTip = [0.51, 0.15];
    expect(missingOf(narrow).map((item) => item.code)).toContain('span_impractical');
  });

  it('barra os limites de construção da receita antes da aprovação, com o motivo e a faixa', () => {
    const has = (payload: SheetPayload, code: string, text: string) => missingOf(payload).some((item) => item.code === code && item.message.includes(text));

    const small = kitPayload();
    small.heightMm = 60;
    expect(missingOf(small)).toEqual([{ code: 'inferred_impractical', message: 'O raio estimado da pega (9,0 mm) não serve para 60,0 mm de altura. Use um valor entre 1,2 e 6,6 mm.' }]);

    // 32 mm de vão passa da regra geral (24 mm) e fica abaixo do que dois braços pedem (34,8 mm).
    const tight = kitPayload();
    tight.points.leftTip = [0.42, 0.15];
    tight.points.rightTip = [0.58, 0.15];
    expect(has(tight, 'span_impractical', '34,8 mm')).toBe(true);

    const fewSlots = kitPayload();
    fewSlots.budget.slots = 4;
    expect(has(fewSlots, 'budget_unreachable', '5 materiais')).toBe(true);

    const tipNearTop = kitPayload();
    tipNearTop.points.leftTip = [0.245, 0.11];
    expect(has(tipNearTop, 'order_invalid', 'acima das pontas')).toBe(true);

    const tipAboveTop = kitPayload();
    tipAboveTop.points.rightTip = [0.755, 0.05];
    expect(has(tipAboveTop, 'order_invalid', 'abaixo do topo')).toBe(true);

    const forkAside = kitPayload();
    forkAside.points.fork = [0.8, 0.55];
    expect(has(forkAside, 'order_invalid', 'entre as duas pontas')).toBe(true);

    const lowTip = kitPayload();
    lowTip.points.leftTip = [0.245, 0.5];
    expect(has(lowTip, 'span_impractical', 'acima da bifurcação')).toBe(true);

    const deepPouch = kitPayload();
    deepPouch.inferred.pouchDepthMm = 40;
    expect(has(deepPouch, 'inferred_impractical', 'bolsa')).toBe(true);

    const shortHandle = kitPayload();
    shortHandle.points.fork = [0.5, 0.8];
    shortHandle.points.grip = [0.5, 0.85];
    expect(has(shortHandle, 'inferred_impractical', 'cabo de 20,0 mm')).toBe(true);

    // Nos limites exatos a ficha continua liberada.
    const edge = kitPayload();
    edge.inferred.gripRadiusMm = 0.11 * 160;
    edge.points.leftTip = [0.1, 0.15];
    edge.points.rightTip = [0.9, 0.15];
    expect(missingOf(edge).every((item) => !item.message.includes('raio estimado da pega ('))).toBe(true);

    // Uma casa decimal como o núcleo escreve: no meio exato (1,25) vale o dígito par.
    const tie = kitPayload();
    tie.heightMm = 62.5;
    expect(missingOf(tie)[0]?.message).toBe('O raio estimado da pega (9,0 mm) não serve para 62,5 mm de altura. Use um valor entre 1,2 e 6,9 mm.');
  });

  it('os limites de construção só entram quando o resto da ficha está em ordem', () => {
    const noRights = kitPayload();
    noRights.heightMm = 60;
    noRights.rights = '';
    expect(missingOf(noRights).map((item) => item.code)).toEqual(['rights_missing']);
  });

  it('monta o texto efetivo como o núcleo: apara, tira a pontuação final e não repete', () => {
    expect(joinParts(['estilingue de madeira.', ' low poly, pintado à mão; '])).toBe('estilingue de madeira, low poly, pintado à mão');
    expect(joinParts(['borrado', '', 'borrado'])).toBe('borrado');
    expect(joinParts(['', '  '])).toBe('');
  });
});
