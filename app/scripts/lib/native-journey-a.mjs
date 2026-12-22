// Jornada A no executável de uso: peça nova, do pedido ao Gestor até a versão aprovada e reaberta.
//
// Com ComfyUI pronto, usa as imagens geradas. Sem ele, segue pela saída que o aplicativo oferece e
// identifica como "sem IA" (esboço geométrico). Nesse caso o ensaio NÃO prova a geração real (G02):
// o resumo registra qual caminho foi usado.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect } from '@playwright/test';

const PROJECT = 'Gnome Wars · ensaio de peça nova';
const HEIGHT_MM = 160;
/** Marcos sobre o esboço em Y (largura 60%): frações da imagem, [x, y]. */
const POINTS = [
  ['Topo', 'top', [0.5, 0.11]],
  ['Base', 'bottom', [0.5, 0.9]],
  ['Ponta esquerda', 'leftTip', [0.26, 0.15]],
  ['Ponta direita', 'rightTip', [0.74, 0.15]],
  ['Bifurcação', 'fork', [0.5, 0.55]],
  ['Empunhadura', 'grip', [0.5, 0.74]],
];
/** Nogueira, couro azul, latão, gema verde e elástico claro, como no pedido. */
const COLORS = [
  ['Madeira', 'wood', '#5C4033'],
  ['Couro', 'leather', '#255EA2'],
  ['Metal', 'metal', '#B5A642'],
  ['Gema', 'gem', '#2E8B57'],
  ['Elástico', 'band', '#E3CBAB'],
];

/** Posição de cada marcador como a tela o desenha, em fração da imagem. */
function markersOnScreen(page) {
  return page.locator('.artFrame [data-marker]').evaluateAll((list) => Object.fromEntries(list.map((el) => [el.dataset.marker, [parseFloat(el.style.left) / 100, parseFloat(el.style.top) / 100]])));
}

export async function journeyA(ctx) {
  const { step, shot, extraShot, settle, snapshot, read, until, gotoArea, send, acknowledgeAll, imagesDecoded, label, summary, exportDir, sha256, REQUEST_A, reopen, openOutside, noLocalPaths } = ctx;
  const page = () => ctx.page();
  const state = {};

  await step('A · criar o projeto Gnome Wars vazio, isolado do outro', async () => {
    const before = await read('list_projects', {});
    if (await page().locator('nav[aria-label="Áreas do projeto"]').count()) {
      await page().evaluate(() => {
        window.location.hash = '#/';
      });
    }
    await expect(page().getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible();
    await page().getByRole('button', { name: 'Novo projeto' }).first().click();
    const dialog = page().getByRole('dialog');
    await dialog.getByLabel('Nome do projeto').fill(PROJECT);
    await dialog.getByRole('button', { name: 'Criar e abrir' }).click();
    await expect(page().locator('nav[aria-label="Áreas do projeto"]')).toBeVisible({ timeout: 60_000 });
    const projects = await read('list_projects', {});
    state.projectId = projects.find((p) => p.name === PROJECT)?.id;
    if (!state.projectId) throw new Error('o projeto criado não aparece na lista do núcleo');
    const snap = await snapshot(state.projectId);
    const leaked = snap.assets.length + snap.works.length + snap.revisions.length + snap.thread.messages.length + snap.concepts.length;
    if (leaked) throw new Error(`o projeto novo já tem ${leaked} item(ns): dados de outro projeto ou dados fictícios`);
    await settle();
    await shot('a-mapa-vazio');
    return `${projects.length} projeto(s) na lista (havia ${before.length}); o novo abre vazio`;
  });

  await step('A · pedir duas opções a @Iris pelo Gestor', async () => {
    await gotoArea(state.projectId, 'gestor');
    await send(REQUEST_A);
    await expect(page().locator('article.message.mine')).toHaveCount(1);
    const snap = await until('resposta do Gestor', async () => {
      const s = await snapshot(state.projectId);
      return s.thread.messages.some((m) => m.author === 'manager') ? s : null;
    }, 60_000);
    const reply = snap.thread.messages.filter((m) => m.author === 'manager').at(-1);
    const authors = [...new Set(snap.thread.messages.map((m) => m.author))];
    if (authors.some((a) => a !== 'director' && a !== 'manager')) throw new Error(`outro autor respondeu: ${authors.join(', ')}`);
    state.asset = snap.assets[0];
    if (!state.asset) throw new Error('o Gestor não criou a peça pedida');
    if (state.asset.family !== 'slingshot') throw new Error(`a peça foi criada como ${state.asset.family}`);
    const comfy = snap.connectors.find((c) => c.kind === 'comfyui');
    state.generated = reply.kind === 'plan';
    summary.facts.journeyA = { comfyui: comfy?.status ?? null, gestor: reply.kind, path: state.generated ? 'geração real no ComfyUI' : 'esboço geométrico identificado como sem IA (ComfyUI indisponível)' };
    if (!state.generated) {
      if (reply.kind !== 'limit') throw new Error(`resposta inesperada do Gestor: ${reply.kind} · ${reply.text}`);
      if (!/Nenhuma imagem foi inventada/.test(reply.text)) throw new Error('o Gestor não disse que nenhuma imagem foi inventada');
      if (snap.concepts.some((c) => c.state === 'ready')) throw new Error('há imagem pronta sem o gerador ter rodado');
    }
    await settle();
    await shot('a-gestor-resposta');
    return `${reply.kind}: ${reply.text.slice(0, 200)}`;
  });

  await step('A · abrir a peça em Arte pela resposta do Gestor', async () => {
    await page().locator('article.message').last().getByRole('button', { name: /Direção de Arte/i }).click();
    await expect(page()).toHaveURL(new RegExp(`#/p/${state.projectId}/arte`));
    await expect(page().getByRole('heading', { level: 2, name: state.asset.name })).toBeVisible();
    await settle();
    await shot('a-arte-inicial');
  });

  if (state.generated) {
    await step('A · esperar as duas imagens do ComfyUI', async () => {
      const snap = await until('duas imagens prontas', async () => {
        const s = await snapshot(state.projectId);
        const mine = s.concepts.filter((c) => c.assetId === state.asset.id);
        if (mine.some((c) => c.state === 'failed')) throw new Error(`uma opção falhou: ${JSON.stringify(mine.find((c) => c.state === 'failed').error)}`);
        return mine.filter((c) => c.state === 'ready').length >= 2 ? s : null;
      }, 900_000, 2000);
      const ready = snap.concepts.filter((c) => c.assetId === state.asset.id && c.state === 'ready');
      if (new Set(ready.map((c) => c.digest)).size < 2) throw new Error('as duas imagens são idênticas');
      if (new Set(ready.map((c) => c.seed)).size < 2) throw new Error('as duas imagens têm a mesma semente');
      summary.facts.journeyA.images = ready.map((c) => ({ digest: c.digest, seed: c.seed, width: c.width, height: c.height, promptId: c.promptId ?? null }));
      return `${ready.length} imagens distintas, sementes ${ready.map((c) => c.seed).join(' e ')}`;
    });
  } else {
    await step('A · sem gerador: saídas sem IA identificadas, e dois esboços', async () => {
      await expect(page().getByText(/Sem o servidor de imagem, a peça segue por uma destas saídas, sem IA/)).toBeVisible();
      const generate = page().getByRole('button', { name: /^Gerar/ });
      await expect(generate).toHaveAttribute('aria-disabled', 'true');
      for (const width of [60, 75]) {
        await page().getByRole('button', { name: 'Esboço geométrico' }).first().click();
        const dialog = page().getByRole('dialog', { name: 'Esboço geométrico' });
        await expect(dialog.getByText('Esboço geométrico · sem IA')).toBeVisible();
        const slider = dialog.getByRole('slider');
        await slider.focus();
        for (let guard = 0; guard < 60 && Number(await slider.inputValue()) !== width; guard += 1) await slider.press(Number(await slider.inputValue()) < width ? 'ArrowRight' : 'ArrowLeft');
        await dialog.getByRole('button', { name: 'Usar este esboço' }).click();
        await expect(dialog).toBeHidden();
        await until(`esboço de ${width}% guardado`, async () => {
          const s = await snapshot(state.projectId);
          return s.concepts.filter((c) => c.state === 'ready').length >= (width === 60 ? 1 : 2);
        }, 30_000, 500);
      }
      const snap = await snapshot(state.projectId);
      const ready = snap.concepts.filter((c) => c.state === 'ready');
      if (ready.some((c) => c.origin !== 'sketch')) throw new Error('um esboço foi registrado com outra origem');
      if (new Set(ready.map((c) => c.digest)).size !== 2) throw new Error('os dois esboços têm a mesma imagem');
      const options = page().getByRole('region', { name: 'Opções da peça' });
      await expect(options.getByText('Esboço geométrico · sem IA')).toHaveCount(2);
      return 'gerar fica travado com o motivo; dois esboços guardados com a origem "sem IA"';
    });
  }

  await step('A · ampliar, comparar e escolher a primeira opção', async () => {
    const snap = await snapshot(state.projectId);
    const ready = snap.concepts.filter((c) => c.assetId === state.asset.id && c.state === 'ready');
    state.concept = ready.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    await page().getByRole('button', { name: 'Comparar' }).click();
    const compare = page().getByRole('dialog');
    await expect(compare).toBeVisible();
    const shown = (await imagesDecoded(compare)).filter((i) => i.w >= 256);
    if (shown.length < 2) throw new Error(`a comparação mostra ${shown.length} imagem(ns) decodificada(s)`);
    await shot('a-arte-comparar');
    await page().keyboard.press('Escape');
    await expect(compare).toBeHidden();
    const options = page().getByRole('region', { name: 'Opções da peça' });
    await options.getByRole('button', { name: /^Opção 1/ }).click();
    await expect(options.getByRole('button', { name: /^Opção 1/ })).toHaveAttribute('aria-pressed', 'true');
    await page().getByRole('group', { name: 'Zoom da imagem' }).getByRole('button', { name: 'Tamanho real' }).click();
    const frame = page().locator('.artFrame');
    const real = await frame.boundingBox();
    if (Math.abs(real.width - state.concept.width) > 1) throw new Error(`"Tamanho real" mostra ${real.width} px para uma imagem de ${state.concept.width} px`);
    await shot('a-arte-tamanho-real');
    return `opção 1 escolhida; tamanho real com ${Math.round(real.width)} px de largura`;
  });

  await step('A · marcar os seis pontos (um deles ampliado), altura, cores e direitos', async () => {
    const frame = page().locator('.artFrame');
    const tolerance = {};
    // O topo é marcado em tamanho real, com a imagem deslocada: confere a conta de zoom e deslocamento.
    for (const [index, [name, key, at]] of POINTS.entries()) {
      if (index === 1) await page().getByRole('group', { name: 'Zoom da imagem' }).getByRole('button', { name: 'Ajustar' }).click();
      // Depois de cada clique a ferramenta já passa sozinha para o próximo marco: só arma se não estiver armada.
      const arm = page().getByRole('button', { name: `Marcar ${name} com um clique na imagem` });
      if ((await arm.getAttribute('aria-pressed')) !== 'true') await arm.click();
      await expect(arm).toHaveAttribute('aria-pressed', 'true');
      const box = await frame.boundingBox();
      await frame.click({ position: { x: box.width * at[0], y: box.height * at[1] } });
      await expect(page().locator(`.artFrame [data-marker="${key}"]`)).toHaveCount(1);
      // O clique cai em pixel inteiro da tela: com a imagem reduzida, um pixel de tela vale mais de um da imagem.
      tolerance[key] = 1.5 / box.width;
    }
    const onScreen = await markersOnScreen(page());
    await page().getByLabel('Altura da peça (mm)').fill(String(HEIGHT_MM));
    for (const [name, , color] of COLORS) {
      const field = page().getByLabel(`Cor de ${name} em #RRGGBB`);
      await field.fill(color);
      await field.press('Tab');
    }
    await page().getByLabel('Direitos e origem').fill('Esboço próprio do ensaio, feito no aplicativo e sem IA. Uso livre neste projeto de teste.');
    await page().getByRole('button', { name: 'Salvar ficha' }).click();
    const snap = await until('ficha salva sem pendências', async () => {
      const s = await snapshot(state.projectId);
      const sheet = s.sheets.find((x) => x.conceptId === state.concept.id);
      return sheet && sheet.missing.length === 0 ? s : null;
    }, 30_000, 500).catch(async (error) => {
      const s = await snapshot(state.projectId);
      const sheet = s.sheets.find((x) => x.conceptId === state.concept.id);
      throw new Error(`${error.message}; pendências: ${JSON.stringify(sheet?.missing ?? 'ficha não salva')}`);
    });
    state.sheet = snap.sheets.find((x) => x.conceptId === state.concept.id);
    const pixel = 1 / state.concept.width;
    for (const [name, key, at] of POINTS) {
      const saved = state.sheet.payload.points[key];
      // Gravado = mostrado na tela, a menos de 1 px da imagem original.
      if (Math.abs(saved[0] - onScreen[key][0]) > pixel || Math.abs(saved[1] - onScreen[key][1]) > pixel) throw new Error(`${name} foi gravado em ${JSON.stringify(saved)}, a mais de 1 px do marcador na tela ${JSON.stringify(onScreen[key])}`);
      // Mostrado = onde o clique caiu, dentro da resolução da tela naquele zoom.
      if (Math.abs(saved[0] - at[0]) > tolerance[key] || Math.abs(saved[1] - at[1]) > tolerance[key]) throw new Error(`${name} foi gravado em ${JSON.stringify(saved)}, longe do clique em ${JSON.stringify(at)}`);
    }
    // O topo foi marcado em tamanho real: ali um pixel de tela é um pixel da imagem.
    if (tolerance.top > 2.1 * pixel) throw new Error('o marco do topo não foi colocado em tamanho real');
    state.points = state.sheet.payload.points;
    for (const [, key, color] of COLORS) if (state.sheet.payload.materials[key].color.toUpperCase() !== color) throw new Error(`cor de ${key} gravada como ${state.sheet.payload.materials[key].color}`);
    summary.facts.journeyA.sheet = { heightMm: state.sheet.payload.heightMm, spanMm: state.sheet.derived?.spanMm ?? null, mmPerPx: state.sheet.derived?.mmPerPx ?? null };
    await settle();
    await shot('a-arte-ficha-salva');
    return `seis pontos gravados a menos de 1 px do marcador na tela; vão derivado ${state.sheet.derived?.spanMm?.toFixed(2)} mm`;
  });

  await step('A · aprovar o conceito e enviar à Modelagem', async () => {
    const approve = page().getByRole('button', { name: /^Aprovar conceito e enviar à Modelagem/ });
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');
    await approve.click();
    const dialog = page().getByRole('dialog', { name: 'Aprovar conceito' });
    await expect(dialog).toContainText(`${HEIGHT_MM}`);
    await shot('a-arte-aprovar');
    await dialog.getByRole('button', { name: 'Confirmar aprovação' }).dblclick();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    const snap = await until('ficha aprovada e trabalho de Modelagem criado', async () => {
      const s = await snapshot(state.projectId);
      const sheet = s.sheets.find((x) => x.id === state.sheet.id);
      return sheet?.packageHash && s.works.some((w) => w.kind !== 'concept' && w.assetId === state.asset.id) ? s : null;
    }, 30_000, 500);
    const sheet = snap.sheets.find((x) => x.id === state.sheet.id);
    if (sheet.imageDigest !== state.concept.digest) throw new Error('a ficha aprovada aponta para outra imagem');
    state.packageHash = sheet.packageHash;
    state.work = snap.works.find((w) => w.kind !== 'concept' && w.assetId === state.asset.id);
    const builds = snap.works.filter((w) => w.kind === state.work.kind && w.assetId === state.asset.id);
    if (builds.length !== 1) throw new Error(`o clique duplo criou ${builds.length} trabalhos de Modelagem`);
    summary.facts.journeyA.packageHash = state.packageHash;
    return `pacote ${state.packageHash.slice(0, 12)}… com a imagem ${state.concept.digest.slice(0, 12)}…; um trabalho de Modelagem`;
  });

  await step('A · Atlas constrói, renderiza e Vega verifica (Blender real)', async () => {
    await gotoArea(state.projectId, 'mapa');
    const snap = await until('peça nova na revisão', async () => {
      const s = await snapshot(state.projectId);
      const work = s.works.find((w) => w.id === state.work.id);
      if (work && ['failed', 'qa_failed', 'cancelled', 'blocked'].includes(work.state)) throw new Error(`o trabalho parou em ${work.state}: ${work.blockReason ?? ''}`);
      return work?.state === 'in_review' ? s : null;
    }, 420_000, 1500);
    state.revision = snap.revisions.find((r) => r.id === snap.works.find((w) => w.id === state.work.id).currentRevisionId);
    const qa = snap.qaRuns.find((q) => q.revisionId === state.revision.id);
    if (qa?.verdict !== 'pass') throw new Error(`o laudo não aprovou: ${qa?.verdict}`);
    if (state.revision.sheetId !== state.sheet.id) throw new Error('a versão não aponta para a ficha aprovada');
    const m = qa.measurements;
    if (Math.abs(m.heightMm - HEIGHT_MM) > 1) throw new Error(`altura medida ${m.heightMm} mm`);
    if (Math.abs(m.spanMm - state.sheet.derived.spanMm) > 2) throw new Error(`vão medido ${m.spanMm} mm para ${state.sheet.derived.spanMm} mm na ficha`);
    if (m.triangles > 5000 || m.slots > 5) throw new Error(`orçamento estourado: ${m.triangles} triângulos, ${m.slots} materiais`);
    summary.facts.journeyA.model = { heightMm: m.heightMm, spanMm: m.spanMm, triangles: m.triangles, slots: m.slots, checks: qa.checks.length, views: Object.keys(state.revision.views) };
    await settle();
    await shot('a-mapa-decisao');
    return `altura ${m.heightMm.toFixed(2)} mm, vão ${m.spanMm.toFixed(2)} mm, ${m.triangles} triângulos, ${m.slots} materiais, ${qa.checks.length} regras`;
  });

  await step('A · comparar o conceito com o modelo e aprovar a versão', async () => {
    const version = label(state.revision);
    await gotoArea(state.projectId, `comparador/${state.revision.id}`);
    await settle();
    await expect(page().locator('[data-pane="a"] .tag')).toHaveText('A · Conceito 2D');
    await expect(page().locator('[data-pane="b"] .tag')).toContainText(version);
    const panes = (await imagesDecoded(page().locator('main.content'))).filter((i) => i.w >= 256);
    if (panes.length < 2) throw new Error(`o comparador mostra ${panes.length} imagem(ns) decodificada(s)`);
    await shot('a-comparador-conceito-modelo');
    const views = page().getByRole('combobox', { name: 'Vista' });
    const names = await views.locator('option').allTextContents();
    for (const name of names) {
      await views.selectOption({ label: name });
      await settle();
    }
    if (names.length < 3) throw new Error(`só ${names.length} vista(s) disponíveis: ${names.join(', ')}`);
    await shot('a-comparador-ultima-vista');
    const approve = page().getByRole('button', { name: new RegExp(`^Aprovar versão ${version}`) });
    await acknowledgeAll();
    await expect(approve).not.toHaveAttribute('aria-disabled', 'true');
    await approve.dblclick();
    await expect(page()).toHaveURL(new RegExp(`#/p/${state.projectId}/biblioteca`), { timeout: 30_000 });
    const snap = await snapshot(state.projectId);
    const head = snap.assets.find((a) => a.id === state.asset.id).head;
    if (head.approvedRevisionId !== state.revision.id) throw new Error('a versão aprovada não é a que foi revisada');
    if (snap.history.filter((h) => h.revisionId === state.revision.id && h.kind === 'approve').length !== 1) throw new Error('o clique duplo gravou mais de uma aprovação');
    // A aprovação dispara a inspeção da cena construída. Esperar aqui: fechar o aplicativo antes disso deixaria a etapa sem conferência.
    const inspected = await until('inspeção da peça aprovada', async () => {
      const s = await snapshot(state.projectId);
      const asset = s.assets.find((a) => a.id === state.asset.id);
      if (asset.inspectionState === 'failed' || asset.inspectionState === 'blocked') throw new Error(`a inspeção da peça aprovada terminou em “${asset.inspectionState}”`);
      return asset.inspectionState === 'ready' && !s.jobs.some((j) => j.status === 'queued' || j.status === 'running') ? asset : null;
    });
    const objects = inspected.inspection.objects;
    const parts = objects.filter((o) => o.editable);
    const stored = objects.find((o) => o.name === 'VS_Sling_LOD0');
    if (parts.length < 10) throw new Error(`a inspeção leu só ${parts.length} parte(s) editável(is) na peça construída`);
    if (!stored || stored.editable) throw new Error('a cópia de entrega guardada na cena deveria aparecer como não ajustável');
    // Modelagem desta peça: as partes ficam à vista e a tela diz que o tamanho muda pela ficha, sem oferecer alvo.
    await gotoArea(state.projectId, `modelagem/${state.asset.id}`);
    await settle();
    const target = page().getByRole('region', { name: 'Alvo e apoio' });
    await expect(target).toContainText('Esta peça foi construída pelo estúdio a partir de uma ficha e não recebe ajuste de escala.');
    await expect(target.locator('label.object')).toHaveCount(objects.length);
    await expect(target.getByRole('button', { name: /^Salvar alvo e apoio/ })).toHaveCount(0);
    await target.scrollIntoViewIfNeeded();
    await extraShot('a-modelagem-peca-aprovada');
    await gotoArea(state.projectId, 'biblioteca');
    await settle();
    await shot('a-biblioteca-aprovada');
    return `${version} aprovada; vistas: ${names.join(', ')}; inspeção: ${parts.length} partes editáveis de ${objects.length} objetos`;
  });

  await step('A · exportar a peça e conferir os hashes no disco', async () => {
    const version = label(state.revision);
    const block = page().getByRole('region', { name: `Versões de ${state.asset.name}` });
    await block.getByRole('button', { name: `Exportar ${state.asset.name} ${version}` }).click();
    await page().getByRole('dialog', { name: 'Exportar versão' }).getByRole('button', { name: /^Exportar/ }).click();
    await until('exportação concluída', async () => {
      const s = await snapshot(state.projectId);
      const item = s.exports.find((e) => e.revisionId === state.revision.id);
      if (item?.state === 'failed') throw new Error(`a cópia falhou: ${JSON.stringify(item.error ?? item)}`);
      return item?.state === 'done' ? item : null;
    }, 120_000);
    const manifests = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/manifest.*\.json$/i.test(name)) manifests.push(full);
      }
    };
    walk(exportDir);
    const mine = manifests.map((file) => ({ file, data: JSON.parse(readFileSync(file, 'utf8')) })).find((m) => JSON.stringify(m.data).includes(state.revision.id) || m.data.files?.some((f) => (f.sha256 ?? '') === state.revision.glbDigest));
    if (!mine) throw new Error(`manifesto da peça nova não encontrado entre ${manifests.length}`);
    const dir = resolve(mine.file, '..');
    for (const item of mine.data.files) if (sha256(join(dir, item.name ?? item.path)) !== item.sha256) throw new Error(`hash diferente em ${item.name ?? item.path}`);
    const names = mine.data.files.map((f) => f.name ?? f.path);
    if (!names.some((n) => n.endsWith('.blend')) || !names.some((n) => n.endsWith('.glb'))) throw new Error(`a exportação não traz fonte e GLB: ${names.join(', ')}`);
    summary.facts.journeyA.export = mine.data.files.map((f) => ({ name: f.name ?? f.path, sha256: f.sha256, bytes: f.bytes }));
    state.exportDir = dir;
    state.exportNames = names;
    return `${names.length} arquivo(s) com hash conferido: ${names.join(', ')}`;
  });

  await step('A · abrir a exportação no Blender, fora do aplicativo: partes editáveis, não um plano', async () => {
    const blend = join(state.exportDir, state.exportNames.find((n) => n.endsWith('.blend')));
    const glb = join(state.exportDir, state.exportNames.find((n) => n.endsWith('.glb')));
    const before = { blend: sha256(blend), glb: sha256(glb) };
    const outside = openOutside('jornada-a', { blend, glb });
    const dims = outside.blendDimensionsMm;
    if (!dims) throw new Error('o fonte exportado não tem malha');
    const height = Math.max(...dims);
    const depth = Math.min(...dims);
    if (Math.abs(height - HEIGHT_MM) > 1) throw new Error(`fora do aplicativo a peça mede ${height.toFixed(3)} mm de altura`);
    if (outside.meshes.length < 3) throw new Error(`só ${outside.meshes.length} objeto(s) de malha no fonte: não há partes editáveis`);
    if (depth < 5) throw new Error(`a peça tem ${depth.toFixed(2)} mm de profundidade: é um plano, não um volume`);
    const gap = [0, 1, 2].map((axis) => Math.abs(outside.report.glb.dimensionsMm[axis] - dims[axis]));
    if (Math.max(...gap) > 0.1) throw new Error(`o GLB difere do fonte em ${Math.max(...gap).toFixed(4)} mm`);
    if (outside.report.glb.triangles > 5000) throw new Error(`o GLB tem ${outside.report.glb.triangles} triângulos`);
    if (sha256(blend) !== before.blend || sha256(glb) !== before.glb) throw new Error('abrir fora do aplicativo alterou os arquivos exportados');
    const scanned = noLocalPaths(state.exportDir);
    summary.facts.journeyA.outside = { blender: outside.report.blender, parts: outside.meshes.map((o) => o.name), dimensionsMm: dims, glbTriangles: outside.report.glb.triangles, glbMaterials: outside.report.glb.materials, glbGapMm: Math.max(...gap), filesWithoutLocalPaths: scanned };
    return `Blender ${outside.report.blender}: ${outside.meshes.length} partes de malha, ${dims.map((v) => v.toFixed(1)).join(' × ')} mm; GLB com ${outside.report.glb.triangles} triângulos e ${outside.report.glb.materials.length} materiais, a ${Math.max(...gap).toFixed(4)} mm do fonte; ${scanned} arquivos sem caminho local`;
  });

  await step('A · fechar, reabrir e encontrar a versão escolhida', async () => {
    await reopen();
    await page().getByRole('list', { name: 'Projetos recentes' }).getByRole('button', { name: new RegExp(`^Abrir ${PROJECT}`) }).click();
    await expect(page().locator('nav[aria-label="Áreas do projeto"]')).toBeVisible();
    const snap = await snapshot(state.projectId);
    const asset = snap.assets.find((a) => a.id === state.asset.id);
    if (asset.head.approvedRevisionId !== state.revision.id) throw new Error('a versão aprovada não sobreviveu ao reinício');
    const sheet = snap.sheets.find((x) => x.id === state.sheet.id);
    if (sheet.packageHash !== state.packageHash) throw new Error('o hash do pacote aprovado mudou depois do reinício');
    await gotoArea(state.projectId, `comparador/${state.revision.id}`);
    await settle();
    const panes = (await imagesDecoded(page().locator('main.content'))).filter((i) => i.w >= 256);
    if (panes.length < 2) throw new Error('conceito e modelo não abriram depois do reinício');
    await shot('a-reaberto-comparador');
    for (const [name, key] of POINTS) {
      const now = sheet.payload.points[key];
      if (now[0] !== state.points[key][0] || now[1] !== state.points[key][1]) throw new Error(`${name} mudou de lugar depois do reinício`);
    }
    await page().evaluate((hash) => {
      window.location.hash = hash;
    }, `#/p/${state.projectId}/arte/${state.asset.id}`);
    await expect(page().getByRole('heading', { level: 2, name: state.asset.name })).toBeVisible();
    await settle();
    await expect(page().locator('.artFrame [data-marker]')).toHaveCount(6);
    const shown = await markersOnScreen(page());
    const pixel = 1 / state.concept.width;
    for (const [name, key] of POINTS) {
      if (Math.abs(shown[key][0] - state.points[key][0]) > pixel || Math.abs(shown[key][1] - state.points[key][1]) > pixel) throw new Error(`${name} reabriu a mais de 1 px do ponto gravado`);
    }
    await shot('a-reaberto-arte');
    return 'versão, ficha aprovada, conceito, vistas e os seis marcos no mesmo lugar depois do reinício';
  });

  await sleep(200);
  return state;
}
