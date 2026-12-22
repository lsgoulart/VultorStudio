import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { MockHooks } from '../mock/bridge';
import { EVIDENCE_DIR } from '../playwright.config';
import { callsTo, gotoArea, openApp, seedProject, sendByBridge, setMockSpeed, setNextOutcome, waitForIdle } from '../support/app';

/**
 * Qualidade com a ponte de teste: laudo por versão, regra reprovada em destaque com o número medido,
 * falha técnica separada de reprovação, revalidar, corrigir e histórico de tentativas.
 * Teste de tela. Os números vêm da fila simulada, não de uma medição no Blender.
 */
const REQUEST = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão';
const SHOTS = path.join(EVIDENCE_DIR, 'production');

interface Scene {
  projectId: string;
  assetId: string;
  revisionId: string;
  workId: string;
}

/**
 * A fila simulada mede e desenha cada candidata a partir da escala da base, mas o projeto de exemplo não
 * registra a escala das versões que já traz. Sem isto a candidata sairia de 180 mm, e não dos 171 mm da v02.
 */
async function alignExampleScale(page: Page, projectId: string): Promise<void> {
  await page.evaluate((id) => {
    const mock = window.__vultorMock as MockHooks;
    const store = (mock.state.extra.pipeline ??= { drawScale: {}, specs: {} }) as { drawScale: Record<string, number> };
    for (const revision of mock.state.projects[id]?.revisions ?? []) {
      const height = revision.measurements.height_mm;
      if (typeof height === 'number') store.drawScale[revision.id] = height / 180;
    }
  }, projectId);
}

function currentWork(page: Page, projectId: string) {
  return page.evaluate((id) => {
    const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
    const work = snapshot?.works.find((item) => item.kind === 'scale' && item.state !== 'approved');
    return work ? { assetId: work.assetId ?? '', revisionId: work.currentRevisionId ?? '', workId: work.id, state: work.state, correctionsLeft: work.correctionsLeft } : null;
  }, projectId);
}

/** Projeto de exemplo com um pedido de ajuste já processado pela fila simulada. */
async function scenario(page: Page, outcome?: 'qa_fail'): Promise<Scene> {
  await openApp(page);
  const projectId = await seedProject(page, 'Projeto de qualidade', true);
  await alignExampleScale(page, projectId);
  await setMockSpeed(page, 0);
  if (outcome) await setNextOutcome(page, outcome);
  await sendByBridge(page, projectId, REQUEST);
  await waitForIdle(page, projectId);
  const found = await currentWork(page, projectId);
  expect(found, 'o pedido de ajuste deve ter produzido uma candidata').not.toBeNull();
  return { projectId, assetId: found!.assetId, revisionId: found!.revisionId, workId: found!.workId };
}

/**
 * Falha técnica do validador: a fila anda em tempo real até o trabalho chegar à validação e só então a
 * falha é forçada, para atingir a etapa de QA e não a de modelagem.
 */
async function technicalFailure(page: Page): Promise<Scene> {
  await openApp(page);
  const projectId = await seedProject(page, 'Projeto de qualidade', true);
  await alignExampleScale(page, projectId);
  await setMockSpeed(page, 2);
  await sendByBridge(page, projectId, REQUEST);
  await expect.poll(async () => (await currentWork(page, projectId))?.state, { timeout: 20_000, intervals: [100] }).toBe('validating');
  await setNextOutcome(page, 'job_fail');
  await waitForIdle(page, projectId);
  await setMockSpeed(page, 0);
  const found = await currentWork(page, projectId);
  return { projectId, assetId: found!.assetId, revisionId: found!.revisionId, workId: found!.workId };
}

function runsOf(page: Page, projectId: string, revisionId: string) {
  return page.evaluate(
    ([id, rev]) => ((window.__vultorMock as MockHooks).state.projects[id]?.qaRuns ?? []).filter((run) => run.revisionId === rev).map((run) => ({ attempt: run.attempt, verdict: run.verdict, checks: run.checks.length })),
    [projectId, revisionId] as const,
  );
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('[aria-label$=": carregando"]')).toHaveCount(0);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
}

/** `tela`: o que está à vista. `pagina`: a página inteira, do topo. `fim`: a tela com a página rolada até o fim. */
async function shot(page: Page, name: string, viewport: string, mode: 'tela' | 'pagina' | 'fim' = 'tela'): Promise<void> {
  await settle(page);
  if (mode === 'pagina') await page.evaluate(() => window.scrollTo(0, 0));
  if (mode === 'fim') await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.screenshot({ path: path.join(SHOTS, `${name}--${viewport}${mode === 'tela' ? '' : `--${mode}`}.png`), fullPage: mode === 'pagina', animations: 'disabled' });
}

function overflowOf(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.describe('qualidade', () => {
  test('reprovação: a regra aparece em destaque com o número, e a correção gera outra tentativa', async ({ page }) => {
    test.setTimeout(90_000);
    const { projectId, assetId, revisionId, workId } = await scenario(page, 'qa_fail');
    expect((await currentWork(page, projectId))?.state).toBe('qa_failed');

    await gotoArea(page, projectId, `qualidade/${assetId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v03' })).toBeVisible();
    await expect(page.locator('.sectionBar')).toContainText('Laudo: Reprovado');
    // Veredito em texto, com a contagem.
    const verdict = page.locator('p.verdict');
    await expect(verdict).toContainText('Reprovado');
    await expect(verdict).toContainText('2 de 3 verificações passaram · 1 reprovada');

    // A regra reprovada em destaque, com medido, limite e esperado.
    const failed = page.getByRole('list', { name: 'Verificações reprovadas' });
    await expect(failed.getByRole('listitem')).toHaveCount(1);
    await expect(failed).toContainText('Deslocamento da empunhadura: medido 3,40 mm · limite 0,10 mm · esperado 0,00 mm');
    await expect(failed).toContainText('Verificação obrigatória: bloqueia a aprovação.');

    // Laudo completo: esperado, medido, limite, unidade, veredito, evidência e ação recomendada.
    const report = page.getByRole('region', { name: 'Verificações do laudo de Estilingue do gnomo v03' });
    for (const column of ['Verificação', 'Esperado', 'Medido', 'Limite', 'Unidade', 'Veredito']) {
      await expect(report.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
    }
    // Um grupo por verificação: a linha dos números e, abaixo, evidência e ação recomendada.
    const groups = report.locator('tbody');
    await expect(groups).toHaveCount(3);
    const drift = groups.filter({ hasText: 'Deslocamento da empunhadura' });
    const numbers = drift.locator('tr.main td');
    await expect(numbers.nth(0)).toHaveText('0,00');
    await expect(numbers.nth(1)).toHaveText('3,40');
    await expect(numbers.nth(2)).toHaveText('0,10');
    await expect(numbers.nth(3)).toHaveText('mm');
    await expect(numbers.nth(4)).toHaveText('Reprovado');
    await expect(drift.locator('tr.main th')).toContainText('obrigatória');
    await expect(drift.locator('tr.extra')).toContainText('Evidência');
    await expect(drift.locator('tr.extra')).toContainText('Posição da âncora antes e depois.');
    await expect(drift.locator('tr.extra')).toContainText('Ação recomendada');
    const factor = groups.filter({ hasText: 'Fator de escala do alvo' });
    await expect(factor.locator('tr.main td').nth(0)).toHaveText('0,90');
    await expect(factor.locator('tr.main td').nth(1)).toHaveText('0,90');
    await expect(factor.locator('tr.main td').nth(2)).toHaveText('0,001');
    await expect(factor.locator('tr.main td').nth(4)).toHaveText('Aprovado');
    await expect(factor.locator('tr.extra')).toContainText('Dimensões do alvo antes e depois.');
    // A tabela cabe no painel: nada do laudo fica escondido atrás de rolagem horizontal nesta largura.
    expect(await report.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);

    // Hashes e versão do Blender do laudo.
    const files = page.getByRole('region', { name: 'Arquivos e ambiente' });
    await expect(files).toContainText('Ajuste de escala');
    await expect(files).toContainText('Blender de teste');
    await expect(files.locator('.hashText').first()).toHaveAttribute('title', /^[0-9a-f]{64}$/);

    // O teste negativo é inspecionável antes da correção: o comparador abre a candidata reprovada.
    await page.getByRole('link', { name: 'Ver no comparador' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/${revisionId}\\?`));
    await expect(page.getByRole('img', { name: /^Candidata v03/ })).toBeVisible();
    await page.getByRole('link', { name: 'Detalhar validação' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v03' })).toBeVisible();

    // Corrigir e revalidar: pede motivo, mostra as correções restantes e sai da base.
    await page.getByRole('button', { name: 'Corrigir e revalidar' }).click();
    const dialog = page.getByRole('dialog', { name: /^Corrigir e revalidar: / });
    await expect(dialog).toContainText('Correções restantes: 2 de 2.');
    await expect(dialog).toContainText('recalculada da base intacta, nunca da candidata reprovada');
    await dialog.getByLabel('Motivo da correção (opcional)').fill('Recalcular com o apoio fixo.');
    await dialog.getByRole('button', { name: 'Corrigir e revalidar' }).click();
    await expect(dialog).toBeHidden();
    expect(await callsTo(page, 'retry_work')).toHaveLength(1);
    await waitForIdle(page, projectId);

    // A nova tentativa é outra versão, aprovada pelo QA; a reprovada continua no histórico.
    const after = await currentWork(page, projectId);
    expect(after?.workId).toBe(workId);
    expect(after?.state).toBe('in_review');
    expect(after?.revisionId).not.toBe(revisionId);
    expect(after?.correctionsLeft).toBe(1);
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v04' })).toBeVisible();
    await expect(page.locator('p.verdict')).toContainText('3 de 3 verificações passaram');
    await expect(page.getByRole('list', { name: 'Verificações reprovadas' })).toHaveCount(0);
    await expect(page.locator('.workSide')).toContainText('correções restantes: 1 de 2');
    const history = page.getByRole('list', { name: 'Tentativas de QA deste trabalho, da mais recente para a mais antiga' });
    await expect(history.getByRole('listitem')).toHaveCount(2);
    // Na fila simulada o número do laudo de uma nova versão segue a tentativa do trabalho; no núcleo ele recomeça em 1.
    await expect(history.getByRole('listitem').nth(0)).toContainText(/v04 · tentativa \d de QA · Aprovado/);
    await expect(history.getByRole('listitem').nth(0)).toContainText('Em exibição');
    await expect(history.getByRole('listitem').nth(1)).toContainText('v03 · tentativa 1 de QA · Reprovado');

    // O laudo antigo continua legível, marcado como tentativa anterior.
    await history.getByRole('button', { name: 'Ver o laudo de v03, tentativa 1 de QA' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v03' })).toBeVisible();
    await expect(page.getByText('Esta não é a tentativa mais recente deste trabalho.')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Verificações reprovadas' })).toContainText('medido 3,40 mm');
    await expect(page.getByRole('button', { name: /^Corrigir e revalidar/ })).toHaveCount(0);
    await page.getByRole('link', { name: 'Ver a tentativa atual' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v04' })).toBeVisible();
  });

  test('falha técnica fica separada de reprovação, e revalidar mede a mesma candidata de novo', async ({ page }) => {
    test.setTimeout(90_000);
    const { projectId, assetId, revisionId } = await technicalFailure(page);
    expect(await runsOf(page, projectId, revisionId)).toEqual([{ attempt: 1, verdict: 'error', checks: 0 }]);

    await gotoArea(page, projectId, `qualidade/${assetId}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v03' })).toBeVisible();
    const alert = page.getByRole('alert').filter({ hasText: 'Falha técnica, não reprovação.' });
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('O validador não chegou a avaliar esta candidata e nenhuma verificação foi medida.');
    await expect(alert).toContainText('O validador terminou com erro. Revalide a mesma candidata.');
    await expect(page.locator('p.verdict')).toContainText('Falha técnica: a candidata não foi avaliada.');
    // Nada de "reprovado": não há regra em destaque nem tabela de verificações.
    await expect(page.getByRole('list', { name: 'Verificações reprovadas' })).toHaveCount(0);
    await expect(page.locator('table.checks')).toHaveCount(0);
    await expect(page.locator('p.verdict')).not.toContainText('Reprovado');
    await expect(page.getByRole('link', { name: 'Ver no comparador' })).toBeVisible();

    await page.getByRole('button', { name: 'Revalidar' }).click();
    await expect
      .poll(() => runsOf(page, projectId, revisionId))
      .toEqual([
        { attempt: 1, verdict: 'error', checks: 0 },
        { attempt: 2, verdict: 'pass', checks: 3 },
      ]);
    expect(await callsTo(page, 'run_qa')).toHaveLength(1);
    await expect(page.locator('p.verdict')).toContainText('3 de 3 verificações passaram');
    await expect(page.getByRole('alert').filter({ hasText: 'Falha técnica, não reprovação.' })).toHaveCount(0);
    const history = page.getByRole('list', { name: 'Tentativas de QA deste trabalho, da mais recente para a mais antiga' });
    await expect(history.getByRole('listitem').nth(0)).toContainText('v03 · tentativa 2 de QA · Aprovado');
    await expect(history.getByRole('listitem').nth(1)).toContainText('v03 · tentativa 1 de QA · Falha técnica');
  });

  test('lista as peças com o laudo mais recente e explica os estados vazios', async ({ page }) => {
    await openApp(page);
    const emptyId = await seedProject(page, 'Projeto vazio');
    await gotoArea(page, emptyId, 'qualidade');
    await expect(page.getByRole('heading', { name: 'Nenhuma peça para verificar' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Abrir a Modelagem' })).toBeVisible();

    const projectId = await seedProject(page, 'Projeto de qualidade', true);
    await gotoArea(page, projectId, 'qualidade');
    const tiles = page.getByRole('list', { name: 'Peças do projeto' });
    await expect(tiles.getByRole('listitem')).toHaveCount(1);
    await expect(tiles).toContainText('Estilingue do gnomo');
    await expect(tiles).toContainText('Versão v02');
    await expect(tiles).toContainText('Laudo: Aprovado');
    await tiles.getByRole('link', { name: 'Abrir o laudo de Estilingue do gnomo' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v02' })).toBeVisible();
    await expect(page.locator('p.verdict')).toContainText('3 de 3 verificações passaram');
    // Versão já aprovada não aceita nova verificação: o botão fica visível e explica o motivo.
    const revalidate = page.getByRole('button', { name: /^Revalidar/ });
    await expect(revalidate).toHaveAttribute('aria-disabled', 'true');
    await expect(revalidate).toContainText('Esta versão está em “Aprovada” e não pode ser verificada agora.');
    await revalidate.click({ force: true });
    expect(await callsTo(page, 'run_qa')).toHaveLength(0);

    await gotoArea(page, projectId, 'qualidade/nao-existe');
    await expect(page.getByRole('heading', { name: 'Peça não encontrada' })).toBeVisible();
  });
});

test.describe('qualidade nas larguras da SPEC', () => {
  test('capturas do laudo reprovado, da correção e da falha técnica, sem sobra horizontal @viewports', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const viewport = testInfo.project.name;
    const { projectId, assetId } = await scenario(page, 'qa_fail');

    await gotoArea(page, projectId, 'qualidade');
    await expect(page.getByRole('list', { name: 'Peças do projeto' })).toBeVisible();
    await shot(page, 'qualidade-01-lista', viewport);
    expect.soft(await overflowOf(page), 'lista: sobra horizontal em px').toBeLessThanOrEqual(0);

    await gotoArea(page, projectId, `qualidade/${assetId}`);
    await expect(page.getByRole('list', { name: 'Verificações reprovadas' })).toBeVisible();
    await shot(page, 'qualidade-02-reprovado', viewport);
    await shot(page, 'qualidade-02-reprovado', viewport, 'pagina');
    await shot(page, 'qualidade-02-reprovado', viewport, 'fim');
    expect.soft(await overflowOf(page), 'reprovado: sobra horizontal em px').toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: 'Corrigir e revalidar' }).click();
    const dialog = page.getByRole('dialog', { name: /^Corrigir e revalidar: / });
    await dialog.getByLabel('Motivo da correção (opcional)').fill('Recalcular com o apoio fixo.');
    await shot(page, 'qualidade-03-corrigir', viewport);
    await dialog.getByRole('button', { name: 'Corrigir e revalidar' }).click();
    await expect(dialog).toBeHidden();
    await waitForIdle(page, projectId);
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo · v04' })).toBeVisible();
    await expect(page.locator('p.verdict')).toContainText('3 de 3 verificações passaram');
    await shot(page, 'qualidade-04-aprovado-com-historico', viewport, 'pagina');
    await shot(page, 'qualidade-04-aprovado-com-historico', viewport, 'fim');
    expect.soft(await overflowOf(page), 'aprovado: sobra horizontal em px').toBeLessThanOrEqual(0);
  });

  test('captura da falha técnica @viewports', async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const { projectId, assetId } = await technicalFailure(page);
    await gotoArea(page, projectId, `qualidade/${assetId}`);
    await expect(page.getByRole('alert').filter({ hasText: 'Falha técnica, não reprovação.' })).toBeVisible();
    await shot(page, 'qualidade-05-falha-tecnica', testInfo.project.name);
    await shot(page, 'qualidade-05-falha-tecnica', testInfo.project.name, 'pagina');
    expect.soft(await overflowOf(page), 'falha técnica: sobra horizontal em px').toBeLessThanOrEqual(0);
  });
});
