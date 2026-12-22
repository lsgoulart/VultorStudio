/**
 * Ponte de teste: conversa com o Gestor (rascunho, anexos, envio, esclarecimento, plano).
 * Imita um "modo guiado" mínimo por palavras-chave, na mesma ordem de perguntas do núcleo:
 * alvo (na primeira vez de uma peça sem alvo lembrado), depois fator quando o percentual é ambíguo.
 * Não é o planejador do produto.
 */
import type { AgentId, AssetView, AttachmentView, Mention, MessageView, PlanView, QuestionOption, Snapshot } from '@/bridge/types';
import { defineHandlers, type Ctx } from '../core';
import { createWork, runAttempt, say, setWorkSpec, startConceptBatch } from '../pipeline';

const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'];
const NONE_OPTION = 'nenhum';

const ALIASES: Record<string, AgentId> = { arte: 'arte', iris: 'arte', modelagem: 'modelagem', atlas: 'modelagem', qa: 'qa', vega: 'qa', qualidade: 'qa', gestor: 'gestor' };

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function parseMentions(text: string): Mention[] {
  const found: Mention[] = [];
  for (const match of text.matchAll(/(?:^|\s)(@[\p{L}\p{N}_]+)/gu)) {
    const token = match[1] ?? '';
    const agent = ALIASES[fold(token.slice(1))];
    if (agent && !found.some((m) => m.token === token)) found.push({ token, agent });
  }
  return found;
}

/** Pedido de escala à espera de respostas. Uma entrada por pergunta aberta, pela id da mensagem. */
interface PendingScale {
  assetId: string;
  workId: string;
  target: string | null;
  factor: number | null;
  /** Percentual citado sem "em" nem "para", de 0 a 1. */
  percent: number | null;
}

interface Replies {
  replyIds: string[];
  workIds: string[];
}

function pendingScales(ctx: Ctx): Record<string, PendingScale> {
  return (ctx.state.extra.managerPending ??= {}) as Record<string, PendingScale>;
}

const pct = (value: number) => `${String(Math.round(value * 1000) / 10).replace('.', ',')}%`;
const factorText = (factor: number) => factor.toFixed(2).replace('.', ',');

function scaleLabel(factor: number): string {
  return `${factor < 1 ? 'Reduzir' : 'Aumentar'} em ${pct(Math.abs(1 - factor))}`;
}

function scalePlan(ctx: Ctx, snapshot: Snapshot, asset: AssetView, target: string, factor: number): PlanView {
  const planner = snapshot.project.planner;
  const ollama = ctx.state.connectors.find((c) => c.kind === 'ollama');
  const guidedFallback = planner.mode === 'ollama' && ollama?.status !== 'ok';
  const anchorName = asset.anchor ? (asset.anchor.kind === 'object' ? asset.anchor.name : asset.anchor.label) : 'origem do objeto';
  return {
    id: ctx.id(),
    provider: guidedFallback ? 'guided' : planner.mode,
    model: guidedFallback ? null : planner.model,
    intent: 'scale',
    interpretation: `${scaleLabel(factor)} o objeto "${target}" da peça "${asset.name}", mantendo "${anchorName}" no mesmo lugar. O trabalho acontece em uma cópia; o arquivo original fica intacto.`,
    operation: 'Escala uniforme em torno do apoio',
    agents: ['modelagem', 'qa'],
    assetId: asset.id,
    target,
    anchor: asset.anchor,
    factor,
    count: null,
    prompt: null,
    invariants: [`"${anchorName}" continua no mesmo lugar.`, 'Objetos protegidos não mudam.', 'Materiais, hierarquia e nomes são preservados.'],
    tests: [
      { ruleId: 'scale.factor', label: 'Fator de escala do alvo', unit: '×', expected: factor, limit: 0.01 },
      { ruleId: 'anchor.drift', label: 'Deslocamento do apoio', unit: 'mm', expected: 0, limit: 2 },
      { ruleId: 'protected.unchanged', label: 'Objetos protegidos alterados', unit: 'objetos', expected: 0, limit: 0 },
    ],
    steps: [
      { agent: 'modelagem', label: 'Aplicar a escala em uma cópia' },
      { agent: 'modelagem', label: 'Renderizar as vistas de comparação' },
      { agent: 'qa', label: 'Validar em processo separado' },
      { agent: 'gestor', label: 'Levar a candidata à sua revisão' },
    ],
    reference: { sheetId: null, conceptId: null, baseRevisionId: asset.head.approvedRevisionId, sourceDigest: asset.sourceDigest },
    warnings: guidedFallback ? ['O Ollama não está disponível. Este plano foi feito no modo guiado (sem LLM).'] : [],
  };
}

function ask(ctx: Ctx, snapshot: Snapshot, pending: PendingScale, kind: 'target' | 'factor', prompt: string, options: QuestionOption[]): Replies {
  const question = say(ctx, snapshot, {
    kind: 'question',
    text: 'Preciso de um detalhe antes de começar.',
    question: { id: ctx.id(), kind, prompt, options, answered: false, answer: null },
    workId: pending.workId,
    assetId: pending.assetId,
    route: { area: 'gestor', workId: pending.workId },
  });
  pendingScales(ctx)[question.id] = pending;
  return { replyIds: [question.id], workIds: [pending.workId] };
}

/** Pergunta o que falta, na ordem alvo e fator; com tudo definido, mostra o plano e inicia o trabalho. */
function advance(ctx: Ctx, projectId: string, snapshot: Snapshot, pending: PendingScale): Replies {
  const asset = snapshot.assets.find((a) => a.id === pending.assetId);
  const work = snapshot.works.find((w) => w.id === pending.workId);
  if (!asset || !work) return ctx.fail('work_missing', 'O trabalho desta pergunta não existe mais.', 'Faça o pedido de novo.');

  if (!pending.target) {
    const candidates = asset.inspection?.objects.filter((o) => o.role === 'candidate' && o.editable) ?? [];
    const options: QuestionOption[] = candidates.map((o, index) => ({
      id: o.name,
      label: o.name,
      detail: `${o.type === 'MESH' ? 'Malha' : o.type} · ${o.triangles.toLocaleString('pt-BR')} triângulos · ${o.dimensionsMm.join(' × ')} mm`,
      thumbDigest: o.thumbDigest ?? ctx.image(o.name, { width: 160, height: 120, hue: 28 + index * 150, scale: index === 0 ? 1 : 0.6 }),
    }));
    options.push({ id: NONE_OPTION, label: 'Nenhum destes', detail: 'O objeto que quero ajustar não está na lista.', thumbDigest: null });
    return ask(ctx, snapshot, pending, 'target', `Qual objeto da peça "${asset.name}" devo ajustar?`, options);
  }

  if (pending.factor === null) {
    const percent = pending.percent ?? 0;
    return ask(ctx, snapshot, pending, 'factor', `"${pct(percent)}" pode ser lido de duas formas. Qual delas?`, [
      { id: 'em', label: `Reduzir em ${pct(percent)}`, detail: `Fica com ${pct(1 - percent)} do tamanho atual (fator ${factorText(1 - percent)}).`, thumbDigest: null },
      { id: 'para', label: `Reduzir para ${pct(percent)}`, detail: `Fica com ${pct(percent)} do tamanho atual (fator ${factorText(percent)}).`, thumbDigest: null },
    ]);
  }

  const { target, factor } = pending;
  const plan = scalePlan(ctx, snapshot, asset, target, factor);
  Object.assign(work, { title: `${scaleLabel(factor)}: ${target}`, plan });
  setWorkSpec(ctx, work.id, { factor, sheetId: null, baseRevisionId: asset.head.approvedRevisionId });
  const planMessage = say(ctx, snapshot, { kind: 'plan', text: 'Entendi o pedido. Este é o plano que vou seguir:', plan, workId: work.id, assetId: asset.id });
  runAttempt(ctx, projectId, work.id);
  const status = say(ctx, snapshot, {
    kind: 'status',
    text: 'Passei o trabalho para a Modelagem. Aviso quando a candidata estiver pronta para a sua revisão.',
    workId: work.id,
    assetId: asset.id,
    route: { area: 'modelagem', assetId: asset.id, workId: work.id },
  });
  return { replyIds: [planMessage.id, status.id], workIds: [work.id] };
}

/** Um pedido novo substitui a pergunta que ficou sem resposta. */
function dropOpenQuestions(ctx: Ctx, snapshot: Snapshot): void {
  const pending = pendingScales(ctx);
  for (const message of snapshot.thread.messages) {
    if (!message.question || message.question.answered) continue;
    message.question.answered = true;
    const waiting = pending[message.id];
    delete pending[message.id];
    const work = snapshot.works.find((w) => w.id === waiting?.workId);
    if (work && work.state === 'awaiting_info') Object.assign(work, { state: 'cancelled', stateLabel: 'Cancelado', updatedAt: ctx.now() });
  }
}

function respond(ctx: Ctx, projectId: string, snapshot: Snapshot, message: MessageView): Replies {
  const text = fold(message.text);
  const reply = (kind: MessageView['kind'], body: string, extra: Partial<MessageView> = {}): Replies => ({ replyIds: [say(ctx, snapshot, { kind, text: body, ...extra }).id], workIds: [] });

  // Ajuste de escala de uma peça existente.
  const scaleWord = /(reduz|diminu|encolh|aument|amplia)/.exec(text);
  if (scaleWord) {
    const withSource = snapshot.assets.filter((a) => a.inspection);
    const named = withSource.filter((a) => text.includes(fold(a.name)));
    const asset = withSource.find((a) => a.id === message.assetId) ?? (named.length === 1 ? named[0] : withSource.length === 1 ? withSource[0] : undefined);
    if (!asset) {
      return reply(
        'limit',
        withSource.length
          ? 'Há mais de uma peça neste projeto. Escolha a peça no filtro do mapa e peça de novo.'
          : 'Este projeto ainda não tem peça com arquivo para ajustar. Importe uma cena do Blender na Modelagem ou crie o projeto de exemplo.',
      );
    }
    const grow = /(aument|amplia)/.test(scaleWord[0]);
    const number = '(\\d+(?:[.,]\\d+)?)\\s*%';
    const relative = new RegExp(`\\bem\\s+${number}`).exec(text);
    const absolute = new RegExp(`\\bpara\\s+${number}`).exec(text);
    const bare = new RegExp(number).exec(text);
    const value = (match: RegExpExecArray) => Number(match[1]!.replace(',', '.')) / 100;
    if (!bare) return reply('limit', 'Diga o percentual do ajuste. Por exemplo: "reduza o estilingue em 10% mantendo a empunhadura na mão".', { assetId: asset.id });

    // "em 10%" e "para 90%" têm leitura única. Só o percentual solto de uma redução fica ambíguo.
    let factor: number | null = null;
    if (relative) factor = grow ? 1 + value(relative) : 1 - value(relative);
    else if (absolute) factor = value(absolute);
    else if (grow) factor = 1 + value(bare);
    const percent = factor === null ? value(bare) : null;
    const smallest = factor ?? Math.min(percent ?? 0, 1 - (percent ?? 0));
    const largest = factor ?? 1;
    if (!(smallest >= 0.05 && largest <= 5)) return reply('limit', 'Esse percentual está fora do que este MVP ajusta com segurança. Use um valor entre 5% e 95%.', { assetId: asset.id });

    const candidates = asset.inspection?.objects.filter((o) => o.role === 'candidate' && o.editable) ?? [];
    if (!candidates.length) return reply('limit', 'A inspeção desta peça não encontrou objeto editável para ajustar.', { assetId: asset.id });
    // O alvo lembrado da peça vale até o diretor citar outro objeto pelo nome.
    const mentioned = candidates.filter((o) => text.includes(fold(o.name)));
    const target = mentioned.length === 1 ? mentioned[0]!.name : asset.target;
    const title = factor === null ? `Ajuste de escala: ${asset.name}` : `${scaleLabel(factor)}: ${target ?? asset.name}`;
    const work = createWork(ctx, projectId, { assetId: asset.id, kind: 'scale', title, plan: null }, { state: 'awaiting_info', stateLabel: 'Aguardando resposta', agent: 'gestor' });
    return advance(ctx, projectId, snapshot, { assetId: asset.id, workId: work.id, target, factor: factor === null ? null : Math.round(factor * 1000) / 1000, percent });
  }

  // Peça nova a partir de conceito.
  if (/(conceito|imagem|imagens|crie|criar|desenh|nova peca)/.test(text)) {
    const comfy = ctx.state.connectors.find((c) => c.kind === 'comfyui');
    if (comfy?.status !== 'ok') {
      return reply(
        'limit',
        'O ComfyUI não está disponível, então não consigo gerar imagens agora. Na Direção de Arte você pode importar uma imagem de referência ou usar o esboço geométrico (sem IA). Para gerar com IA, teste o conector em Conectores.',
        { route: { area: 'arte' } },
      );
    }
    const slingshot = text.includes('estilingue');
    const now = ctx.now();
    const asset: AssetView = {
      id: ctx.id(),
      name: slingshot ? 'Estilingue novo' : 'Peça nova',
      family: slingshot ? 'slingshot' : 'generic',
      origin: 'created',
      originNote: 'Peça criada no estúdio a partir de um pedido ao Gestor.',
      sourceName: null,
      sourceDigest: null,
      inspectionState: 'none',
      inspection: null,
      target: null,
      anchor: null,
      head: { activeSheetId: null, approvedRevisionId: null, versionCounter: 0, lockVersion: 1 },
      thumbDigest: null,
      createdAt: now,
      updatedAt: now,
    };
    snapshot.assets.push(asset);
    const prompt = message.text
      .replace(/(^|\s)@[\p{L}\p{N}_]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const plan: PlanView = {
      id: ctx.id(),
      provider: 'guided',
      model: null,
      intent: 'concept',
      interpretation: `Criar a peça "${asset.name}" e pedir à Direção de Arte quatro imagens de conceito para você escolher.`,
      operation: 'Gerar imagens de conceito',
      agents: ['arte'],
      assetId: asset.id,
      target: null,
      anchor: null,
      factor: null,
      count: 4,
      prompt,
      invariants: ['Nenhuma imagem vira modelo sem você escolher e marcar as medidas.'],
      tests: [],
      steps: [
        { agent: 'arte', label: 'Gerar quatro variações' },
        { agent: 'gestor', label: 'Levar as imagens à sua escolha' },
        { agent: 'arte', label: 'Receber as marcações e a aprovação do conceito' },
        { agent: 'modelagem', label: 'Construir a peça a partir da ficha aprovada' },
      ],
      reference: { sheetId: null, conceptId: null, baseRevisionId: null, sourceDigest: null },
      warnings: [],
    };
    const work = createWork(ctx, projectId, { assetId: asset.id, kind: 'concept', title: `Conceitos: ${asset.name}`, plan }, { state: 'running', stateLabel: 'Em produção', agent: 'arte' });
    const planMessage = say(ctx, snapshot, { kind: 'plan', text: 'Entendi o pedido. Este é o plano que vou seguir:', plan, workId: work.id, assetId: asset.id });
    startConceptBatch(ctx, projectId, { assetId: asset.id, prompt, negative: '', count: 4, seed: null, width: 1024, height: 1024, parentConceptId: null, workId: work.id });
    const status = say(ctx, snapshot, {
      kind: 'status',
      text: 'Passei o pedido para a Direção de Arte. As imagens aparecem lá conforme ficam prontas.',
      workId: work.id,
      assetId: asset.id,
      route: { area: 'arte', assetId: asset.id, workId: work.id },
    });
    return { replyIds: [planMessage.id, status.id], workIds: [work.id] };
  }

  // Revisão pendente.
  if (/(revis|compar|aprov)/.test(text)) {
    const waiting = snapshot.works.find((w) => w.state === 'in_review' && w.currentRevisionId);
    if (waiting) {
      return reply('status', `A candidata de "${waiting.title}" está pronta para a sua revisão. A aprovação é sua, no comparador.`, {
        workId: waiting.id,
        assetId: waiting.assetId,
        route: { area: 'comparador', assetId: waiting.assetId, workId: waiting.id, revisionId: waiting.currentRevisionId ?? undefined },
      });
    }
    return reply('text', 'Não há candidata esperando revisão neste projeto.');
  }

  return reply(
    'limit',
    'Ainda não sei fazer isso neste MVP. Posso criar conceitos para uma peça nova, construir o estilingue a partir de um conceito aprovado ou ajustar a escala de uma peça existente. Exemplo: "@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão".',
  );
}

async function imageSize(dataUrl: string): Promise<{ width: number; height: number } | null> {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return null;
  }
}

defineHandlers({
  save_draft: ({ projectId, text }, ctx) => {
    const updatedAt = ctx.now();
    ctx.project(projectId).thread.draft = { text, updatedAt };
    return { updatedAt };
  },

  attach_bytes: async ({ projectId, name, mime, dataBase64 }, ctx) => {
    const snapshot = ctx.project(projectId);
    if (!IMAGE_MIMES.includes(mime)) ctx.fail('attachment_type', 'Só imagens PNG, JPEG ou WebP podem ser anexadas.', 'Converta a imagem e anexe de novo.');
    const bytes = Math.floor((dataBase64.length * 3) / 4) - (dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0);
    if (bytes > MAX_ATTACHMENT_BYTES) ctx.fail('attachment_too_large', 'O anexo passa do limite de 32 MB.', 'Reduza a imagem e anexe de novo.');
    const dataUrl = `data:${mime};base64,${dataBase64}`;
    const size = await imageSize(dataUrl);
    if (!size) return ctx.fail('attachment_invalid', 'O arquivo não é uma imagem válida.', 'Abra a imagem em um editor, salve de novo e anexe.');
    const attachment: AttachmentView = { id: ctx.id(), name, mime, bytes, width: size.width, height: size.height, digest: ctx.storeDataUrl(dataUrl), messageId: null };
    snapshot.thread.pendingAttachments.push(attachment);
    ctx.touch(projectId, 'attachment', attachment.id, 'added');
    return attachment;
  },

  remove_attachment: ({ projectId, attachmentId }, ctx) => {
    const thread = ctx.project(projectId).thread;
    const before = thread.pendingAttachments.length;
    thread.pendingAttachments = thread.pendingAttachments.filter((a) => a.id !== attachmentId);
    const removed = thread.pendingAttachments.length < before;
    if (removed) ctx.touch(projectId, 'attachment', attachmentId, 'removed');
    return { removed };
  },

  submit_message: ({ projectId, text, attachmentIds, assetId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const thread = snapshot.thread;
    const clean = text.trim();
    const attachments = attachmentIds.map((id) => thread.pendingAttachments.find((a) => a.id === id));
    if (attachments.some((a) => !a)) ctx.fail('attachment_missing', 'Um dos anexos não está mais disponível.', 'Remova o anexo e anexe de novo.');
    if (!clean && !attachments.length) ctx.fail('message_empty', 'Escreva uma mensagem ou anexe uma imagem.', null);
    if (assetId && !snapshot.assets.some((a) => a.id === assetId)) ctx.fail('asset_missing', 'A peça de contexto não existe mais.', 'Tire a peça do contexto e envie de novo.');

    dropOpenQuestions(ctx, snapshot);
    const id = ctx.id();
    const message: MessageView = {
      id,
      author: 'director',
      kind: 'text',
      text: clean,
      mentions: parseMentions(clean),
      attachments: (attachments as AttachmentView[]).map((a) => ({ ...a, messageId: id })),
      plan: null,
      question: null,
      workId: null,
      assetId,
      route: null,
      createdAt: ctx.now(),
    };
    thread.messages.push(message);
    thread.pendingAttachments = thread.pendingAttachments.filter((a) => !attachmentIds.includes(a.id));
    thread.draft = { text: '', updatedAt: ctx.now() };
    const { replyIds, workIds } = respond(ctx, projectId, snapshot, message);
    ctx.touch(projectId, 'message', id, 'sent');
    return { messageId: id, replyIds, workIds };
  },

  answer_clarification: ({ projectId, messageId, optionId }, ctx) => {
    const snapshot = ctx.project(projectId);
    const message = snapshot.thread.messages.find((m) => m.id === messageId);
    const question = message?.question;
    if (!message || !question) return ctx.fail('question_missing', 'Esta pergunta não existe mais.', 'Atualize a conversa.');
    if (question.answered) return ctx.fail('question_answered', 'Esta pergunta já foi respondida ou foi substituída por um pedido novo.', null);
    const option = question.options.find((o) => o.id === optionId);
    if (!option) return ctx.fail('option_missing', 'Esta opção não vale para a pergunta.', 'Escolha uma das opções mostradas.');
    const pending = pendingScales(ctx)[messageId];
    const asset = snapshot.assets.find((a) => a.id === pending?.assetId);
    if (!pending || !asset) return ctx.fail('question_expired', 'O pedido desta pergunta não vale mais.', 'Faça o pedido de novo.');

    question.answered = true;
    question.answer = option.label;
    delete pendingScales(ctx)[messageId];

    let replies: Replies;
    if (question.kind === 'target' && optionId === NONE_OPTION) {
      const work = snapshot.works.find((w) => w.id === pending.workId);
      if (work) Object.assign(work, { state: 'cancelled', stateLabel: 'Cancelado', updatedAt: ctx.now() });
      const limit = say(ctx, snapshot, {
        kind: 'limit',
        text: 'Sem um alvo não há o que ajustar. Na Modelagem você vê todos os objetos da cena e o motivo de cada um estar ou não disponível.',
        assetId: asset.id,
        route: { area: 'modelagem', assetId: asset.id },
      });
      replies = { replyIds: [limit.id], workIds: [] };
    } else {
      if (question.kind === 'target') {
        pending.target = option.id;
        // A escolha fica lembrada na peça: o próximo pedido vai direto ao plano.
        asset.target = option.id;
      } else {
        const percent = pending.percent ?? 0;
        pending.factor = Math.round((option.id === 'para' ? percent : 1 - percent) * 1000) / 1000;
      }
      replies = advance(ctx, projectId, snapshot, pending);
    }
    ctx.touch(projectId, 'message', messageId, 'answered');
    return { messageId, ...replies };
  },

  get_plan: ({ projectId, workId }, ctx) => {
    const plan = ctx.project(projectId).works.find((w) => w.id === workId)?.plan;
    if (!plan) return ctx.fail('plan_missing', 'Este trabalho não tem plano registrado.', null);
    return plan;
  },
});
