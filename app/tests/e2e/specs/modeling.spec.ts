import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { MockHooks } from '../mock/bridge';
import { EVIDENCE_DIR } from '../playwright.config';
import { callsTo, gotoArea, openApp, seedProject, sendByBridge, setMockSpeed, waitForIdle } from '../support/app';

/**
 * Modelagem com a ponte de teste: lista de peças, inspeção, objetos com motivo, alvo e apoio, importação
 * de cena, plano e fila do trabalho, e a construção a partir da ficha aprovada.
 * Teste de tela. A inspeção e as versões vêm da fila simulada, não do Blender.
 */
const REQUEST = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão';
const SHOTS = path.join(EVIDENCE_DIR, 'production');
const CREATED = { assetId: 'peca-criada', sheetId: 'ficha-aprovada', name: 'Estilingue de carvalho' };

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

/**
 * Peça criada no estúdio com ficha aprovada e ainda sem trabalho, gravada direto no estado da ponte.
 * Precisa acontecer antes da primeira navegação para dentro do projeto.
 */
async function injectApprovedSheet(page: Page, projectId: string): Promise<void> {
  await page.evaluate(
    ([id, created]) => {
      const mock = window.__vultorMock as MockHooks;
      const snapshot = mock.state.projects[id];
      if (!snapshot) throw new Error('projeto de teste ausente');
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 320;
      const g = canvas.getContext('2d');
      if (g) {
        g.fillStyle = '#20222b';
        g.fillRect(0, 0, 320, 320);
        g.strokeStyle = '#b0773f';
        g.lineWidth = 18;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(160, 296);
        g.lineTo(160, 170);
        g.lineTo(92, 48);
        g.moveTo(160, 170);
        g.lineTo(228, 48);
        g.stroke();
      }
      const imageDigest = 'c'.repeat(64);
      mock.state.blobs[imageDigest] = canvas.toDataURL('image/png');
      const now = new Date().toISOString();
      snapshot.assets.push({
        id: created.assetId,
        name: created.name,
        family: 'slingshot',
        origin: 'created',
        originNote: 'Desenho próprio do diretor.',
        sourceName: null,
        sourceDigest: null,
        inspectionState: 'none',
        inspection: null,
        target: null,
        anchor: null,
        head: { activeSheetId: created.sheetId, approvedRevisionId: null, versionCounter: 0, lockVersion: 1 },
        thumbDigest: null,
        createdAt: now,
        updatedAt: now,
      });
      snapshot.sheets.push({
        id: created.sheetId,
        assetId: created.assetId,
        revision: 1,
        conceptId: 'conceito-aprovado',
        state: 'approved',
        stateLabel: 'Aprovada',
        payload: {
          recipe: 'slingshot.v1',
          view: 'front',
          annotationFrame: { width: 320, height: 320 },
          points: { top: [0.5, 0.15], bottom: [0.5, 0.92], leftTip: [0.29, 0.15], rightTip: [0.71, 0.15], fork: [0.5, 0.53], grip: [0.5, 0.8] },
          heightMm: 180,
          materials: {
            wood: { color: '#b0773f', source: 'amostra', at: [0.5, 0.7] },
            leather: { color: '#5a3a22', source: 'manual', at: null },
            band: { color: '#2a2a30', source: 'manual', at: null },
          },
          inferred: { gripRadiusMm: 11, pouchDepthMm: 6 },
          preserve: [],
          notes: [],
          rights: 'Desenho próprio do diretor.',
          budget: { triangles: 4000, slots: 4 },
        },
        imageDigest,
        packageHash: 'd'.repeat(64),
        derived: { mmPerPx: 0.73, spanMm: 98.2, pointsMm: { top: [0, 180], bottom: [0, 0], leftTip: [-49.1, 180], rightTip: [49.1, 180], fork: [0, 91], grip: [0, 28] } },
        missing: [],
        author: 'Diretor',
        lockVersion: 1,
        createdAt: now,
        updatedAt: now,
        approvedAt: now,
      });
    },
    [projectId, CREATED] as const,
  );
}

function assetState(page: Page, projectId: string, assetId: string) {
  return page.evaluate(
    ([id, asset]) => {
      const found = (window.__vultorMock as MockHooks).state.projects[id]?.assets.find((item) => item.id === asset);
      return found ? { target: found.target, anchor: found.anchor, inspectionState: found.inspectionState } : null;
    },
    [projectId, assetId] as const,
  );
}

function exampleAssetId(page: Page, projectId: string): Promise<string> {
  return page.evaluate((id) => (window.__vultorMock as MockHooks).state.projects[id]?.assets.find((item) => item.origin === 'example')?.id ?? '', projectId);
}

function scaleWork(page: Page, projectId: string) {
  return page.evaluate((id) => {
    const work = (window.__vultorMock as MockHooks).state.projects[id]?.works.find((item) => item.kind === 'scale' && item.state !== 'approved');
    return work ? { id: work.id, state: work.state, title: work.title } : null;
  }, projectId);
}

/** Linha de um objeto da cena no formulário de alvo, pelo nome exato. */
function objectRow(page: Page, name: string): Locator {
  return page
    .getByRole('region', { name: 'Alvo e apoio' })
    .locator('label.object')
    .filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) });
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

test.describe('modelagem', () => {
  test('peça de exemplo: inspeção, objeto protegido com motivo, alvo e apoio como ponto de referência', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de modelagem', true);
    const assetId = await exampleAssetId(page, projectId);

    await gotoArea(page, projectId, 'modelagem');
    const tiles = page.getByRole('list', { name: 'Peças do projeto' });
    await expect(tiles.getByRole('listitem')).toHaveCount(1);
    await expect(tiles).toContainText('Cena de exemplo · versão atual v02');
    await expect(tiles).toContainText('Cena inspecionada');
    await tiles.getByRole('link', { name: 'Abrir Estilingue do gnomo na Modelagem' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/${assetId}`));
    await expect(page.getByRole('heading', { level: 2, name: 'Estilingue do gnomo' })).toBeVisible();

    // Peça importada ou de exemplo não tem ficha: o painel de referência não aparece e não há "Iniciar modelagem".
    await expect(page.getByRole('region', { name: 'Referência da peça' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Iniciar modelagem/ })).toHaveCount(0);

    const inspection = page.getByRole('region', { name: 'Inspeção da cena' });
    await expect(inspection).toContainText('Cena inspecionada');
    await expect(inspection.getByRole('list', { name: 'Pontos de referência da cena' })).toContainText('Empunhadura');

    const form = page.getByRole('region', { name: 'Alvo e apoio' });
    await expect(form).toContainText('Alvo definido');
    // O apoio é sempre um ponto de referência: a tela não afirma encaixe na mão.
    await expect(form).toContainText('O apoio é um ponto de referência medido na cena.');
    await expect(form).toContainText('O estúdio não verifica o encaixe na mão do personagem.');
    await expect(objectRow(page, 'Estilingue').getByRole('radio')).toBeChecked();
    await expect(objectRow(page, 'Estilingue')).toContainText('Candidato a alvo');
    await expect(objectRow(page, 'Gnomo').getByRole('radio')).toBeDisabled();
    await expect(objectRow(page, 'Gnomo')).toContainText('Fora do escopo de edição: Faz parte do personagem e deve ficar intacto.');
    await expect(objectRow(page, 'Gnomo')).toContainText('Protegido');

    // Nada mudou ainda: salvar fica indisponível, com o motivo.
    const save = form.getByRole('button', { name: /^Salvar alvo e apoio/ });
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toContainText('O alvo e o apoio já estão salvos assim.');
    await save.click({ force: true });
    expect(await callsTo(page, 'set_target')).toHaveLength(0);

    // Outro alvo e um apoio em milímetros, com as recusas do formulário antes de salvar.
    await objectRow(page, 'Elástico').getByRole('radio').check();
    await form.getByRole('radio', { name: 'Ponto em milímetros' }).check();
    await form.getByLabel('X (mm)').fill('12,5');
    await form.getByLabel('Y (mm)').fill('-4');
    await form.getByLabel('Z (mm)').fill('alto');
    await expect(save).toContainText('Informe X, Y e Z em milímetros, só com números.');
    await form.getByLabel('Z (mm)').fill('310');
    await expect(save).toContainText('Dê um nome ao ponto de referência.');
    await form.getByLabel('Nome do ponto').fill('Centro da empunhadura');
    await expect(save).not.toHaveAttribute('aria-disabled', 'true');
    await save.click();
    await expect.poll(() => assetState(page, projectId, assetId)).toMatchObject({ target: 'Elástico', anchor: { kind: 'world', pointMm: [12.5, -4, 310], label: 'Centro da empunhadura' } });
    expect(await callsTo(page, 'set_target')).toHaveLength(1);
    await expect(page.getByRole('region', { name: 'Estilingue do gnomo' })).toContainText('Ponto de referência “Centro da empunhadura” em X 12,50 · Y -4,00 · Z 310,00 mm');
    await expect(save).toContainText('O alvo e o apoio já estão salvos assim.');

    // Mesmo chamando o núcleo direto, o objeto protegido é recusado como alvo.
    const refused = await page.evaluate(
      async ([id, asset]) => {
        try {
          await (window.__vultorMock as MockHooks).run('set_target', { requestId: crypto.randomUUID(), projectId: id, assetId: asset, target: 'Gnomo', anchor: { kind: 'object', name: 'Empunhadura' } });
          return null;
        } catch (error) {
          return { code: (error as { code?: string }).code ?? '' };
        }
      },
      [projectId, assetId] as const,
    );
    expect(refused).toEqual({ code: 'target_ineligible' });
    expect((await assetState(page, projectId, assetId))?.target).toBe('Elástico');

    await gotoArea(page, projectId, 'modelagem/nao-existe');
    await expect(page.getByRole('heading', { name: 'Peça não encontrada' })).toBeVisible();
  });

  test('peça construída pelo estúdio: mostra as partes, diz que o tamanho muda pela ficha e não oferece alvo de ajuste', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de modelagem', true);
    const assetId = await exampleAssetId(page, projectId);
    // A regra do núcleo olha a versão aprovada: construída pelo estúdio (criação) não recebe ajuste de escala.
    await page.evaluate(
      ([id, asset]) => {
        const snapshot = (window.__vultorMock as MockHooks).state.projects[id];
        const found = snapshot?.assets.find((item) => item.id === asset);
        const approved = snapshot?.revisions.find((item) => item.id === found?.head.approvedRevisionId);
        if (!approved) throw new Error('peça de exemplo sem versão aprovada');
        approved.kind = 'create';
      },
      [projectId, assetId] as const,
    );
    await gotoArea(page, projectId, `modelagem/${assetId}`);

    const form = page.getByRole('region', { name: 'Alvo e apoio' });
    await expect(form).toContainText('Muda pela ficha');
    await expect(form).toContainText('Esta peça foi construída pelo estúdio a partir de uma ficha e não recebe ajuste de escala.');
    await expect(form).toContainText('altere a altura na ficha em Arte e aprove uma nova revisão');
    await expect(form).not.toContainText('Pode ser o alvo de um ajuste.');
    await expect(form).not.toContainText('Candidato a alvo');
    // As partes continuam à vista, sem escolha: nem alvo, nem apoio, nem salvar.
    await expect(objectRow(page, 'Estilingue').getByRole('radio')).toBeDisabled();
    await expect(objectRow(page, 'Estilingue')).toContainText('Parte da peça, editável no Blender.');
    await expect(objectRow(page, 'Gnomo')).toContainText('Fora do escopo de edição: Faz parte do personagem e deve ficar intacto.');
    await expect(form.getByRole('group', { name: 'Apoio' })).toHaveCount(0);
    await expect(form.getByRole('button', { name: /^Salvar alvo e apoio/ })).toHaveCount(0);
    expect(await callsTo(page, 'set_target')).toHaveLength(0);
  });

  test('importar cena: recusa o que não é .blend, pede nova seleção, inspeciona e bloqueia cena com impedimento', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de importação');
    await setMockSpeed(page, 0);
    await gotoArea(page, projectId, 'modelagem');
    await expect(page.getByRole('heading', { name: 'Nenhuma peça na Modelagem' })).toBeVisible();

    // Arquivo que não é .blend: o núcleo recusa e a seleção, já usada, precisa ser refeita.
    await page.evaluate(() => {
      (window.__vultorMock as MockHooks).controls.nextPick = { token: 'pick-foto', label: 'foto.png', bytes: 1024 };
    });
    await page.getByRole('button', { name: 'Importar cena do Blender' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importar cena do Blender' });
    await expect(dialog).toContainText('foto.png');
    const submit = dialog.getByRole('button', { name: /^Importar cena/ });
    await submit.click();
    await expect(dialog.getByRole('alert')).toContainText('O arquivo escolhido não é um .blend válido.');
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    await expect(submit).toContainText('A seleção anterior já foi usada. Escolha o arquivo de novo.');
    await submit.click({ force: true });
    expect(await callsTo(page, 'import_asset')).toHaveLength(1);

    await dialog.getByRole('button', { name: 'Escolher arquivo .blend' }).or(dialog.getByRole('button', { name: 'Escolher outro arquivo' })).click();
    await expect(dialog).toContainText('cena_de_teste.blend');
    await dialog.getByLabel('Nome da peça (opcional)').fill('Martelo do ferreiro');
    await dialog.getByLabel('Origem e direitos de uso (opcional)').fill('Modelo próprio, uso livre.');
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/modelagem/[^/?#]+`));
    await waitForIdle(page, projectId);
    expect(await callsTo(page, 'import_asset')).toHaveLength(2);

    const about = page.getByRole('region', { name: 'Martelo do ferreiro' });
    await expect(about).toContainText('Importada do Blender');
    await expect(about).toContainText('cena_de_teste.blend');
    await expect(about).toContainText('Modelo próprio, uso livre.');
    await expect(about).toContainText('v01 · Versão inicial');
    const inspection = page.getByRole('region', { name: 'Inspeção da cena' });
    await expect(inspection).toContainText('Cena inspecionada');
    await expect(inspection.getByRole('list', { name: 'Pontos de referência da cena' })).toContainText('Apoio');
    const form = page.getByRole('region', { name: 'Alvo e apoio' });
    await expect(form).toContainText('Sem alvo definido');
    for (const name of ['Prop', 'Alça', 'Personagem', 'Esqueleto']) await expect(objectRow(page, name)).toBeVisible();
    await expect(objectRow(page, 'Personagem').getByRole('radio')).toBeDisabled();
    await expect(objectRow(page, 'Personagem')).toContainText('Fora do escopo de edição: Está ligada a um esqueleto.');
    await expect(objectRow(page, 'Esqueleto')).toContainText('Fora do escopo de edição: Não é uma malha.');

    // Alvo e apoio da cena importada.
    const assetId = page.url().split('/modelagem/')[1]?.split(/[?#]/)[0] ?? '';
    const save = form.getByRole('button', { name: /^Salvar alvo e apoio/ });
    await expect(save).toContainText('Escolha o objeto que será ajustado.');
    await objectRow(page, 'Prop').getByRole('radio').check();
    await form.getByRole('radio', { name: 'Ponto de referência da cena' }).check();
    await form.getByRole('combobox').selectOption('Apoio');
    await save.click();
    await expect.poll(() => assetState(page, projectId, assetId)).toMatchObject({ target: 'Prop', anchor: { kind: 'object', name: 'Apoio' } });
    await expect(about).toContainText('Ponto de referência “Apoio”');

    // Inspecionar de novo passa pelo núcleo e volta ao mesmo resultado.
    await inspection.getByRole('button', { name: 'Inspecionar de novo' }).click();
    await expect.poll(() => callsTo(page, 'inspect_source').then((calls) => calls.length)).toBe(1);
    await waitForIdle(page, projectId);
    await expect(inspection).toContainText('Cena inspecionada');

    // Cena com impedimento: nada pode ser alvo, e o motivo aparece.
    await page.getByRole('link', { name: 'Todas as peças' }).click();
    await page.evaluate(() => {
      (window.__vultorMock as MockHooks).controls.nextPick = { token: 'pick-bloqueada', label: 'cena_bloqueada.blend', bytes: 2048 };
    });
    await page.getByRole('button', { name: 'Importar cena do Blender' }).click();
    await expect(dialog).toContainText('cena_bloqueada.blend');
    await submit.click();
    await expect(dialog).toBeHidden();
    await waitForIdle(page, projectId);
    await expect(page.getByRole('heading', { level: 2, name: 'cena_bloqueada' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Inspeção da cena' })).toContainText('Cena com impedimento');
    await expect(page.getByRole('list', { name: 'Impedimentos da cena' })).toContainText('A cena depende de biblioteca externa.');
    await expect(objectRow(page, 'Prop').getByRole('radio')).toBeDisabled();
    await expect(objectRow(page, 'Prop')).toContainText('Fora do escopo de edição: Vem de biblioteca vinculada.');
    await expect(page.getByRole('region', { name: 'Alvo e apoio' }).getByRole('button', { name: /^Salvar alvo e apoio/ })).toContainText('A cena tem um impedimento. Resolva no Blender e inspecione de novo.');
  });

  test('trabalho em andamento: plano com testes e etapas, fila aberta e cancelar', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de modelagem', true);
    const assetId = await exampleAssetId(page, projectId);
    await alignExampleScale(page, projectId);
    // Fila lenta: o trabalho ainda está em andamento quando a tela abre.
    await setMockSpeed(page, 20);
    await sendByBridge(page, projectId, REQUEST);
    const work = await scaleWork(page, projectId);
    expect(work, 'o pedido de ajuste deve ter criado um trabalho').not.toBeNull();

    await gotoArea(page, projectId, `modelagem/${assetId}`);
    const card = page.getByRole('article', { name: work!.title });
    await expect(card).toBeVisible();
    const boxes = card.locator('details.planBox');
    await expect(boxes).toHaveCount(2);
    // A fila do trabalho em andamento já vem aberta.
    await expect(boxes.nth(1)).toHaveAttribute('open', '');
    await expect(boxes.nth(1)).toContainText('Fila deste trabalho');

    await boxes.nth(0).evaluate((el) => {
      (el as HTMLDetailsElement).open = true;
    });
    await expect(boxes.nth(0)).toContainText('Plano do Gestor');
    await expect(boxes.nth(0)).toContainText('O que não pode mudar');
    const tests = card.getByRole('region', { name: `Testes de aceite de ${work!.title}` });
    for (const column of ['Teste', 'Esperado', 'Limite', 'Unidade']) await expect(tests.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
    await expect(tests.getByRole('row').nth(1)).toBeVisible();
    await expect(card.getByRole('list', { name: `Etapas de ${work!.title}` }).getByRole('listitem').first()).toBeVisible();

    await card.getByRole('button', { name: `Cancelar: ${work!.title}` }).click();
    await expect.poll(() => callsTo(page, 'cancel_work').then((calls) => calls.length)).toBe(1);
    await expect.poll(async () => (await scaleWork(page, projectId))?.state).toBe('cancelled');
    await waitForIdle(page, projectId);
    await expect(card.getByRole('button', { name: `Cancelar: ${work!.title}` })).toHaveCount(0);
    await expect(card.getByRole('button', { name: `Nova tentativa: ${work!.title}` })).toBeVisible();
  });

  test('ficha aprovada sem trabalho: "Iniciar modelagem" constrói a peça e mostra conceito e modelo', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de criação');
    await injectApprovedSheet(page, projectId);
    await setMockSpeed(page, 0);
    await gotoArea(page, projectId, `modelagem/${CREATED.assetId}`);
    await expect(page.getByRole('heading', { level: 2, name: CREATED.name })).toBeVisible();

    const sheet = page.getByRole('region', { name: 'Referência da peça' });
    await expect(sheet).toContainText('Ficha r1 · Aprovada');
    await expect(sheet.getByRole('img', { name: `Imagem de conceito aprovada de ${CREATED.name}` })).toBeVisible();
    await expect(sheet).toContainText('180,00 mm');
    await expect(sheet).toContainText('98,20 mm');
    await expect(sheet).toContainText('4.000 triângulos · 4 materiais');
    const colors = sheet.getByRole('list', { name: 'Cores da ficha' });
    await expect(colors.getByRole('listitem')).toHaveCount(3);
    await expect(colors).toContainText('Madeira');
    await expect(colors).toContainText('#B0773F');
    // Sem cena ainda: a inspeção explica por quê.
    const inspect = page.getByRole('region', { name: 'Inspeção da cena' }).getByRole('button', { name: /^Inspecionar de novo/ });
    await expect(inspect).toHaveAttribute('aria-disabled', 'true');
    await expect(inspect).toContainText('Esta peça ainda não tem cena 3D para inspecionar.');

    const start = sheet.getByRole('button', { name: /^Iniciar modelagem/ });
    await start.click();
    await expect.poll(() => callsTo(page, 'start_model').then((calls) => calls.length)).toBe(1);
    await waitForIdle(page, projectId);

    const card = page.getByRole('article', { name: `Construir: ${CREATED.name}` });
    await expect(card).toContainText('Em revisão');
    const version = page.locator('article.version');
    await expect(version.getByRole('heading', { level: 3 })).toHaveText('v01 · Criação');
    await expect(version).toContainText('Conceito 2D');
    await expect(version).toContainText('Modelo 3D v01');
    await expect(version.getByRole('tablist', { name: 'Tipo de vista' })).toBeVisible();
    await expect(version.getByRole('region', { name: 'Partes editáveis de v01' })).toContainText('Forquilha');
    await expect(version.getByRole('region', { name: 'Origem dos valores de v01' })).toContainText('Estimado pelo estúdio');
    await expect(version).toContainText('Peça construída por receita paramétrica: formas simples, sem escultura.');
    await expect(version.getByRole('list', { name: 'Avisos de v01' })).toContainText('Verso, profundidade e espessuras foram estimados.');

    // Com a construção aguardando decisão, iniciar de novo fica indisponível, com o motivo.
    await expect(start).toHaveAttribute('aria-disabled', 'true');
    await expect(start).toContainText('A construção a partir desta ficha já está em andamento ou aguardando a sua decisão.');
    await start.click({ force: true });
    expect(await callsTo(page, 'start_model')).toHaveLength(1);

    // No comparador a referência é o conceito 2D, não uma versão anterior.
    await version.getByRole('link', { name: 'Abrir v01 no comparador' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/`));
    const content = page.locator('main.content');
    await expect(content).toContainText('A · Conceito 2D');
    await expect(content).toContainText('B · Modelo 3D v01');
    await expect(page.getByRole('button', { name: /^Aprovar versão v01/ })).toHaveAttribute('aria-disabled', 'true');
  });
});

test.describe('modelagem nas larguras da SPEC', () => {
  test('capturas da lista, da peça com trabalho em revisão, da importação e da criação, sem sobra horizontal @viewports', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const viewport = testInfo.project.name;
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de modelagem', true);
    const assetId = await exampleAssetId(page, projectId);
    await alignExampleScale(page, projectId);
    await injectApprovedSheet(page, projectId);
    await setMockSpeed(page, 0);
    await sendByBridge(page, projectId, REQUEST);
    await waitForIdle(page, projectId);

    await gotoArea(page, projectId, 'modelagem');
    await expect(page.getByRole('list', { name: 'Peças do projeto' }).getByRole('listitem')).toHaveCount(2);
    await shot(page, 'modelagem-01-lista', viewport);
    expect.soft(await overflowOf(page), 'lista: sobra horizontal em px').toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: 'Importar cena do Blender' }).click();
    const dialog = page.getByRole('dialog', { name: 'Importar cena do Blender' });
    await expect(dialog).toContainText('cena_de_teste.blend');
    await shot(page, 'modelagem-02-importar', viewport);
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();

    await gotoArea(page, projectId, `modelagem/${assetId}`);
    await expect(page.locator('article.version')).toBeVisible();
    await page.locator('article.work details.planBox').first().evaluate((el) => {
      (el as HTMLDetailsElement).open = true;
    });
    await shot(page, 'modelagem-03-peca', viewport);
    await shot(page, 'modelagem-03-peca', viewport, 'pagina');
    await shot(page, 'modelagem-03-peca', viewport, 'fim');
    expect.soft(await overflowOf(page), 'peça: sobra horizontal em px').toBeLessThanOrEqual(0);

    await gotoArea(page, projectId, `modelagem/${CREATED.assetId}`);
    const sheet = page.getByRole('region', { name: 'Referência da peça' });
    await expect(sheet).toBeVisible();
    await shot(page, 'modelagem-04-ficha-aprovada', viewport);
    await sheet.getByRole('button', { name: /^Iniciar modelagem/ }).click();
    await expect.poll(() => callsTo(page, 'start_model').then((calls) => calls.length)).toBe(1);
    await waitForIdle(page, projectId);
    await expect(page.locator('article.version')).toContainText('Modelo 3D v01');
    await shot(page, 'modelagem-05-criacao', viewport, 'pagina');
    expect.soft(await overflowOf(page), 'criação: sobra horizontal em px').toBeLessThanOrEqual(0);
  });
});
