import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { MockHooks } from '../mock/bridge';
import { EVIDENCE_DIR } from '../playwright.config';
import { callsTo, gotoArea, openApp, revisionInReview, seedProject, sendByBridge, setMockSpeed, setNextOutcome, waitForIdle } from '../support/app';

/**
 * Comparador com a ponte de teste: mesma câmera nas duas imagens, modos de comparação, zoom e pan
 * sincronizados, região marcada, avisos, pendências e a decisão do diretor (jornada B e critérios D).
 * Teste de tela. Não é evidência de integração com o núcleo nativo nem com o Blender.
 */
const REQUEST = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão';
const SHOTS = path.join(EVIDENCE_DIR, 'production');

interface Scene {
  projectId: string;
  assetId: string;
  /** Versão candidata que o pedido produziu. */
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

/** Projeto de exemplo com um pedido de ajuste já processado pela fila simulada. */
async function scenario(page: Page, outcome?: 'qa_fail'): Promise<Scene> {
  await openApp(page);
  const projectId = await seedProject(page, 'Projeto de revisão', true);
  await alignExampleScale(page, projectId);
  await setMockSpeed(page, 0);
  if (outcome) await setNextOutcome(page, outcome);
  await sendByBridge(page, projectId, REQUEST);
  await waitForIdle(page, projectId);
  const found = await page.evaluate((id) => {
    const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
    const work = snapshot?.works.find((item) => item.kind === 'scale' && item.currentRevisionId && item.state !== 'approved');
    return work ? { assetId: work.assetId ?? '', revisionId: work.currentRevisionId ?? '', workId: work.id } : null;
  }, projectId);
  expect(found, 'o pedido de ajuste deve ter produzido uma candidata').not.toBeNull();
  return { projectId, ...found! };
}

function revisionOf(page: Page, projectId: string, revisionId: string) {
  return page.evaluate(([id, rev]) => (window.__vultorMock as MockHooks).state.projects[id]?.revisions.find((item) => item.id === rev) ?? null, [projectId, revisionId] as const);
}

function headOf(page: Page, projectId: string, assetId: string) {
  return page.evaluate(([id, asset]) => (window.__vultorMock as MockHooks).state.projects[id]?.assets.find((item) => item.id === asset)?.head ?? null, [projectId, assetId] as const);
}

function historyOf(page: Page, projectId: string, revisionId: string) {
  return page.evaluate(([id, rev]) => ((window.__vultorMock as MockHooks).state.projects[id]?.history ?? []).filter((item) => item.revisionId === rev), [projectId, revisionId] as const);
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

const transformOf = (locator: Locator) => locator.evaluate((el) => (el as HTMLElement).style.transform);

async function acknowledgeAll(page: Page): Promise<void> {
  const pending = page.getByRole('button', { name: 'Li e entendi' });
  while ((await pending.count()) > 0) {
    const before = await pending.count();
    await pending.first().click();
    await expect(pending).toHaveCount(before - 1);
  }
}

test.describe('comparador', () => {
  test('jornada B: rejeita a primeira tentativa, repete e aprova a segunda, que vai para a biblioteca', async ({ page }) => {
    test.setTimeout(90_000);
    const { projectId, assetId, revisionId, workId } = await scenario(page);
    expect(await revisionInReview(page, projectId)).toBe(revisionId);
    const before = await headOf(page, projectId, assetId);

    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Estilingue do gnomo · v03' })).toBeVisible();
    // Mesma câmera nas duas imagens, com os rótulos exatos de cada lado.
    await expect(page.locator('[data-pane="a"] .tag')).toHaveText('A · Base v02');
    await expect(page.locator('[data-pane="b"] .tag')).toHaveText('B · Candidata v03');
    await expect(page.getByText('Mesma câmera, luz e exposição nas duas imagens: Câmera do projeto.')).toBeVisible();
    await expect(page.getByRole('img', { name: 'Base v02 de Estilingue do gnomo, vista Câmera do projeto' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Candidata v03 de Estilingue do gnomo, vista Câmera do projeto' })).toBeVisible();

    // O aviso sobre o apoio bloqueia a aprovação até ser reconhecido. A tela não afirma encaixe verificado.
    const approve = page.getByRole('button', { name: /^Aprovar versão v03/ });
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    const pending = page.getByRole('list', { name: 'Pendências desta versão' });
    await expect(pending).toContainText('Aviso ainda não reconhecido: O apoio medido é um ponto de referência.');
    await expect(page.getByRole('list', { name: 'Avisos desta versão' })).toContainText('o encaixe na mão do personagem não foi verificado');
    await approve.click({ force: true });
    expect(await callsTo(page, 'approve_revision')).toHaveLength(0);

    await page.getByRole('button', { name: 'Li e entendi' }).click();
    await expect(page.getByText('Sem pendências. A decisão é sua.')).toBeVisible();
    await expect(page.getByRole('list', { name: 'Avisos desta versão' })).toContainText('Reconhecido');
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');

    // Antes e depois na tabela de medidas.
    const measures = page.getByRole('table', { name: 'Antes e depois' });
    await expect(measures.getByRole('columnheader', { name: 'Antes · v02' })).toBeVisible();
    await expect(measures.getByRole('columnheader', { name: 'Depois · v03' })).toBeVisible();
    const heightRow = measures.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Altura do alvo', exact: true }) });
    await expect(heightRow).toContainText('171,00 mm');
    await expect(heightRow).toContainText('153,90 mm');
    await expect(heightRow).toContainText('−17,10 mm (−10,0%)');

    // Primeira tentativa: rejeitada com comentário.
    await page.getByRole('button', { name: 'Rejeitar', exact: true }).click();
    const rejectDialog = page.getByRole('dialog', { name: 'Rejeitar v03' });
    await rejectDialog.getByLabel('Motivo da rejeição (opcional)').fill('Ficou pequeno demais para a cena.');
    await rejectDialog.getByRole('button', { name: 'Rejeitar versão' }).click();
    await expect(rejectDialog).toBeHidden();
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    await expect(page.getByText('“Ficou pequeno demais para a cena.”')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Aprovar versão v03/ })).toHaveAttribute('aria-disabled', 'true');
    expect((await revisionOf(page, projectId, revisionId))?.state).toBe('rejected');
    // Rejeitar não muda a versão que vale.
    expect((await headOf(page, projectId, assetId))?.approvedRevisionId).toBe(before?.approvedRevisionId);

    // Nova tentativa, pedida na Modelagem, sai da base intacta.
    await page.getByRole('link', { name: 'Abrir na Modelagem' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/${assetId}\\?workId=${workId}$`));
    await page.getByRole('button', { name: /^Nova tentativa: / }).click();
    const retryDialog = page.getByRole('dialog', { name: /^Nova tentativa: / });
    await expect(retryDialog).toContainText('recalculada da base intacta');
    await retryDialog.getByLabel('Motivo da nova tentativa (opcional)').fill('Refazer com o mesmo fator.');
    await retryDialog.getByRole('button', { name: 'Nova tentativa' }).click();
    await expect(retryDialog).toBeHidden();
    await waitForIdle(page, projectId);
    const secondId = await revisionInReview(page, projectId);
    expect(secondId, 'a segunda tentativa deve chegar à revisão').not.toBeNull();
    expect(secondId).not.toBe(revisionId);
    const second = await revisionOf(page, projectId, secondId!);
    expect(second?.attempt).toBe(2);
    expect(second?.parentRevisionId).toBe(before?.approvedRevisionId);

    // Segunda tentativa: aprovada. Clique duplo envia uma única aprovação.
    await gotoArea(page, projectId, `comparador/${secondId}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Estilingue do gnomo · v04' })).toBeVisible();
    await acknowledgeAll(page);
    const approveSecond = page.getByRole('button', { name: /^Aprovar versão v04/ });
    await expect(approveSecond).not.toHaveAttribute('aria-disabled', 'true');
    await approveSecond.dblclick();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/biblioteca$`));
    expect(await callsTo(page, 'approve_revision')).toHaveLength(1);
    const after = await headOf(page, projectId, assetId);
    expect(after?.approvedRevisionId).toBe(secondId);
    expect(after?.lockVersion).toBe((before?.lockVersion ?? 0) + 1);
    expect((await historyOf(page, projectId, secondId!)).filter((item) => item.kind === 'approve')).toHaveLength(1);
    expect((await historyOf(page, projectId, revisionId)).map((item) => item.kind)).toEqual(['acknowledge', 'reject']);
  });

  test('D01: lado a lado, A/B e sobreposição usam o mesmo zoom e o mesmo deslocamento', async ({ page }) => {
    const { projectId, revisionId } = await scenario(page);
    await gotoArea(page, projectId, `comparador/${revisionId}`);
    const fitA = page.locator('.fit[data-side="a"]');
    const fitB = page.locator('.fit[data-side="b"]');
    await expect(page.getByRole('img', { name: /^Candidata v03/ })).toBeVisible();
    const zoom = page.getByRole('group', { name: 'Zoom das duas imagens' }).locator('output');
    await expect(zoom).toHaveText('100%');
    await expect(page.getByRole('button', { name: 'Afastar' })).toBeDisabled();

    // Zoom pelos botões e deslocamento pelo teclado, com a imagem em foco.
    await page.getByRole('button', { name: 'Aproximar' }).click();
    await page.getByRole('button', { name: 'Aproximar' }).click();
    await expect(zoom).toHaveText('156%');
    await page.locator('[data-pane="b"]').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    const moved = await transformOf(fitB);
    expect(moved).toBe('translate(-10%, -5%) scale(1.56)');
    expect(await transformOf(fitA)).toBe(moved);

    // Arraste com o ponteiro: as duas imagens andam juntas.
    const pane = (await page.locator('[data-pane="a"]').boundingBox())!;
    await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
    await page.mouse.down();
    await page.mouse.move(pane.x + pane.width / 2 + 30, pane.y + pane.height / 2 + 12, { steps: 4 });
    await page.mouse.up();
    const dragged = await transformOf(fitA);
    expect(dragged).not.toBe(moved);
    expect(await transformOf(fitB)).toBe(dragged);

    // A/B: alternar não muda tamanho, posição nem transformação.
    await page.getByRole('tab', { name: 'A/B' }).click();
    await expect(page.locator('[data-pane="single"] .tag')).toHaveText('B · Candidata v03');
    const boxB = (await fitB.boundingBox())!;
    expect(await transformOf(fitB)).toBe(dragged);
    await page.getByRole('tablist', { name: 'Imagem exibida' }).getByRole('tab', { name: 'A · Base v02' }).click();
    await expect(page.locator('[data-pane="single"] .tag')).toHaveText('A · Base v02');
    const boxA = (await fitA.boundingBox())!;
    expect(await transformOf(fitA)).toBe(dragged);
    for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(boxA[key] - boxB[key]), `caixa da imagem: ${key}`).toBeLessThan(0.5);
    // Setas alternam as abas pelo teclado.
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[data-pane="single"] .tag')).toHaveText('B · Candidata v03');

    // Sobreposição: as duas camadas com a mesma transformação.
    await page.getByRole('tab', { name: 'Sobreposição' }).click();
    await expect(page.locator('[data-pane="overlay"] .tag')).toHaveText(['A · Base v02', 'B · Candidata v03']);
    expect(await transformOf(fitA)).toBe(dragged);
    expect(await transformOf(fitB)).toBe(dragged);

    // Ctrl + roda aproxima; zero volta ao quadro inteiro.
    const overlay = (await page.locator('[data-pane="overlay"]').boundingBox())!;
    await page.mouse.move(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    await expect(zoom).toHaveText('195%');
    await page.locator('[data-pane="overlay"]').focus();
    await page.keyboard.press('0');
    await expect(zoom).toHaveText('100%');
    expect(await transformOf(fitB)).toBe('translate(0%, 0%) scale(1)');

    // O modo e o zoom continuam ao sair da tela e voltar.
    await page.getByRole('button', { name: 'Aproximar' }).click();
    await gotoArea(page, projectId, 'qualidade');
    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await expect(page.getByRole('tab', { name: 'Sobreposição' })).toHaveAttribute('aria-selected', 'true');
    await expect(zoom).toHaveText('125%');
  });

  test('sobreposição: o divisor anda pelo teclado e pelo arraste', async ({ page }) => {
    const { projectId, revisionId } = await scenario(page);
    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await page.getByRole('tab', { name: 'Sobreposição' }).click();
    const slider = page.getByRole('slider', { name: 'Posição do divisor entre A e B' });
    const layerB = page.locator('[data-pane="overlay"] .layer').nth(1);
    await expect(slider).toHaveValue('50');
    await expect(layerB).toHaveCSS('clip-path', 'inset(0px 0px 0px 50%)');

    await slider.focus();
    for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowRight');
    await expect(slider).toHaveValue('55');
    await expect(layerB).toHaveCSS('clip-path', 'inset(0px 0px 0px 55%)');
    await page.keyboard.press('Home');
    await expect(slider).toHaveValue('0');
    await expect(layerB).toHaveCSS('clip-path', 'inset(0px 0px 0px 0%)');

    const pane = (await page.locator('[data-pane="overlay"]').boundingBox())!;
    const handle = (await page.getByTestId('divider-handle').boundingBox())!;
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await page.mouse.down();
    await page.mouse.move(pane.x + pane.width * 0.25, pane.y + pane.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(slider).toHaveValue('25');
    await expect(layerB).toHaveCSS('clip-path', 'inset(0px 0px 0px 25%)');
    const moved = (await page.getByTestId('divider-handle').boundingBox())!;
    expect(Math.abs(moved.x + moved.width / 2 - (pane.x + pane.width * 0.25))).toBeLessThan(2);
  });

  test('pedir ajuste leva o comentário e a região marcada sobre a imagem B, mesmo com zoom', async ({ page }) => {
    const { projectId, revisionId, workId } = await scenario(page);
    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await expect(page.getByRole('img', { name: /^Candidata v03/ })).toBeVisible();
    await page.getByRole('button', { name: 'Aproximar' }).click();

    const mark = page.getByRole('button', { name: 'Marcar região' });
    await mark.click();
    await expect(page.getByRole('button', { name: 'Concluir marcação' })).toHaveAttribute('aria-pressed', 'true');
    // A região é medida sobre a caixa da própria imagem, já com o zoom aplicado.
    const fit = (await page.locator('.fit[data-side="b"]').boundingBox())!;
    const pane = (await page.locator('[data-pane="b"]').boundingBox())!;
    const from = { x: fit.x + fit.width * 0.4, y: fit.y + fit.height * 0.35 };
    const to = { x: fit.x + fit.width * 0.6, y: fit.y + fit.height * 0.65 };
    for (const point of [from, to]) {
      expect(point.x).toBeGreaterThan(pane.x);
      expect(point.x).toBeLessThan(pane.x + pane.width);
      expect(point.y).toBeGreaterThan(pane.y);
      expect(point.y).toBeLessThan(pane.y + pane.height);
    }
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('region-box')).toBeVisible();
    await expect(page.getByText('Região na vista Câmera do projeto: 20% da largura por 30% da altura, a 40% da esquerda e 35% do topo.').first()).toBeVisible();

    // Pelo teclado: Shift + seta aumenta a região, seta move.
    await page.locator('[data-pane="b"]').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('ArrowUp');
    await expect(page.getByText('Região na vista Câmera do projeto: 22% da largura por 30% da altura, a 40% da esquerda e 33% do topo.').first()).toBeVisible();
    await page.getByRole('button', { name: 'Concluir marcação' }).click();

    await page.getByRole('button', { name: 'Pedir ajuste' }).click();
    const dialog = page.getByRole('dialog', { name: 'Pedir ajuste em v03' });
    const send = dialog.getByRole('button', { name: /^Enviar pedido de ajuste/ });
    // Sem texto o pedido não sai, e o motivo está escrito.
    await expect(send).toHaveAttribute('aria-disabled', 'true');
    await expect(send).toContainText('Descreva o ajuste que você quer.');
    await send.click({ force: true });
    expect(await callsTo(page, 'request_changes')).toHaveLength(0);
    await expect(dialog).toContainText('Região na vista Câmera do projeto: 22% da largura');
    await dialog.getByLabel('O que precisa mudar').fill('A forquilha ficou fina demais neste trecho.');
    await send.click();
    await expect(dialog).toBeHidden();

    const history = await historyOf(page, projectId, revisionId);
    const request = history.find((item) => item.kind === 'request_changes');
    expect(request?.comment).toBe('A forquilha ficou fina demais neste trecho.');
    expect(request?.region?.view).toBe('camera');
    expect(request?.region?.x).toBeCloseTo(0.4, 2);
    expect(request?.region?.y).toBeCloseTo(0.33, 2);
    expect(request?.region?.w).toBeCloseTo(0.22, 2);
    expect(request?.region?.h).toBeCloseTo(0.3, 2);
    expect((await revisionOf(page, projectId, revisionId))?.state).toBe('changes_requested');
    const work = await page.evaluate(([id, w]) => (window.__vultorMock as MockHooks).state.projects[id]?.works.find((item) => item.id === w) ?? null, [projectId, workId] as const);
    expect(work?.state).toBe('rejected');

    // A tentativa fica só para leitura, com o pedido e a região à vista.
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    await expect(page.getByText('“A forquilha ficou fina demais neste trecho.”')).toBeVisible();
    await expect(page.getByTestId('region-box')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Marcar região/ })).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByRole('button', { name: /^Pedir ajuste/ })).toHaveAttribute('aria-disabled', 'true');
  });

  test('reprovação do QA: a candidata continua inspecionável e a aprovação fica bloqueada', async ({ page }) => {
    const { projectId, assetId, revisionId } = await scenario(page, 'qa_fail');
    expect((await revisionOf(page, projectId, revisionId))?.state).toBe('qa_failed');
    const before = await headOf(page, projectId, assetId);

    await gotoArea(page, projectId, `comparador/${revisionId}`);
    // As duas imagens e as medidas continuam à vista para inspecionar o que falhou.
    await expect(page.getByRole('img', { name: /^Base v02/ })).toBeVisible();
    await expect(page.getByRole('img', { name: /^Candidata v03/ })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'O QA reprovou esta versão e a aprovação fica bloqueada.' })).toBeVisible();
    await expect(page.getByText('Somente leitura.')).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Pendências desta versão' })).toContainText('Vega reprovou esta versão. A aprovação fica bloqueada até uma verificação aprovada.');
    const approve = page.getByRole('button', { name: /^Aprovar versão v03/ });
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    await approve.click({ force: true });
    expect(await callsTo(page, 'approve_revision')).toHaveLength(0);

    // Mesmo chamando o núcleo direto, a aprovação é recusada e nada é promovido.
    const refused = await page.evaluate(
      async ([id, rev, lock]) => {
        try {
          await (window.__vultorMock as MockHooks).run('approve_revision', { requestId: crypto.randomUUID(), projectId: id, revisionId: rev, expectedRevision: lock });
          return null;
        } catch (error) {
          const failure = error as { code?: string; message?: string };
          return { code: failure.code ?? '', message: failure.message ?? '' };
        }
      },
      [projectId, revisionId, before?.lockVersion ?? 0] as const,
    );
    expect(refused?.code).toBe('approval_blocked');
    expect(refused?.message).toBe('A aprovação está bloqueada. Vega reprovou esta versão. A aprovação fica bloqueada até uma verificação aprovada.');
    expect(await headOf(page, projectId, assetId)).toEqual(before);

    // Rejeitar e pedir ajuste continuam possíveis; o laudo fica a um clique.
    await expect(page.getByRole('button', { name: 'Rejeitar', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await page.getByRole('link', { name: 'Detalhar validação' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/qualidade/${assetId}\\?`));
    await expect(page.getByRole('heading', { level: 1, name: 'Qualidade' })).toBeVisible();
  });

  test('conflito: se a peça mudou depois que a tela carregou, nada é promovido', async ({ page }) => {
    const { projectId, assetId, revisionId } = await scenario(page);
    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await acknowledgeAll(page);
    const before = await headOf(page, projectId, assetId);
    // Outra janela mexeu na peça (renomeou): a trava anda sem que esta tela saiba.
    await page.evaluate(([id, asset]) => {
      const item = (window.__vultorMock as MockHooks).state.projects[id]?.assets.find((a) => a.id === asset);
      if (!item) return;
      item.head.lockVersion += 1;
      item.name = 'Estilingue renomeado';
    }, [projectId, assetId] as const);

    const approve = page.getByRole('button', { name: /^Aprovar versão v03/ });
    await approve.click();
    await expect(page.getByText('A peça mudou desde que esta tela foi carregada. Nada foi promovido.')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/${revisionId}$`));
    expect((await headOf(page, projectId, assetId))?.approvedRevisionId).toBe(before?.approvedRevisionId);
    expect((await revisionOf(page, projectId, revisionId))?.state).toBe('in_review');

    // O estado foi relido (o nome novo aparece): a mesma tela aprova na segunda tentativa.
    await expect(page.getByRole('heading', { level: 1, name: 'Estilingue renomeado · v03' })).toBeVisible();
    await approve.click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/biblioteca$`));
    expect((await headOf(page, projectId, assetId))?.approvedRevisionId).toBe(revisionId);
    expect(await callsTo(page, 'approve_revision')).toHaveLength(2);
  });

  test('lista as versões, e versão antiga ou já aprovada é só leitura, com o motivo', async ({ page }) => {
    const { projectId, assetId, revisionId } = await scenario(page);
    const ids = await page.evaluate(([id, asset]) => {
      const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
      const of = (version: number) => snapshot?.revisions.find((item) => item.assetId === asset && item.version === version)?.id ?? '';
      return { v1: of(1), v2: of(2) };
    }, [projectId, assetId] as const);

    await gotoArea(page, projectId, 'comparador');
    await expect(page.getByRole('heading', { level: 1, name: 'Comparador' })).toBeVisible();
    const waiting = page.getByRole('list', { name: 'Versões esperando a sua decisão' });
    await expect(waiting.getByRole('listitem')).toHaveCount(1);
    await expect(waiting).toContainText('Estilingue do gnomo · v03');
    await expect(page.getByRole('list', { name: 'Outras versões do projeto' }).getByRole('listitem')).toHaveCount(2);
    await waiting.getByRole('button', { name: 'Comparar e decidir: Estilingue do gnomo v03' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/${revisionId}$`));

    // Versão aprovada que vale na biblioteca: só leitura, sem ações.
    await gotoArea(page, projectId, `comparador/${ids.v2}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Estilingue do gnomo · v02' })).toBeVisible();
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    await expect(page.locator('[data-pane="b"] .tag')).toHaveText('B · Versão v02');
    for (const name of [/^Aprovar versão v02/, /^Pedir ajuste/, /^Rejeitar/, /^Marcar região/]) {
      await expect(page.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    await page.getByRole('button', { name: /^Aprovar versão v02/ }).click({ force: true });
    expect(await callsTo(page, 'approve_revision')).toHaveLength(0);

    // Versão inicial: não tem referência, então os modos de comparação ficam indisponíveis, com motivo.
    await gotoArea(page, projectId, `comparador/${ids.v1}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Estilingue do gnomo · v01' })).toBeVisible();
    await expect(page.getByText('Esta versão não tem referência para comparar. Câmera: Câmera do projeto.')).toBeVisible();
    for (const name of ['Lado a lado', 'A/B', 'Sobreposição']) {
      const tab = page.getByRole('tablist', { name: 'Modo de comparação' }).getByRole('tab', { name });
      if (name !== 'Lado a lado') await expect(tab).toHaveAttribute('aria-disabled', 'true');
      await expect(tab).toHaveAttribute('title', 'Esta versão não tem referência para comparar.');
    }
    await expect(page.locator('[data-pane="single"] .tag')).toHaveText('B · Versão v01');

    // Endereço de versão que não existe: estado vazio com saída.
    await gotoArea(page, projectId, 'comparador/nao-existe');
    await expect(page.getByRole('heading', { name: 'Versão não encontrada' })).toBeVisible();
    await page.getByRole('link', { name: 'Ver as versões do projeto' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador$`));
  });

  test('aprovar uma versão deixa as outras tentativas pendentes só no histórico', async ({ page }) => {
    const { projectId, assetId, revisionId } = await scenario(page);
    // Segundo pedido sobre a mesma base, ainda em revisão quando o primeiro é aprovado.
    await sendByBridge(page, projectId, '@Modelagem reduza o estilingue em 20% mantendo a empunhadura na mão');
    await waitForIdle(page, projectId);
    const otherId = await page.evaluate(([id, first]) => {
      const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
      return snapshot?.revisions.find((item) => item.state === 'in_review' && item.id !== first)?.id ?? null;
    }, [projectId, revisionId] as const);
    expect(otherId, 'o segundo pedido deve ter produzido outra candidata em revisão').not.toBeNull();

    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await acknowledgeAll(page);
    await page.getByRole('button', { name: /^Aprovar versão v03/ }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/biblioteca$`));
    expect((await headOf(page, projectId, assetId))?.approvedRevisionId).toBe(revisionId);

    await gotoArea(page, projectId, `comparador/${otherId}`);
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Outra versão desta peça foi aprovada. Esta tentativa partiu de uma base que não é mais a atual.' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Aprovar versão/ })).toHaveAttribute('aria-disabled', 'true');
    expect((await revisionOf(page, projectId, otherId!))?.state).toBe('stale');
  });
});

test.describe('comparador nas larguras da SPEC', () => {
  test('capturas do comparador, sem sobra horizontal @viewports', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const viewport = testInfo.project.name;
    const { projectId, revisionId } = await scenario(page);

    await gotoArea(page, projectId, 'comparador');
    await expect(page.getByRole('list', { name: 'Versões esperando a sua decisão' })).toBeVisible();
    await shot(page, 'comparador-01-lista', viewport);
    expect.soft(await overflowOf(page), 'lista: sobra horizontal em px').toBeLessThanOrEqual(0);

    await gotoArea(page, projectId, `comparador/${revisionId}`);
    await expect(page.getByRole('img', { name: /^Candidata v03/ })).toBeVisible();
    await shot(page, 'comparador-02-lado-a-lado', viewport);
    await shot(page, 'comparador-02-lado-a-lado', viewport, 'pagina');
    await shot(page, 'comparador-02-lado-a-lado', viewport, 'fim');
    await page.evaluate(() => window.scrollTo(0, 0));
    expect.soft(await overflowOf(page), 'lado a lado: sobra horizontal em px').toBeLessThanOrEqual(0);

    await page.getByRole('tab', { name: 'A/B' }).click();
    await shot(page, 'comparador-03-ab', viewport);
    expect.soft(await overflowOf(page), 'A/B: sobra horizontal em px').toBeLessThanOrEqual(0);

    await page.getByRole('tab', { name: 'Sobreposição' }).click();
    await page.getByRole('button', { name: 'Aproximar' }).click();
    await shot(page, 'comparador-04-sobreposicao-zoom', viewport);
    expect.soft(await overflowOf(page), 'sobreposição: sobra horizontal em px').toBeLessThanOrEqual(0);
    await page.locator('[data-pane="overlay"]').focus();
    await page.keyboard.press('0');

    // Região marcada pelo teclado e diálogo de pedido de ajuste.
    await page.getByRole('tab', { name: 'Lado a lado' }).click();
    await page.getByRole('button', { name: 'Marcar região' }).click();
    await page.locator('[data-pane="b"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('region-box')).toBeVisible();
    await shot(page, 'comparador-05-regiao', viewport);
    expect.soft(await overflowOf(page), 'região: sobra horizontal em px').toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Concluir marcação' }).click();
    await page.getByRole('button', { name: 'Pedir ajuste' }).click();
    const dialog = page.getByRole('dialog', { name: 'Pedir ajuste em v03' });
    await dialog.getByLabel('O que precisa mudar').fill('A forquilha ficou fina demais neste trecho.');
    await shot(page, 'comparador-06-pedir-ajuste', viewport);
    await dialog.getByRole('button', { name: 'Enviar pedido de ajuste' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Somente leitura.')).toBeVisible();
    await shot(page, 'comparador-07-somente-leitura', viewport, 'pagina');
    expect.soft(await overflowOf(page), 'somente leitura: sobra horizontal em px').toBeLessThanOrEqual(0);
  });
});
