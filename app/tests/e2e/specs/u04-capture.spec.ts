import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { PilotRun } from '../../../src/bridge/types';
import { EVIDENCE_DIR, REFERENCE_URL } from '../playwright.config';
import { gotoArea, mockRun, openApp, revisionInReview, seedProject, sendByBridge, setMockSpeed, waitForIdle } from '../support/app';

/**
 * U04 · capturas para inspeção visual, nas quatro larguras da SPEC.
 * `app/`: rotas do aplicativo com a ponte de teste (dados rotulados como teste).
 * `reference/`: as seis páginas do protótipo aprovado, servidas como estão.
 * As capturas são material de inspeção. Não são evidência de integração com o núcleo nativo.
 */
const APP_DIR = path.join(EVIDENCE_DIR, 'app');
const REFERENCE_DIR = path.join(EVIDENCE_DIR, 'reference');
const PROTOTYPE_PAGES = ['index', 'mvp', 'gestor', 'modelagem', 'qualidade', 'comparador'];

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('[aria-label$=": carregando"]')).toHaveCount(0);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
}

async function shot(page: Page, dir: string, name: string, viewport: string, fullPage = false): Promise<void> {
  await settle(page);
  await page.screenshot({ path: path.join(dir, `${name}--${viewport}${fullPage ? '--pagina' : ''}.png`), fullPage, animations: 'disabled' });
}

function syntheticRun(pairId: string, mode: PilotRun['mode'], activeSeconds: number): Omit<PilotRun, 'id' | 'createdAt'> & { id: null } {
  return {
    id: null,
    pairId,
    mode,
    order: mode === 'direto' ? 'A/B' : 'B/A',
    sourceHash: '',
    briefId: 'ajuste-escala-teste',
    model: '',
    toolVersion: 'ponte de teste',
    attempts: 1,
    activeSeconds,
    elapsedSeconds: activeSeconds + 120,
    costValue: null,
    costUnit: '',
    qa: 'aprovado',
    creativeVerdict: 'empate',
    originalUnchanged: true,
    notes: 'Sessão sintética para conferir a fórmula.',
    synthetic: true,
  };
}

test('U04 captura as rotas do aplicativo nas larguras da SPEC @viewports', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const viewport = testInfo.project.name;
  const remote: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') remote.push(request.url());
  });

  await openApp(page);
  await shot(page, APP_DIR, '01-projetos-vazio', viewport);

  await seedProject(page, 'Gnome Wars');
  await seedProject(page, 'Vesper');
  const projectId = await seedProject(page, 'Projeto de exemplo', true);
  await setMockSpeed(page, 0);
  await sendByBridge(page, projectId, '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão');
  await waitForIdle(page, projectId);
  const revisionId = await revisionInReview(page, projectId);
  expect(revisionId, 'a candidata do cenário deve estar em revisão').not.toBeNull();
  // Pedido ambíguo: fica uma pergunta aberta na conversa e uma decisão no mapa.
  await sendByBridge(page, projectId, 'reduza o estilingue 10%');

  const approved = await page.evaluate((id) => window.__vultorMock?.state.projects[id]?.assets[0]?.head.approvedRevisionId ?? '', projectId);
  await mockRun(page, 'export_release', { requestId: crypto.randomUUID(), projectId, revisionId: approved, selectionToken: null });
  for (const [pair, direct, studio] of [
    ['1', 600, 420],
    ['2', 600, 360],
    ['3', 600, 540],
  ] as const) {
    await mockRun(page, 'save_pilot_run', { requestId: crypto.randomUUID(), projectId, run: syntheticRun(pair, 'direto', direct) });
    await mockRun(page, 'save_pilot_run', { requestId: crypto.randomUUID(), projectId, run: syntheticRun(pair, 'estudio', studio) });
  }

  await page.reload();
  await openApp(page);
  await expect(page.getByRole('list', { name: 'Projetos recentes' }).getByRole('listitem')).toHaveCount(3);
  await shot(page, APP_DIR, '02-projetos', viewport);

  await gotoArea(page, projectId, 'mapa');
  await expect(page.getByRole('heading', { level: 1, name: 'Fluxo de produção' })).toBeVisible();
  await shot(page, APP_DIR, '03-mapa', viewport);
  await shot(page, APP_DIR, '03-mapa', viewport, true);

  await page.getByRole('button', { name: /^Qualidade, Vega/ }).click();
  await expect(page.getByRole('region', { name: 'Detalhes de Qualidade' })).toBeVisible();
  await page.getByRole('region', { name: 'Detalhes de Qualidade' }).scrollIntoViewIfNeeded();
  await shot(page, APP_DIR, '04-mapa-detalhe', viewport);
  await page.getByRole('button', { name: 'Fechar os detalhes' }).click();

  await page.getByRole('tab', { name: 'Lista' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, APP_DIR, '05-mapa-lista', viewport);

  await page.getByRole('button', { name: /^Decisões com você/ }).click();
  await expect(page.getByRole('dialog', { name: 'Decisões com você' })).toBeVisible();
  await shot(page, APP_DIR, '06-decisoes', viewport);
  await page.keyboard.press('Escape');

  await gotoArea(page, projectId, 'gestor');
  await expect(page.getByRole('heading', { level: 1, name: /^Gestor de/ })).toBeVisible();
  await shot(page, APP_DIR, '07-gestor', viewport);
  await shot(page, APP_DIR, '07-gestor', viewport, true);

  for (const [name, area] of [
    ['08-arte', 'arte'],
    ['09-modelagem', 'modelagem'],
    ['10-qualidade', 'qualidade'],
    ['11-comparador', `comparador/${revisionId}`],
    ['12-biblioteca', 'biblioteca'],
    ['13-conectores', 'conectores'],
    ['14-piloto', 'piloto'],
  ] as const) {
    await gotoArea(page, projectId, area);
    await shot(page, APP_DIR, name, viewport);
    await shot(page, APP_DIR, name, viewport, true);
  }

  const menuButton = page.getByRole('button', { name: 'Abrir menu de navegação' });
  if (await menuButton.isVisible()) {
    // Largura estreita: a navegação lateral vira menu. Captura o menu e segue para os ajustes por ele.
    await menuButton.click();
    await expect(page.getByRole('navigation', { name: 'Áreas do projeto' })).toBeInViewport();
    await shot(page, APP_DIR, '15-menu', viewport);
  }
  await page.getByRole('button', { name: 'Ajustes do projeto' }).click();
  await expect(page.getByRole('dialog', { name: 'Ajustes do projeto' })).toBeVisible();
  await shot(page, APP_DIR, '16-ajustes-do-projeto', viewport);

  expect(remote, 'o aplicativo não deve pedir nada fora deste computador').toEqual([]);
});

test('U04 captura as seis páginas do protótipo de referência @viewports', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const viewport = testInfo.project.name;
  // O protótipo é só referência visual: nada sai deste computador durante a captura.
  await page.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' ? route.continue() : route.abort();
  });
  for (const name of PROTOTYPE_PAGES) {
    await page.goto(`${REFERENCE_URL}/${name}.html`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
    await page.screenshot({ path: path.join(REFERENCE_DIR, `${name}--${viewport}.png`), animations: 'disabled' });
    await page.screenshot({ path: path.join(REFERENCE_DIR, `${name}--${viewport}--pagina.png`), fullPage: true, animations: 'disabled' });
  }
});
