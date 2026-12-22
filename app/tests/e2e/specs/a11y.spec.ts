import { expect, test, type Page } from '@playwright/test';
import { gotoArea, mockRun, openApp, revisionInReview, seedProject, sendByBridge, setMockSpeed, waitForIdle } from '../support/app';

/**
 * Acessibilidade básica, sem biblioteca externa: nada rola na horizontal, todo controle tem nome,
 * a tecla Tab alcança o composer e as ações principais com foco visível, Esc fecha o que abriu
 * e o movimento reduzido é respeitado. Roda nas quatro larguras da SPEC.
 */
const REQUEST = '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão';

/** Projeto de exemplo com candidata em revisão e uma pergunta aberta: todas as áreas têm conteúdo. */
async function scenario(page: Page, name = 'Projeto de acessibilidade'): Promise<{ projectId: string; revisionId: string }> {
  await openApp(page);
  const projectId = await seedProject(page, name, true);
  await setMockSpeed(page, 0);
  await sendByBridge(page, projectId, REQUEST);
  await waitForIdle(page, projectId);
  const revisionId = (await revisionInReview(page, projectId)) ?? '';
  await sendByBridge(page, projectId, 'reduza o estilingue 10%');
  return { projectId, revisionId };
}

/** Controles visíveis sem nome acessível (rótulo, texto, aria-label, aria-labelledby ou título). */
function unnamedControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const nameOf = (el: Element): string => {
      const ids = el.getAttribute('aria-labelledby');
      const labelled = ids
        ? ids
            .split(/\s+/)
            .map((id) => text(document.getElementById(id)))
            .join(' ')
            .trim()
        : '';
      if (labelled) return labelled;
      const aria = el.getAttribute('aria-label')?.trim();
      if (aria) return aria;
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
        const byLabel = [...(el.labels ?? [])].map(text).join(' ').trim();
        if (byLabel) return byLabel;
      } else {
        const own = text(el);
        if (own) return own;
        const alt = el.querySelector('img[alt]')?.getAttribute('alt')?.trim();
        if (alt) return alt;
      }
      return el.getAttribute('title')?.trim() ?? '';
    };
    const selector = 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="option"], [tabindex="0"]';
    return [...document.querySelectorAll(selector)]
      .filter((el) => visible(el) && !el.closest('[aria-hidden="true"]') && !nameOf(el))
      .map((el) => el.outerHTML.replace(/\s+/g, ' ').slice(0, 180));
  });
}

async function overflowOf(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test.describe('acessibilidade básica', () => {
  test('nenhuma área rola na horizontal e todo controle visível tem nome @viewports', async ({ page }) => {
    test.setTimeout(120_000);
    await openApp(page);
    expect.soft(await overflowOf(page), 'projetos (vazio): sobra horizontal em px').toBeLessThanOrEqual(0);
    expect.soft(await unnamedControls(page), 'projetos (vazio): controles sem nome').toEqual([]);

    const { projectId, revisionId } = await scenario(page);
    await seedProject(page, 'Vesper');
    await page.reload();
    await openApp(page);
    await expect(page.getByRole('list', { name: 'Projetos recentes' }).getByRole('listitem')).toHaveCount(2);
    expect.soft(await overflowOf(page), 'projetos: sobra horizontal em px').toBeLessThanOrEqual(0);
    expect.soft(await unnamedControls(page), 'projetos: controles sem nome').toEqual([]);

    for (const area of ['mapa', 'gestor', 'arte', 'modelagem', 'qualidade', `comparador/${revisionId}`, 'biblioteca', 'conectores', 'piloto']) {
      await gotoArea(page, projectId, area);
      await expect(page.locator('[aria-label$=": carregando"]')).toHaveCount(0);
      expect.soft(await overflowOf(page), `${area}: sobra horizontal em px`).toBeLessThanOrEqual(0);
      expect.soft(await unnamedControls(page), `${area}: controles sem nome`).toEqual([]);
    }

    // Com um nó selecionado e na aba de lista o mapa continua sem sobra.
    await gotoArea(page, projectId, 'mapa');
    await page.getByRole('button', { name: /^Qualidade, Vega/ }).click();
    await expect(page.getByRole('region', { name: 'Detalhes de Qualidade' })).toBeVisible();
    expect.soft(await overflowOf(page), 'mapa com detalhe: sobra horizontal em px').toBeLessThanOrEqual(0);
    expect.soft(await unnamedControls(page), 'mapa com detalhe: controles sem nome').toEqual([]);
  });

  test('texto longo quebra a linha sem alargar a página @viewports', async ({ page }) => {
    await openApp(page);
    const longName = `Projeto-${'semespacos'.repeat(7)}`;
    const projectId = await seedProject(page, longName, true);
    await setMockSpeed(page, 0);
    await sendByBridge(page, projectId, `Mensagem-${'semquebradelinha'.repeat(24)}`);
    await sendByBridge(page, projectId, `${'Um pedido comprido, com muitas palavras, que precisa quebrar em várias linhas sem empurrar a tela. '.repeat(6)}`);
    await mockRun(page, 'save_pilot_run', {
      requestId: crypto.randomUUID(),
      projectId,
      run: {
        id: null,
        pairId: `par-${'x'.repeat(36)}`,
        mode: 'direto',
        order: 'A/B',
        sourceHash: 'f'.repeat(64),
        briefId: 'pedido',
        model: '',
        toolVersion: '',
        attempts: 1,
        activeSeconds: 600,
        elapsedSeconds: 900,
        costValue: null,
        costUnit: '',
        qa: '',
        creativeVerdict: '',
        originalUnchanged: null,
        notes: `nota-${'semespaco'.repeat(30)}`,
        synthetic: true,
      },
    });

    await page.reload();
    await openApp(page);
    expect.soft(await overflowOf(page), 'projetos com nome longo').toBeLessThanOrEqual(0);
    for (const area of ['mapa', 'gestor', 'biblioteca', 'conectores', 'piloto']) {
      await gotoArea(page, projectId, area);
      expect.soft(await overflowOf(page), `${area} com texto longo: sobra horizontal em px`).toBeLessThanOrEqual(0);
      if (area === 'mapa') {
        // O nome do projeto cabe no cartão do topo, com o ícone de troca à vista, e não espreme o botão ao lado.
        const fit = await page.evaluate(() => {
          const card = document.querySelector('section.panorama')!.getBoundingClientRect();
          const link = document.querySelector('.panorama .projectName')!;
          const frost = document.querySelector('.panorama .frost')!;
          return {
            nameOverPx: Math.round(link.getBoundingClientRect().right - card.right),
            iconOverPx: Math.round(link.querySelector('svg')!.getBoundingClientRect().right - card.right),
            buttonSqueezedPx: frost.scrollWidth - frost.clientWidth,
          };
        });
        expect.soft(fit.nameOverPx, 'mapa com nome longo: o nome passa do cartão, em px').toBeLessThanOrEqual(0);
        expect.soft(fit.iconOverPx, 'mapa com nome longo: o ícone de troca passa do cartão, em px').toBeLessThanOrEqual(0);
        expect.soft(fit.buttonSqueezedPx, 'mapa com nome longo: o botão do cartão ficou menor que o texto, em px').toBeLessThanOrEqual(0);
      }
    }
    // O composer cresce com o texto, mas não cobre as ações da área.
    await gotoArea(page, projectId, 'gestor');
    await page.getByRole('textbox', { name: 'Mensagem para o Gestor' }).fill(`${'linha de rascunho\n'.repeat(30)}fim`);
    expect.soft(await overflowOf(page), 'gestor com rascunho longo').toBeLessThanOrEqual(0);
    const boxes = await page.evaluate(() => {
      const form = document.querySelector('form.composeBox')?.getBoundingClientRect();
      const topbar = document.querySelector('header.topbar')?.getBoundingClientRect();
      return { formTop: form?.top ?? 0, formHeight: form?.height ?? 0, topbarBottom: topbar?.bottom ?? 0, viewport: window.innerHeight };
    });
    expect(boxes.formTop, 'o composer não sobe por cima da barra superior').toBeGreaterThanOrEqual(boxes.topbarBottom);
    expect(boxes.formHeight, 'o composer ocupa no máximo metade da janela').toBeLessThanOrEqual(boxes.viewport * 0.5);
  });

  test('Tab alcança as ações principais e o composer, sempre com foco visível @viewports', async ({ page }) => {
    const { projectId } = await scenario(page);
    await gotoArea(page, projectId, 'mapa');

    const stops: string[] = [];
    for (let index = 0; index < 150; index += 1) {
      await page.keyboard.press('Tab');
      const stop = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        // O campo do composer mostra o foco na caixa inteira, não no próprio campo.
        const ringed = el instanceof HTMLTextAreaElement ? (el.closest('form') ?? el) : el;
        const style = getComputedStyle(ringed);
        const box = el.getBoundingClientRect();
        const name = el.getAttribute('aria-label') ?? (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        return { name, ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2, onScreen: box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight };
      });
      if (!stop) break;
      if (stops.length && stop.name === stops[0]) break;
      stops.push(stop.name);
      expect.soft(stop.ring, `foco sem contorno visível em "${stop.name}"`).toBe(true);
      expect.soft(stop.onScreen, `foco fora da janela em "${stop.name}"`).toBe(true);
    }

    expect(stops[0]).toBe('Pular para o conteúdo');
    expect(stops).toContain('Novo pedido');
    expect(stops).toContain('Mensagem para o Gestor');
    expect(stops).toContain('Anexar imagem PNG, JPEG ou WebP');
    expect(stops).toContain('Mencionar especialista');
    expect(stops.some((name) => name.startsWith('Enviar ao Gestor'))).toBe(true);
    expect(stops.some((name) => name.startsWith('Decisões com você'))).toBe(true);
    expect(stops.some((name) => name.startsWith('Revisar: Reduzir em 10%: Estilingue'))).toBe(true);
    expect(stops.some((name) => name.startsWith('Qualidade, Vega'))).toBe(true);
    // O composer vem depois do conteúdo da área: quem navega por teclado não é barrado por ele.
    expect(stops.indexOf('Mensagem para o Gestor')).toBeGreaterThan(stops.findIndex((name) => name.startsWith('Qualidade, Vega')));
  });

  test('o mapa e a conversa funcionam só com o teclado', async ({ page }) => {
    const { projectId } = await scenario(page);
    await gotoArea(page, projectId, 'mapa');

    // Pular para o conteúdo, escolher a aba Lista com as setas e abrir uma área com Enter.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page.locator('main.content')).toBeFocused();
    await page.getByRole('tab', { name: 'Mapa' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('tab', { name: 'Lista' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: 'Lista' })).toBeFocused();
    await page.getByRole('button', { name: /^Qualidade, Vega/ }).focus();
    await page.keyboard.press('Enter');
    const detail = page.getByRole('region', { name: 'Detalhes de Qualidade' });
    await expect(detail).toBeVisible();
    await detail.getByRole('button', { name: 'Comparar versões' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/comparador/`));

    // Responder a pergunta do Gestor com Espaço.
    await gotoArea(page, projectId, 'gestor');
    const question = page.getByRole('group', { name: '"10%" pode ser lido de duas formas. Qual delas?' });
    await question.getByRole('button', { name: /Reduzir em 10%/ }).focus();
    await page.keyboard.press('Space');
    await expect(question.getByRole('status')).toHaveText('Resposta: Reduzir em 10%');
  });

  test('Esc fecha o diálogo, a lista de menções e o menu, e o foco volta a quem abriu', async ({ page }) => {
    const { projectId } = await scenario(page);
    await gotoArea(page, projectId, 'gestor');

    const bell = page.getByRole('button', { name: /^Decisões com você/ });
    await bell.click();
    const dialog = page.getByRole('dialog', { name: 'Decisões com você' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(bell).toBeFocused();

    const input = page.getByRole('textbox', { name: 'Mensagem para o Gestor' });
    await input.click();
    await page.keyboard.type('rascunho @');
    const suggestions = page.getByRole('listbox', { name: 'Especialistas para mencionar' });
    await expect(suggestions).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(suggestions).toBeHidden();
    await expect(input).toHaveValue('rascunho @');
    await expect(input).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    const menu = page.getByRole('button', { name: 'Abrir menu de navegação' });
    await menu.click();
    const nav = page.getByRole('navigation', { name: 'Áreas do projeto' });
    await expect(nav).toBeVisible();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    // Regressão: o foco não pode ficar num item do menu que saiu da tela.
    await expect(menu).toBeFocused();
  });

  test('movimento reduzido desliga animações e transições', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { projectId } = await scenario(page);
    await gotoArea(page, projectId, 'mapa');
    await expect(page.getByRole('region', { name: 'Mapa do fluxo de produção' })).toBeVisible();
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll('*')]
        .filter((el) => {
          const style = getComputedStyle(el);
          const animated = style.animationName !== 'none' && style.display !== 'none';
          const transitions = style.transitionDuration.split(',').some((value) => parseFloat(value) > 0);
          return animated || transitions;
        })
        .map((el) => el.outerHTML.slice(0, 120)),
    );
    expect(moving).toEqual([]);
  });
});
