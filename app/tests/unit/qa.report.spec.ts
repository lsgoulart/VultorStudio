import { describe, expect, it } from 'vitest';
import { checkHeadline, failedChecks, formatCheckNumber, inconclusiveChecks, isTechnicalFailure, latestRun, pickQaRevision, qaHistory, revalidateGate, runSummary, withUnit } from '@/features/qa/report';
import { snapshot, studioError } from './helpers/factories';
import { qaCheck, qaRun, revision, work } from './helpers/review.factories';

/** Laudo do cenário B02: escala certa, apoio deslocado 8 mm com limite de 2 mm. */
function b02Run() {
  return qaRun('q-b02', {
    verdict: 'fail',
    verdictLabel: 'Reprovado',
    checks: [
      qaCheck('scale.ratio', { label: 'Escala alvo', expected: 0.9, measured: 0.9, unit: 'razão', limit: 0.01 }),
      qaCheck('anchor.displacement', {
        label: 'Deslocamento do apoio',
        expected: 0,
        measured: 8,
        unit: 'mm',
        limit: 2,
        verdict: 'fail',
        verdictLabel: 'Reprovado',
        evidence: 'Posição do apoio antes e depois.',
        action: 'Corrigir e revalidar a partir da base intacta.',
      }),
      qaCheck('materials.preserved', { label: 'Materiais preservados', expected: 0, measured: 0, unit: 'diferenças', limit: 0 }),
    ],
  });
}

describe('números do laudo', () => {
  it('formata conforme a unidade da regra', () => {
    expect(formatCheckNumber(8, 'mm')).toBe('8,00');
    expect(formatCheckNumber(0.9, 'razão')).toBe('0,90');
    expect(formatCheckNumber(0.8951, 'razão')).toBe('0,8951');
    expect(formatCheckNumber(2864, 'triângulos')).toBe('2.864');
    expect(formatCheckNumber(1.5, '/255')).toBe('1,50');
    expect(formatCheckNumber(null, 'mm')).toBe('—');
    expect(formatCheckNumber(Number.NaN, 'mm')).toBe('—');
  });

  it('junta número e unidade', () => {
    expect(withUnit(8, 'mm')).toBe('8,00 mm');
    expect(withUnit(2, 'mm')).toBe('2,00 mm');
    expect(withUnit(3, '/255')).toBe('3/255');
    expect(withUnit(2, 'defeitos')).toBe('2 defeitos');
    expect(withUnit(null, 'mm')).toBe('—');
    expect(withUnit(4, '')).toBe('4');
  });
});

describe('regra reprovada em destaque', () => {
  it('mostra o número medido e o limite da regra que falhou', () => {
    const run = b02Run();
    const failed = failedChecks(run);
    expect(failed.map((c) => c.ruleId)).toEqual(['anchor.displacement']);
    expect(checkHeadline(failed[0]!)).toBe('Deslocamento do apoio: medido 8,00 mm · limite 2,00 mm · esperado 0,00 mm');
  });

  it('omite limite e esperado quando o núcleo não informa', () => {
    expect(checkHeadline(qaCheck('x', { label: 'Regra nova', measured: 3, unit: 'defeitos', limit: null, expected: null }))).toBe('Regra nova: medido 3 defeitos');
  });

  it('põe as obrigatórias antes das opcionais e separa as inconclusivas', () => {
    const run = qaRun('q', {
      verdict: 'fail',
      checks: [
        qaCheck('a', { verdict: 'fail', mandatory: false }),
        qaCheck('b', { verdict: 'inconclusive' }),
        qaCheck('c', { verdict: 'fail', mandatory: true }),
        qaCheck('d'),
      ],
    });
    expect(failedChecks(run).map((c) => c.ruleId)).toEqual(['c', 'a']);
    expect(inconclusiveChecks(run).map((c) => c.ruleId)).toEqual(['b']);
    expect(failedChecks(null)).toEqual([]);
    expect(inconclusiveChecks(undefined)).toEqual([]);
  });
});

describe('resumo do laudo', () => {
  it('conta o que passou, reprovou e ficou inconclusivo', () => {
    expect(runSummary(b02Run())).toBe('2 de 3 verificações passaram · 1 reprovada');
    expect(runSummary(qaRun('ok', { checks: [qaCheck('a'), qaCheck('b')] }))).toBe('2 de 2 verificações passaram');
    expect(runSummary(qaRun('one', { checks: [qaCheck('a', { verdict: 'inconclusive' })] }))).toBe('0 de 1 verificação passou · 1 inconclusiva');
    expect(runSummary(qaRun('none', { checks: [] }))).toBe('O laudo não traz verificações.');
  });

  it('trata falha técnica como coisa distinta de reprovação', () => {
    const technical = qaRun('err', { verdict: 'error', verdictLabel: 'Falha técnica', checks: [], error: studioError('qa_worker_failed') });
    expect(isTechnicalFailure(technical)).toBe(true);
    expect(isTechnicalFailure(b02Run())).toBe(false);
    expect(isTechnicalFailure(null)).toBe(false);
    expect(runSummary(technical)).toBe('Falha técnica: a candidata não foi avaliada.');
    expect(failedChecks(technical)).toEqual([]);
  });
});

describe('histórico e escolha da versão', () => {
  const snap = snapshot('p1', 1, {
    works: [work('w1', { currentRevisionId: 'r4' }), work('w0', { currentRevisionId: 'r2' })],
    revisions: [
      revision('r1', { version: 1, kind: 'baseline', workId: null, state: 'approved' }),
      revision('r2', { version: 2, workId: 'w0', state: 'approved', latestQaRunId: 'q-r2' }),
      revision('r3', { version: 3, workId: 'w1', state: 'qa_failed', latestQaRunId: 'q-r3b' }),
      revision('r4', { version: 4, workId: 'w1', state: 'in_review', latestQaRunId: 'q-r4' }),
      revision('z1', { assetId: 'a2', version: 1, workId: 'w9', latestQaRunId: 'q-z' }),
    ],
    qaRuns: [
      qaRun('q-r2', { revisionId: 'r2', createdAt: '2026-12-20T10:00:00Z' }),
      qaRun('q-r3a', { revisionId: 'r3', attempt: 1, verdict: 'error', createdAt: '2026-12-22T10:01:00Z' }),
      qaRun('q-r3b', { revisionId: 'r3', attempt: 2, verdict: 'fail', createdAt: '2026-12-22T10:02:00Z' }),
      qaRun('q-r4', { revisionId: 'r4', attempt: 1, createdAt: '2026-12-22T10:05:00Z' }),
      qaRun('q-z', { revisionId: 'z1' }),
    ],
  });
  const byId = (id: string) => snap.revisions.find((r) => r.id === id)!;

  it('reúne os laudos de todas as tentativas do mesmo trabalho, do mais recente para o mais antigo', () => {
    expect(qaHistory(snap, byId('r4')).map((e) => [e.run.id, e.revision.id])).toEqual([
      ['q-r4', 'r4'],
      ['q-r3b', 'r3'],
      ['q-r3a', 'r3'],
    ]);
    expect(qaHistory(snap, byId('r2')).map((e) => e.run.id)).toEqual(['q-r2']);
    expect(qaHistory(snap, null)).toEqual([]);
  });

  it('acha o laudo mais recente da versão', () => {
    expect(latestRun(snap, byId('r3'))?.id).toBe('q-r3b');
    expect(latestRun(snap, byId('r1'))).toBeNull();
    // Sem ponteiro do núcleo, vale o mais novo pela data.
    expect(latestRun(snap, { ...byId('r3'), latestQaRunId: null })?.id).toBe('q-r3b');
  });

  it('escolhe a versão pedida, depois a atual do trabalho, depois a mais nova produzida', () => {
    expect(pickQaRevision(snap, 'a1', { revisionId: 'r3' })?.id).toBe('r3');
    expect(pickQaRevision(snap, 'a1', { workId: 'w0' })?.id).toBe('r2');
    expect(pickQaRevision(snap, 'a1')?.id).toBe('r4');
    // Versão de outra peça não vale para esta.
    expect(pickQaRevision(snap, 'a1', { revisionId: 'z1' })?.id).toBe('r4');
    expect(pickQaRevision(snap, 'a9')).toBeNull();
    expect(pickQaRevision(null, 'a1')).toBeNull();
  });

  it('cai na versão inicial quando a peça só tem ela', () => {
    const only = snapshot('p1', 1, { revisions: [revision('r1', { version: 1, kind: 'baseline', workId: null })] });
    expect(pickQaRevision(only, 'a1')?.id).toBe('r1');
  });
});

describe('revalidar', () => {
  it('aceita os estados que o núcleo aceita verificar', () => {
    for (const state of ['candidate', 'qa_failed', 'qa_error', 'in_review'] as const) {
      expect(revalidateGate(revision('r2', { state }), false)).toEqual({ enabled: true, reason: null });
    }
  });

  it('explica por que não dá para verificar agora', () => {
    expect(revalidateGate(revision('r2', { state: 'in_review' }), true)).toEqual({ enabled: false, reason: 'A verificação desta versão está em andamento.' });
    for (const [state, stateLabel] of [
      ['approved', 'Aprovada'],
      ['rejected', 'Rejeitada'],
      ['stale', 'Desatualizada'],
      ['building', 'Em construção'],
    ] as const) {
      expect(revalidateGate(revision('r2', { state, stateLabel }), false)).toEqual({ enabled: false, reason: `Esta versão está em “${stateLabel}” e não pode ser verificada agora.` });
    }
  });
});
