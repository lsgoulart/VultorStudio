import { expect, test, type Page } from '@playwright/test';
import { callsTo, gotoArea, openApp, seedProject } from '../support/app';
import type { MockHooks } from '../mock/bridge';

/**
 * R11 · conectores, com a ponte de teste: estado vindo do núcleo, "Testar", executável do Blender,
 * endereço só local, modelo padrão e escolha por projeto. Nada aqui testa um serviço de verdade.
 */
async function openConnectors(page: Page, name: string): Promise<string> {
  await openApp(page);
  const projectId = await seedProject(page, name, true);
  await gotoArea(page, projectId, 'conectores');
  await expect(page.getByRole('heading', { level: 1, name: 'Conectores' })).toBeVisible();
  return projectId;
}

function card(page: Page, name: 'Blender' | 'ComfyUI' | 'Ollama') {
  return page.getByRole('article', { name });
}

/** Define se o serviço "está no ar" para o próximo teste do conector. */
async function setService(page: Page, kind: 'blender' | 'comfyui' | 'ollama', up: boolean): Promise<void> {
  await page.evaluate(
    ([k, value]) => {
      const extra = (window.__vultorMock as MockHooks).state.extra;
      extra.services = { ...((extra.services as Record<string, boolean> | undefined) ?? {}), [k]: value };
    },
    [kind, up] as const,
  );
}

test.describe('R11 · conectores', () => {
  test('mostra estado, versão, capacidades, problema, solução e o que continua disponível', async ({ page }) => {
    await openConnectors(page, 'Projeto de conectores');

    const blender = card(page, 'Blender');
    await expect(blender.getByText('Disponível', { exact: true })).toBeVisible();
    await expect(blender).toContainText('Blender de teste');
    await expect(blender).toContainText('blender.exe (executável de teste)');
    await expect(blender).toContainText('Ainda não testado');
    await expect(blender.getByRole('list', { name: 'Capacidades do Blender' }).getByRole('listitem')).toHaveText([
      'Inspecionar cena',
      'Aplicar escala em cópia',
      'Construir estilingue',
      'Renderizar vistas',
      'Validar em processo separado',
    ]);
    await expect(blender.getByRole('note')).toHaveCount(0);

    const comfy = card(page, 'ComfyUI');
    await expect(comfy.getByText('Não encontrado', { exact: true })).toBeVisible();
    await expect(comfy.getByRole('note')).toHaveText(/^Problema: Nenhum ComfyUI respondeu neste endereço\.\s*Como resolver: Abra o ComfyUI neste computador e clique em Testar\.$/);
    await expect(comfy).toContainText('Sem este conector continua disponível: Importar uma imagem como conceito; Usar o esboço geométrico (sem IA).');
    await expect(comfy.getByLabel('Checkpoint padrão')).toBeDisabled();
    await expect(comfy).toContainText('A lista aparece depois de um teste bem-sucedido.');
    await expect(comfy.getByLabel('Endereço neste computador')).toHaveValue('http://127.0.0.1:8188');

    const ollama = card(page, 'Ollama');
    await expect(ollama.getByText('Não encontrado', { exact: true })).toBeVisible();
    await expect(ollama).toContainText('Sem este conector continua disponível: Modo guiado (sem LLM).');
    await expect(ollama.getByLabel('Endereço neste computador')).toHaveValue('http://127.0.0.1:11434');
  });

  test('"Testar" relê o serviço; modelo padrão e escolha por projeto ficam gravados', async ({ page }) => {
    await openConnectors(page, 'Projeto com serviços locais');
    const comfy = card(page, 'ComfyUI');
    const ollama = card(page, 'Ollama');

    // Sem o serviço no ar, testar de novo mantém o problema e registra a hora do teste.
    await comfy.getByRole('button', { name: 'Testar ComfyUI' }).click();
    await expect(comfy.getByText('Ainda não testado')).toHaveCount(0);
    await expect(comfy.getByText('Não encontrado', { exact: true })).toBeVisible();

    await setService(page, 'comfyui', true);
    await comfy.getByRole('button', { name: 'Testar ComfyUI' }).click();
    await expect(comfy.getByText('Disponível', { exact: true })).toBeVisible();
    await expect(comfy).toContainText('ComfyUI de teste');
    await expect(comfy.getByRole('note')).toHaveCount(0);
    await expect(comfy.getByRole('list', { name: 'Capacidades do ComfyUI' }).getByRole('listitem')).toHaveCount(2);
    await expect(comfy.getByLabel('Checkpoint padrão')).toHaveValue('estudio_teste_a.safetensors');
    expect(await callsTo(page, 'probe_connector')).toHaveLength(2);

    await comfy.getByLabel('Checkpoint padrão').selectOption('estudio_teste_b.safetensors');
    await expect(page.getByText('Checkpoint padrão do ComfyUI: estudio_teste_b.safetensors.')).toBeVisible();
    await expect(comfy.getByLabel('Checkpoint padrão')).toHaveValue('estudio_teste_b.safetensors');
    expect(await callsTo(page, 'configure_connector')).toHaveLength(1);

    await setService(page, 'ollama', true);
    await ollama.getByRole('button', { name: 'Testar Ollama' }).click();
    await expect(ollama.getByLabel('Modelo padrão')).toHaveValue('modelo-teste:7b');

    // Planejador e checkpoint deste projeto, pelos ajustes do projeto.
    const use = page.getByRole('region', { name: 'Neste projeto' });
    await expect(use).toContainText('Modo guiado (sem LLM)');
    await expect(use).toContainText('Padrão do conector');
    await use.getByRole('button', { name: 'Alterar nos ajustes do projeto' }).click();
    const settings = page.getByRole('dialog', { name: 'Ajustes do projeto' });
    await settings.getByRole('radio', { name: /^Ollama local/ }).check();
    await settings.getByLabel('Modelo do Ollama').selectOption('modelo-teste:3b');
    await settings.getByLabel('Checkpoint do ComfyUI').selectOption('estudio_teste_a.safetensors');
    await settings.getByRole('button', { name: 'Salvar ajustes' }).click();
    await expect(settings).toBeHidden();
    await expect(use).toContainText('Ollama local · modelo-teste:3b');
    await expect(use).toContainText('estudio_teste_a.safetensors');
    expect(await callsTo(page, 'update_project')).toHaveLength(1);
    // O rótulo do planejador acompanha a escolha na barra superior e no composer.
    await expect(page.getByRole('banner').getByRole('link', { name: /Ollama local · modelo-teste:3b/ })).toBeVisible();
    await expect(page.getByRole('form', { name: 'Mensagem ao Gestor' }).getByRole('link', { name: 'Ollama local · modelo-teste:3b' })).toBeVisible();

    // Vale só para este projeto: outro projeto continua no modo guiado.
    const otherId = await seedProject(page, 'Outro projeto');
    await gotoArea(page, otherId, 'conectores');
    await expect(page.getByRole('region', { name: 'Neste projeto' })).toContainText('Modo guiado (sem LLM)');
    // O conector é do aplicativo: continua disponível no outro projeto.
    await expect(card(page, 'ComfyUI').getByText('Disponível', { exact: true })).toBeVisible();
  });

  test('endereço fora deste computador é recusado e o campo mantém o que foi digitado', async ({ page }) => {
    await openConnectors(page, 'Projeto de endereço');
    const comfy = card(page, 'ComfyUI');
    const address = comfy.getByLabel('Endereço neste computador');

    await address.fill('http://192.168.0.10:8188');
    await comfy.getByRole('button', { name: 'Salvar endereço do ComfyUI' }).click();
    await expect(comfy.getByRole('alert')).toHaveText('Só endereços deste computador são aceitos (127.0.0.1 ou localhost). Use, por exemplo, http://127.0.0.1:8188.');
    await expect(address).toHaveValue('http://192.168.0.10:8188');
    await expect(comfy.locator('dl')).toContainText('http://127.0.0.1:8188');

    await address.fill('http://localhost:8190/');
    await comfy.getByRole('button', { name: 'Salvar endereço do ComfyUI' }).click();
    await expect(comfy.getByRole('alert')).toHaveCount(0);
    await expect(comfy.locator('dl')).toContainText('http://localhost:8190');
    await expect(page.getByText('Endereço do ComfyUI salvo.')).toBeVisible();
    await expect(address).toHaveValue('http://localhost:8190');

    await comfy.getByRole('button', { name: 'Restaurar endereço padrão do ComfyUI' }).click();
    await expect(comfy.locator('dl')).toContainText('http://127.0.0.1:8188');
    await expect(address).toHaveValue('http://127.0.0.1:8188');
    // Um pedido recusado e dois aceitos; nenhum saiu para outro endereço.
    expect(await callsTo(page, 'configure_connector')).toHaveLength(3);
  });

  test('Blender: escolher o executável, cancelar a escolha e voltar à detecção automática', async ({ page }) => {
    await openConnectors(page, 'Projeto do Blender');
    const blender = card(page, 'Blender');

    await page.evaluate(() => {
      (window.__vultorMock as MockHooks).controls.nextPick = null;
    });
    await blender.getByRole('button', { name: 'Escolher executável' }).click();
    await expect(blender).toContainText('blender.exe (executável de teste)');
    expect(await callsTo(page, 'configure_connector')).toHaveLength(0);

    await blender.getByRole('button', { name: 'Escolher executável' }).click();
    await expect(blender.locator('dl')).toContainText('Pasta de teste\\blender.exe');
    await expect(page.getByText('Executável do Blender definido.')).toBeVisible();

    await blender.getByRole('button', { name: 'Detectar automaticamente' }).click();
    await expect(blender.locator('dl')).toContainText('blender.exe (detecção automática)');
    expect(await callsTo(page, 'configure_connector')).toHaveLength(2);

    // Blender fora do ar: o cartão diz o problema, a solução e o que continua possível.
    await setService(page, 'blender', false);
    await blender.getByRole('button', { name: 'Testar Blender' }).click();
    await expect(blender.getByText('Não encontrado', { exact: true })).toBeVisible();
    await expect(blender.getByRole('note')).toHaveText(/^Problema: O Blender não foi encontrado\.\s*Como resolver: Escolha o executável do Blender e clique em Testar\.$/);
    await expect(blender).toContainText('Sem este conector continua disponível: Conversar com o Gestor e preparar conceitos.');
  });

  test('falha do teste aparece no cartão do conector, com a ação sugerida', async ({ page }) => {
    await openConnectors(page, 'Projeto de falha no teste');
    const ollama = card(page, 'Ollama');
    await page.evaluate(() => (window.__vultorMock as MockHooks).failNext('probe_connector', 'O teste do conector não terminou.', 'Tente de novo em instantes.'));
    await ollama.getByRole('button', { name: 'Testar Ollama' }).click();
    await expect(ollama.getByRole('alert')).toHaveText('O teste do conector não terminou. Tente de novo em instantes.');
    await expect(card(page, 'ComfyUI').getByRole('alert')).toHaveCount(0);

    await ollama.getByRole('button', { name: 'Testar Ollama' }).click();
    await expect(ollama.getByRole('alert')).toHaveCount(0);
    await expect(ollama.getByText('Ainda não testado')).toHaveCount(0);
  });
});
