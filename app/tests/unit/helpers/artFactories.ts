/** Fábricas de DTOs da Direção de Arte para testes de unidade. */
import type { ConceptView, ConnectorView, SheetPayload, SheetView } from '@/bridge/types';
import { deriveSheet, kitPayload, missingOf } from './artCoreMirror';

const T0 = '2026-12-22T10:00:00Z';

export function concept(id = 'c1', overrides: Partial<ConceptView> = {}): ConceptView {
  return {
    id,
    assetId: 'a1',
    batchId: 'b1',
    variantIndex: 0,
    origin: 'comfyui',
    originLabel: 'Gerada por IA · ComfyUI local',
    state: 'ready',
    stateLabel: 'Disponível',
    digest: 'd'.repeat(64),
    width: 1000,
    height: 1000,
    seed: '42',
    promptOriginal: 'estilingue de madeira',
    promptEffective: 'estilingue de madeira, low poly',
    negative: 'borrado, texto',
    provenance: {},
    error: null,
    jobId: 'j1',
    parentConceptId: null,
    durationMs: 1200,
    createdAt: T0,
    ...overrides,
  };
}

/** Ficha como o núcleo devolveria para o payload dado: medidas e pendências saem do espelho das regras. */
export function sheet(id = 's1', payload: SheetPayload = kitPayload(), overrides: Partial<SheetView> = {}): SheetView {
  return {
    id,
    assetId: 'a1',
    revision: 1,
    conceptId: 'c1',
    state: 'draft',
    stateLabel: 'Rascunho',
    payload,
    imageDigest: 'd'.repeat(64),
    packageHash: null,
    derived: deriveSheet(payload),
    missing: missingOf(payload),
    author: 'diretor',
    lockVersion: 0,
    createdAt: T0,
    updatedAt: T0,
    approvedAt: null,
    ...overrides,
  };
}

export function comfy(overrides: Partial<ConnectorView> = {}): ConnectorView {
  return {
    kind: 'comfyui',
    name: 'ComfyUI',
    status: 'ok',
    statusLabel: 'Disponível',
    version: '0.3.0',
    capabilities: [],
    models: ['modelo_a.safetensors'],
    selectedModel: 'modelo_a.safetensors',
    endpoint: 'http://127.0.0.1:8188',
    lastTestAt: T0,
    problem: null,
    solution: null,
    fallbacks: [],
    ...overrides,
  };
}
