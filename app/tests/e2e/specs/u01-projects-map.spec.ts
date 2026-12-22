import { expect, test, type Page } from '@playwright/test';
import { callsTo, gotoArea, openApp, seedProject, sendByBridge, setMockSpeed, setNextOutcome, waitForIdle } from '../support/app';

/**
 * U01 · parte da casca web, com a ponte de teste: criar projetos, reabrir no mapa, isolamento entre
 * projetos, bloqueio que leva à decisão certa e os mesmos estados na lista sem o grafo.
 * Caminhos com espaços e acentos e o reinício do aplicativo nativo são verificados no núcleo, não aqui.
 */
const REQUEST = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão';

async function createByDialog(page: Page, opener: string, dialogName: string, name: string): Promise<string> {
  await page.getByRole('banner').getByRole('button', { name: opener }).click();
  const dialog = page.getByRole('dialog', { name: dialogName });
  await dialog.getByLabel('Nome do projeto').fill(name);
  await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
  await expect(page).toHaveURL(/#\/p\/[^/]+\/mapa$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Fluxo de produção' })).toBeVisible();
  return /#\/p\/([^/]+)\/mapa$/.exec(page.url())?.[1] ?? '';
}

function nodeLabels(page: Page, container: string): Promise<string[]> {
  return page.locator(`${container} button[aria-pressed]`).evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label') ?? ''));
}

test.describe('U01 · projetos e mapa do estúdio', () => {
  test('cria Gnome Wars e Vesper, reabre cada um no mapa e a tarefa de um não aparece no outro', async ({ page }) => {
    await openApp(page);
    await expect(page.getByText('Nenhum projeto ainda')).toBeVisible();

    // Gnome Wars nasce da cena de exemplo, para ter uma peça com arquivo.
    const gnomeId = await createByDialog(page, 'Criar projeto de exemplo', 'Criar projeto de exemplo', 'Gnome Wars');
    await setMockSpeed(page, 0);
    const input = page.getByRole('textbox', { name: 'Mensagem para o Gestor' });
    await input.fill(REQUEST);
    await input.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/p/${gnomeId}/gestor$`));
    await expect(page.getByText('passou pelo QA e espera a sua revisão')).toBeVisible();

    await page.getByRole('link', { name: 'Todos os projetos' }).click();
    const vesperId = await createByDialog(page, 'Novo projeto', 'Novo projeto', 'Vesper');
    expect(vesperId).not.toBe(gnomeId);

    // Vesper não recebeu nada do outro projeto.
    await expect(page.getByText('Nenhuma decisão pendente. Quando uma peça precisar de você, ela aparece aqui.')).toBeVisible();
    await expect(page.getByText('Este projeto ainda não tem peças.')).toBeVisible();
    await expect(page.getByText('Nenhum passo na fila.')).toBeVisible();
    await expect(page.getByText('Sem atividade registrada neste projeto.')).toBeVisible();
    await expect(page.getByText('Reduzir em 10%')).toHaveCount(0);
    await gotoArea(page, vesperId, 'gestor');
    await expect(page.getByText('Descreva o resultado que você quer ou anexe uma imagem de referência.')).toBeVisible();
    await expect(page.locator('article.message')).toHaveCount(0);

    // Reabrir depois de recarregar: os dois continuam na lista e cada um abre no próprio mapa.
    await page.reload();
    await openApp(page);
    const recent = page.getByRole('list', { name: 'Projetos recentes' });
    await expect(recent.getByRole('listitem')).toHaveCount(2);

    await recent.getByRole('button', { name: /^Abrir Gnome Wars,/ }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${gnomeId}/mapa$`));
    await expect(page.getByRole('link', { name: 'Projeto Gnome Wars. Trocar de projeto' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Revisar: Reduzir em 10%: Estilingue/ })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Estilingue do gnomo' })).toBeVisible();

    await page.getByRole('link', { name: 'Todos os projetos' }).click();
    await page.getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: /^Abrir Vesper,/ }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${vesperId}/mapa$`));
    await expect(page.getByRole('link', { name: 'Projeto Vesper. Trocar de projeto' })).toBeVisible();
    await expect(page.getByText('Nenhuma decisão pendente. Quando uma peça precisar de você, ela aparece aqui.')).toBeVisible();
    await expect(page.getByText('Estilingue do gnomo')).toHaveCount(0);
  });

  test('projetos de mesmo nome ficam distinguíveis; renomear e duplicar para teste', async ({ page }) => {
    await openApp(page);
    const first = await seedProject(page, 'Vesper');
    const second = await seedProject(page, 'Vesper');
    await page.reload();
    await openApp(page);

    const recent = page.getByRole('list', { name: 'Projetos recentes' });
    await expect(recent.getByRole('listitem')).toHaveCount(2);
    // O início do id aparece no cartão e no nome acessível de cada ação.
    for (const id of [first, second]) {
      await expect(recent.getByText(`id ${id.slice(0, 8)}`)).toBeVisible();
      await expect(recent.getByRole('button', { name: new RegExp(`^Abrir Vesper, .*id ${id.slice(0, 8)}$`) })).toHaveCount(1);
    }

    await recent.getByRole('button', { name: new RegExp(`^Renomear Vesper, .*id ${first.slice(0, 8)}$`) }).click();
    const rename = page.getByRole('dialog', { name: 'Renomear projeto' });
    await rename.getByLabel('Nome do projeto').fill('   ');
    await expect(rename.getByRole('button', { name: /Salvar nome/ })).toHaveAttribute('aria-disabled', 'true');
    await expect(rename.getByRole('button', { name: /Salvar nome/ })).toHaveAccessibleDescription('Dê um nome ao projeto.');
    await rename.getByLabel('Nome do projeto').fill('Vesper II');
    await rename.getByRole('button', { name: 'Salvar nome' }).click();
    await expect(rename).toBeHidden();
    await expect(recent.getByRole('heading', { name: 'Vesper II' })).toBeVisible();
    await expect(recent.getByRole('heading', { name: 'Vesper', exact: true })).toHaveCount(1);

    await recent.getByRole('button', { name: /^Duplicar Vesper II para teste,/ }).click();
    const duplicate = page.getByRole('dialog', { name: 'Duplicar para teste' });
    await expect(duplicate.getByLabel('Nome do projeto')).toHaveValue('Vesper II (cópia de teste)');
    await duplicate.getByRole('button', { name: 'Duplicar' }).click();
    await expect(duplicate).toBeHidden();
    await expect(recent.getByRole('listitem')).toHaveCount(3);
    const copy = recent.getByRole('listitem').filter({ hasText: 'Vesper II (cópia de teste)' });
    await expect(copy.getByText('Cópia de teste', { exact: true })).toBeVisible();
    expect(await callsTo(page, 'duplicate_project')).toHaveLength(1);
  });

  test('clicar no bloqueio leva à decisão correta', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto com bloqueio', true);
    await setMockSpeed(page, 0);
    await setNextOutcome(page, 'qa_fail');
    await sendByBridge(page, projectId, REQUEST);
    await waitForIdle(page, projectId);
    const ids = await page.evaluate((id) => {
      const work = window.__vultorMock?.state.projects[id]?.works.find((w) => w.state === 'qa_failed');
      return { assetId: work?.assetId ?? '', workId: work?.id ?? '', revisionId: work?.currentRevisionId ?? '' };
    }, projectId);
    const decisionUrl = new RegExp(`#/p/${projectId}/qualidade/${ids.assetId}\\?(?=.*workId=${ids.workId})(?=.*revisionId=${ids.revisionId})`);

    await gotoArea(page, projectId, 'mapa');
    await expect(page.getByRole('button', { name: '1 bloqueio' })).toBeVisible();

    // Pelo nó bloqueado do mapa: motivo em texto e ação que leva ao laudo.
    const node = page.getByRole('button', { name: /^Qualidade, Vega: Bloqueado\./ });
    await node.click();
    const detail = page.getByRole('region', { name: 'Detalhes de Qualidade' });
    await expect(detail.getByText('Motivo: O QA reprovou uma verificação obrigatória.')).toBeVisible();
    await detail.getByRole('button', { name: 'Ver laudo' }).click();
    await expect(page).toHaveURL(decisionUrl);
    await expect(page).toHaveTitle('Qualidade · VultorStudio');

    // Pela lista de decisões do mapa.
    await page.goBack();
    await page.getByRole('button', { name: /^Reprovado no QA: Reduzir em 10%: Estilingue/ }).click();
    await expect(page).toHaveURL(decisionUrl);

    // Pelo sino da barra superior, em qualquer área.
    await gotoArea(page, projectId, 'biblioteca');
    await page.getByRole('button', { name: 'Decisões com você: 1' }).click();
    await page.getByRole('dialog', { name: 'Decisões com você' }).getByRole('button', { name: /^Reprovado no QA: Reduzir em 10%: Estilingue/ }).click();
    await expect(page).toHaveURL(decisionUrl);
  });

  test('falha de um passo vira bloqueio com nova tentativa direta do mapa', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto com falha', true);
    await setMockSpeed(page, 0);
    await setNextOutcome(page, 'job_fail');
    await sendByBridge(page, projectId, REQUEST);
    await waitForIdle(page, projectId);

    await gotoArea(page, projectId, 'mapa');
    await page.getByRole('button', { name: /^Modelagem 3D, Atlas: Bloqueado\./ }).click();
    const detail = page.getByRole('region', { name: 'Detalhes de Modelagem 3D' });
    await expect(detail.getByText('Motivo: O passo de modelagem terminou com erro. O arquivo original não foi alterado.')).toBeVisible();
    await detail.getByRole('button', { name: 'Nova tentativa' }).dblclick();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/`));
    expect(await callsTo(page, 'retry_work')).toHaveLength(1);
    await waitForIdle(page, projectId);
    await gotoArea(page, projectId, 'mapa');
    await expect(page.getByRole('button', { name: /^Revisar: Reduzir em 10%: Estilingue/ })).toBeVisible();
    await expect(page.getByText('Sem bloqueios')).toBeVisible();
  });

  test('a lista mostra os mesmos estados do grafo, e telas estreitas usam a lista', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de estados', true);
    await setMockSpeed(page, 0);
    await sendByBridge(page, projectId, REQUEST);
    await waitForIdle(page, projectId);
    await sendByBridge(page, projectId, 'reduza o estilingue 10%');
    await gotoArea(page, projectId, 'mapa');

    const graph = page.getByRole('region', { name: 'Mapa do fluxo de produção' });
    await expect(graph).toBeVisible();
    const fromGraph = await nodeLabels(page, 'section.network');
    expect(fromGraph).toHaveLength(4);
    expect(fromGraph[0]).toMatch(/^Coordenação, Gestor: Aguardando você\./);
    expect(fromGraph[1]).toMatch(/^Direção de Arte, Iris: Disponível\./);
    expect(fromGraph[2]).toMatch(/^Modelagem 3D, Atlas: Disponível\./);
    expect(fromGraph[3]).toMatch(/^Qualidade, Vega: Aguardando você\./);
    // O estado está escrito em cada cartão, não só na cor.
    await expect(graph.getByText('Aguardando você')).toHaveCount(2);

    await page.getByRole('tab', { name: 'Lista' }).click();
    await expect(graph).toBeHidden();
    const list = page.getByRole('list', { name: 'Áreas do fluxo de produção' });
    await expect(list.getByRole('listitem')).toHaveCount(4);
    expect(await nodeLabels(page, 'ul.directory')).toEqual(fromGraph);
    await expect(list.getByText('Aguardando você')).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Zoom do mapa' })).toBeHidden();

    // Em tela estreita a lista vale mesmo com a aba "Mapa" escolhida.
    await page.getByRole('tab', { name: 'Mapa' }).click();
    await expect(graph).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(graph).toBeHidden();
    expect(await nodeLabels(page, 'ul.directory')).toEqual(fromGraph);
  });

  test('voltar ao mapa preserva a seleção, o zoom e o filtro de peça', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de navegação', true);
    await gotoArea(page, projectId, 'mapa');

    const assetId = await page.evaluate((id) => window.__vultorMock?.state.projects[id]?.assets[0]?.id ?? '', projectId);
    await page.getByRole('combobox', { name: 'Filtrar o mapa por peça' }).selectOption({ label: 'Estilingue do gnomo' });
    await page.getByRole('button', { name: 'Aumentar o zoom do mapa' }).click();
    await expect(page.getByRole('group', { name: 'Zoom do mapa' }).getByRole('status')).toHaveText('125%');
    const node = page.getByRole('button', { name: /^Modelagem 3D, Atlas:/ });
    await node.click();
    await expect(node).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('region', { name: 'Detalhes de Modelagem 3D' }).getByRole('link', { name: 'Abrir Modelagem 3D' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/${assetId}$`));
    await page.goBack();

    await expect(page.getByRole('heading', { level: 1, name: 'Fluxo de produção' })).toBeVisible();
    await expect(node).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('group', { name: 'Zoom do mapa' }).getByRole('status')).toHaveText('125%');
    await expect(page.getByRole('combobox', { name: 'Filtrar o mapa por peça' })).toHaveValue(assetId);
    await expect(page.getByRole('region', { name: 'Detalhes de Modelagem 3D' })).toBeVisible();

    // No limite do zoom o botão explica por que não age.
    await page.getByRole('button', { name: 'Aumentar o zoom do mapa' }).click();
    await expect(page.getByRole('group', { name: 'Zoom do mapa' }).getByRole('status')).toHaveText('150%');
    await expect(page.getByRole('button', { name: 'Aumentar o zoom do mapa. O zoom já está no máximo.' })).toHaveAttribute('aria-disabled', 'true');
  });
});
