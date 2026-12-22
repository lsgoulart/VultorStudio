import { expect, test, type Page } from '@playwright/test';
import { callsTo, gotoArea, openApp, seedProject, sendByBridge, setMockSpeed, testPng, waitForIdle } from '../support/app';
import type { MockHooks } from '../mock/bridge';

/**
 * U02 · conversa única com o Gestor, com a ponte de teste: anexos homônimos, menções pelo teclado,
 * rascunho persistente, envio único, só o Gestor responde, texto em várias linhas e erro de arquivo
 * grande sem perder o rascunho.
 */
const REQUEST = 'reduza o estilingue em 10% mantendo a empunhadura na mão';

function composer(page: Page) {
  return page.getByRole('form', { name: 'Mensagem ao Gestor' });
}

function messageInput(page: Page) {
  return page.getByRole('textbox', { name: 'Mensagem para o Gestor' });
}

/** Solta um arquivo criado na página sobre o composer, como arrastar do Explorador. */
async function dropFile(page: Page, name: string, type: string, bytes: number): Promise<void> {
  const transfer = await page.evaluateHandle(
    ([fileName, mime, size]) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(size)], fileName, { type: mime }));
      return data;
    },
    [name, type, bytes] as const,
  );
  await composer(page).dispatchEvent('drop', { dataTransfer: transfer });
}

async function openManager(page: Page, name: string): Promise<string> {
  await openApp(page);
  const projectId = await seedProject(page, name, true);
  await setMockSpeed(page, 0);
  await gotoArea(page, projectId, 'gestor');
  await expect(page.getByRole('heading', { level: 1, name: `Gestor de ${name}` })).toBeVisible();
  return projectId;
}

test.describe('U02 · conversa com o Gestor', () => {
  test('anexos homônimos, menções pelo teclado, rascunho reaberto e envio único', async ({ page }) => {
    const projectId = await openManager(page, 'Projeto U02');
    const input = messageInput(page);
    const pending = composer(page).getByRole('list', { name: 'Anexos da mensagem' });

    // Dois arquivos com o mesmo nome ficam os dois, cada um com o próprio botão de remover.
    await composer(page)
      .locator('input[type=file]')
      .setInputFiles([
        { name: 'referencia.png', mimeType: 'image/png', buffer: await testPng(page, 8, 6, '#cc3333') },
        { name: 'referencia.png', mimeType: 'image/png', buffer: await testPng(page, 10, 4, '#33cc33') },
      ]);
    await expect(pending.getByRole('listitem')).toHaveCount(2);
    await expect(composer(page).getByRole('button', { name: 'Remover anexo referencia.png (1 de 2)' })).toBeVisible();
    await expect(composer(page).getByRole('button', { name: 'Remover anexo referencia.png (2 de 2)' })).toBeVisible();
    await expect(pending.getByRole('img', { name: 'Prévia de referencia.png' })).toHaveCount(2);

    // Remove só o primeiro; o outro continua.
    await pending.getByRole('listitem').filter({ hasText: '8×6' }).getByRole('button', { name: /^Remover anexo referencia\.png/ }).click();
    await expect(pending.getByRole('listitem')).toHaveCount(1);
    await expect(pending.getByRole('listitem')).toContainText('10×4');
    await expect(composer(page).getByRole('button', { name: 'Remover anexo referencia.png', exact: true })).toBeVisible();

    // @Iris e @Atlas só com o teclado.
    await input.click();
    await page.keyboard.type('@ir');
    const suggestions = page.getByRole('listbox', { name: 'Especialistas para mencionar' });
    await expect(suggestions.getByRole('option')).toHaveCount(1);
    await expect(suggestions.getByRole('option', { name: /@Iris/ })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('@Iris ');
    await page.keyboard.type('e @');
    await expect(suggestions.getByRole('option')).toHaveCount(3);
    await page.keyboard.press('ArrowDown');
    await expect(suggestions.getByRole('option', { name: /@Atlas/ })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('@Iris e @Atlas ');
    await expect(suggestions).toBeHidden();

    // Shift+Enter quebra a linha sem enviar.
    await page.keyboard.type(REQUEST);
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('segunda linha do pedido');
    const draft = `@Iris e @Atlas ${REQUEST}\nsegunda linha do pedido`;
    await expect(input).toHaveValue(draft);
    expect(await callsTo(page, 'submit_message')).toHaveLength(0);

    // Arquivo grande demais: aviso em texto, nada enviado à ponte, rascunho e anexo intactos.
    const attachCalls = (await callsTo(page, 'attach_bytes')).length;
    await dropFile(page, 'enorme.png', 'image/png', 33 * 1024 * 1024);
    await expect(composer(page).getByRole('alert')).toContainText('"enorme.png" tem 33,0 MB. O limite por anexo é 32 MB.');
    await dropFile(page, 'notas.txt', 'text/plain', 12);
    await expect(composer(page).getByRole('alert')).toContainText('"notas.txt" não é uma imagem PNG, JPEG ou WebP.');
    expect((await callsTo(page, 'attach_bytes')).length).toBe(attachCalls);
    await expect(input).toHaveValue(draft);
    await expect(pending.getByRole('listitem')).toHaveCount(1);

    // O rascunho é gravado e volta ao reabrir o projeto, com o anexo pendente.
    await expect(composer(page).getByText('Rascunho salvo')).toBeVisible();
    await page.reload();
    await openApp(page);
    await page.getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: /^Abrir Projeto U02,/ }).click();
    await expect(messageInput(page)).toHaveValue(draft);
    await expect(composer(page).getByRole('list', { name: 'Anexos da mensagem' }).getByRole('listitem')).toHaveCount(1);

    // Enter duas vezes seguidas envia uma vez só.
    await setMockSpeed(page, 0);
    await messageInput(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/gestor$`));
    await expect(messageInput(page)).toHaveValue('');
    await expect(composer(page).getByRole('list', { name: 'Anexos da mensagem' })).toHaveCount(0);
    await waitForIdle(page, projectId);
    expect(await callsTo(page, 'submit_message')).toHaveLength(1);

    // A mensagem aparece uma vez, com as menções destacadas, as duas linhas e o anexo.
    const mine = page.locator('article.message.mine');
    await expect(mine).toHaveCount(1);
    await expect(mine.locator('.mention')).toHaveText(['@Iris', '@Atlas']);
    await expect(mine.locator('p.notes')).toHaveText(draft);
    await expect(mine.getByRole('img', { name: 'Anexo referencia.png' })).toBeVisible();

    // Só o Gestor responde: nenhuma mensagem assinada por especialista.
    await expect(page.getByText('passou pelo QA e espera a sua revisão')).toBeVisible();
    const authors = await page.locator('article.message .head > b').allTextContents();
    expect(authors.filter((author) => author === 'Você')).toHaveLength(1);
    expect(authors.filter((author) => author !== 'Você').every((author) => author === 'Gestor')).toBe(true);
    expect(authors.length).toBeGreaterThanOrEqual(4);

    // O plano mostra o que o núcleo validou, com o rótulo do planejador.
    const plan = page.getByRole('region', { name: 'Plano do Gestor' });
    await expect(plan).toContainText('Modo guiado (sem LLM)');
    await expect(plan).toContainText('0,90 × (reduz 10%)');
    await expect(plan.getByRole('row', { name: /Fator de escala do alvo/ })).toContainText('± 0,01 ×');
    await expect(plan.getByRole('row', { name: /Deslocamento do apoio/ })).toContainText('± 2 mm');
  });

  test('falha no envio mantém o texto e os anexos; repetir usa o mesmo pedido', async ({ page }) => {
    await openManager(page, 'Projeto de reenvio');
    const input = messageInput(page);
    await composer(page)
      .locator('input[type=file]')
      .setInputFiles({ name: 'esboco.png', mimeType: 'image/png', buffer: await testPng(page, 12, 9, '#3366cc') });
    await expect(composer(page).getByRole('list', { name: 'Anexos da mensagem' }).getByRole('listitem')).toHaveCount(1);
    await input.fill(`@Modelagem ${REQUEST}`);

    await page.evaluate(() => (window.__vultorMock as MockHooks).failNext('submit_message', 'O núcleo não respondeu a tempo.', 'Tente enviar de novo.'));
    await input.press('Enter');
    await expect(composer(page).getByRole('alert')).toContainText('Mensagem não enviada. O núcleo não respondeu a tempo. Tente enviar de novo. O texto e os anexos foram mantidos.');
    await expect(input).toHaveValue(`@Modelagem ${REQUEST}`);
    await expect(composer(page).getByRole('list', { name: 'Anexos da mensagem' }).getByRole('listitem')).toHaveCount(1);
    await expect(page.locator('article.message')).toHaveCount(0);

    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(page.locator('article.message.mine')).toHaveCount(1);
    const calls = await callsTo(page, 'submit_message');
    expect(calls).toHaveLength(2);
    expect(calls[0]?.requestId).toBeTruthy();
    expect(calls[1]?.requestId).toBe(calls[0]?.requestId);
  });

  test('imagem colada vira anexo e pode ser removida', async ({ page }) => {
    await openManager(page, 'Projeto de colagem');
    const png = (await testPng(page, 16, 16, '#aa55cc')).toString('base64');
    await page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], 'colada.png', { type: 'image/png' }));
      document.querySelector('textarea[aria-label="Mensagem para o Gestor"]')?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, png);
    const pending = composer(page).getByRole('list', { name: 'Anexos da mensagem' });
    await expect(pending.getByRole('listitem')).toContainText('colada.png');
    await composer(page).getByRole('button', { name: 'Remover anexo colada.png' }).click();
    await expect(pending).toHaveCount(0);
    expect(await callsTo(page, 'remove_attachment')).toHaveLength(1);
  });

  test('pergunta do Gestor com miniaturas: a resposta vale uma vez e o alvo fica lembrado', async ({ page }) => {
    const projectId = await openManager(page, 'Projeto de perguntas');
    // Peça ainda sem alvo lembrado, como na primeira vez de uma cena importada.
    await page.evaluate((id) => {
      for (const asset of (window.__vultorMock as MockHooks).state.projects[id]?.assets ?? []) asset.target = null;
    }, projectId);

    const input = messageInput(page);
    await input.fill('reduza em 10% mantendo a empunhadura na mão');
    await input.press('Enter');
    const question = page.getByRole('group', { name: 'Qual objeto da peça "Estilingue do gnomo" devo ajustar?' });
    await expect(question.getByRole('button')).toHaveCount(3);
    await expect(question.getByRole('img', { name: 'Miniatura de Estilingue' })).toBeVisible();
    await expect(question.getByRole('img', { name: 'Miniatura de Elástico' })).toBeVisible();
    await expect(question.getByRole('button', { name: /Nenhum destes/ })).toBeVisible();
    // Nada começa antes da resposta.
    expect(await page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.jobs.length, projectId)).toBe(3);

    await question.getByRole('button', { name: /Elástico/ }).dblclick();
    await expect(question.getByRole('status')).toHaveText('Resposta: Elástico');
    await expect(question.getByRole('button').first()).toBeDisabled();
    expect(await callsTo(page, 'answer_clarification')).toHaveLength(1);
    const plan = page.getByRole('region', { name: 'Plano do Gestor' });
    await expect(plan.getByText('Elástico', { exact: true })).toBeVisible();
    await waitForIdle(page, projectId);

    // Percentual solto: o Gestor pergunta qual das duas leituras vale, já sem perguntar o alvo.
    await input.fill('reduza 10%');
    await input.press('Enter');
    const factor = page.getByRole('group', { name: '"10%" pode ser lido de duas formas. Qual delas?' });
    await expect(factor.getByRole('button')).toHaveCount(2);
    await factor.getByRole('button', { name: /Reduzir em 10%/ }).click();
    await expect(factor.getByRole('status')).toHaveText('Resposta: Reduzir em 10%');
    await expect(page.getByRole('region', { name: 'Plano do Gestor' })).toHaveCount(2);
    await waitForIdle(page, projectId);
  });

  test('pedido novo encerra a pergunta sem resposta; "Nenhum destes" não inicia trabalho', async ({ page }) => {
    const projectId = await openManager(page, 'Projeto de substituição');
    await sendByBridge(page, projectId, 'reduza o estilingue 10%');
    const old = page.getByRole('group', { name: '"10%" pode ser lido de duas formas. Qual delas?' });
    await expect(old.getByRole('button')).toHaveCount(2);

    await page.evaluate((id) => {
      for (const asset of (window.__vultorMock as MockHooks).state.projects[id]?.assets ?? []) asset.target = null;
    }, projectId);
    const input = messageInput(page);
    await input.fill('reduza em 20%');
    await input.press('Enter');
    await expect(old.getByRole('status')).toHaveText('Pergunta encerrada sem resposta: um pedido novo tomou o lugar dela.');
    await expect(old.getByRole('button').first()).toBeDisabled();

    const target = page.getByRole('group', { name: 'Qual objeto da peça "Estilingue do gnomo" devo ajustar?' });
    await target.getByRole('button', { name: /Nenhum destes/ }).click();
    await expect(page.getByText('Sem um alvo não há o que ajustar.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Plano do Gestor' })).toHaveCount(0);
    // Só os três passos do exemplo: nenhum trabalho novo entrou na fila.
    expect(await page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.jobs.length, projectId)).toBe(3);
    // A ligação da mensagem leva à área indicada pelo Gestor.
    await page.locator('article.message').last().getByRole('button', { name: /abrir Modelagem 3D/i }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/`));
  });

  test('sem ComfyUI, pedido de conceito vira limite com caminho para a Direção de Arte', async ({ page }) => {
    const projectId = await openManager(page, 'Projeto sem imagem');
    await page.getByRole('group', { name: 'Exemplos de pedido' }).getByRole('button', { name: 'Criar conceitos de uma peça' }).click();
    const input = messageInput(page);
    await expect(input).toHaveValue('@Arte crie conceitos de um estilingue de madeira');
    await expect(input).toBeFocused();
    await input.press('Enter');
    const reply = page.locator('article.message').last();
    await expect(reply).toContainText('O ComfyUI não está disponível');
    await expect(reply.getByText('Limite', { exact: true })).toBeVisible();
    expect(await page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.assets.length, projectId)).toBe(1);
    await reply.getByRole('button', { name: /Abrir Direção de Arte/ }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/arte$`));
  });
});
