import { describe, expect, it } from 'vitest';
import {
  batchSummary,
  canStop,
  checkpointInUse,
  comfyConnector,
  defaultForm,
  failureShortcuts,
  FORMAT_PRESETS,
  formProblem,
  generatorBlock,
  groupBatches,
  inputFromForm,
  originalNegative,
  parseSeed,
  presetForSize,
  provenanceRows,
  repeatParams,
  retryPlan,
  stopNotice,
  validSize,
} from '@/features/art/generate';
import { carriesFiles, fileProblem, imageFrom, IMPORT_MAX_BYTES } from '@/features/art/intake';
import { applyReading, bodyMaterial, cleanSketch, defaultSketch, drawSketch, limitMessage, readSketchText, SKETCH_BACKGROUND, sketchPrimitives, type SketchContext } from '@/features/art/sketch';
import { comfy, concept } from './helpers/artFactories';
import { job, projectDetail } from './helpers/factories';

describe('gerador: formulário', () => {
  it('começa no formato seguro de 512 × 512 com duas opções', () => {
    const form = defaultForm();
    expect(form).toEqual({ prompt: '', negative: '', presetId: '512x512', seed: '', count: 2 });
    expect(formProblem(form)).toBe('Escreva o prompt para gerar.');
  });

  it('todo formato oferecido é aceito pelo núcleo: múltiplo de 8 entre 256 e 2048', () => {
    for (const preset of FORMAT_PRESETS) expect(validSize(preset.width, preset.height)).toBe(true);
    expect(validSize(500, 512)).toBe(false);
    expect(validSize(248, 512)).toBe(false);
    expect(validSize(2056, 512)).toBe(false);
    expect(presetForSize(768, 576)?.id).toBe('768x576');
    expect(presetForSize(640, 640)).toBeNull();
    expect(presetForSize(null, null)).toBeNull();
  });

  it('semente: vazia é aleatória; inteiro sem sinal vai como texto, inclusive acima de 2^53', () => {
    expect(parseSeed('  ')).toEqual({ ok: true, seed: null });
    expect(parseSeed(' 0042 ')).toEqual({ ok: true, seed: '42' });
    expect(parseSeed('18446744073709551615')).toEqual({ ok: true, seed: '18446744073709551615' });
    expect(parseSeed('18446744073709551616').ok).toBe(false);
    expect(parseSeed('-1').ok).toBe(false);
    expect(parseSeed('1.5').ok).toBe(false);
    expect(parseSeed('abc').ok).toBe(false);
  });

  it('aponta o primeiro problema de digitação', () => {
    const form = { ...defaultForm(), prompt: 'estilingue' };
    expect(formProblem(form)).toBeNull();
    expect(formProblem({ ...form, prompt: 'a'.repeat(2001) })).toBe('O prompt passa de 2.000 caracteres.');
    expect(formProblem({ ...form, negative: 'b'.repeat(1001) })).toBe('O negativo passa de 1.000 caracteres.');
    expect(formProblem({ ...form, count: 5 })).toBe('A quantidade vai de 1 a 4 opções.');
    expect(formProblem({ ...form, count: 0 })).toBe('A quantidade vai de 1 a 4 opções.');
    expect(formProblem({ ...form, presetId: 'nenhum' })).toBe('Escolha um formato da lista.');
    expect(formProblem({ ...form, seed: 'x' })).toContain('semente');
  });

  it('monta o pedido com textos aparados, formato do preset e semente em texto', () => {
    const input = inputFromForm('a1', { prompt: '  estilingue de madeira  ', negative: ' borrado ', presetId: '768x576', seed: '7', count: 3 });
    expect(input).toEqual({ assetId: 'a1', prompt: 'estilingue de madeira', negative: 'borrado', count: 3, seed: '7', width: 768, height: 576, parentConceptId: null });
    expect(inputFromForm('a1', { ...defaultForm(), prompt: 'x' }).seed).toBeNull();
  });
});

describe('gerador: servidor de imagem e checkpoint', () => {
  it('fica disponível só com o conector em ordem', () => {
    expect(generatorBlock(comfy())).toBeNull();
    expect(comfyConnector([comfy()])?.kind).toBe('comfyui');
    expect(comfyConnector(undefined)).toBeNull();
  });

  it('indisponível: mostra o problema e a solução informados pelo conector', () => {
    const down = comfy({ status: 'missing', statusLabel: 'Não encontrado', problem: 'O ComfyUI não respondeu em http://127.0.0.1:8188.', solution: 'Inicie o ComfyUI local e teste em Conectores.' });
    expect(generatorBlock(down)).toBe('O ComfyUI não respondeu em http://127.0.0.1:8188. Inicie o ComfyUI local e teste em Conectores.');
    expect(generatorBlock(comfy({ status: 'untested', statusLabel: 'Não testado' }))).toBe('O ComfyUI está como “Não testado”. Teste o conector em Conectores.');
    expect(generatorBlock(null)).toContain('Conectores');
  });

  it('checkpoint em uso: projeto, depois conector, depois o único instalado', () => {
    expect(checkpointInUse(projectDetail('p1', { checkpoint: 'do_projeto.safetensors' }), comfy())).toEqual({ name: 'do_projeto.safetensors', note: 'Escolhido nos ajustes deste projeto.' });
    expect(checkpointInUse(projectDetail('p1'), comfy()).name).toBe('modelo_a.safetensors');
    expect(checkpointInUse(projectDetail('p1'), comfy({ selectedModel: null })).note).toBe('Único checkpoint instalado.');
    const many = checkpointInUse(projectDetail('p1'), comfy({ selectedModel: null, models: ['a', 'b'] }));
    expect(many.name).toBeNull();
    expect(many.note).toContain('Há 2 checkpoints instalados');
    expect(checkpointInUse(null, null).name).toBeNull();
  });

  it('falha tipada da geração traz os atalhos certos', () => {
    expect(failureShortcuts('comfy_unreachable')).toEqual(['conectores', 'importar', 'esboco']);
    expect(failureShortcuts('comfy_incompatible')).toEqual(['conectores', 'importar', 'esboco']);
    expect(failureShortcuts('checkpoint_required')).toEqual(['conectores']);
    expect(failureShortcuts('checkpoint_missing')).toEqual(['conectores']);
    expect(failureShortcuts('invalid_input')).toEqual([]);
  });
});

describe('gerador: parar, repetir e variar', () => {
  it('só para o que está na fila ou gerando e que o núcleo marca como cancelável', () => {
    expect(canStop(concept('c1', { state: 'generating' }), job('j1', { cancellable: true }))).toBe(true);
    expect(canStop(concept('c1', { state: 'queued' }), job('j1', { cancellable: false }))).toBe(false);
    expect(canStop(concept('c1', { state: 'ready' }), job('j1', { cancellable: true }))).toBe(false);
    expect(canStop(concept('c1', { state: 'generating' }), null)).toBe(false);
  });

  it('avisa que o servidor ainda pode terminar e que o resultado tardio não será usado', () => {
    expect(stopNotice({ status: 'cancelled', remoteMayFinish: false })).toEqual({ message: 'Geração parada.', detail: null });
    const pending = stopNotice({ status: 'running', remoteMayFinish: true });
    expect(pending.message).toContain('Parada pedida');
    expect(pending.detail).toBe('O servidor de imagem ainda pode terminar esta imagem. O resultado tardio não será usado.');
  });

  it('repetir usa o mesmo passo quando o núcleo permite; senão pede nova geração', () => {
    const failed = concept('c1', { state: 'failed', stateLabel: 'Falhou', digest: null });
    expect(retryPlan(failed, job('j9', { retryable: true }))).toEqual({ mode: 'retry_job', jobId: 'j9' });
    expect(retryPlan(failed, job('j9', { retryable: false }))).toEqual({ mode: 'regenerate' });
    expect(retryPlan(failed, null)).toEqual({ mode: 'regenerate' });
    expect(retryPlan(concept('c1', { state: 'cancelled' }), job('j9', { retryable: true }))).toEqual({ mode: 'retry_job', jobId: 'j9' });
    expect(retryPlan(concept('c1', { state: 'interrupted' }), null)).toEqual({ mode: 'regenerate' });
  });

  it('não oferece repetir para opção pronta, em andamento ou sem texto de origem', () => {
    expect(retryPlan(concept('c1', { state: 'ready' }), job('j9', { retryable: true }))).toBeNull();
    expect(retryPlan(concept('c1', { state: 'generating' }), null)).toBeNull();
    expect(retryPlan(concept('c1', { state: 'failed', origin: 'import', promptOriginal: '' }), null)).toBeNull();
  });

  it('recupera o negativo digitado a partir do efetivo', () => {
    expect(originalNegative('borrado, texto, marca d’água', 'texto, marca d’água.')).toBe('borrado');
    expect(originalNegative('texto, marca d’água', 'texto, marca d’água')).toBe('');
    expect(originalNegative('borrado', '')).toBe('borrado');
    // Exclusões mudaram desde o lote: o texto volta inteiro, visível para o diretor ajustar.
    expect(originalNegative('borrado, texto', 'fotografia')).toBe('borrado, texto');
  });

  it('repete com os parâmetros registrados do lote; sem registro, deduz da opção ou de uma irmã', () => {
    const fallback = FORMAT_PRESETS[0]!;
    const failed = concept('c2', { state: 'failed', width: null, height: null, digest: null, negative: 'borrado, texto' });
    expect(repeatParams(failed, [], { negative: 'só isto', width: 768, height: 576 }, 'texto', fallback)).toEqual({ negative: 'só isto', width: 768, height: 576 });
    const sibling = concept('c1', { width: 768, height: 768 });
    expect(repeatParams(failed, [sibling, failed], undefined, 'texto', fallback)).toEqual({ negative: 'borrado', width: 768, height: 768 });
    // Irmã de outro lote não serve de referência.
    expect(repeatParams(failed, [concept('c9', { batchId: 'outro', width: 1024, height: 1024 })], undefined, 'texto', fallback)).toEqual({ negative: 'borrado', width: 512, height: 512 });
    // Tamanho que o núcleo recusaria cai no formato do formulário.
    expect(repeatParams(concept('c3', { width: 900, height: 900 }), [], undefined, '', fallback)).toMatchObject({ width: 512, height: 512 });
  });
});

describe('gerador: histórico de lotes', () => {
  const list = [
    concept('c1', { batchId: 'b1', variantIndex: 1, createdAt: '2026-12-22T10:00:01Z', state: 'failed', stateLabel: 'Falhou' }),
    concept('c0', { batchId: 'b1', variantIndex: 0, createdAt: '2026-12-22T10:00:00Z' }),
    concept('c2', { batchId: null, origin: 'import', originLabel: 'Importada · sem IA', promptOriginal: '', createdAt: '2026-12-22T10:05:00Z' }),
    concept('c3', { batchId: 'b2', variantIndex: 0, promptOriginal: 'estilingue azul', createdAt: '2026-12-22T10:10:00Z' }),
  ];

  it('agrupa por lote, do mais recente para o mais antigo, e preserva todas as opções', () => {
    const groups = groupBatches(list);
    expect(groups.map((group) => group.id)).toEqual(['b2', 'single:c2', 'b1']);
    expect(groups[2]?.concepts.map((item) => item.id)).toEqual(['c0', 'c1']);
    expect(groups[1]?.originLabel).toBe('Importada · sem IA');
    expect(groups.flatMap((group) => group.concepts)).toHaveLength(list.length);
  });

  it('resume o lote com os rótulos de estado do núcleo', () => {
    const groups = groupBatches(list);
    expect(batchSummary(groups[2]!)).toBe('1 Disponível · 1 Falhou');
    expect(batchSummary(groups[0]!)).toBe('1 Disponível');
  });
});

describe('proveniência', () => {
  it('imagem gerada: mostra os campos do núcleo e custo desconhecido', () => {
    const rows = provenanceRows(
      concept('c1', {
        provenance: {
          origin: 'texto para imagem',
          provider: 'ComfyUI local',
          version: '0.3.10',
          checkpoint: 'modelo_a.safetensors',
          graphSha256: 'ab'.repeat(32),
          seed: 42,
          width: 512,
          height: 512,
          steps: 20,
          cfg: 7,
          sampler: 'euler',
          scheduler: 'normal',
          durationMs: 12400,
          cost: 'desconhecido',
          generatedAt: '2026-12-22T13:00:00Z',
          imageSha256: 'cd'.repeat(32),
          promptId: 'p-1',
        },
      }),
    );
    const by = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    expect(by).toMatchObject({
      Modo: 'texto para imagem',
      Provedor: 'ComfyUI local',
      Versão: '0.3.10',
      Checkpoint: 'modelo_a.safetensors',
      'Hash do grafo': 'ab'.repeat(32),
      Semente: '42',
      Resolução: '512 × 512 px',
      Passos: '20',
      CFG: '7',
      Amostrador: 'euler',
      Agendador: 'normal',
      Duração: '12,4 s',
      Custo: 'desconhecido',
      'Hash da imagem': 'cd'.repeat(32),
    });
    // O dia depende do fuso da máquina de teste.
    expect(by.Data).toMatch(/2[23]\/12\/2026/);
  });

  it('imagem gerada sem dado do núcleo: diz "não informado", nunca zero', () => {
    const rows = provenanceRows(concept('c1', { provenance: {}, durationMs: null, seed: null, width: null, height: null, digest: null }));
    const by = Object.fromEntries(rows.map((row) => [row.label, row.value]));
    for (const label of ['Provedor', 'Versão', 'Checkpoint', 'Hash do grafo', 'Semente', 'Resolução', 'Passos', 'CFG', 'Duração', 'Custo', 'Hash da imagem']) expect(by[label]).toBe('não informado');
  });

  it('importação e esboço: sem campos de IA; valores booleanos e de objeto do núcleo aparecem legíveis', () => {
    const imported = provenanceRows(
      concept('c2', {
        origin: 'import',
        seed: null,
        durationMs: null,
        provenance: { origin: 'importação', provider: 'arquivo local', fileName: 'ref.png', ai: false, bytes: 2048, mime: 'image/png', width: 800, height: 600, cost: 'nenhum' } as never,
      }),
    );
    const by = Object.fromEntries(imported.map((row) => [row.label, row.value]));
    expect(by).toMatchObject({ Modo: 'importação', 'Gerada por IA': 'não', Provedor: 'arquivo local', Arquivo: 'ref.png', Tipo: 'image/png', Tamanho: '2,0 KB', Resolução: '800 × 600 px', Custo: 'nenhum' });
    expect(by.Checkpoint).toBeUndefined();
    expect(by.Semente).toBeUndefined();

    const sketched = provenanceRows(
      concept('c3', {
        origin: 'sketch',
        seed: null,
        provenance: { origin: 'esboço geométrico', provider: 'editor local', ai: false, shape: 'y_slingshot', widthPct: 60, colors: { wood: '#99542D', band: '#E3CBAB' }, note: 'perfil' } as never,
      }),
    );
    const sketch = Object.fromEntries(sketched.map((row) => [row.label, row.value]));
    expect(sketch).toMatchObject({ 'Gerada por IA': 'não', Forma: 'Estilingue em Y', 'Largura do esboço': '60%', 'Cores do esboço': 'madeira #99542D · elástico #E3CBAB', Nota: 'perfil' });
  });

  it('chave que a tela não conhece aparece como veio', () => {
    const rows = provenanceRows(concept('c1', { provenance: { lote: 'x-7' } }));
    expect(rows).toContainEqual({ label: 'lote', value: 'x-7' });
  });
});

describe('importação: conferência antes do envio', () => {
  it('aceita PNG, JPEG e WebP até 32 MiB; tipo vazio segue para o núcleo decidir', () => {
    expect(fileProblem({ type: 'image/png', size: 1024 })).toBeNull();
    expect(fileProblem({ type: 'image/jpeg', size: IMPORT_MAX_BYTES })).toBeNull();
    expect(fileProblem({ type: 'image/webp', size: 10 })).toBeNull();
    expect(fileProblem({ type: '', size: 10 })).toBeNull();
  });

  it('recusa outro tipo, arquivo grande demais e arquivo vazio, com a ação', () => {
    expect(fileProblem({ type: 'image/gif', size: 10 })).toEqual({ message: 'Este arquivo não é uma imagem PNG, JPEG ou WebP.', action: 'Escolha uma imagem em um desses formatos.' });
    expect(fileProblem({ type: 'text/plain', size: 10 })?.message).toContain('PNG, JPEG ou WebP');
    expect(fileProblem({ type: 'image/png', size: IMPORT_MAX_BYTES + 1 })).toEqual({ message: 'A imagem passa de 32 MiB.', action: 'Use uma imagem menor.' });
    expect(fileProblem({ type: 'image/png', size: 0 })?.message).toBe('O arquivo está vazio.');
  });

  it('pega a primeira imagem de um arrastar ou colar e ignora texto', () => {
    const png = new File([new Uint8Array([1, 2, 3])], 'ref.png', { type: 'image/png' });
    const note = new File(['oi'], 'nota.txt', { type: 'text/plain' });
    const transfer = (files: File[], types: string[]) => ({ items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })), files, types }) as unknown as DataTransfer;
    expect(imageFrom(transfer([note, png], ['Files']))).toBe(png);
    expect(imageFrom(transfer([note], ['Files']))).toBeNull();
    expect(imageFrom(null)).toBeNull();
    expect(carriesFiles(transfer([png], ['Files']))).toBe(true);
    expect(carriesFiles(transfer([], ['text/plain']))).toBe(false);
    expect(carriesFiles(null)).toBe(false);
  });
});

describe('esboço geométrico: vocabulário limitado', () => {
  it('lê forma, largura, material e cor de uma descrição curta', () => {
    const reading = readSketchText('Estilingue largo de madeira marrom com couro azul');
    expect(reading.shape).toBe('y_slingshot');
    expect(reading.widthPct).toBe(85);
    expect(reading.colors).toEqual({ wood: '#7A4A26', leather: '#2F6DB5' });
    expect(reading.unknown).toEqual([]);
  });

  it('cor sem material vai para o corpo da forma; percentual vale como largura', () => {
    const disc = readSketchText('disco vermelho 40%');
    expect(disc.shape).toBe('disc');
    expect(disc.widthPct).toBe(40);
    expect(bodyMaterial('disc')).toBe('metal');
    expect(disc.colors).toEqual({ metal: '#C0392B' });
    expect(readSketchText('barra 500%').widthPct).toBe(100);
    expect(readSketchText('barra 5 por cento').widthPct).toBe(20);
  });

  it('o que foge do vocabulário é devolvido para a tela dizer o limite', () => {
    const reading = readSketchText('espada flamejante com runas');
    expect(reading.shape).toBeNull();
    expect(reading.unknown).toEqual(['espada', 'flamejante', 'runas']);
    const message = limitMessage(reading.unknown);
    expect(message).toContain('Fora do vocabulário do esboço: “espada”, “flamejante”, “runas”.');
    expect(message).toContain('estilingue em Y, disco ou barra');
    expect(limitMessage([])).toBeNull();
  });

  it('texto com marcação ou código não vira parâmetro nem instrução', () => {
    const reading = readSketchText('<script>alert(1)</script> disco; rm -rf');
    expect(reading.shape).toBe('disc');
    expect(reading.unknown).toEqual(['script', 'alert', '1', 'rm', 'rf']);
  });

  it('aplica só o que foi reconhecido, sem apagar o resto', () => {
    const base = { ...defaultSketch(), note: 'minha nota' };
    const next = applyReading(base, readSketchText('disco azul'));
    expect(next.shape).toBe('disc');
    expect(next.widthPct).toBe(base.widthPct);
    expect(next.colors.metal).toBe('#2F6DB5');
    expect(next.colors.wood).toBe(base.colors.wood);
    expect(next.note).toBe('minha nota');
  });

  it('desenha cada forma com as cores dos materiais e dentro do quadro', () => {
    for (const shape of ['y_slingshot', 'disc', 'bar'] as const) {
      const items = sketchPrimitives({ ...defaultSketch(), shape, widthPct: 100 }, 768);
      expect(items.length).toBeGreaterThan(2);
      for (const item of items) {
        const xs = item.kind === 'rect' ? [item.x, item.x + item.w] : item.kind === 'circle' || item.kind === 'ring' ? [item.center[0] - item.radius, item.center[0] + item.radius] : [item.from[0], item.to[0]];
        for (const x of xs) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(768);
        }
      }
    }
    const wide = sketchPrimitives({ ...defaultSketch(), widthPct: 100 }, 1000);
    const narrow = sketchPrimitives({ ...defaultSketch(), widthPct: 20 }, 1000);
    const reach = (items: typeof wide) => {
      const band = items.find((item) => item.kind === 'curve');
      return band && band.kind === 'curve' ? band.to[0] - band.from[0] : 0;
    };
    expect(reach(wide)).toBeCloseTo(800, 6);
    expect(reach(narrow)).toBeCloseTo(160, 6);
    const custom = sketchPrimitives({ ...defaultSketch(), colors: { ...defaultSketch().colors, gem: '#123456' } }, 768);
    expect(custom.some((item) => item.kind === 'circle' && item.color === '#123456')).toBe(true);
  });

  it('pinta o fundo uniforme e não escreve texto nos pixels', () => {
    const calls: string[] = [];
    const g = new Proxy({} as Record<string, unknown>, {
      get: (target, key: string) => (key in target ? target[key] : (...args: unknown[]) => void calls.push(`${key}(${args.length})`)),
      set: (target, key: string, value) => {
        if (key === 'fillStyle' && calls.length === 0) calls.push(`fundo:${String(value)}`);
        target[key] = value;
        return true;
      },
    }) as unknown as SketchContext;
    drawSketch(g, defaultSketch(), 768);
    expect(calls[0]).toBe(`fundo:${SKETCH_BACKGROUND}`);
    expect(calls[1]).toBe('fillRect(4)');
    expect(calls.some((call) => call.startsWith('fillText') || call.startsWith('strokeText'))).toBe(false);
  });

  it('envia largura dentro da faixa, cores em maiúsculas e nota aparada', () => {
    const clean = cleanSketch({ shape: 'bar', widthPct: 250, colors: { wood: '#99542d', leather: '#673721' }, note: '  perfil  ' });
    expect(clean).toEqual({ shape: 'bar', widthPct: 100, colors: { wood: '#99542D', leather: '#673721' }, note: 'perfil' });
    expect(cleanSketch({ ...defaultSketch(), widthPct: Number.NaN }).widthPct).toBe(60);
  });
});
