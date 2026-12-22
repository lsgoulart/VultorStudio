import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { PointKey, SheetPayload, Snapshot } from '../../../src/bridge/types';
import type { MockHooks } from '../mock/bridge';
import { EVIDENCE_DIR, REFERENCE_URL } from '../playwright.config';
import { callsTo, gotoArea, mockRun, openApp, seedProject, setMockSpeed, setNextOutcome, testPng, waitForIdle } from '../support/app';

/**
 * R05 · Direção de Arte com a ponte de teste: gerar, parar, repetir, variar, importar, esboçar,
 * marcar a ficha, salvar com conflito de revisão e aprovar. Nenhuma imagem aqui vem de um gerador real:
 * a ponte desenha imagens de teste e responde com as regras espelhadas do núcleo.
 *
 * Os testes marcados com @viewports rodam nas quatro larguras da SPEC e gravam capturas em
 * reports/runs/20261222-a/ui/art/. As capturas são material de inspeção visual da tela com a ponte
 * de teste; não são evidência de integração com o núcleo nativo nem saída de gerador.
 */

const ART_DIR = path.join(EVIDENCE_DIR, 'art');

const POINT_LABEL: Record<PointKey, string> = { top: 'Topo', bottom: 'Base', leftTip: 'Ponta esquerda', rightTip: 'Ponta direita', fork: 'Bifurcação', grip: 'Empunhadura' };

/** Ficha de referência do kit (examples/handoff.json), em pixels de uma imagem 1000 × 1000. */
const KIT_PX: Record<PointKey, [number, number]> = { top: [500, 100], bottom: [500, 900], leftTip: [245, 150], rightTip: [755, 150], fork: [500, 550], grip: [500, 700] };

function uid(): string {
  return crypto.randomUUID();
}

function state(page: Page, projectId: string): Promise<Snapshot> {
  return page.evaluate((id) => structuredClone((window.__vultorMock as MockHooks).state.projects[id]) as Snapshot, projectId);
}

/** Liga o servidor de imagem da ponte e refaz o teste do conector, como o diretor faria em Conectores. */
async function comfyUp(page: Page, projectId: string): Promise<void> {
  await page.evaluate(() => {
    const extra = (window.__vultorMock as MockHooks).state.extra;
    extra.services = { ...((extra.services as Record<string, boolean> | undefined) ?? {}), comfyui: true };
  });
  await mockRun(page, 'probe_connector', { kind: 'comfyui', projectId });
}

/** O servidor de imagem para de responder depois do último teste do conector. */
async function comfyDown(page: Page): Promise<void> {
  await page.evaluate(() => {
    const extra = (window.__vultorMock as MockHooks).state.extra;
    extra.services = { ...((extra.services as Record<string, boolean> | undefined) ?? {}), comfyui: false };
  });
}

interface Opened {
  projectId: string;
  assetId: string;
}

async function seedAsset(page: Page, options: { family?: 'slingshot' | 'generic'; name?: string; comfy?: boolean } = {}): Promise<Opened> {
  await openApp(page);
  const projectId = await seedProject(page, 'Projeto de arte');
  if (options.comfy) await comfyUp(page, projectId);
  const asset = await mockRun(page, 'create_asset', { requestId: uid(), projectId, name: options.name ?? 'Estilingue do gnomo', family: options.family ?? 'slingshot' });
  return { projectId, assetId: asset.id };
}

async function openArt(page: Page, opened: Opened): Promise<void> {
  await gotoArea(page, opened.projectId, `arte/${opened.assetId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Direção de Arte' })).toBeVisible();
}

/** PNG com a metade esquerda de uma cor e a direita de outra, para conferir qual pixel o conta-gotas leu. */
async function halvesPng(page: Page, width: number, height: number, left: string, right: string): Promise<string> {
  return page.evaluate(
    ([w, h, a, b]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      if (g) {
        g.fillStyle = a;
        g.fillRect(0, 0, w / 2, h);
        g.fillStyle = b;
        g.fillRect(w / 2, 0, w / 2, h);
      }
      return canvas.toDataURL('image/png').split(',')[1] ?? '';
    },
    [width, height, left, right] as const,
  );
}

async function importByBridge(page: Page, opened: Opened, dataBase64: string, name = 'referencia.png'): Promise<string> {
  const concept = await mockRun(page, 'import_concept', { requestId: uid(), projectId: opened.projectId, assetId: opened.assetId, selectionToken: null, name, dataBase64 });
  return concept.id;
}

function stageOf(page: Page): Locator {
  return page.getByRole('region', { name: 'Opção escolhida' });
}

function sheetOf(page: Page): Locator {
  return page.getByRole('region', { name: 'Ficha do conceito' });
}

function generatorOf(page: Page): Locator {
  return page.getByRole('region', { name: 'Gerar opções' });
}

function optionsOf(page: Page): Locator {
  return page.getByRole('region', { name: 'Opções da peça' });
}

/** Solta um arquivo na área da opção, como um arrastar do Explorador. */
async function dropFile(page: Page, dataBase64: string, name: string, type: string): Promise<void> {
  const transfer = await page.evaluateHandle(
    ([data, fileName, mime]) => {
      const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], fileName, { type: mime }));
      return dt;
    },
    [dataBase64, name, type] as const,
  );
  const target = stageOf(page);
  await target.dispatchEvent('dragenter', { dataTransfer: transfer });
  await target.dispatchEvent('dragover', { dataTransfer: transfer });
  await target.dispatchEvent('drop', { dataTransfer: transfer });
}

async function pasteFile(page: Page, dataBase64: string, name: string, type: string): Promise<void> {
  await page.evaluate(
    ([data, fileName, mime]) => {
      const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], fileName, { type: mime }));
      document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    },
    [dataBase64, name, type] as const,
  );
}

/** Coloca o marco no centro pelo botão da ficha e leva até o destino só com as setas. */
async function markByKeyboard(page: Page, key: PointKey, to: [number, number], from: [number, number]): Promise<void> {
  await sheetOf(page).getByRole('button', { name: `Colocar ${POINT_LABEL[key]} no centro da imagem e ajustar pelas setas` }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(`[data-marker="${key}"]`)).toBeFocused();
  const walk = async (delta: number, negative: string, positive: string) => {
    const arrow = delta < 0 ? negative : positive;
    const distance = Math.abs(delta);
    for (let i = 0; i < Math.floor(distance / 10); i += 1) await page.keyboard.press(`Shift+${arrow}`);
    for (let i = 0; i < distance % 10; i += 1) await page.keyboard.press(arrow);
  };
  await walk(to[0] - from[0], 'ArrowLeft', 'ArrowRight');
  await walk(to[1] - from[1], 'ArrowUp', 'ArrowDown');
  await expect(sheetOf(page).getByLabel(`${POINT_LABEL[key]}: x em pixels`)).toHaveValue(String(to[0]));
  await expect(sheetOf(page).getByLabel(`${POINT_LABEL[key]}: y em pixels`)).toHaveValue(String(to[1]));
}

/** Pixel do marco como a ficha mostra nos dois campos numéricos. */
async function markerPx(page: Page, key: PointKey): Promise<[number, number]> {
  const sheet = sheetOf(page);
  return [Number(await sheet.getByLabel(`${POINT_LABEL[key]}: x em pixels`).inputValue()), Number(await sheet.getByLabel(`${POINT_LABEL[key]}: y em pixels`).inputValue())];
}

/**
 * Distância, em pixels da imagem original, entre o centro do marco desenhado na tela e o pixel esperado.
 * Mede o que o diretor vê: vale no modo ajustado e no tamanho real com deslocamento.
 */
function markerOffset(page: Page, key: PointKey, px: [number, number]): Promise<number> {
  return page.evaluate(
    ([k, x, y]) => {
      const marker = document.querySelector(`[data-marker="${k}"]`);
      const image = marker?.parentElement?.querySelector('img');
      if (!marker || !image || !image.naturalWidth) return Number.POSITIVE_INFINITY;
      const m = marker.getBoundingClientRect();
      const box = image.getBoundingClientRect();
      const shownX = ((m.left + m.width / 2 - box.left) / box.width) * image.naturalWidth;
      const shownY = ((m.top + m.height / 2 - box.top) / box.height) * image.naturalHeight;
      return Math.max(Math.abs(shownX - x), Math.abs(shownY - y));
    },
    [key, px[0], px[1]] as const,
  );
}

/** Em largura menor que três colunas, "Gerar" e "Ficha" são abas: abre a pedida. Em tela larga não há o que trocar. */
async function showSide(page: Page, name: 'Gerar' | 'Ficha'): Promise<void> {
  const tab = page.getByRole('tablist', { name: 'Painel lateral da Direção de Arte' }).getByRole('tab', { name });
  if (await tab.count()) await tab.click();
}

/**
 * Estilingue desenhado pelo próprio teste nas proporções da ficha de referência (pontas em 0,245 e 0,755,
 * topo em 0,1 e base em 0,9), com uma cor chapada por material. Não é arte do kit nem saída de gerador.
 */
function slingshotPng(page: Page, size: number): Promise<string> {
  return page.evaluate((s) => {
    const canvas = document.createElement('canvas');
    canvas.width = s;
    canvas.height = s;
    const g = canvas.getContext('2d');
    if (!g) return '';
    const line = (color: string, width: number, points: [number, number][]) => {
      g.strokeStyle = color;
      g.lineWidth = width * s;
      g.beginPath();
      points.forEach(([x, y], index) => (index ? g.lineTo(x * s, y * s) : g.moveTo(x * s, y * s)));
      g.stroke();
    };
    const disc = (color: string, x: number, y: number, radius: number) => {
      g.fillStyle = color;
      g.beginPath();
      g.arc(x * s, y * s, radius * s, 0, Math.PI * 2);
      g.fill();
    };
    g.fillStyle = '#8E9096';
    g.fillRect(0, 0, s, s);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    // Elástico entre as pontas, com a bolsa no meio.
    g.strokeStyle = '#E3CBAB';
    g.lineWidth = 0.014 * s;
    g.beginPath();
    g.moveTo(0.245 * s, 0.17 * s);
    g.quadraticCurveTo(0.5 * s, 0.42 * s, 0.755 * s, 0.17 * s);
    g.stroke();
    // Madeira: dois braços e o cabo.
    line('#99542D', 0.1, [
      [0.245, 0.15],
      [0.5, 0.55],
      [0.755, 0.15],
    ]);
    line('#99542D', 0.1, [
      [0.5, 0.55],
      [0.5, 0.85],
    ]);
    // Couro na empunhadura, aro de metal e gema na bifurcação.
    line('#673721', 0.112, [
      [0.5, 0.66],
      [0.5, 0.76],
    ]);
    disc('#B78648', 0.5, 0.55, 0.05);
    disc('#28A47A', 0.5, 0.55, 0.034);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  }, size);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect(page.locator('[aria-label$=": carregando"]')).toHaveCount(0);
  await page.waitForFunction(() => [...document.images].every((img) => img.complete));
}

async function shot(page: Page, name: string, viewport: string, fullPage = false): Promise<void> {
  await settle(page);
  await page.screenshot({ path: path.join(ART_DIR, `${name}--${viewport}${fullPage ? '--pagina' : ''}.png`), fullPage, animations: 'disabled' });
}

interface LayoutAudit {
  /** Largura que sobra para rolar a página na horizontal. */
  overflowX: number;
  /** Elementos visíveis que passam da janela sem estar dentro de uma área que recorta ou rola. */
  spill: string[];
  /** Elementos que escondem parte do próprio texto sem rolagem nem reticências. */
  clipped: string[];
}

/** Conferência de layout no estado atual da tela (ou do diálogo aberto). */
function auditLayout(page: Page): Promise<LayoutAudit> {
  return page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const describe = (el: Element): string => {
      const name = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).join('.')}` : '';
      return `${el.tagName.toLowerCase()}${name} “${(el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48)}”`;
    };
    const clips = (value: string) => value === 'hidden' || value === 'clip';
    const scrolls = (value: string) => value === 'auto' || value === 'scroll';
    const spill: string[] = [];
    const clipped: string[] = [];
    const scope = document.querySelector('dialog[open]') ?? document.querySelector('main.content');
    for (const el of scope?.querySelectorAll<HTMLElement>('*') ?? []) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || el.closest('.vh')) continue;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > viewport + 1 || rect.left < -1) {
        let contained = false;
        for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) {
          const overflow = getComputedStyle(up).overflowX;
          if (clips(overflow) || scrolls(overflow)) {
            contained = true;
            break;
          }
        }
        if (!contained) spill.push(describe(el));
      }
      if (el.matches('input, textarea, select, canvas, img') || el.closest('svg')) continue;
      const cutX = clips(style.overflowX) && el.scrollWidth > el.clientWidth + 1;
      const cutY = clips(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
      const intended = style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none';
      if ((cutX || cutY) && !intended && (el.textContent ?? '').trim()) clipped.push(describe(el));
    }
    return { overflowX: document.documentElement.scrollWidth - viewport, spill, clipped };
  });
}

async function expectCleanLayout(page: Page, where: string): Promise<void> {
  const audit = await auditLayout(page);
  expect(audit.overflowX, `${where}: rolagem horizontal da página`).toBeLessThanOrEqual(0);
  expect(audit.spill, `${where}: elemento fora da janela`).toEqual([]);
  expect(audit.clipped, `${where}: texto cortado`).toEqual([]);
}

/** O controle está inteiro na janela e é ele quem recebe o clique no centro e nos quatro cantos (nada por cima). */
function reachable(target: Locator): Promise<boolean> {
  return target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    if (rect.top < 0 || rect.left < 0 || rect.bottom > window.innerHeight || rect.right > window.innerWidth) return false;
    const inset = 3;
    const spots: [number, number][] = [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + inset, rect.top + inset],
      [rect.right - inset, rect.top + inset],
      [rect.left + inset, rect.bottom - inset],
      [rect.right - inset, rect.bottom - inset],
    ];
    return spots.every(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit && (hit === el || el.contains(hit));
    });
  });
}

/** Rola a página e espera a tela reagir (a altura das colunas laterais acompanha a rolagem). */
async function scrollPage(page: Page, y: number): Promise<void> {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** Ficha completa para um quadro quadrado, usada para montar cenário pela ponte. */
function completePayload(side: number, family: 'slingshot' | 'generic' = 'slingshot'): SheetPayload {
  return {
    recipe: family === 'slingshot' ? 'slingshot.v1' : null,
    view: 'front',
    annotationFrame: { width: side, height: side },
    points: { top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.245, 0.15], rightTip: [0.755, 0.15], fork: [0.5, 0.55], grip: [0.5, 0.7] },
    heightMm: 160,
    materials: {
      wood: { color: '#99542D', source: 'manual', at: null },
      leather: { color: '#673721', source: 'manual', at: null },
      metal: { color: '#B78648', source: 'manual', at: null },
      gem: { color: '#28A47A', source: 'manual', at: null },
      band: { color: '#E3CBAB', source: 'manual', at: null },
    },
    inferred: { gripRadiusMm: 9, pouchDepthMm: 7 },
    preserve: [],
    notes: [],
    rights: 'Imagem de teste desenhada pela ponte.',
    budget: { triangles: 5000, slots: 5 },
  };
}

test.describe('R05 · peça', () => {
  test('lista as peças, cria uma nova e renomeia com a validação do núcleo', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de arte');
    await gotoArea(page, projectId, 'arte');
    await expect(page.getByRole('heading', { level: 1, name: 'Direção de Arte' })).toBeVisible();
    await expect(page.getByText('Este projeto ainda não tem peças.')).toBeVisible();

    const create = page.getByRole('button', { name: 'Criar peça' });
    await expect(create).toHaveAttribute('aria-disabled', 'true');
    await page.getByLabel('Nome da peça').fill('Estilingue do gnomo');
    await create.click();

    await expect(page).toHaveURL(new RegExp(`#/p/${projectId}/arte/[0-9a-f-]+$`));
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });
    await expect(top.getByRole('heading', { level: 2, name: 'Estilingue do gnomo' })).toBeVisible();
    await expect(top.getByText('Estilingue', { exact: true })).toBeVisible();
    await expect(top.getByText('Nenhum conceito aprovado para esta peça')).toBeVisible();
    await expect(stageOf(page).getByText('Nenhuma opção ainda')).toBeVisible();

    // Renomear: nome vazio é recusado pelo núcleo e a mensagem aparece no formulário.
    await top.getByRole('button', { name: 'Renomear a peça' }).click();
    const nameField = top.getByLabel('Nome da peça');
    await expect(nameField).toBeFocused();
    await nameField.fill('   ');
    await top.getByRole('button', { name: 'Salvar nome' }).click();
    await expect(top.getByRole('alert')).toHaveText('Nome da peça não pode ficar vazio.');
    await nameField.fill('Estilingue do gnomo ruivo');
    await top.getByRole('button', { name: 'Salvar nome' }).click();
    await expect(top.getByRole('heading', { level: 2, name: 'Estilingue do gnomo ruivo' })).toBeVisible();

    // Segunda peça pela mesa, e a troca entre peças.
    await top.getByRole('button', { name: 'Nova peça' }).click();
    const dialog = page.getByRole('dialog', { name: 'Nova peça' });
    await dialog.getByLabel('Nome da peça').fill('Broche de folha');
    await dialog.getByLabel('Família').selectOption('generic');
    await dialog.getByRole('button', { name: 'Criar peça' }).click();
    await expect(top.getByRole('heading', { level: 2, name: 'Broche de folha' })).toBeVisible();
    await expect(top.getByText('Peça fora da família estilingue: o conceito aprovado fica como referência.')).toBeVisible();
    await expect(top.getByRole('button', { name: 'Aprovar conceito' })).toBeVisible();
    await top.getByLabel('Trocar de peça').selectOption({ label: 'Estilingue do gnomo ruivo' });
    await expect(top.getByRole('heading', { level: 2, name: 'Estilingue do gnomo ruivo' })).toBeVisible();

    await gotoArea(page, projectId, 'arte');
    await expect(page.getByRole('button', { name: /Estilingue do gnomo ruivo/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Broche de folha/ })).toBeVisible();
  });

  test('peça que não existe mais mostra o aviso e a lista', async ({ page }) => {
    const opened = await seedAsset(page);
    await gotoArea(page, opened.projectId, 'arte/nao-existe');
    await expect(page.getByRole('heading', { level: 3, name: 'Peça não encontrada' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Estilingue do gnomo/ })).toBeVisible();
  });
});

test.describe('R05 · sem servidor de imagem', () => {
  test('gerador indisponível com o motivo e as duas saídas sem IA em destaque', async ({ page }) => {
    const opened = await seedAsset(page);
    await openArt(page, opened);
    const generator = generatorOf(page);

    await expect(generator.getByText('ComfyUI: Não encontrado')).toBeVisible();
    const exits = generator.getByRole('status').filter({ hasText: 'Gerador indisponível.' });
    await expect(exits).toContainText('Nenhum ComfyUI respondeu neste endereço. Abra o ComfyUI neste computador e clique em Testar.');
    await expect(exits.getByRole('button', { name: 'Importar referência' })).toBeVisible();
    await expect(exits.getByRole('button', { name: 'Esboço geométrico' })).toBeVisible();
    await expect(exits.getByRole('link', { name: 'Abrir Conectores' })).toHaveAttribute('href', `#/p/${opened.projectId}/conectores`);

    // "Gerar" continua visível, indisponível e com o motivo.
    await generator.getByLabel('Prompt').fill('estilingue de madeira');
    const generate = generator.getByRole('button', { name: 'Gerar', exact: false }).filter({ hasText: /^Gerar/ }).last();
    await expect(generate).toHaveAttribute('aria-disabled', 'true');
    await expect(generate).toHaveAttribute('title', /Nenhum ComfyUI respondeu/);
    await generate.click({ force: true });
    expect(await callsTo(page, 'generate_concepts')).toHaveLength(0);
    await expect(generator.getByText('Nenhuma imagem é enviada ao gerador.')).toBeVisible();
  });

  test('servidor cai depois do teste: a falha tipada traz mensagem, ação e as saídas; o trabalho fica bloqueado', async ({ page }) => {
    const opened = await seedAsset(page, { comfy: true });
    await openArt(page, opened);
    const generator = generatorOf(page);
    await expect(generator.getByText('ComfyUI: Disponível')).toBeVisible();
    await comfyDown(page);

    await generator.getByLabel('Prompt').fill('estilingue de madeira');
    await generator.getByRole('button', { name: 'Gerar', exact: true }).click();

    const alert = generator.getByRole('alert');
    await expect(alert).toContainText('O ComfyUI não respondeu em http://127.0.0.1:8188.');
    await expect(alert).toContainText('Inicie o ComfyUI local e teste em Conectores. Sem ele, use “Importar referência” ou “Esboço geométrico”.');
    await expect(alert.getByRole('link', { name: 'Abrir Conectores' })).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Importar referência' })).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Esboço geométrico' })).toBeVisible();
    // O texto digitado continua no campo.
    await expect(generator.getByLabel('Prompt')).toHaveValue('estilingue de madeira');

    const banner = page.getByRole('status').filter({ hasText: 'Bloqueado.' });
    await expect(banner).toContainText('O ComfyUI não respondeu em http://127.0.0.1:8188.');
    await expect(banner.getByRole('link', { name: 'Testar o ComfyUI em Conectores' })).toHaveAttribute('href', `#/p/${opened.projectId}/conectores`);

    const snapshot = await state(page, opened.projectId);
    expect(snapshot.concepts).toHaveLength(0);
    expect(snapshot.works.filter((work) => work.kind === 'concept').map((work) => work.state)).toEqual(['blocked']);
  });

  test('mais de um checkpoint e nenhum escolhido: o erro diz o que fazer', async ({ page }) => {
    const opened = await seedAsset(page, { comfy: true });
    await page.evaluate(() => (window.__vultorMock as MockHooks).setConnector('comfyui', { selectedModel: null }));
    await openArt(page, opened);
    const generator = generatorOf(page);
    await expect(generator.getByText('Há 2 checkpoints instalados e nenhum escolhido. Escolha um antes de gerar.')).toBeVisible();

    await generator.getByLabel('Prompt').fill('estilingue de madeira');
    await generator.getByRole('button', { name: 'Gerar', exact: true }).click();
    const alert = generator.getByRole('alert');
    await expect(alert).toContainText('Há 2 checkpoints instalados e nenhum foi escolhido.');
    await expect(alert).toContainText('Escolha o checkpoint em Conectores ou nas configurações do projeto.');
    await expect(alert.getByRole('link', { name: 'Abrir Conectores' })).toBeVisible();
    await expect(alert.getByRole('button', { name: 'Importar referência' })).toHaveCount(0);
  });
});

test.describe('R05 · gerar, repetir, variar e parar', () => {
  test('duas opções: uma falha e a outra fica; repetir, variar e reutilizar a semente', async ({ page }) => {
    test.setTimeout(90_000);
    const opened = await seedAsset(page, { comfy: true });
    const project = (await state(page, opened.projectId)).project;
    await mockRun(page, 'update_project', {
      requestId: uid(),
      projectId: opened.projectId,
      expectedRevision: project.lockVersion,
      style: 'low poly pintado à mão',
      exclusions: 'texto, marca d’água',
      planner: project.planner,
      checkpoint: project.checkpoint,
    });
    await setMockSpeed(page, 0);
    await openArt(page, opened);
    const generator = generatorOf(page);
    const stage = stageOf(page);
    const options = optionsOf(page);

    await expect(generator.getByText('low poly pintado à mão')).toBeVisible();
    await expect(generator.getByText('texto, marca d’água')).toBeVisible();
    await expect(generator.getByText('estudio_teste_a.safetensors')).toBeVisible();
    await expect(generator.getByLabel('Formato')).toHaveValue('512x512');
    await expect(generator.getByLabel('Quantidade')).toHaveValue('2');

    await setNextOutcome(page, 'job_fail');
    await generator.getByLabel('Prompt').fill('estilingue de madeira com bolsa de couro');
    await generator.getByLabel('Negativo').fill('borrado');
    await generator.getByLabel('Semente (opcional)').fill('700');
    await generator.getByRole('button', { name: 'Gerar', exact: true }).click();
    await waitForIdle(page, opened.projectId);

    // Uma falhou, a outra ficou. Nenhuma some.
    await expect(options.getByRole('button', { name: /^Opção/ })).toHaveCount(2);
    await expect(options.getByRole('button', { name: /^Opção 1/ })).toContainText('Falhou');
    await expect(options.getByRole('button', { name: /^Opção 2/ })).toContainText('Disponível');
    await expect(options.getByRole('button', { name: /^Opção 2/ })).toContainText('Gerada por IA · ComfyUI local');
    let snapshot = await state(page, opened.projectId);
    expect(snapshot.concepts.map((concept) => concept.seed)).toEqual(['700', '701']);
    expect(snapshot.concepts[1]?.promptEffective).toBe('estilingue de madeira com bolsa de couro, low poly pintado à mão');
    expect(snapshot.concepts[1]?.negative).toBe('borrado, texto, marca d’água');

    // A opção que falhou mostra o erro e a ação que vieram do núcleo.
    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 1' })).toBeVisible();
    await expect(stage.getByText('A geração desta imagem falhou. Gere de novo esta variação.')).toBeVisible();
    await expect(stage.getByText('As outras opções continuam disponíveis.')).toBeVisible();

    // Repetir: na ponte de teste o passo de imagem não é repetível, então a tela pede nova geração igual.
    await stage.getByRole('button', { name: 'Gerar de novo' }).click();
    await waitForIdle(page, opened.projectId);
    await expect(options.getByRole('button', { name: /^Opção/ })).toHaveCount(3);
    await expect(options.getByRole('button', { name: /^Opção 3/ })).toContainText('Disponível');
    await expect(options.getByRole('button', { name: /^Opção 1/ })).toContainText('Falhou');
    snapshot = await state(page, opened.projectId);
    expect(snapshot.concepts[2]).toMatchObject({ seed: '700', promptOriginal: 'estilingue de madeira com bolsa de couro', negative: 'borrado, texto, marca d’água', width: 512, height: 512 });
    expect(await callsTo(page, 'retry_job')).toHaveLength(0);

    // Proveniência da opção pronta.
    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 3' })).toBeVisible();
    await expect(stage.getByText('512 × 512 px')).toBeVisible();
    const provenance = page.getByRole('region', { name: 'Proveniência' });
    await expect(provenance).toContainText('estilingue de madeira com bolsa de couro, low poly pintado à mão');
    for (const [label, value] of [
      ['Modo', 'texto para imagem'],
      ['Provedor', 'ComfyUI local'],
      ['Versão', 'ComfyUI de teste'],
      ['Checkpoint', 'estudio_teste_a.safetensors'],
      ['Semente', '700'],
      ['Resolução', '512 × 512 px'],
      ['Passos', '20'],
      ['CFG', '7'],
      ['Custo', 'desconhecido'],
    ] as const) {
      await expect(provenance.locator('dt', { hasText: new RegExp(`^${label}$`) }).locator('+ dd')).toHaveText(value);
    }
    await expect(provenance.locator('dt', { hasText: /^Hash do grafo$/ }).locator('+ dd')).toHaveText(/^[0-9a-f]{64}$/);
    await expect(provenance.locator('dt', { hasText: /^Hash da imagem$/ }).locator('+ dd')).toHaveText(/^[0-9a-f]{64}$/);

    // Variar: mesmo texto, outra semente, ligado à opção de origem. Nada de imagem no pedido.
    await options.getByRole('button', { name: /^Opção 2/ }).click();
    await expect(stage.getByText('É geração por texto: a imagem não é enviada ao gerador.')).toBeVisible();
    await stage.getByRole('button', { name: 'Variar' }).click();
    await waitForIdle(page, opened.projectId);
    await expect(options.getByRole('button', { name: /^Opção/ })).toHaveCount(5);
    snapshot = await state(page, opened.projectId);
    const parent = snapshot.concepts[1]!;
    for (const variation of snapshot.concepts.slice(3)) {
      expect(variation).toMatchObject({ parentConceptId: parent.id, promptOriginal: parent.promptOriginal, state: 'ready', width: 512, height: 512 });
      expect(variation.seed).not.toBe(parent.seed);
    }
    await expect(provenance.getByText('Variação de')).toBeVisible();
    await expect(provenance.getByRole('button', { name: 'Opção 2' })).toBeVisible();

    // Reutilizar a semente e os parâmetros de uma opção.
    await generator.getByLabel('Semente (opcional)').fill('');
    await options.getByRole('button', { name: /^Opção 2/ }).click();
    await stage.getByRole('button', { name: 'Reutilizar semente' }).click();
    await expect(generator.getByLabel('Semente (opcional)')).toHaveValue('701');
    await generator.getByLabel('Prompt').fill('');
    await generator.getByLabel('Negativo').fill('');
    await stage.getByRole('button', { name: 'Reutilizar parâmetros' }).click();
    await expect(generator.getByLabel('Prompt')).toHaveValue('estilingue de madeira com bolsa de couro');
    await expect(generator.getByLabel('Negativo')).toHaveValue('borrado');

    // Histórico: os três lotes continuam lá, com o resumo de estados.
    const batches = generator.getByRole('list').filter({ has: page.getByRole('button', { name: /^Opção 1 ·/ }) }).getByRole('listitem');
    await expect(batches).toHaveCount(3);
    await expect(batches.last()).toContainText('1 Falhou · 1 Disponível');
  });

  test('parar uma geração em andamento cancela a opção e avisa sobre o resultado tardio', async ({ page }) => {
    const opened = await seedAsset(page, { comfy: true });
    await setMockSpeed(page, 12);
    await openArt(page, opened);
    const generator = generatorOf(page);
    const stage = stageOf(page);

    await generator.getByLabel('Prompt').fill('estilingue de madeira');
    await generator.getByLabel('Quantidade').selectOption('1');
    await generator.getByRole('button', { name: 'Gerar', exact: true }).click();

    await expect(stage.getByRole('progressbar', { name: 'Progresso de Opção 1' })).toBeVisible();
    await stage.getByRole('button', { name: 'Parar' }).click();

    await expect(page.getByText('Geração parada.')).toBeVisible();
    await expect(page.getByText('O servidor de imagem ainda pode terminar esta imagem. O resultado tardio não será usado.')).toBeVisible();
    await expect(optionsOf(page).getByRole('button', { name: /^Opção 1/ })).toContainText('Cancelada');
    expect(await callsTo(page, 'cancel_job')).toHaveLength(1);
    await setMockSpeed(page, 0);
    await waitForIdle(page, opened.projectId);
    const snapshot = await state(page, opened.projectId);
    expect(snapshot.concepts.map((concept) => concept.state)).toEqual(['cancelled']);
    // A opção cancelada pode ser pedida de novo.
    await expect(stage.getByRole('button', { name: 'Gerar de novo' })).toBeVisible();
  });
});

test.describe('R05 · importar e esboçar', () => {
  test('importa por seleção, por arrastar e por colar; recusa o que não é imagem aceita', async ({ page }) => {
    const opened = await seedAsset(page);
    await openArt(page, opened);
    const generator = generatorOf(page);
    const stage = stageOf(page);
    const options = optionsOf(page);

    // Seleção pela caixa do sistema (simulada pela ponte): a tela só recebe o token.
    await generator.getByRole('button', { name: 'Importar referência' }).first().click();
    await expect(options.getByRole('button', { name: /^Opção 1/ })).toContainText('Importada · sem IA');
    await expect(page.getByText('Referência importada.')).toBeVisible();
    await expect(stage.getByText('Importada · sem IA')).toBeVisible();

    // Arrastar: os bytes vão para o núcleo, que valida pelo conteúdo.
    const flat = (await testPng(page, 320, 200, '#3366CC')).toString('base64');
    await dropFile(page, flat, 'azul.png', 'image/png');
    await expect(options.getByRole('button', { name: /^Opção 2/ })).toContainText('Importada · sem IA');
    await expect(stage.getByText('320 × 200 px')).toBeVisible();

    // Colar.
    await pasteFile(page, (await testPng(page, 96, 96, '#CC3366')).toString('base64'), 'colada.png', 'image/png');
    await expect(options.getByRole('button', { name: /^Opção 3/ })).toBeVisible();
    await expect(stage.getByText('96 × 96 px')).toBeVisible();

    const provenance = page.getByRole('region', { name: 'Proveniência' });
    await expect(provenance.locator('dt', { hasText: /^Gerada por IA$/ }).locator('+ dd')).toHaveText('não');
    await expect(provenance.locator('dt', { hasText: /^Arquivo$/ }).locator('+ dd')).toHaveText('colada.png');
    await expect(provenance.locator('dt', { hasText: /^Custo$/ }).locator('+ dd')).toHaveText('nenhum');
    // Importação não tem texto nem semente para variar.
    await expect(stage.getByRole('button', { name: 'Variar' })).toHaveAttribute('aria-disabled', 'true');
    await expect(stage.getByRole('button', { name: 'Reutilizar semente' })).toHaveAttribute('aria-disabled', 'true');

    // Tipo errado: recusado antes de sair da tela.
    await dropFile(page, Buffer.from('não é imagem').toString('base64'), 'nota.txt', 'text/plain');
    await expect(generator.getByRole('alert')).toContainText('Este arquivo não é uma imagem PNG, JPEG ou WebP.');
    // PNG só no nome: o núcleo recusa pelo conteúdo e a mensagem vem dele.
    await dropFile(page, Buffer.from('isto não é um PNG de verdade').toString('base64'), 'falso.png', 'image/png');
    await expect(generator.getByRole('alert')).toContainText('Imagem recusada: formato desconhecido.');
    await expect(generator.getByRole('alert')).toContainText('Use PNG, JPEG ou WebP íntegro de até 32 MiB e 32 megapixels.');
    await expect(options.getByRole('button', { name: /^Opção/ })).toHaveCount(3);
    expect((await state(page, opened.projectId)).concepts.map((concept) => concept.origin)).toEqual(['import', 'import', 'import']);
  });

  test('esboço geométrico: vocabulário limitado, limite dito e rótulo "sem IA"', async ({ page }) => {
    const opened = await seedAsset(page);
    await openArt(page, opened);
    await generatorOf(page).getByRole('button', { name: 'Esboço geométrico' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Esboço geométrico' });
    await expect(dialog.getByText('Esboço geométrico · sem IA')).toBeVisible();
    await expect(dialog.getByRole('img', { name: 'Prévia do esboço: Estilingue em Y, largura 60%' })).toBeVisible();

    // Fora do vocabulário: a tela diz o limite e não inventa forma.
    await dialog.getByLabel('Descrição curta (opcional)').fill('espada flamejante');
    await dialog.getByRole('button', { name: 'Aplicar descrição' }).click();
    await expect(dialog.getByRole('status')).toContainText('Fora do vocabulário do esboço: “espada”, “flamejante”.');
    await expect(dialog.getByLabel('Forma')).toHaveValue('y_slingshot');

    // Dentro do vocabulário: vira parâmetro editável.
    await dialog.getByLabel('Descrição curta (opcional)').fill('disco vermelho 40%');
    await dialog.getByRole('button', { name: 'Aplicar descrição' }).click();
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await expect(dialog.getByLabel('Forma')).toHaveValue('disc');
    await expect(dialog.getByRole('img', { name: 'Prévia do esboço: Disco, largura 40%' })).toBeVisible();
    await dialog.getByLabel('Forma').selectOption('bar');
    await dialog.getByLabel('Nota (opcional)').fill('Perfil para conferir proporção');
    await dialog.getByRole('button', { name: 'Usar este esboço' }).click();
    await expect(dialog).toBeHidden();

    const stage = stageOf(page);
    await expect(stage.getByText('Esboço geométrico · sem IA')).toBeVisible();
    await expect(stage.getByText('768 × 768 px')).toBeVisible();
    const provenance = page.getByRole('region', { name: 'Proveniência' });
    await expect(provenance.locator('dt', { hasText: /^Forma$/ }).locator('+ dd')).toHaveText('Barra');
    await expect(provenance.locator('dt', { hasText: /^Largura do esboço$/ }).locator('+ dd')).toHaveText('40%');
    await expect(provenance.locator('dt', { hasText: /^Gerada por IA$/ }).locator('+ dd')).toHaveText('não');
    await expect(provenance.locator('dt', { hasText: /^Nota$/ }).locator('+ dd')).toHaveText('Perfil para conferir proporção');

    const snapshot = await state(page, opened.projectId);
    expect(snapshot.concepts[0]).toMatchObject({ origin: 'sketch', originLabel: 'Esboço geométrico · sem IA', width: 768, height: 768 });
    // O desenho usa a cor pedida para o corpo do disco (metal) que ficou nos parâmetros.
    expect((snapshot.concepts[0]?.provenance as Record<string, unknown>).colors).toMatchObject({ metal: '#C0392B' });
  });
});

test.describe('R05 · comparar e inspecionar', () => {
  test('compara duas opções lado a lado e inspeciona em tamanho real com deslocamento', async ({ page }) => {
    const opened = await seedAsset(page);
    await importByBridge(page, opened, await halvesPng(page, 1000, 1000, '#99542D', '#28A47A'), 'grande.png');
    await importByBridge(page, opened, (await testPng(page, 300, 300, '#3366CC')).toString('base64'), 'pequena.png');
    await openArt(page, opened);
    const stage = stageOf(page);
    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 2' })).toBeVisible();

    // Comparar: cada lado mostra a própria origem; escolher troca a opção exibida.
    await stage.getByRole('button', { name: 'Comparar' }).click();
    const dialog = page.getByRole('dialog', { name: 'Comparar opções' });
    await expect(dialog.getByRole('img', { name: /^Opção A: Opção 2/ })).toBeVisible();
    await expect(dialog.getByRole('img', { name: /^Opção B: Opção 1/ })).toBeVisible();
    await expect(dialog.getByText('A · Opção 2 · Importada · sem IA')).toBeVisible();
    await expect(dialog.getByText('1000 × 1000 px')).toBeVisible();
    await dialog.getByRole('tab', { name: 'Só B' }).click();
    await expect(dialog.getByRole('img', { name: /^Opção A:/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Escolher esta opção' }).click();
    await expect(dialog).toBeHidden();
    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 1' })).toBeVisible();

    // Tamanho real: 1 pixel da imagem por pixel da tela, com rolagem e arrasto.
    const image = stage.getByRole('img', { name: /^Opção 1 de/ });
    await stage.getByRole('button', { name: 'Tamanho real' }).click();
    const scroller = stage.getByRole('group', { name: /^Imagem em tamanho real/ });
    await expect.poll(async () => (await image.boundingBox())?.width).toBe(1000);
    const before = await scroller.evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop, overflow: el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight }));
    expect(before).toEqual({ left: 0, top: 0, overflow: true });
    const box = (await scroller.boundingBox())!;
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + 110, { steps: 4 });
    await page.mouse.up();
    const after = await scroller.evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop }));
    expect(after).toEqual({ left: 120, top: 90 });

    // Marcar com a imagem deslocada: o clique vale no pixel real da imagem, não na posição da tela.
    const sheet = sheetOf(page);
    await sheet.getByRole('button', { name: 'Marcar Topo com um clique na imagem' }).click();
    const shown = (await image.boundingBox())!;
    await page.mouse.click(shown.x + 220.5, shown.y + 150.5);
    const marked = await markerPx(page, 'top');
    expect(Math.abs(marked[0] - 220), `x marcado ${marked[0]} a mais de 1 px de 220`).toBeLessThanOrEqual(1);
    expect(Math.abs(marked[1] - 150), `y marcado ${marked[1]} a mais de 1 px de 150`).toBeLessThanOrEqual(1);
    // O arrasto que desloca a imagem não marca nada.
    await expect(sheet.getByText('1 de 6')).toBeVisible();
    await page.keyboard.press('Escape');
    expect(await markerOffset(page, 'top', marked)).toBeLessThanOrEqual(1);

    // De volta ao ajuste, o marco continua no mesmo pixel da imagem.
    await stage.getByRole('button', { name: 'Ajustar' }).click();
    await expect.poll(async () => (await image.boundingBox())?.width ?? 0).toBeLessThan(1000);
    expect(await markerPx(page, 'top')).toEqual(marked);
    expect(await markerOffset(page, 'top', marked)).toBeLessThanOrEqual(1);

    // Gravar, fechar e reabrir: o marco volta no mesmo pixel, no ajuste e no tamanho real.
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(sheet.getByText(/Salvo · ficha r1/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Direção de Arte' })).toBeVisible();
    await optionsOf(page).getByRole('button', { name: /^Opção 1/ }).click();
    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 1' })).toBeVisible();
    await expect(sheet.getByLabel('Topo: x em pixels')).toHaveValue(String(marked[0]));
    expect(await markerPx(page, 'top')).toEqual(marked);
    expect(await markerOffset(page, 'top', marked)).toBeLessThanOrEqual(1);
    await stage.getByRole('button', { name: 'Tamanho real' }).click();
    await expect.poll(async () => (await image.boundingBox())?.width).toBe(1000);
    expect(await markerOffset(page, 'top', marked)).toBeLessThanOrEqual(1);
    const stored = (await state(page, opened.projectId)).sheets[0]!.payload.points.top!;
    expect(Math.abs(stored[0] * 1000 - 220)).toBeLessThanOrEqual(1);
    expect(Math.abs(stored[1] * 1000 - 150)).toBeLessThanOrEqual(1);
  });
});

test.describe('R05 · ficha e aprovação', () => {
  test('seis marcos pelo teclado, conta-gotas no pixel real, salvar e aprovar leva à Modelagem', async ({ page }) => {
    test.setTimeout(120_000);
    const opened = await seedAsset(page);
    await setMockSpeed(page, 0);
    await openArt(page, opened);
    const stage = stageOf(page);
    const sheet = sheetOf(page);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });
    const approve = top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' });

    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    await expect(top.locator('p', { hasText: 'Escolha uma opção disponível para marcar e aprovar.' })).toBeVisible();
    await expect(sheet.getByText('A ficha fica disponível quando a opção escolhida tem imagem pronta.')).toBeVisible();

    await dropFile(page, await halvesPng(page, 1000, 1000, '#99542D', '#28A47A'), 'estilingue.png', 'image/png');
    await expect(stage.getByText('1000 × 1000 px')).toBeVisible();
    await expect(top.locator('p', { hasText: 'Salve a ficha desta opção para o estúdio conferir as pendências.' })).toBeVisible();

    // Seis marcos só com o teclado: Enter coloca no centro, setas e Shift + seta levam ao pixel.
    for (const key of Object.keys(KIT_PX) as PointKey[]) await markByKeyboard(page, key, KIT_PX[key], [500, 500]);
    await expect(sheet.getByText('6 de 6')).toBeVisible();
    // O marco não sai da imagem: da base, 20 passos grandes para baixo param na borda.
    await page.locator('[data-marker="bottom"]').focus();
    for (let i = 0; i < 20; i += 1) await page.keyboard.press('Shift+ArrowDown');
    await expect(sheet.getByLabel('Base: y em pixels')).toHaveValue('1000');
    await stage.getByRole('button', { name: 'Desfazer' }).click();
    await expect(sheet.getByLabel('Base: y em pixels')).toHaveValue('900');

    await sheet.getByLabel('Altura da peça (mm)').fill('160');

    // Conta-gotas: lê o pixel real. Metade esquerda é madeira, metade direita é gema.
    const image = stage.getByRole('img', { name: /^Opção 1 de/ });
    const box = (await image.boundingBox())!;
    await sheet.getByRole('button', { name: 'Conta-gotas para Madeira' }).click();
    await expect(stage.getByRole('status')).toContainText('Clique na imagem para tirar a cor de Madeira do pixel real.');
    await image.click({ position: { x: box.width * 0.25, y: box.height * 0.6 } });
    await expect(sheet.getByLabel('Cor de Madeira em #RRGGBB')).toHaveValue('#99542D');
    await sheet.getByRole('button', { name: 'Conta-gotas para Gema' }).click();
    await image.click({ position: { x: box.width * 0.75, y: box.height * 0.4 } });
    await expect(sheet.getByLabel('Cor de Gema em #RRGGBB')).toHaveValue('#28A47A');
    await expect(sheet.getByText(/amostra do pixel x \d+ · y \d+/)).toHaveCount(2);

    // Valor manual: formato errado é recusado no campo; o certo fica marcado como manual.
    const metal = sheet.getByLabel('Cor de Metal em #RRGGBB');
    await metal.fill('dourado');
    await metal.press('Tab');
    await expect(sheet.getByText('Use o formato #RRGGBB, por exemplo #99542D.')).toBeVisible();
    await metal.fill('b78648');
    await metal.press('Tab');
    await expect(metal).toHaveValue('#B78648');
    await expect(sheet.getByText('Use o formato #RRGGBB, por exemplo #99542D.')).toHaveCount(0);
    for (const [name, color] of [
      ['Couro', '#673721'],
      ['Elástico', '#E3CBAB'],
    ] as const) {
      await sheet.getByLabel(`Cor de ${name} em #RRGGBB`).fill(color);
      await sheet.getByLabel(`Cor de ${name} em #RRGGBB`).press('Tab');
    }
    await expect(sheet.getByText('valor manual')).toHaveCount(3);

    // Estimados aparecem como estimados.
    await expect(sheet.getByLabel('Raio da pega (estimado, mm)')).toHaveValue('9');
    await expect(sheet.getByLabel('Profundidade da bolsa (estimada, mm)')).toHaveValue('7');

    await sheet.getByRole('button', { name: 'Adicionar característica' }).click();
    await page.keyboard.type('Forquilha em Y simétrica');
    await sheet.getByRole('button', { name: 'Nota em um ponto da imagem' }).click();
    await image.click({ position: { x: box.width * 0.5, y: box.height * 0.55 } });
    await expect(sheet.getByLabel(/Nota 1 · ponto x \d+ · y \d+ px/)).toBeFocused();
    await page.keyboard.type('Gema encaixada na bifurcação');
    await sheet.getByLabel('Direitos e origem').fill('Imagem de teste criada para a ponte simulada.');

    await expect(sheet.getByText('Alterações não salvas')).toBeVisible();
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(sheet.getByText(/^Salvo · ficha r1 às \d{2}:\d{2}$/)).toBeVisible();

    // Medidas e pendências vêm do núcleo.
    await expect(sheet.locator('dt', { hasText: /^Escala da imagem$/ }).locator('+ dd')).toHaveText('0,2 mm/px');
    await expect(sheet.locator('dt', { hasText: /^Vão entre as pontas$/ }).locator('+ dd')).toHaveText('102,0 mm');
    await expect(sheet.getByRole('status', { name: 'Pendências da ficha' })).toHaveText('Nenhuma pendência na ficha gravada.');

    const saved = (await state(page, opened.projectId)).sheets[0]!;
    expect(saved.payload.points).toEqual({ top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.245, 0.15], rightTip: [0.755, 0.15], fork: [0.5, 0.55], grip: [0.5, 0.7] });
    expect(saved.payload.annotationFrame).toEqual({ width: 1000, height: 1000 });
    expect(saved.payload.materials.wood).toMatchObject({ color: '#99542D', source: 'amostra' });
    expect(saved.payload.materials.wood?.at?.[0]).toBeCloseTo(0.25, 2);
    expect(saved.payload.materials.gem).toMatchObject({ color: '#28A47A', source: 'amostra' });
    expect(saved.payload.materials.metal).toEqual({ color: '#B78648', source: 'manual', at: null });
    expect(saved.payload.preserve).toEqual(['Forquilha em Y simétrica']);
    expect(saved.payload.notes).toHaveLength(1);
    expect(saved.payload.notes[0]?.text).toBe('Gema encaixada na bifurcação');
    expect(saved.missing).toEqual([]);

    // Aprovar: primeiro o resumo, depois a confirmação.
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');
    await approve.click();
    const dialog = page.getByRole('dialog', { name: 'Aprovar conceito' });
    await expect(dialog.getByRole('img', { name: /^Opção 1 de Estilingue do gnomo/ })).toBeVisible();
    await expect(dialog).toContainText('Importada · sem IA');
    await expect(dialog).toContainText('Revisão r1');
    await expect(dialog.getByRole('row', { name: /Vão entre as pontas/ })).toContainText('102,0 mm');
    await expect(dialog.getByRole('row', { name: /Escala da imagem/ })).toContainText('0,2 mm/px');
    await expect(dialog.getByRole('row', { name: /Cor · Madeira/ })).toContainText('#99542D');
    await expect(dialog).toContainText('Cores por amostra da imagem: madeira, gema.');
    await expect(dialog).toContainText('Cores por valor manual: couro, metal, elástico.');
    await expect(dialog).toContainText('Forquilha em Y simétrica');
    await expect(dialog).toContainText('Imagem de teste criada para a ponte simulada.');
    expect(await callsTo(page, 'approve_concept')).toHaveLength(0);
    await dialog.getByRole('button', { name: 'Confirmar aprovação' }).click();

    await expect(page).toHaveURL(new RegExp(`#/p/${opened.projectId}/modelagem/${opened.assetId}\\?workId=[0-9a-f-]+`));
    const snapshot = await state(page, opened.projectId);
    expect(snapshot.sheets[0]).toMatchObject({ state: 'approved' });
    expect(snapshot.assets[0]?.head.activeSheetId).toBe(snapshot.sheets[0]?.id);
    expect(snapshot.history.map((entry) => entry.kind)).toEqual(['approve_concept']);
    expect(snapshot.works.filter((work) => work.kind === 'create')).toHaveLength(1);
  });

  test('pendências do núcleo aparecem na ficha e explicam por que não dá para aprovar', async ({ page }) => {
    const opened = await seedAsset(page);
    await importByBridge(page, opened, (await testPng(page, 400, 400, '#99542D')).toString('base64'));
    await openArt(page, opened);
    const sheet = sheetOf(page);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });

    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(sheet.getByText(/^Salvo · ficha r1/)).toBeVisible();
    const missing = sheet.getByRole('status', { name: 'Pendências da ficha' }).getByRole('listitem');
    await expect(missing).toHaveCount(13);
    await expect(missing.first()).toHaveText('Declare origem e direitos de uso da imagem.');
    await expect(missing.nth(1)).toHaveText('Marque o ponto “topo” na imagem.');
    await expect(top.locator('p', { hasText: 'Declare origem e direitos de uso da imagem. Há mais 12 pendências na ficha.' })).toBeVisible();
    await expect(top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' })).toHaveAttribute('aria-disabled', 'true');
    await expect(sheet.getByText('O estúdio calcula as medidas quando os seis marcos e a altura estiverem gravados, com a base abaixo do topo.')).toBeVisible();

    // Clique de aprovação em controle indisponível não chama o núcleo.
    await top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' }).click({ force: true });
    await expect(page.getByRole('dialog', { name: 'Aprovar conceito' })).toBeHidden();
    expect(await callsTo(page, 'approve_concept')).toHaveLength(0);

    // Marcar em sequência com cliques: cada clique avança para o próximo marco.
    const image = stageOf(page).getByRole('img', { name: /^Opção 1 de/ });
    const box = (await image.boundingBox())!;
    await sheet.getByRole('button', { name: 'Marcar os pontos na imagem' }).click();
    for (const [x, y] of [
      [0.5, 0.1],
      [0.5, 0.9],
      [0.25, 0.15],
      [0.75, 0.15],
      [0.5, 0.55],
      [0.5, 0.7],
    ] as const) {
      await image.click({ position: { x: box.width * x, y: box.height * y } });
    }
    await expect(sheet.getByText('6 de 6')).toBeVisible();
    await expect(stageOf(page).getByRole('status')).toHaveCount(0);
    await expect(sheet.getByText('Lista da última gravação. Salve para conferir de novo.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(missing).toHaveCount(7);
    await expect(missing.nth(1)).toHaveText('Informe a altura da peça em mm.');
  });

  test('conflito de revisão: a edição fica na tela e o diretor escolhe qual versão vale', async ({ page }) => {
    const opened = await seedAsset(page);
    const conceptId = await importByBridge(page, opened, (await testPng(page, 400, 400, '#99542D')).toString('base64'));
    const first = await mockRun(page, 'save_markup', { requestId: uid(), projectId: opened.projectId, assetId: opened.assetId, conceptId, sheetId: null, expectedRevision: 0, payload: completePayload(400) });
    await openArt(page, opened);
    const sheet = sheetOf(page);
    const height = sheet.getByLabel('Altura da peça (mm)');
    await expect(height).toHaveValue('160');
    await expect(sheet.getByText(/^Salvo · ficha r1/)).toBeVisible();

    // O diretor edita aqui; a mesma ficha é gravada em outro lugar.
    await height.fill('170');
    await expect(sheet.getByText('Alterações não salvas')).toBeVisible();
    await mockRun(page, 'save_markup', { requestId: uid(), projectId: opened.projectId, assetId: opened.assetId, conceptId, sheetId: first.id, expectedRevision: first.lockVersion, payload: { ...completePayload(400), heightMm: 150 } });

    const alert = sheet.getByRole('alert');
    await expect(alert).toContainText('A ficha mudou fora desta tela.');
    await expect(height).toHaveValue('170');

    // Salvar sem escolher: o núcleo recusa pela revisão e nada se perde.
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(alert).toContainText('A ficha mudou desde que esta tela foi carregada. Sua edição não foi gravada.');
    await expect(height).toHaveValue('170');
    expect((await state(page, opened.projectId)).sheets[0]?.payload.heightMm).toBe(150);

    await alert.getByRole('button', { name: 'Gravar a minha edição' }).click();
    await expect(sheet.getByRole('alert')).toHaveCount(0);
    await expect(sheet.getByText(/^Salvo · ficha r1/)).toBeVisible();
    let saved = (await state(page, opened.projectId)).sheets[0]!;
    expect(saved.payload.heightMm).toBe(170);
    expect(saved.lockVersion).toBe(first.lockVersion + 2);

    // Outra vez, agora ficando com o que está gravado.
    await height.fill('180');
    await mockRun(page, 'save_markup', { requestId: uid(), projectId: opened.projectId, assetId: opened.assetId, conceptId, sheetId: first.id, expectedRevision: saved.lockVersion, payload: { ...completePayload(400), heightMm: 155 } });
    await expect(sheet.getByRole('alert')).toContainText('A ficha mudou fora desta tela.');
    await sheet.getByRole('button', { name: 'Usar a ficha gravada' }).click();
    await expect(height).toHaveValue('155');
    await expect(sheet.getByRole('alert')).toHaveCount(0);
    saved = (await state(page, opened.projectId)).sheets[0]!;
    expect(saved.payload.heightMm).toBe(155);
  });

  test('peça fora da família estilingue: aprova como referência; editar a ficha aprovada cria nova revisão', async ({ page }) => {
    const opened = await seedAsset(page, { family: 'generic', name: 'Broche de folha' });
    const conceptId = await importByBridge(page, opened, (await testPng(page, 400, 400, '#28A47A')).toString('base64'));
    await mockRun(page, 'save_markup', {
      requestId: uid(),
      projectId: opened.projectId,
      assetId: opened.assetId,
      conceptId,
      sheetId: null,
      expectedRevision: 0,
      payload: { ...completePayload(400, 'generic'), points: {}, heightMm: null, materials: {} },
    });
    await openArt(page, opened);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });
    const sheet = sheetOf(page);

    await top.getByRole('button', { name: 'Aprovar conceito', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Aprovar conceito' });
    await expect(dialog).toContainText('Esta peça não é da família estilingue.');
    await dialog.getByRole('button', { name: 'Confirmar aprovação' }).click();
    await expect(dialog).toBeHidden();

    // Fica em Arte, com o limite dito pelo Gestor.
    await expect(page).toHaveURL(new RegExp(`#/p/${opened.projectId}/arte/${opened.assetId}$`));
    await expect(page.getByRole('status').filter({ hasText: 'Gestor:' })).toContainText('esta peça não segue para a Modelagem e nenhum modelo foi criado.');
    await expect(top.getByText('Aprovada', { exact: true })).toBeVisible();
    await expect(top.getByRole('button', { name: 'Aprovar conceito' })).toHaveAttribute('aria-disabled', 'true');
    await expect(top.locator('p', { hasText: 'Esta revisão já está aprovada.' })).toBeVisible();
    await expect(sheet.getByText('Esta revisão está aprovada e não muda.')).toBeVisible();
    expect((await state(page, opened.projectId)).works.filter((work) => work.kind === 'create')).toHaveLength(0);

    // Editar a aprovada: salvar cria a r2 em rascunho e a r1 continua em vigor.
    await sheet.getByLabel('Direitos e origem').fill('Arte própria, uso livre no projeto.');
    await sheet.getByRole('button', { name: 'Salvar como nova revisão' }).click();
    await expect(sheet.getByText(/^Salvo · ficha r2/)).toBeVisible();
    await expect(top.getByText('Ficha r2')).toBeVisible();
    await expect(top.getByText('Rascunho', { exact: true })).toBeVisible();
    await expect(top.getByText(/Em vigor: r1, aprovada em \d{2}\/\d{2}\/\d{4}/)).toBeVisible();
    const snapshot = await state(page, opened.projectId);
    expect(snapshot.sheets.map((item) => [item.revision, item.state])).toEqual([
      [1, 'approved'],
      [2, 'draft'],
    ]);
    expect(snapshot.assets[0]?.head.activeSheetId).toBe(snapshot.sheets[0]?.id);

    // A nova revisão pode ser aprovada; o resumo mostra a que sai e a que entra.
    await top.getByRole('button', { name: 'Aprovar conceito', exact: true }).click();
    await expect(dialog).toContainText('Revisão r2, no lugar da r1 em vigor');
    await expect(dialog.getByRole('columnheader', { name: 'Em vigor (r1)' })).toBeVisible();
    await expect(dialog.getByRole('columnheader', { name: 'Nova (r2)' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dialog).toBeHidden();
    expect(await callsTo(page, 'approve_concept')).toHaveLength(1);
  });

  test('limite de construção: o aviso do núcleo aparece ao lado do valor estimado e no motivo da aprovação', async ({ page }) => {
    const opened = await seedAsset(page);
    const conceptId = await importByBridge(page, opened, (await testPng(page, 400, 400, '#99542D')).toString('base64'));
    await mockRun(page, 'save_markup', { requestId: uid(), projectId: opened.projectId, assetId: opened.assetId, conceptId, sheetId: null, expectedRevision: 0, payload: completePayload(400) });
    await openArt(page, opened);
    const sheet = sheetOf(page);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });
    const approve = top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' });
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');

    // Altura pequena: os 9 mm de partida do raio deixam de servir. O texto é o do núcleo, com a faixa.
    await sheet.getByLabel('Altura da peça (mm)').fill('60');
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    const message = 'O raio estimado da pega (9,0 mm) não serve para 60,0 mm de altura. Use um valor entre 1,2 e 6,6 mm.';
    const beside = sheet.getByRole('list', { name: 'Pendências dos valores estimados' });
    await expect(beside.getByRole('listitem')).toHaveText([message]);
    await expect(sheet.getByRole('status', { name: 'Pendências da ficha' }).getByRole('listitem')).toHaveText([message]);
    await expect(sheet.getByLabel('Raio da pega (estimado, mm)')).toHaveAttribute('aria-describedby', 'art-inferred-issues');
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
    await expect(top.locator('p', { hasText: message })).toBeVisible();

    // Corrigido o raio, a pendência some e a aprovação volta.
    await sheet.getByLabel('Raio da pega (estimado, mm)').fill('5');
    await expect(sheet.getByText('Aviso da última gravação. Salve para conferir de novo.')).toBeVisible();
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(beside).toHaveCount(0);
    await expect(sheet.getByRole('status', { name: 'Pendências da ficha' })).toHaveText('Nenhuma pendência na ficha gravada.');
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');

    // Orçamento de materiais abaixo do que a receita usa: o aviso fica ao lado do campo.
    await sheet.getByLabel('Materiais (até 5)').fill('4');
    await sheet.getByRole('button', { name: 'Salvar ficha' }).click();
    await expect(sheet.getByRole('list', { name: 'Pendências do orçamento' }).getByRole('listitem')).toHaveText(['A receita do estilingue usa 5 materiais. Deixe o orçamento de materiais em 5.']);
    await expect(approve).toHaveAttribute('aria-disabled', 'true');
  });

  test('a edição não salva sobrevive a sair da área e voltar', async ({ page }) => {
    const opened = await seedAsset(page);
    await importByBridge(page, opened, (await testPng(page, 400, 400, '#99542D')).toString('base64'));
    await openArt(page, opened);
    await sheetOf(page).getByLabel('Altura da peça (mm)').fill('123');
    await generatorOf(page).getByLabel('Prompt').fill('rascunho de prompt');
    await gotoArea(page, opened.projectId, 'biblioteca');
    await openArt(page, opened);
    await expect(sheetOf(page).getByLabel('Altura da peça (mm)')).toHaveValue('123');
    await expect(sheetOf(page).getByText('Alterações não salvas')).toBeVisible();
    await expect(optionsOf(page).getByText('Edição não salva')).toBeVisible();
    await expect(generatorOf(page).getByLabel('Prompt')).toHaveValue('rascunho de prompt');
  });
});

// ───────────────────────── Quatro larguras: jornada, layout e capturas ─────────────────────────

interface Desk extends Opened {
  importedId: string;
  sheetId: string;
  lockVersion: number;
}

/** Cenário das capturas: uma opção que falhou, uma gerada pela ponte e uma importada com a ficha completa em rascunho. */
async function seedDesk(page: Page): Promise<Desk> {
  const opened = await seedAsset(page, { comfy: true });
  const project = (await state(page, opened.projectId)).project;
  await mockRun(page, 'update_project', {
    requestId: uid(),
    projectId: opened.projectId,
    expectedRevision: project.lockVersion,
    style: 'low poly pintado à mão, cores chapadas',
    exclusions: 'texto, marca d’água',
    planner: project.planner,
    checkpoint: project.checkpoint,
  });
  await setMockSpeed(page, 0);
  await setNextOutcome(page, 'job_fail');
  await mockRun(page, 'generate_concepts', {
    requestId: uid(),
    projectId: opened.projectId,
    assetId: opened.assetId,
    prompt: 'estilingue de madeira com bolsa de couro e gema verde na bifurcação, vista frontal, fundo neutro',
    negative: 'borrado',
    count: 2,
    seed: '700',
    width: 768,
    height: 768,
    parentConceptId: null,
  });
  await waitForIdle(page, opened.projectId);
  const importedId = await importByBridge(page, opened, await slingshotPng(page, 1000), 'estilingue-desenhado.png');
  const sheet = await mockRun(page, 'save_markup', {
    requestId: uid(),
    projectId: opened.projectId,
    assetId: opened.assetId,
    conceptId: importedId,
    sheetId: null,
    expectedRevision: 0,
    payload: {
      ...completePayload(1000),
      materials: {
        wood: { color: '#99542D', source: 'amostra', at: [0.3725, 0.35] },
        leather: { color: '#673721', source: 'amostra', at: [0.5, 0.71] },
        metal: { color: '#B78648', source: 'amostra', at: [0.542, 0.55] },
        gem: { color: '#28A47A', source: 'amostra', at: [0.5, 0.55] },
        band: { color: '#E3CBAB', source: 'manual', at: null },
      },
      preserve: ['Forquilha em Y simétrica', 'Gema encaixada na bifurcação'],
      notes: [{ at: [0.5, 0.55], text: 'Gema com aro de metal em volta' }],
      rights: 'Desenho feito pelo teste de interface, sem direitos de terceiros.',
    },
  });
  return { ...opened, importedId, sheetId: sheet.id, lockVersion: sheet.lockVersion };
}

test.describe('R05 · quatro larguras', () => {
  test('jornada da ficha pelo teclado até a Modelagem, com as ações sempre ao alcance @viewports', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const narrow = testInfo.project.name === '390x844';
    const opened = await seedAsset(page);
    await importByBridge(page, opened, await slingshotPng(page, 1000), 'estilingue-desenhado.png');
    await setMockSpeed(page, 0);
    await openArt(page, opened);
    const stage = stageOf(page);
    const sheet = sheetOf(page);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });
    const approve = top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' });
    const save = sheet.getByRole('button', { name: 'Salvar ficha' });

    await showSide(page, 'Ficha');
    for (const key of Object.keys(KIT_PX) as PointKey[]) await markByKeyboard(page, key, KIT_PX[key], [500, 500]);
    await sheet.getByLabel('Altura da peça (mm)').fill('160');

    // Conta-gotas no pixel real do desenho: couro na empunhadura e gema na bifurcação.
    const image = stage.getByRole('img', { name: /^Opção 1 de/ });
    for (const [name, at, color] of [
      ['Couro', [0.5, 0.71], '#673721'],
      ['Gema', [0.5, 0.55], '#28A47A'],
    ] as const) {
      await sheet.getByRole('button', { name: `Conta-gotas para ${name}` }).click();
      const box = (await image.boundingBox())!;
      await image.click({ position: { x: box.width * at[0], y: box.height * at[1] } });
      await expect(sheet.getByLabel(`Cor de ${name} em #RRGGBB`)).toHaveValue(color);
    }
    for (const [name, color] of [
      ['Madeira', '#99542D'],
      ['Metal', '#B78648'],
      ['Elástico', '#E3CBAB'],
    ] as const) {
      const field = sheet.getByLabel(`Cor de ${name} em #RRGGBB`);
      await field.fill(color);
      await field.press('Tab');
    }
    await sheet.getByLabel('Direitos e origem').fill('Desenho feito pelo teste de interface, sem direitos de terceiros.');
    await expect(sheet.getByText('Alterações não salvas')).toBeVisible();

    // "Salvar ficha" nunca fica atrás do atalho do Gestor nem fora da janela enquanto a ficha está na tela.
    if (narrow) {
      await sheet.getByLabel('Direitos e origem').scrollIntoViewIfNeeded();
      expect(await reachable(save), 'salvar ao alcance com a ficha na tela').toBe(true);
    } else {
      for (const y of [0, 140, 100_000]) {
        await scrollPage(page, y);
        expect(await reachable(save), `salvar ao alcance com a página rolada em ${y}`).toBe(true);
      }
      // Regressão: com a página no fim, a coluna lateral continua presa à janela. Uma classe global
      // homônima (.wide, com altura máxima) já soltou a coluna, que subia inteira para fora da tela.
      expect((await page.locator('.sheetCol').boundingBox())!.y, 'coluna da ficha presa à janela no fim da página').toBeGreaterThanOrEqual(0);
    }
    await save.click();
    await expect(sheet.getByText(/Salvo · ficha r1/)).toBeVisible();
    await expect(sheet.locator('dt', { hasText: /^Vão entre as pontas$/ }).locator('+ dd')).toHaveText('102,0 mm');
    await expect(sheet.getByRole('status', { name: 'Pendências da ficha' })).toHaveText('Nenhuma pendência na ficha gravada.');
    const saved = (await state(page, opened.projectId)).sheets[0]!;
    expect(saved.payload.points).toEqual({ top: [0.5, 0.1], bottom: [0.5, 0.9], leftTip: [0.245, 0.15], rightTip: [0.755, 0.15], fork: [0.5, 0.55], grip: [0.5, 0.7] });
    expect(saved.payload.materials.leather).toMatchObject({ color: '#673721', source: 'amostra' });

    await approve.scrollIntoViewIfNeeded();
    expect(await reachable(approve), 'aprovar ao alcance').toBe(true);
    await approve.click();
    const dialog = page.getByRole('dialog', { name: 'Aprovar conceito' });
    await expect(dialog.getByRole('row', { name: /Vão entre as pontas/ })).toContainText('102,0 mm');
    await expectCleanLayout(page, 'diálogo de aprovação');
    await dialog.getByRole('button', { name: 'Confirmar aprovação' }).click();
    await expect(page).toHaveURL(new RegExp(`#/p/${opened.projectId}/modelagem/${opened.assetId}\\?workId=[0-9a-f-]+`));
  });

  test('mesa, ficha, tamanho real e diálogos: sem rolagem horizontal, sem texto cortado, foco visível @viewports', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const viewport = testInfo.project.name;
    const narrow = viewport === '390x844';
    const opened = await seedDesk(page);
    await openArt(page, opened);
    const stage = stageOf(page);
    const sheet = sheetOf(page);
    const top = page.getByRole('region', { name: 'Peça e aprovação do conceito' });

    await expect(stage.getByRole('heading', { level: 2, name: 'Opção 3' })).toBeVisible();
    await expect(top.getByText('Ficha r1')).toBeVisible();
    await shot(page, '01-mesa', viewport);
    await shot(page, '01-mesa', viewport, true);
    await expectCleanLayout(page, 'mesa');

    // Ficha: em tela larga é a coluna da direita; abaixo disso é uma aba.
    await showSide(page, 'Ficha');
    await expect(sheet.getByRole('heading', { level: 3, name: 'Marcos' })).toBeVisible();
    if (narrow) await sheet.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 80));
    await shot(page, '02-ficha', viewport);
    await shot(page, '02-ficha', viewport, true);
    await expectCleanLayout(page, 'ficha');

    // Rodapé da ficha: "Salvar ficha" ao alcance, sem o atalho do Gestor por cima.
    const save = sheet.getByRole('button', { name: 'Salvar ficha' });
    if (narrow) {
      await sheet.getByRole('heading', { level: 3, name: 'Cores dos materiais' }).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 80));
      expect(await reachable(save), 'salvar ao alcance com a ficha na tela').toBe(true);
    } else {
      for (const y of [0, 140, 100_000]) {
        await scrollPage(page, y);
        expect(await reachable(save), `salvar ao alcance com a página rolada em ${y}`).toBe(true);
      }
      // Regressão: com a página no fim, a coluna lateral continua presa à janela. Uma classe global
      // homônima (.wide, com altura máxima) já soltou a coluna, que subia inteira para fora da tela.
      expect((await page.locator('.sheetCol').boundingBox())!.y, 'coluna da ficha presa à janela no fim da página').toBeGreaterThanOrEqual(0);
      await sheet.getByRole('heading', { level: 3, name: 'Medidas derivadas' }).scrollIntoViewIfNeeded();
    }
    await shot(page, '03-ficha-rodape', viewport);
    await expectCleanLayout(page, 'rodapé da ficha');

    // Tamanho real com um marco armado: a dica aparece e a imagem rola dentro do painel.
    await scrollPage(page, 0);
    await sheet.getByRole('button', { name: 'Marcar Topo com um clique na imagem' }).click();
    await stage.getByRole('button', { name: 'Tamanho real' }).click();
    await expect(stage.getByRole('status')).toContainText('Clique na imagem para marcar Topo (1 de 6).');
    await expect.poll(async () => (await stage.getByRole('img', { name: /^Opção 3 de/ }).boundingBox())?.width).toBe(1000);
    await shot(page, '04-tamanho-real-marcando', viewport);
    await expectCleanLayout(page, 'tamanho real');
    await page.keyboard.press('Escape');
    await expect(stage.getByRole('status')).toHaveCount(0);
    await stage.getByRole('button', { name: 'Ajustar' }).click();

    // Foco visível: Tab a partir de "Comparar" chega ao primeiro marco, com contorno.
    await stage.getByRole('button', { name: 'Comparar' }).focus();
    await page.keyboard.press('Tab');
    const firstMarker = page.locator('[data-marker="top"]');
    await expect(firstMarker).toBeFocused();
    const outline = await firstMarker.evaluate((el) => {
      const style = getComputedStyle(el);
      return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
    });
    expect(outline.style).toBe('solid');
    expect(outline.width).toBeGreaterThanOrEqual(2);
    await shot(page, '05-foco-no-marco', viewport);

    await stage.getByRole('button', { name: 'Comparar' }).click();
    const compare = page.getByRole('dialog', { name: 'Comparar opções' });
    await expect(compare.getByRole('img', { name: /^Opção A:/ })).toBeVisible();
    await expect(compare.getByRole('img', { name: /^Opção B:/ })).toBeVisible();
    await shot(page, '06-comparar', viewport);
    await expectCleanLayout(page, 'comparar');
    await page.keyboard.press('Escape');
    await expect(compare).toBeHidden();

    await top.getByRole('button', { name: 'Aprovar conceito e enviar à Modelagem' }).click();
    const approve = page.getByRole('dialog', { name: 'Aprovar conceito' });
    await expect(approve.getByRole('button', { name: 'Confirmar aprovação' })).toBeVisible();
    await shot(page, '07-aprovar', viewport);
    await expectCleanLayout(page, 'aprovar');
    await page.keyboard.press('Escape');
    await expect(approve).toBeHidden();
    expect(await callsTo(page, 'approve_concept')).toHaveLength(0);

    await showSide(page, 'Gerar');
    await generatorOf(page).getByRole('button', { name: 'Esboço geométrico' }).click();
    const sketch = page.getByRole('dialog', { name: 'Esboço geométrico' });
    await sketch.getByLabel('Descrição curta (opcional)').fill('espada flamejante');
    await sketch.getByRole('button', { name: 'Aplicar descrição' }).click();
    await expect(sketch.getByRole('status')).toContainText('Fora do vocabulário do esboço');
    await shot(page, '08-esboco', viewport);
    await expectCleanLayout(page, 'esboço');
    await page.keyboard.press('Escape');
    await expect(sketch).toBeHidden();
  });

  test('gerador, opção que falhou, geração em andamento e conflito de revisão @viewports', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const viewport = testInfo.project.name;
    const narrow = viewport === '390x844';
    const opened = await seedDesk(page);
    await openArt(page, opened);
    const stage = stageOf(page);
    const generator = generatorOf(page);
    const options = optionsOf(page);
    const sheet = sheetOf(page);

    await showSide(page, 'Gerar');
    await expect(generator.getByText('ComfyUI: Disponível')).toBeVisible();
    if (narrow) await generator.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 80));
    await shot(page, '09-gerar', viewport);
    await shot(page, '09-gerar', viewport, true);
    await expectCleanLayout(page, 'gerar');

    // A opção que falhou continua na lista, com o erro e a ação que vieram do núcleo.
    await options.getByRole('button', { name: /^Opção 1/ }).click();
    await expect(stage.getByText('A geração desta imagem falhou. Gere de novo esta variação.')).toBeVisible();
    await stage.scrollIntoViewIfNeeded();
    await shot(page, '10-falha', viewport);
    await expectCleanLayout(page, 'opção que falhou');

    // Geração em andamento: progresso e "Parar".
    await setMockSpeed(page, 40);
    await stage.getByRole('button', { name: 'Gerar de novo' }).click();
    await expect(stage.getByRole('progressbar', { name: 'Progresso de Opção 4' })).toBeVisible();
    await shot(page, '11-gerando', viewport);
    await expectCleanLayout(page, 'gerando');
    await stage.getByRole('button', { name: 'Parar' }).click();
    // O aviso fica na camada superior, no centro da base da janela, e cobre parte da coluna lateral
    // enquanto está na tela. O teste dispensa como o diretor faria antes de conferir as ações da ficha.
    const stopped = page.getByRole('status').filter({ hasText: 'Geração parada.' });
    await expect(stopped).toBeVisible();
    await stopped.getByRole('button', { name: 'Dispensar aviso' }).click();
    await expect(stopped).toBeHidden();
    await setMockSpeed(page, 0);
    await waitForIdle(page, opened.projectId);

    // Conflito de revisão: a edição local fica na tela, com as duas saídas ao alcance.
    await options.getByRole('button', { name: /^Opção 3/ }).click();
    await showSide(page, 'Ficha');
    await sheet.getByLabel('Altura da peça (mm)').fill('170');
    await mockRun(page, 'save_markup', {
      requestId: uid(),
      projectId: opened.projectId,
      assetId: opened.assetId,
      conceptId: opened.importedId,
      sheetId: opened.sheetId,
      expectedRevision: opened.lockVersion,
      payload: { ...completePayload(1000), heightMm: 150 },
    });
    const alert = sheet.getByRole('alert');
    await expect(alert).toContainText('A ficha mudou fora desta tela.');
    await alert.scrollIntoViewIfNeeded();
    await shot(page, '12-conflito', viewport);
    await expectCleanLayout(page, 'conflito');
    for (const name of ['Usar a ficha gravada', 'Gravar a minha edição']) {
      expect(await reachable(alert.getByRole('button', { name })), `“${name}” ao alcance`).toBe(true);
    }
    await expect(sheet.getByLabel('Altura da peça (mm)')).toHaveValue('170');
  });

  test('lista de peças e peça nova sem servidor de imagem @viewports', async ({ page }, testInfo) => {
    const viewport = testInfo.project.name;
    const opened = await seedAsset(page);
    await mockRun(page, 'create_asset', { requestId: uid(), projectId: opened.projectId, name: 'Broche de folha com um nome comprido para conferir a quebra de linha', family: 'generic' });
    await importByBridge(page, opened, await slingshotPng(page, 600), 'estilingue-desenhado.png');
    await gotoArea(page, opened.projectId, 'arte');
    await expect(page.getByRole('button', { name: /Estilingue do gnomo/ })).toBeVisible();
    // Regressão: a contagem saía duplicada ("1 1 opção de conceito").
    await expect(page.getByRole('button', { name: /Estilingue do gnomo/ }).getByText('1 opção de conceito', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Broche de folha/ }).getByText('Sem opções de conceito', { exact: true })).toBeVisible();
    await shot(page, '13-lista', viewport);
    await expectCleanLayout(page, 'lista de peças');

    await page.getByRole('button', { name: /Broche de folha/ }).click();
    await expect(stageOf(page).getByText('Nenhuma opção ainda')).toBeVisible();
    await showSide(page, 'Gerar');
    await expect(generatorOf(page).getByRole('status').filter({ hasText: 'Gerador indisponível.' })).toBeVisible();
    await shot(page, '14-sem-servidor', viewport);
    await shot(page, '14-sem-servidor', viewport, true);
    await expectCleanLayout(page, 'peça nova sem servidor');
  });

  test('referência: área de Arte do protótipo aprovado @viewports', async ({ page }, testInfo) => {
    const viewport = testInfo.project.name;
    await page.goto(`${REFERENCE_URL}/index.html`);
    await page
      .getByRole('button', { name: /Direção de arte/ })
      .first()
      .click();
    await expect(page.getByRole('heading', { level: 1, name: 'Direção de arte' })).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
    await page.screenshot({ path: path.join(ART_DIR, `ref-prototipo-arte--${viewport}.png`), animations: 'disabled' });
    await page.screenshot({ path: path.join(ART_DIR, `ref-prototipo-arte--${viewport}--pagina.png`), fullPage: true, animations: 'disabled' });
  });
});
