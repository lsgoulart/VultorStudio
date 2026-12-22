import { expect, test } from '@playwright/test';
import { gotoArea, openApp, seedProject } from '../support/app';

test.describe('fundação da interface com a ponte de teste', () => {
  test('abre a lista de projetos e a moldura de um projeto', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });

    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de fumaça', true);
    await gotoArea(page, projectId, 'mapa');

    const nav = page.getByRole('navigation', { name: 'Áreas do projeto' });
    for (const name of ['Mapa do estúdio', 'Conversa', 'Direção de Arte', 'Modelagem 3D', 'Qualidade', 'Comparador', 'Biblioteca', 'Conectores', 'Piloto e diário']) {
      await expect(nav.getByRole('link', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    await expect(nav.getByRole('link', { name: /^Mapa do estúdio/ })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('textbox', { name: 'Mensagem para o Gestor' })).toBeVisible();
    await expect(page).toHaveTitle('Mapa do estúdio · VultorStudio');

    // Rota desconhecida volta para a lista de projetos, sem tela em branco.
    await page.goto('/#/caminho/que/nao/existe');
    await expect(page.getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('projeto inexistente mostra erro com saída, sem dados inventados', async ({ page }) => {
    await openApp(page);
    await page.goto('/#/p/nao-existe/mapa');
    await expect(page.getByRole('heading', { name: 'Não foi possível abrir o projeto' })).toBeVisible();
    await expect(page.getByText('Projeto não encontrado.')).toBeVisible();
    await page.getByRole('link', { name: 'Voltar aos projetos' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible();
  });
});
