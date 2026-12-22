// U04 no executável de uso, com os dados reais deixados pelas jornadas A e B.
// Nas quatro larguras da SPEC e com zoom de 125%: captura cada área, mede sobra horizontal,
// controles sem nome, contraste do texto e ações encobertas. Depois confere texto longo, foco pelo teclado e Esc.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';

const SIZES = [
  { name: '1440x900', width: 1440, height: 900, scale: 1 },
  { name: '1280x720', width: 1280, height: 720, scale: 1 },
  { name: '1024x768', width: 1024, height: 768, scale: 1 },
  { name: '390x844', width: 390, height: 844, scale: 1 },
  // Zoom de 125% numa janela de 1280×720: o layout passa a ter 1024×576 px CSS.
  { name: '1280x720-zoom125', width: 1024, height: 576, scale: 1.25 },
];

/** Roda dentro da página. Devolve o que um leitor encontraria de errado na tela atual. */
function measure() {
  const parse = (text) => {
    const m = /rgba?\(([^)]+)\)/.exec(text);
    if (!m) return null;
    const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = (c) => {
    const f = (v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const hex = (c) => `#${[c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const colorsIn = (text) => {
    const out = [];
    for (const m of text.matchAll(/rgba?\(([^)]+)\)|color\(srgb ([^)]+)\)/g)) {
      if (m[1]) {
        const p = m[1].split(/[,/ ]+/).filter(Boolean).map(Number);
        out.push({ r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 });
      } else {
        const p = m[2].split(/[/ ]+/).filter(Boolean).map(Number);
        out.push({ r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 });
      }
    }
    return out;
  };
  /**
   * Fundos possíveis atrás do texto: sobe pelos ancestrais compondo as camadas até achar uma opaca.
   * Num degradê cada cor de parada vira um fundo possível; vale o pior caso. Imagem: desconhecido.
   */
  const backgroundsOf = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const image = style.backgroundImage;
      const solid = parse(style.backgroundColor);
      if (image && image !== 'none') {
        if (image.includes('url(')) return null;
        const stops = colorsIn(image);
        if (!stops.length) return null;
        // A cor sólida fica por baixo do degradê.
        if (solid && solid.a > 0) layers.push(stops.map((stop) => (stop.a >= 1 ? stop : over(stop, { ...solid, a: 1 }))).map((c, i) => ({ ...c, a: Math.max(stops[i].a, solid.a) })));
        else layers.push(stops);
        if (layers.at(-1).every((c) => c.a >= 1)) break;
        continue;
      }
      if (solid && solid.a > 0) {
        layers.push([solid]);
        if (solid.a >= 1) break;
      }
    }
    let bases = [{ r: 13, g: 14, b: 18, a: 1 }];
    const root = parse(getComputedStyle(document.documentElement).backgroundColor);
    if (root && root.a >= 1) bases = [root];
    for (const layer of layers.reverse()) {
      const next = new Map();
      for (const base of bases) for (const color of layer) {
        const mixed = over(color, base);
        next.set(hex(mixed), mixed);
      }
      bases = [...next.values()].slice(0, 12);
    }
    return bases;
  };
  const visible = (el) => {
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      if (node.getAttribute('aria-hidden') === 'true') return false;
    }
    return true;
  };
  const inactive = (el) => Boolean(el.closest('[disabled], [aria-disabled="true"], option'));
  const opacityOf = (el) => {
    let value = 1;
    for (let node = el; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
    return value;
  };

  const contrast = [];
  let texts = 0;
  let unknown = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.replace(/\s+/g, ' ').trim();
    const el = node.parentElement;
    if (!text || !el || seen.has(el) || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName)) continue;
    seen.add(el);
    if (!visible(el) || inactive(el)) continue;
    texts += 1;
    const style = getComputedStyle(el);
    const backgrounds = backgroundsOf(el);
    const fg = parse(style.color);
    if (!backgrounds || !fg) {
      unknown += 1;
      continue;
    }
    // Pior caso entre os fundos possíveis.
    let bg = backgrounds[0];
    let color = over({ ...fg, a: fg.a * opacityOf(el) }, bg);
    let value = ratio(color, bg);
    for (const candidate of backgrounds.slice(1)) {
      const mixed = over({ ...fg, a: fg.a * opacityOf(el) }, candidate);
      const r = ratio(mixed, candidate);
      if (r < value) [bg, color, value] = [candidate, mixed, r];
    }
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (value < (large ? 3 : 4.5)) contrast.push({ text: text.slice(0, 60), ratio: Number(value.toFixed(2)), color: hex(color), background: hex(bg), size, large, where: `${el.tagName.toLowerCase()}.${String(el.className).split(' ').filter(Boolean).slice(0, 2).join('.')}` });
  }

  const label = (el) => {
    const ids = el.getAttribute('aria-labelledby');
    const byId = ids ? ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim() : '';
    if (byId) return byId;
    const aria = el.getAttribute('aria-label')?.trim();
    if (aria) return aria;
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      const byLabel = [...(el.labels ?? [])].map((l) => l.textContent.trim()).join(' ').trim();
      if (byLabel) return byLabel;
    } else {
      const own = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (own) return own;
      const alt = el.querySelector('img[alt]')?.getAttribute('alt')?.trim();
      if (alt) return alt;
    }
    return el.getAttribute('title')?.trim() ?? '';
  };
  const controls = [...document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], [role="option"], [tabindex="0"]')].filter(visible);
  const unnamed = controls.filter((el) => !label(el)).map((el) => el.outerHTML.replace(/\s+/g, ' ').slice(0, 160));

  /**
   * Ação encoberta: rola cada controle para o meio da janela e pergunta ao navegador quem recebe o
   * clique no centro dele. Se não for o próprio controle (nem o rótulo dele), algo o cobre mesmo depois
   * de rolar. Quem só aparece com foco, como o atalho “Pular para o conteúdo”, é conferido com foco.
   */
  const blockerOf = (el) => {
    let blocker = 'fora da janela';
    for (const box of el.getClientRects()) {
      if (box.width <= 0 || box.height <= 0) continue;
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!top) continue;
      if (top === el || el.contains(top) || [...(el.labels ?? [])].some((l) => l.contains(top))) return null;
      const cls = typeof top.className === 'string' && top.className.trim() ? `.${top.className.trim().split(/\s+/).join('.')}` : '';
      blocker = `coberto por ${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ''}${cls}`;
    }
    return blocker;
  };
  const scrollBefore = [window.scrollX, window.scrollY];
  const focusBefore = document.activeElement;
  const covered = [];
  for (const el of controls) {
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) continue;
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    // Quem usa a tela não rola uma caixa de `overflow: hidden`; o script também não pode.
    for (let node = el.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowY === 'hidden' && node.scrollTop) node.scrollTop = 0;
      if (style.overflowX === 'hidden' && node.scrollLeft) node.scrollLeft = 0;
    }
    let blocker = blockerOf(el);
    if (blocker && !inactive(el)) {
      el.focus();
      blocker = blockerOf(el);
    }
    if (blocker) covered.push(`${el.tagName.toLowerCase()} “${label(el).slice(0, 60)}” ${blocker}`);
  }
  if (focusBefore instanceof HTMLElement && focusBefore !== document.activeElement) focusBefore.focus({ preventScroll: true });
  window.scrollTo(scrollBefore[0], scrollBefore[1]);

  const images = [...document.images].filter(visible);
  return {
    overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    texts,
    unknownBackground: unknown,
    contrast,
    controls: controls.length,
    unnamed,
    covered,
    imagesBroken: images.filter((img) => img.complete && img.naturalWidth === 0).map((img) => img.alt || img.src.slice(0, 60)),
    imagesWithoutAlt: images.filter((img) => !img.hasAttribute('alt')).length,
  };
}

export async function inspectU04(ctx) {
  const { settle, read, snapshot, summary, evidence } = ctx;
  // Uma conferência que falha não impede as seguintes: o relatório sai completo e o erro sobe no fim.
  let broke = null;
  const step = async (name, fn) => {
    try {
      return await ctx.step(name, fn);
    } catch (error) {
      broke ??= error;
      return null;
    }
  };
  const page = () => ctx.page();
  const dir = join(evidence, 'u04');
  mkdirSync(dir, { recursive: true });
  const report = { sizes: SIZES.map((s) => s.name), screens: [], findings: [] };
  const flag = (where, kind, detail) => report.findings.push({ where, kind, detail });

  const client = await page().context().newCDPSession(page());
  const resize = (size) => client.send('Emulation.setDeviceMetricsOverride', { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: false });

  const goto = async (hash) => {
    await page().evaluate((value) => {
      window.location.hash = value;
    }, hash);
    await expect(page().getByText('Abrindo o projeto…')).toHaveCount(0);
    await settle();
    // Aviso passageiro (some sozinho em até 9 s) não entra na medição do que fica na tela.
    await expect(page().locator('.toast')).toHaveCount(0, { timeout: 15_000 });
  };

  const projects = await read('list_projects', {});
  const snaps = [];
  for (const project of projects) snaps.push(await snapshot(project.id));
  const withHistory = snaps.find((s) => s.revisions.length >= 2) ?? snaps.find((s) => s.revisions.length) ?? snaps[0];
  const withConcept = snaps.find((s) => s.concepts.some((c) => c.state === 'ready')) ?? null;
  if (!withHistory) throw new Error('não há projeto para inspecionar');

  const routes = [{ name: 'projetos', hash: '#/' }];
  const main = withHistory.project.id;
  const asset = withHistory.assets[0];
  const lastRevision = withHistory.revisions.slice().sort((a, b) => a.version - b.version).at(-1);
  routes.push({ name: 'mapa', hash: `#/p/${main}/mapa` }, { name: 'gestor', hash: `#/p/${main}/gestor` });
  if (withConcept) routes.push({ name: 'arte', hash: `#/p/${withConcept.project.id}/arte/${withConcept.concepts.find((c) => c.state === 'ready').assetId}` });
  else routes.push({ name: 'arte', hash: `#/p/${main}/arte` });
  if (asset) routes.push({ name: 'modelagem', hash: `#/p/${main}/modelagem/${asset.id}` }, { name: 'qualidade', hash: `#/p/${main}/qualidade/${asset.id}` });
  if (lastRevision) routes.push({ name: 'comparador', hash: `#/p/${main}/comparador/${lastRevision.id}` });
  const created = withConcept?.revisions.find((r) => r.sheetId);
  if (created) routes.push({ name: 'comparador-conceito-modelo', hash: `#/p/${withConcept.project.id}/comparador/${created.id}` });
  // Modelagem da peça construída pelo estúdio: ficha, partes da cena e o aviso de que o tamanho muda pela ficha.
  if (created) routes.push({ name: 'modelagem-peca-criada', hash: `#/p/${withConcept.project.id}/modelagem/${created.assetId}` });
  routes.push({ name: 'biblioteca', hash: `#/p/${main}/biblioteca` }, { name: 'conectores', hash: `#/p/${main}/conectores` }, { name: 'piloto', hash: `#/p/${main}/piloto` });

  await step('U04 · controle: a medição acha um texto de contraste baixo, um botão sem nome e um botão coberto plantados', async () => {
    await resize(SIZES[0]);
    await goto(routes[1].hash);
    await page().evaluate(() => {
      const probe = document.createElement('div');
      probe.id = 'u04-controle';
      probe.innerHTML = '<p style="color:#55565f;background:#1b1c22;font-size:14px">texto de contraste baixo plantado</p><button type="button" style="width:20px;height:20px"></button><span style="position:relative;display:inline-block"><button type="button" style="color:#ececf2;background:#202127">ação coberta plantada</button><span style="position:absolute;inset:0;z-index:1"></span></span>';
      document.querySelector('main')?.append(probe);
    });
    const found = await page().evaluate(measure);
    await page().evaluate(() => document.getElementById('u04-controle')?.remove());
    const low = found.contrast.filter((item) => item.text.startsWith('texto de contraste baixo plantado'));
    if (low.length !== 1) throw new Error('a medição não achou o texto de contraste baixo plantado');
    if (found.unnamed.length !== 1) throw new Error(`a medição achou ${found.unnamed.length} controle(s) sem nome; havia um plantado`);
    if (found.contrast.length !== 1) throw new Error(`além do texto plantado, a tela tem ${found.contrast.length - 1} texto(s) de contraste baixo`);
    if (found.covered.length !== 1 || !found.covered[0].includes('ação coberta plantada')) throw new Error(`a medição devia apontar só o botão coberto plantado; apontou: ${JSON.stringify(found.covered)}`);
    return `texto plantado medido em ${low[0].ratio}:1 (${low[0].color} sobre ${low[0].background}); botão sem nome apontado; ${found.covered[0]}`;
  });

  await step('U04 · sete rotas e demais áreas nas larguras da SPEC e com zoom de 125%', async () => {
    for (const size of SIZES) {
      await resize(size);
      for (const route of routes) {
        await goto(route.hash);
        const file = `${route.name}--${size.name}.png`;
        await page().screenshot({ path: join(dir, file), animations: 'disabled' });
        const found = await page().evaluate(measure);
        report.screens.push({ route: route.name, size: size.name, file, texts: found.texts, controls: found.controls, overflowPx: found.overflowPx, unknownBackground: found.unknownBackground, lowContrast: found.contrast.length, unnamed: found.unnamed.length, covered: found.covered.length });
        const where = `${route.name} em ${size.name}`;
        if (found.overflowPx > 0) flag(where, 'sobra horizontal', `${found.overflowPx} px`);
        for (const item of found.unnamed) flag(where, 'controle sem nome', item);
        for (const item of found.covered) flag(where, 'ação encoberta', item);
        for (const item of found.contrast) flag(where, 'contraste baixo', item);
        for (const item of found.imagesBroken) flag(where, 'imagem não carregou', item);
        if (found.imagesWithoutAlt) flag(where, 'imagem sem texto alternativo', `${found.imagesWithoutAlt}`);
      }
    }
    return `${report.screens.length} telas capturadas (${routes.length} rotas × ${SIZES.length} tamanhos); ${report.screens.reduce((n, s) => n + s.texts, 0)} textos medidos`;
  });

  await step('U04 · no celular o menu abre todas as áreas e Esc devolve o foco', async () => {
    await resize(SIZES[3]);
    await goto(`#/p/${main}/mapa`);
    const opener = page().getByRole('button', { name: 'Abrir menu de navegação' });
    await opener.focus();
    await page().keyboard.press('Enter');
    const nav = page().locator('nav[aria-label="Áreas do projeto"]');
    await expect(nav.getByRole('link')).toHaveCount(9);
    for (const link of await nav.getByRole('link').all()) await expect(link).toBeVisible();
    await page().screenshot({ path: join(dir, 'menu-aberto--390x844.png'), animations: 'disabled' });
    await page().keyboard.press('Escape');
    await expect(opener).toBeFocused();
    await expect(page().getByRole('textbox', { name: 'Mensagem para o Gestor' })).toBeVisible();
    await expect(page().getByRole('button', { name: 'Novo pedido' })).toBeVisible();
    return 'nove áreas visíveis no menu; Esc fecha e o foco volta ao botão; composer e “Novo pedido” na tela';
  });

  await step('U04 · só com o teclado: Tab alcança ações e composer com foco visível', async () => {
    await resize(SIZES[0]);
    await goto(`#/p/${main}/mapa`);
    // Página recarregada: o primeiro Tab parte do começo do documento, como para quem acabou de abrir.
    await page().reload();
    await expect(page().locator('nav[aria-label="Áreas do projeto"]')).toBeVisible({ timeout: 60_000 });
    await settle();
    const stops = [];
    for (let index = 0; index < 160; index += 1) {
      await page().keyboard.press('Tab');
      const stop = await page().evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const ringed = el instanceof HTMLTextAreaElement ? (el.closest('form') ?? el) : el;
        const style = getComputedStyle(ringed);
        const box = el.getBoundingClientRect();
        const name = el.getAttribute('aria-label') ?? (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        return { name, ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2, onScreen: box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight };
      });
      if (!stop) break;
      if (stops.length && stop.name === stops[0].name) break;
      stops.push(stop);
      if (!stop.ring) flag('mapa em 1440x900', 'foco sem contorno visível', stop.name);
      if (!stop.onScreen) flag('mapa em 1440x900', 'foco fora da janela', stop.name);
    }
    const names = stops.map((s) => s.name);
    report.keyboard = names;
    for (const wanted of ['Pular para o conteúdo', 'Novo pedido', 'Mensagem para o Gestor', 'Mencionar especialista']) if (!names.includes(wanted)) flag('mapa em 1440x900', 'Tab não alcança', wanted);
    for (const start of ['Direção de Arte', 'Modelagem 3D', 'Qualidade', 'Biblioteca', 'Conectores']) if (!names.some((n) => n.startsWith(start))) flag('mapa em 1440x900', 'Tab não alcança', start);
    return `${stops.length} paradas de Tab, todas com contorno e dentro da janela: ${stops.every((s) => s.ring && s.onScreen)}`;
  });

  await step('U04 · texto longo sem espaços não alarga a página', async () => {
    const longName = `Projeto-${'semespacos'.repeat(7)}`;
    for (const size of [SIZES[0], SIZES[3]]) {
      await resize(size);
      await goto('#/');
      if (!(await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${longName}`) }).count())) {
        await page().getByRole('button', { name: 'Novo projeto' }).first().click();
        const dialog = page().getByRole('dialog');
        await dialog.getByLabel('Nome do projeto').fill(longName);
        await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
        await expect(page()).toHaveURL(/#\/p\/[^/]+\//, { timeout: 60_000 });
        const box = page().getByRole('textbox', { name: 'Mensagem para o Gestor' });
        await page().evaluate((hash) => {
          window.location.hash = hash;
        }, `${new URL(page().url()).hash.replace(/\/[^/]*$/, '')}/gestor`);
        await box.fill(`reduza${'x'.repeat(220)} a peça em 10%\nsegunda linha do pedido`);
        await box.press('Enter');
        await expect(page().locator('article.message.mine')).toHaveCount(1);
        await expect(page().locator('article.message')).not.toHaveCount(1, { timeout: 30_000 });
      } else {
        await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${longName}`) }).click();
        await expect(page()).toHaveURL(/#\/p\/[^/]+\//, { timeout: 60_000 });
      }
      const base = new URL(page().url()).hash.replace(/^(#\/p\/[^/]+)\/.*$/, '$1');
      for (const area of ['gestor', 'mapa']) {
        await goto(`${base}/${area}`);
        const found = await page().evaluate(measure);
        await page().screenshot({ path: join(dir, `texto-longo-${area}--${size.name}.png`), animations: 'disabled' });
        if (found.overflowPx > 0) flag(`texto longo, ${area} em ${size.name}`, 'sobra horizontal', `${found.overflowPx} px`);
        for (const item of found.contrast) flag(`texto longo, ${area} em ${size.name}`, 'contraste baixo', item);
        for (const item of found.covered) flag(`texto longo, ${area} em ${size.name}`, 'ação encoberta', item);
      }
      await goto('#/');
      const found = await page().evaluate(measure);
      await page().screenshot({ path: join(dir, `texto-longo-projetos--${size.name}.png`), animations: 'disabled' });
      if (found.overflowPx > 0) flag(`texto longo, projetos em ${size.name}`, 'sobra horizontal', `${found.overflowPx} px`);
    }
    return 'nome de projeto e mensagem sem espaços quebram a linha em 1440 e 390 px';
  });

  await client.send('Emulation.clearDeviceMetricsOverride');
  await client.detach();

  // O mesmo achado repetido em vários tamanhos conta uma vez no resumo, com a lista de onde aparece.
  const grouped = new Map();
  for (const finding of report.findings) {
    const key = `${finding.kind} · ${typeof finding.detail === 'string' ? finding.detail : `${finding.detail.where} ${finding.detail.color} sobre ${finding.detail.background} (${finding.detail.ratio}:1) “${finding.detail.text}”`}`;
    grouped.set(key, [...(grouped.get(key) ?? []), finding.where]);
  }
  report.summary = [...grouped].map(([what, where]) => ({ what, count: where.length, where: [...new Set(where)].slice(0, 6) }));
  writeFileSync(join(dir, 'u04.json'), `${JSON.stringify(report, null, 2)}\n`);
  summary.facts.u04 = { screens: report.screens.length, findings: report.summary.length, file: 'u04/u04.json' };

  await step('U04 · nenhum achado de contraste, nome, sobra, foco ou ação encoberta', async () => {
    if (report.summary.length) throw new Error(`${report.summary.length} achado(s):\n${report.summary.slice(0, 25).map((f) => `- ${f.what} [${f.count}× · ${f.where.join('; ')}]`).join('\n')}`);
    return `${report.screens.length} telas sem achados`;
  });
  if (broke) throw broke;
}
