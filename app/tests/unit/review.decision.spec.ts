import { describe, expect, it } from 'vitest';
import type { RevisionState } from '@/bridge/types';
import { acknowledgeGate, approveGate, decisionGate, isReadOnly, lastDecision, stateNote } from '@/features/review/decision';
import { decisionView, revision } from './helpers/review.factories';

const ALL_STATES: RevisionState[] = ['building', 'candidate', 'qa_failed', 'qa_error', 'in_review', 'approved', 'rejected', 'changes_requested', 'stale', 'failed', 'cancelled'];

describe('"Aprovar versão" segue o núcleo', () => {
  it('habilita só com canApprove', () => {
    expect(approveGate(revision('r2', { canApprove: true }))).toEqual({ enabled: true, reason: null });
    // Em revisão, mas o núcleo ainda não liberou: a tela não decide sozinha.
    const waiting = approveGate(revision('r2', { state: 'in_review', canApprove: false, blockers: [] }));
    expect(waiting.enabled).toBe(false);
    expect(waiting.reason).toBe('O núcleo ainda não liberou esta versão para aprovação.');
  });

  it('explica com as pendências que o núcleo devolveu', () => {
    const blockers = ['Aviso ainda não reconhecido: O apoio medido é um ponto de referência.', 'O laudo foi feito com outro conjunto de regras.'];
    expect(approveGate(revision('r2', { canApprove: false, blockers }))).toEqual({ enabled: false, reason: blockers.join(' ') });
  });

  it('não habilita por estado: reprovada pelo QA continua bloqueada', () => {
    const blocker = 'Vega reprovou esta versão. A aprovação fica bloqueada até uma verificação aprovada.';
    expect(approveGate(revision('r3', { state: 'qa_failed', canApprove: false, blockers: [blocker] }))).toEqual({ enabled: false, reason: blocker });
    const noBlockers = approveGate(revision('r3', { state: 'qa_failed', canApprove: false, blockers: [] }));
    expect(noBlockers.enabled).toBe(false);
    expect(noBlockers.reason).toMatch(/QA reprovou/);
  });
});

describe('o que cada estado ainda aceita', () => {
  it('pedir ajuste e rejeitar valem em revisão, reprovada pelo QA e com falha técnica no QA', () => {
    const open: RevisionState[] = ['in_review', 'qa_failed', 'qa_error'];
    for (const state of ALL_STATES) {
      const item = revision('r2', { state });
      const gate = decisionGate(item);
      expect(gate.enabled, state).toBe(open.includes(state));
      expect(isReadOnly(item), state).toBe(!open.includes(state));
      if (!gate.enabled) expect(gate.reason, state).toBeTruthy();
    }
  });

  it('reconhecer aviso vale enquanto a versão ainda pode chegar à decisão', () => {
    const open: RevisionState[] = ['candidate', 'in_review', 'qa_failed', 'qa_error'];
    for (const state of ALL_STATES) {
      const gate = acknowledgeGate(revision('r2', { state }));
      expect(gate.enabled, state).toBe(open.includes(state));
      if (!gate.enabled) expect(gate.reason, state).toBeTruthy();
    }
  });

  it('só a versão em revisão fica sem nota de estado', () => {
    for (const state of ALL_STATES) {
      const note = stateNote(revision('r2', { state }));
      if (state === 'in_review') expect(note).toBeNull();
      else expect(note, state).toBeTruthy();
    }
  });

  it('usa o motivo do núcleo para a versão desatualizada', () => {
    const reason = 'Outra versão desta peça foi aprovada. Esta tentativa partiu de uma base que não é mais a atual.';
    expect(stateNote(revision('r2', { state: 'stale', staleReason: reason }))).toBe(reason);
    expect(stateNote(revision('r2', { state: 'stale', staleReason: null }))).toMatch(/desatualizada/);
  });

  it('diferencia a aprovada atual da aprovada anterior', () => {
    expect(stateNote(revision('r2', { state: 'approved', isCurrent: true }))).toMatch(/vale na biblioteca/);
    expect(stateNote(revision('r1', { state: 'approved', isCurrent: false }))).toMatch(/Restaurar na Biblioteca/);
  });

  it('separa reprovação do QA de falha técnica', () => {
    expect(stateNote(revision('r3', { state: 'qa_failed' }))).toMatch(/reprovou/);
    expect(stateNote(revision('r3', { state: 'qa_error' }))).toMatch(/falha técnica/);
    expect(stateNote(revision('r3', { state: 'qa_error' }))).toMatch(/Não é reprovação/);
  });
});

describe('última decisão da versão', () => {
  it('acha a mais recente entre os tipos pedidos', () => {
    const history = [
      decisionView('h1', { kind: 'acknowledge', createdAt: '2026-12-22T10:00:00Z' }),
      decisionView('h2', { kind: 'request_changes', comment: 'Reduzir a ponta.', createdAt: '2026-12-22T10:05:00Z' }),
      decisionView('h3', { kind: 'reject', revisionId: 'outra', createdAt: '2026-12-22T10:09:00Z' }),
    ];
    expect(lastDecision(history, 'r2', ['reject', 'request_changes'])?.id).toBe('h2');
    expect(lastDecision(history, 'r2', ['approve'])).toBeNull();
    expect(lastDecision([], 'r2', ['reject'])).toBeNull();
  });
});
