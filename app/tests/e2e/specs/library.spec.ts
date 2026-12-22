import { expect, test, type Page } from '@playwright/test';
import { callsTo, gotoArea, openApp, seedProject, setMockSpeed, setNextOutcome } from '../support/app';
import type { MockHooks } from '../mock/bridge';

/**
 * R10 · biblioteca, com a ponte de teste: histórico imutável por peça, versão atual, restauração,
 * exportação para pasta (pronta, com falha, repetida) e origem da peça.
 */
const ASSET = 'Estilingue do gnomo';

async function openLibrary(page: Page, name: string): Promise<string> {
  await openApp(page);
  const projectId = await seedProject(page, name, true);
  await gotoArea(page, projectId, 'biblioteca');
  await expect(page.getByRole('heading', { level: 1, name: 'Biblioteca' })).toBeVisible();
  return projectId;
}

function assetBlock(page: Page, name = ASSET) {
  return page.getByRole('region', { name: `Versões de ${name}` });
}

test.describe('R10 · biblioteca', () => {
  test('mostra origem, histórico e versão atual; restaurar troca a atual sem apagar nada', async ({ page }) => {
    const projectId = await openLibrary(page, 'Projeto da biblioteca');
    const block = assetBlock(page);

    // Origem e licença vêm do núcleo, com o arquivo de origem e o hash.
    await expect(block.getByText('Versão atual: v02')).toBeVisible();
    await expect(block.getByText('Exemplo que acompanha o aplicativo')).toBeVisible();
    await expect(block.getByText('Cena de exemplo que acompanha o VultorStudio. Uso livre para testes.')).toBeVisible();
    await expect(block.locator('dl')).toContainText(/gnomo_estilingue_exemplo\.blend\s*·\s*hash\s+[0-9a-f]{12}…/);

    const versions = block.getByRole('list', { name: `Histórico de versões de ${ASSET}` }).getByRole('listitem');
    await expect(versions).toHaveCount(2);
    const v02 = versions.filter({ hasText: 'v02' });
    const v01 = versions.filter({ hasText: 'v01' });
    await expect(v02.getByText('Atual', { exact: true })).toBeVisible();
    await expect(v02.getByText('Aprovada', { exact: true })).toBeVisible();
    await expect(v02).toContainText('Estilingue reduzido em 5% com a empunhadura fixa na mão.');
    await expect(v02).toContainText(/Ajuste de escala\s*·\s*aprovada em \d{2}\/\d{2}\/\d{4}[\s\S]*·\s*manifesto\s+[0-9a-f]{12}…/);
    await expect(v01).toContainText(/Versão inicial\s*·\s*aprovada em [\s\S]*·\s*manifesto\s+[0-9a-f]{12}…/);
    await expect(v01.getByText('Atual', { exact: true })).toHaveCount(0);
    // Só a versão aprovada que não é a atual pode ser restaurada; a inicial não tem com o que comparar.
    await expect(v02.getByRole('button', { name: /^Restaurar/ })).toHaveCount(0);
    await expect(v01.getByRole('link', { name: /^Comparar/ })).toHaveCount(0);

    await v01.getByRole('button', { name: `Restaurar ${ASSET} v01` }).click();
    const dialog = page.getByRole('dialog', { name: 'Restaurar versão' });
    await expect(dialog).toContainText(`${ASSET}: v01 volta a ser a versão atual. A versão atual de agora (v02) continua guardada no histórico.`);
    await dialog.getByRole('button', { name: 'Restaurar' }).dblclick();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(`${ASSET}: v01 voltou a ser a versão atual.`)).toBeVisible();
    expect(await callsTo(page, 'restore_revision')).toHaveLength(1);

    await expect(block.getByText('Versão atual: v01')).toBeVisible();
    await expect(versions).toHaveCount(2);
    await expect(v01.getByText('Atual', { exact: true })).toBeVisible();
    await expect(v02.getByText('Atual', { exact: true })).toHaveCount(0);
    await expect(v02.getByRole('button', { name: `Restaurar ${ASSET} v02` })).toBeVisible();
    await expect(block.getByRole('list', { name: `Decisões sobre ${ASSET}` }).getByRole('listitem').filter({ hasText: 'Restaurada como versão atual' })).toContainText(
      'Restaurada como versão atual · v01 · Diretor',
    );

    // A escolha fica gravada: depois de recarregar, v01 continua sendo a atual.
    await page.reload();
    await gotoArea(page, projectId, 'biblioteca');
    await expect(assetBlock(page).getByText('Versão atual: v01')).toBeVisible();

    await assetBlock(page).getByRole('link', { name: `Comparar ${ASSET} v02 com a base` }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/.+`));
  });

  test('peça alterada por fora: o núcleo recusa a restauração, a tela relê e a nova tentativa vale', async ({ page }) => {
    const projectId = await openLibrary(page, 'Projeto com versão concorrente');
    await assetBlock(page).getByRole('button', { name: `Restaurar ${ASSET} v01` }).click();
    const dialog = page.getByRole('dialog', { name: 'Restaurar versão' });
    await expect(dialog).toBeVisible();

    // Outra ação mudou a peça depois de a tela ser desenhada.
    await page.evaluate((id) => {
      const asset = (window.__vultorMock as MockHooks).state.projects[id]?.assets[0];
      if (asset) Object.assign(asset, { name: 'Estilingue renomeado', head: { ...asset.head, lockVersion: asset.head.lockVersion + 1 } });
    }, projectId);

    await dialog.getByRole('button', { name: 'Restaurar' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('A peça mudou desde que esta tela foi aberta. Confira a versão atual e tente de novo.');
    // Depois da recusa o diálogo mostra o estado relido, não o antigo.
    await expect(dialog).toContainText('Estilingue renomeado: v01 volta a ser a versão atual.');
    await dialog.getByRole('button', { name: 'Restaurar' }).click();
    await expect(dialog).toBeHidden();
    await expect(assetBlock(page, 'Estilingue renomeado').getByText('Versão atual: v01')).toBeVisible();

    const calls = await callsTo(page, 'restore_revision');
    expect(calls).toHaveLength(2);
    // Pedido com outra versão de bloqueio é outra intenção: não reaproveita o requestId recusado.
    expect(calls[1]?.requestId).not.toBe(calls[0]?.requestId);
  });

  test('exporta para outra pasta e abre a pasta da exportação', async ({ page }) => {
    const projectId = await openLibrary(page, 'Projeto de exportação');
    await setMockSpeed(page, 4);
    const block = assetBlock(page);
    await block.getByRole('button', { name: `Exportar ${ASSET} v02` }).click();

    const dialog = page.getByRole('dialog', { name: 'Exportar versão' });
    await expect(dialog).toContainText(`${ASSET} v02 será copiada para uma subpasta nova, com o manifesto. Nada é sobrescrito e o arquivo original não muda.`);
    await expect(dialog.getByRole('radio', { name: /^Pasta do projeto/ })).toBeChecked();
    await expect(dialog.getByRole('radio', { name: /^Pasta do projeto/ })).toHaveAccessibleName(/Pasta padrão de exportações do aplicativo/);

    // "Outra pasta" sem pasta escolhida: o botão explica o que falta e não envia nada.
    await dialog.getByRole('radio', { name: /^Outra pasta/ }).check();
    const submit = dialog.getByRole('button', { name: /^Exportar/ });
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    await expect(submit).toHaveAccessibleDescription('Escolha a pasta de destino.');
    await submit.click({ force: true });
    expect(await callsTo(page, 'export_release')).toHaveLength(0);

    // Cancelar a caixa de pasta não muda nada.
    await page.evaluate(() => {
      (window.__vultorMock as MockHooks).controls.nextPick = null;
    });
    await dialog.getByRole('button', { name: 'Escolher pasta' }).click();
    await expect(dialog.getByRole('radio', { name: /^Outra pasta/ })).toHaveAccessibleName(/Nenhuma pasta escolhida/);

    await dialog.getByRole('button', { name: 'Escolher pasta' }).click();
    await expect(dialog.getByRole('radio', { name: /^Outra pasta/ })).toHaveAccessibleName(/Pasta de teste\\Exportações/);
    await expect(submit).not.toHaveAttribute('aria-disabled', 'true');
    await submit.dblclick();
    await expect(dialog).toBeHidden();
    expect(await callsTo(page, 'export_release')).toHaveLength(1);

    const rows = block.getByRole('list', { name: `Exportações de ${ASSET}` }).getByRole('listitem');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('v02 · Pasta de teste\\Exportações\\Estilingue_do_gnomo_v02_1');
    // O andamento aparece em texto: primeiro copiando, depois exportada com o hash do manifesto.
    await expect(rows.getByText('Copiando', { exact: true })).toBeVisible();
    await expect(rows.getByRole('button', { name: /Abrir pasta/ })).toHaveCount(0);
    await expect(rows.getByText('Exportada', { exact: true })).toBeVisible();
    await expect(rows).toContainText(/manifesto [0-9a-f]{12}…/);

    await rows.getByRole('button', { name: 'Abrir pasta da exportação de v02' }).click();
    await expect.poll(() => page.evaluate(() => (window.__vultorMock as MockHooks).controls.reveals)).toHaveLength(1);
    const exportId = await page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.exports[0]?.id, projectId);
    expect(await page.evaluate(() => (window.__vultorMock as MockHooks).controls.reveals[0])).toEqual({ projectId, exportId });
  });

  test('cópia que falha vira decisão pendente até "Repetir cópia" terminar', async ({ page }) => {
    const projectId = await openLibrary(page, 'Projeto com cópia falha');
    const assetId = await page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.assets[0]?.id ?? '', projectId);
    await setNextOutcome(page, 'export_fail');
    const block = assetBlock(page);
    await block.getByRole('button', { name: `Exportar ${ASSET} v02` }).click();
    await page.getByRole('dialog', { name: 'Exportar versão' }).getByRole('button', { name: /^Exportar/ }).click();

    const rows = block.getByRole('list', { name: `Exportações de ${ASSET}` }).getByRole('listitem');
    await expect(rows.getByText('Cópia falhou', { exact: true })).toBeVisible();
    await expect(rows).toContainText('A cópia para a pasta de destino não terminou. Confira o espaço e o acesso à pasta e use "Repetir cópia".');
    await expect(rows).toContainText('v02 · Pasta padrão de exportações\\Estilingue_do_gnomo_v02_1');

    // A pendência aparece no sino e leva de volta à peça na biblioteca.
    await page.getByRole('button', { name: 'Decisões com você: 1' }).click();
    await page
      .getByRole('dialog', { name: 'Decisões com você' })
      .getByRole('button', { name: /^Exportação pendente: Estilingue do gnomo v02/ })
      .click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/biblioteca\\?assetId=${assetId}$`));

    await rows.getByRole('button', { name: 'Repetir cópia de v02' }).click();
    await expect(rows.getByText('Exportada', { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(rows.getByRole('button', { name: /Repetir cópia/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Decisões com você: nenhuma pendente' })).toBeVisible();
    expect(await callsTo(page, 'retry_export')).toHaveLength(1);
    expect(await callsTo(page, 'export_release')).toHaveLength(1);
  });

  test('filtra por peça, também pela rota, e explica a peça sem versão', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de duas peças', true);
    // Segunda peça sem versão registrada, criada direto no estado de teste antes de abrir o projeto.
    const firstId = await page.evaluate((id) => {
      const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
      const first = snapshot?.assets[0];
      if (!snapshot || !first) return '';
      snapshot.assets.push({ ...structuredClone(first), id: 'peca-sem-versao', name: 'Pá do gnomo', origin: 'imported', originNote: 'Feita pelo diretor.', head: { ...first.head, approvedRevisionId: null } });
      return first.id;
    }, projectId);
    await gotoArea(page, projectId, 'biblioteca');

    await expect(assetBlock(page)).toBeVisible();
    const second = assetBlock(page, 'Pá do gnomo');
    await expect(second.getByText('Versão atual: — (nenhuma versão aprovada ainda)')).toBeVisible();
    await expect(second.getByText('Esta peça ainda não tem versão registrada.')).toBeVisible();
    await expect(second.getByText('Importada', { exact: true })).toBeVisible();
    await expect(second.getByText('Feita pelo diretor.')).toBeVisible();

    const filter = page.getByRole('combobox', { name: 'Filtrar a biblioteca por peça' });
    await filter.selectOption({ label: 'Pá do gnomo' });
    await expect(assetBlock(page)).toHaveCount(0);
    await expect(second).toBeVisible();
    // A peça filtrada acompanha a próxima mensagem ao Gestor.
    await expect(page.getByRole('form', { name: 'Mensagem ao Gestor' }).getByText('Peça: Pá do gnomo')).toBeVisible();

    await page.goto(`/#/p/${projectId}/biblioteca?assetId=${firstId}`);
    await expect(filter).toHaveValue(firstId);
    await expect(assetBlock(page)).toBeVisible();
    await expect(second).toHaveCount(0);

    await filter.selectOption({ label: 'Todas as peças' });
    await expect(page.getByRole('region', { name: /^Versões de / })).toHaveCount(2);
  });

  test('projeto sem peças mostra o estado vazio com os dois caminhos', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto vazio');
    await gotoArea(page, projectId, 'biblioteca');
    await expect(page.getByRole('heading', { name: 'Nenhuma peça neste projeto' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Filtrar a biblioteca por peça' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: /^Versões de / })).toHaveCount(0);
    await expect(page.locator('main.content').getByRole('link', { name: 'Abrir Modelagem 3D' })).toHaveAttribute('href', `#/p/${projectId}/modelagem`);

    await page.locator('main.content').getByRole('button', { name: 'Falar com o Gestor' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/gestor$`));
    await expect(page.getByRole('textbox', { name: 'Mensagem para o Gestor' })).toBeFocused();
  });
});
