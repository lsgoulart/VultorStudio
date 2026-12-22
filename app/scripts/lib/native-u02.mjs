// U01 e U02 no executável de uso: um segundo projeto (Vesper) isolado dos outros e a conversa com o
// Gestor só pelo teclado. Anexos entram pelo campo de arquivo do composer, sem a caixa nativa.
import { expect } from '@playwright/test';

const PROJECT = 'Vesper';
const REQUEST = 'reduza o estilingue em 10% mantendo a empunhadura na mão';

async function png(page, width, height, color) {
  const base64 = await page.evaluate(([w, h, c]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    g.fillStyle = c;
    g.fillRect(0, 0, w, h);
    return canvas.toDataURL('image/png').split(',')[1];
  }, [width, height, color]);
  return Buffer.from(base64, 'base64');
}

export async function conversationU02(ctx) {
  const { step, shot, settle, snapshot, read, until, gotoArea, summary, reopen } = ctx;
  const page = () => ctx.page();
  const composer = () => page().getByRole('form', { name: 'Mensagem ao Gestor' });
  const input = () => page().getByRole('textbox', { name: 'Mensagem para o Gestor' });
  const pending = () => composer().getByRole('list', { name: 'Anexos da mensagem' });
  const state = {};
  const draft = `@Iris e @Atlas ${REQUEST}\nsegunda linha do pedido`;

  await step('U01 · criar Vesper: nada dos outros projetos aparece nele', async () => {
    await page().evaluate(() => {
      window.location.hash = '#/';
    });
    await expect(page().getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible();
    const before = await read('list_projects', {});
    state.others = [];
    for (const project of before) {
      const snap = await snapshot(project.id);
      state.others.push({ id: project.id, name: project.name, messages: snap.thread.messages.length, works: snap.works.length, assets: snap.assets.length });
    }
    await page().getByRole('button', { name: 'Novo projeto' }).first().click();
    const dialog = page().getByRole('dialog');
    await dialog.getByLabel('Nome do projeto').fill(PROJECT);
    await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
    await expect(page()).toHaveURL(/#\/p\/[^/]+\//, { timeout: 60_000 });
    const projects = await read('list_projects', {});
    state.projectId = projects.find((p) => p.name === PROJECT)?.id;
    if (!state.projectId) throw new Error('Vesper não aparece na lista do núcleo');
    const snap = await snapshot(state.projectId);
    const leaked = snap.assets.length + snap.works.length + snap.revisions.length + snap.thread.messages.length + snap.concepts.length + snap.jobs.length;
    if (leaked) throw new Error(`Vesper nasceu com ${leaked} item(ns) de outro projeto`);
    await gotoArea(state.projectId, 'mapa');
    await settle();
    await shot('u01-vesper-mapa-vazio');
    return `${projects.length} projetos; Vesper vazio ao lado de ${state.others.map((o) => `“${o.name}” (${o.assets} peça(s), ${o.works} trabalho(s))`).join(' e ')}`;
  });

  await step('U02 · dois anexos com o mesmo nome, remover um', async () => {
    await gotoArea(state.projectId, 'gestor');
    await composer()
      .locator('input[type=file]')
      .setInputFiles([
        { name: 'referencia.png', mimeType: 'image/png', buffer: await png(page(), 8, 6, '#cc3333') },
        { name: 'referencia.png', mimeType: 'image/png', buffer: await png(page(), 10, 4, '#33cc33') },
      ]);
    await expect(pending().getByRole('listitem')).toHaveCount(2);
    await expect(composer().getByRole('button', { name: 'Remover anexo referencia.png (1 de 2)' })).toBeVisible();
    await expect(composer().getByRole('button', { name: 'Remover anexo referencia.png (2 de 2)' })).toBeVisible();
    const two = await snapshot(state.projectId);
    if (two.thread.pendingAttachments.length !== 2) throw new Error(`o núcleo guardou ${two.thread.pendingAttachments.length} anexo(s)`);
    if (new Set(two.thread.pendingAttachments.map((a) => a.digest)).size !== 2) throw new Error('os dois anexos homônimos viraram o mesmo arquivo');
    await pending().getByRole('listitem').filter({ hasText: '8×6' }).getByRole('button', { name: /^Remover anexo referencia\.png/ }).click();
    await expect(pending().getByRole('listitem')).toHaveCount(1);
    await expect(pending().getByRole('listitem')).toContainText('10×4');
    const one = await snapshot(state.projectId);
    if (one.thread.pendingAttachments.length !== 1) throw new Error('o núcleo não removeu o anexo');
    state.attachment = one.thread.pendingAttachments[0];
    return `ficou o de 10×4 px (${state.attachment.digest.slice(0, 12)}…)`;
  });

  await step('U02 · @Iris e @Atlas pelo teclado, texto em duas linhas', async () => {
    await input().focus();
    await page().keyboard.type('@ir');
    const suggestions = page().getByRole('listbox', { name: 'Especialistas para mencionar' });
    await expect(suggestions.getByRole('option')).toHaveCount(1);
    await page().keyboard.press('Enter');
    await expect(input()).toHaveValue('@Iris ');
    await page().keyboard.type('e @');
    await expect(suggestions.getByRole('option')).toHaveCount(3);
    await page().keyboard.press('ArrowDown');
    await expect(suggestions.getByRole('option', { name: /@Atlas/ })).toHaveAttribute('aria-selected', 'true');
    await page().keyboard.press('Enter');
    await expect(input()).toHaveValue('@Iris e @Atlas ');
    await page().keyboard.type(REQUEST);
    await page().keyboard.press('Shift+Enter');
    await page().keyboard.type('segunda linha do pedido');
    await expect(input()).toHaveValue(draft);
    const snap = await snapshot(state.projectId);
    if (snap.thread.messages.length) throw new Error('Shift+Enter enviou a mensagem');
  });

  await step('U02 · arquivo grande demais: aviso em texto, rascunho e anexo intactos', async () => {
    const transfer = await page().evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(33 * 1024 * 1024)], 'enorme.png', { type: 'image/png' }));
      return data;
    });
    await composer().dispatchEvent('drop', { dataTransfer: transfer });
    await expect(composer().getByRole('alert')).toContainText('O limite por anexo é 32 MB');
    await expect(input()).toHaveValue(draft);
    await expect(pending().getByRole('listitem')).toHaveCount(1);
    const snap = await snapshot(state.projectId);
    if (snap.thread.pendingAttachments.length !== 1) throw new Error('o arquivo recusado mexeu nos anexos guardados');
    await shot('u02-arquivo-grande');
    return (await composer().getByRole('alert').innerText()).replace(/\s+/g, ' ').slice(0, 160);
  });

  await step('U02 · rascunho salvo sobrevive a fechar e reabrir o aplicativo', async () => {
    await expect(composer().getByText('Rascunho salvo')).toBeVisible({ timeout: 15_000 });
    await until('rascunho gravado no núcleo', async () => (await snapshot(state.projectId)).thread.draft.text === draft, 15_000, 300);
    await reopen();
    await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${PROJECT},`) }).click();
    await expect(page()).toHaveURL(new RegExp(`#/p/${state.projectId}/`), { timeout: 60_000 });
    await gotoArea(state.projectId, 'gestor');
    await expect(input()).toHaveValue(draft);
    await expect(pending().getByRole('listitem')).toHaveCount(1);
    await expect(pending().getByRole('listitem')).toContainText('10×4');
    await settle();
    await shot('u02-rascunho-reaberto');
    return 'texto de duas linhas e o anexo de volta depois do reinício';
  });

  await step('U02 · Enter duas vezes envia uma vez; só o Gestor responde; nada começa sem plano', async () => {
    await input().focus();
    await page().keyboard.press('Enter');
    await page().keyboard.press('Enter');
    await expect(input()).toHaveValue('');
    const snap = await until('resposta do Gestor', async () => {
      const s = await snapshot(state.projectId);
      return s.thread.messages.some((m) => m.author === 'manager') ? s : null;
    }, 60_000, 500);
    const mine = snap.thread.messages.filter((m) => m.author === 'director');
    if (mine.length !== 1) throw new Error(`o pedido foi gravado ${mine.length} vezes`);
    if (mine[0].text !== draft) throw new Error(`o texto enviado difere do rascunho: ${JSON.stringify(mine[0].text)}`);
    if (mine[0].attachments.length !== 1 || mine[0].attachments[0].digest !== state.attachment.digest) throw new Error('o anexo enviado não é o que ficou no rascunho');
    const mentions = mine[0].mentions.map((m) => m.agent ?? m.name ?? m.label ?? JSON.stringify(m));
    const authors = [...new Set(snap.thread.messages.map((m) => m.author))];
    if (authors.some((a) => a !== 'director' && a !== 'manager')) throw new Error(`outro autor respondeu: ${authors.join(', ')}`);
    const reply = snap.thread.messages.filter((m) => m.author === 'manager').at(-1);
    if (snap.works.length || snap.jobs.length || snap.revisions.length) throw new Error(`sem peça no projeto, o pedido disparou ${snap.works.length} trabalho(s) e ${snap.jobs.length} tarefa(s)`);
    if (snap.thread.pendingAttachments.length || snap.thread.draft.text) throw new Error('o rascunho não foi limpo depois do envio');
    for (const other of state.others) {
      const now = await snapshot(other.id);
      if (now.thread.messages.length !== other.messages || now.works.length !== other.works) throw new Error(`a conversa de Vesper mexeu em “${other.name}”`);
    }
    summary.facts.u02 = { mentions, reply: { kind: reply.kind, text: reply.text.slice(0, 240) }, attachment: state.attachment.digest };
    await settle();
    await shot('u02-enviado');
    return `uma mensagem com ${mine[0].mentions.length} menções e 1 anexo; Gestor (${reply.kind}): ${reply.text.slice(0, 140)}`;
  });

  await step('U01 · bloqueio de Vesper no mapa leva à decisão certa', async () => {
    await input().click();
    await input().fill('@Iris faça uma opção de estilingue de cerejeira com couro verde');
    await input().press('Enter');
    const snap = await until('peça de Vesper criada pelo Gestor', async () => {
      const s = await snapshot(state.projectId);
      return s.assets.length === 1 && s.works.some((w) => w.kind === 'concept') ? s : null;
    }, 60_000, 500);
    state.asset = snap.assets[0];
    const blocked = snap.decisions.filter((d) => d.kind === 'blocked');
    await gotoArea(state.projectId, 'mapa');
    const hero = page().getByRole('region', { name: 'Resumo do projeto' });
    if (!blocked.length) {
      // Com o ComfyUI ligado o pedido entra na fila e não há bloqueio para clicar.
      await expect(hero.getByText('Sem bloqueios')).toBeVisible();
      return `“${state.asset.name}” criada sem bloqueio: o gerador de imagem respondeu nesta máquina`;
    }
    await expect(hero.getByRole('button', { name: '1 bloqueio' })).toBeVisible({ timeout: 15_000 });
    await hero.getByRole('button', { name: '1 bloqueio' }).click();
    const decision = page().getByRole('button', { name: new RegExp(`Arte de “${state.asset.name}” está parada`) });
    await expect(decision).toBeVisible();
    await expect(decision).toContainText(blocked[0].detail.slice(0, 40));
    await settle();
    await shot('u01-vesper-bloqueio-no-mapa');
    await decision.click();
    await expect(page()).toHaveURL(new RegExp(`#/p/${state.projectId}/arte.*${state.asset.id}`), { timeout: 15_000 });
    await expect(page().getByRole('heading', { name: state.asset.name }).first()).toBeVisible({ timeout: 15_000 });
    await expect(page().getByText('Sem o servidor de imagem, a peça segue por uma destas saídas, sem IA')).toBeVisible();
    return `“1 bloqueio” → “${blocked[0].title}” → Arte de “${state.asset.name}”, com as saídas sem IA na tela`;
  });

  await step('U01 · a lista mostra os mesmos estados do grafo; cada projeto só mostra o que é dele', async () => {
    const projects = await read('list_projects', {});
    const names = new Map();
    for (const project of projects) names.set(project.id, (await snapshot(project.id)).assets.map((a) => a.name));
    const seen = [];
    for (const project of projects) {
      await page().evaluate(() => {
        window.location.hash = '#/';
      });
      await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${project.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},`) }).click();
      await expect(page()).toHaveURL(new RegExp(`#/p/${project.id}/`), { timeout: 60_000 });
      await gotoArea(project.id, 'mapa');
      const snap = await snapshot(project.id);
      const graph = page().getByRole('region', { name: 'Mapa do fluxo de produção' });
      await expect(graph).toBeVisible();
      const inGraph = await graph.locator('button.hub, button.node').evaluateAll((list) => list.map((el) => el.getAttribute('aria-label')));
      await page().getByRole('tab', { name: 'Lista' }).click();
      const directory = page().getByRole('list', { name: 'Áreas do fluxo de produção' });
      await expect(directory).toBeVisible();
      const inList = await directory.locator('button.deptRow').evaluateAll((list) => list.map((el) => el.getAttribute('aria-label')));
      // Os mesmos estados, com e sem o grafo, e iguais ao que o núcleo informa.
      const expected = snap.nodes.map((n) => `${n.role}, ${n.name}: ${n.stateLabel}. ${n.activity}`);
      for (const [where, got] of [['grafo', inGraph], ['lista', inList]]) {
        if (got.length !== expected.length || expected.some((line) => !got.includes(line))) throw new Error(`“${project.name}”: ${where} mostra ${JSON.stringify(got)}; o núcleo informa ${JSON.stringify(expected)}`);
      }
      const text = await page().locator('main').innerText();
      for (const [otherId, otherNames] of names) {
        if (otherId === project.id) continue;
        for (const name of otherNames.filter((n) => !names.get(project.id).includes(n))) {
          if (text.includes(name)) throw new Error(`“${project.name}” mostra a peça “${name}”, que é de outro projeto`);
        }
      }
      await page().getByRole('tab', { name: 'Mapa' }).click();
      seen.push(`“${project.name}”: ${snap.nodes.map((n) => `${n.name} ${n.stateLabel.toLowerCase()}`).join(', ')}`);
    }
    summary.facts.u01 = { projects: projects.map((p) => ({ name: p.name, assets: names.get(p.id) })) };
    await gotoArea(state.projectId, 'mapa');
    await page().getByRole('tab', { name: 'Lista' }).click();
    await settle();
    await shot('u01-vesper-lista-sem-grafo');
    await page().getByRole('tab', { name: 'Mapa' }).click();
    return seen.join(' · ');
  });
}
