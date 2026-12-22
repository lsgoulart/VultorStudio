import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { createCaller, IntentRegistry, stableStringify, type CallFailure } from '@/stores/calls';
import { useStudio } from '@/stores/studio';
import { fake } from './helpers/fakeBridge';
import { projectSummary, snapshot, studioError } from './helpers/factories';

function counterIds() {
  let n = 0;
  return () => `id-${++n}`;
}

describe('stableStringify', () => {
  it('não depende da ordem das chaves', () => {
    expect(stableStringify({ b: 1, a: [1, { d: null, c: 'x' }] })).toBe(stableStringify({ a: [1, { c: 'x', d: null }], b: 1 }));
  });

  it('distingue valores diferentes', () => {
    expect(stableStringify({ a: 1 })).not.toBe(stableStringify({ a: '1' }));
    expect(stableStringify({ a: null })).not.toBe(stableStringify({}));
  });
});

describe('IntentRegistry', () => {
  it('mantém o requestId até a intenção ser encerrada', () => {
    const registry = new IntentRegistry(counterIds());
    const key = IntentRegistry.keyOf('create_project', { name: 'Vesper', example: false });
    expect(registry.requestId(key)).toBe('id-1');
    expect(registry.requestId(key)).toBe('id-1');
    registry.settle(key);
    expect(registry.requestId(key)).toBe('id-2');
  });

  it('dá outro requestId quando o payload muda', () => {
    const registry = new IntentRegistry(counterIds());
    const a = registry.requestId(IntentRegistry.keyOf('create_project', { name: 'Vesper', example: false }));
    const b = registry.requestId(IntentRegistry.keyOf('create_project', { name: 'Vesper 2', example: false }));
    expect(a).not.toBe(b);
  });

  it('com intenção nomeada a chave não carrega o payload', () => {
    const big = 'x'.repeat(50_000);
    const key = IntentRegistry.keyOf('attach_bytes', { projectId: 'p1', name: 'a.png', mime: 'image/png', dataBase64: big }, 'chip-1');
    expect(key.length).toBeLessThan(64);
    expect(key).not.toBe(IntentRegistry.keyOf('attach_bytes', {}, 'chip-2'));
  });
});

describe('createCaller', () => {
  let failures: CallFailure[];

  beforeEach(() => {
    fake.reset();
    failures = [];
  });

  it('reutiliza o requestId ao repetir a mesma intenção depois de uma falha', async () => {
    const caller = createCaller((f) => failures.push(f), new IntentRegistry(counterIds()));
    let attempts = 0;
    fake.on('create_project', ({ name }) => {
      attempts += 1;
      if (attempts === 1) throw studioError('io');
      return projectSummary('p9', { name });
    });

    await expect(caller.run('create_project', { name: 'Vesper', example: false })).rejects.toMatchObject({ code: 'io' });
    await caller.run('create_project', { name: 'Vesper', example: false });
    const ids = fake.callsTo('create_project').map((c) => c.payload.requestId);
    expect(ids).toEqual(['id-1', 'id-1']);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ command: 'create_project', silent: false });

    // Depois do sucesso, a mesma ação é uma nova intenção.
    await caller.run('create_project', { name: 'Vesper', example: false });
    expect(fake.callsTo('create_project').map((c) => c.payload.requestId)).toEqual(['id-1', 'id-1', 'id-2']);
  });

  it('não envia duas vezes a mesma intenção em duplo clique', async () => {
    const caller = createCaller((f) => failures.push(f), new IntentRegistry(counterIds()));
    let release: () => void = () => undefined;
    fake.on('create_project', async ({ name }) => {
      await new Promise<void>((resolve) => (release = resolve));
      return projectSummary('p9', { name });
    });
    const first = caller.run('create_project', { name: 'Vesper', example: false });
    const second = caller.run('create_project', { name: 'Vesper', example: false });
    expect(fake.callsTo('create_project')).toHaveLength(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
  });

  it('trata intenções nomeadas diferentes como envios separados, mesmo com payload igual', async () => {
    const caller = createCaller((f) => failures.push(f), new IntentRegistry(counterIds()));
    let n = 0;
    fake.on('attach_bytes', ({ name }) => ({ id: `at${++n}`, name, mime: 'image/png', bytes: 3, width: 1, height: 1, digest: 'd'.repeat(64), messageId: null }));
    const payload = { projectId: 'p1', name: 'ref.png', mime: 'image/png', dataBase64: 'AAAA' };
    const [a, b] = await Promise.all([caller.run('attach_bytes', payload, { intent: 'chip-1' }), caller.run('attach_bytes', payload, { intent: 'chip-2' })]);
    expect(a.id).not.toBe(b.id);
    const ids = fake.callsTo('attach_bytes').map((c) => c.payload.requestId);
    expect(new Set(ids).size).toBe(2);
  });

  it('repassa o pedido de silêncio para quem trata a falha', async () => {
    const caller = createCaller((f) => failures.push(f));
    fake.on('save_draft', () => {
      throw studioError('io');
    });
    await expect(caller.query('save_draft', { projectId: 'p1', text: 'x' }, { silent: true })).rejects.toMatchObject({ code: 'io' });
    expect(failures[0]).toMatchObject({ command: 'save_draft', silent: true });
  });

  it('converte rejeições desconhecidas em erro tipado', async () => {
    const caller = createCaller((f) => failures.push(f));
    fake.on('list_projects', () => {
      throw new Error('transporte caiu');
    });
    await expect(caller.query('list_projects', {})).rejects.toMatchObject({ code: 'bridge_unavailable', retryable: true });
  });
});

describe('studio.run', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    fake.reset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    useStudio().close();
    vi.useRealTimers();
  });

  it('preenche requestId e o projeto aberto', async () => {
    fake.on('open_project', ({ projectId }) => snapshot(projectId, 1));
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 2));
    fake.on('retry_job', () => ({ jobId: 'j2' }));
    const studio = useStudio();
    await studio.open('p1');
    await studio.run('retry_job', { jobId: 'j1' });
    const sent = fake.callsTo('retry_job')[0]?.payload;
    expect(sent?.projectId).toBe('p1');
    expect(sent?.jobId).toBe('j1');
    expect(typeof sent?.requestId).toBe('string');
    expect(String(sent?.requestId)).toMatch(/^[0-9a-f-]{36}$/);
    // Sucesso também agenda releitura, caso o evento se perca.
    await vi.advanceTimersByTimeAsync(200);
    expect(fake.callsTo('get_snapshot')).toHaveLength(1);
  });

  it('não acrescenta projectId a comandos globais', async () => {
    fake.on('open_project', ({ projectId }) => snapshot(projectId, 1));
    fake.on('get_snapshot', ({ projectId }) => snapshot(projectId, 1));
    fake.on('configure_connector', ({ kind }) => ({
      kind,
      name: 'Ollama',
      status: 'untested',
      statusLabel: 'Não testado',
      version: null,
      capabilities: [],
      models: [],
      selectedModel: null,
      endpoint: null,
      lastTestAt: null,
      problem: null,
      solution: null,
      fallbacks: [],
    }));
    const studio = useStudio();
    await studio.open('p1');
    await studio.run('configure_connector', { kind: 'ollama', selectionToken: null, baseUrl: null, model: null });
    expect(fake.callsTo('configure_connector')[0]?.payload).not.toHaveProperty('projectId');
  });
});
