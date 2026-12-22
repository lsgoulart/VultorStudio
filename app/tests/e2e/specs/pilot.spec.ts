import { expect, test, type Page } from '@playwright/test';
import type { PilotRun } from '../../../src/bridge/types';
import { callsTo, gotoArea, mockRun, openApp, seedProject, sendByBridge, setMockSpeed, setNextOutcome, waitForIdle } from '../support/app';
import type { MockHooks } from '../mock/bridge';

/**
 * R12 e P01 · piloto e diário, com a ponte de teste: cronômetro de atenção, sessões com rótulo de teste,
 * redução por par e mediana conforme docs/PILOT.md, pares inválidos com o motivo e exportação em CSV.
 * O cálculo é do núcleo (aqui, da ponte de teste); a tela só mostra o que recebe.
 */
type RunInput = Omit<PilotRun, 'id' | 'createdAt'>;

function run(patch: Partial<RunInput>): RunInput {
  return {
    pairId: '1',
    mode: 'direto',
    order: 'A/B',
    sourceHash: '',
    briefId: '',
    model: '',
    toolVersion: '',
    attempts: 1,
    activeSeconds: null,
    elapsedSeconds: null,
    costValue: null,
    costUnit: '',
    qa: '',
    creativeVerdict: '',
    originalUnchanged: null,
    notes: '',
    synthetic: false,
    ...patch,
  };
}

async function seedRun(page: Page, projectId: string, patch: Partial<RunInput>): Promise<void> {
  await mockRun(page, 'save_pilot_run', { requestId: crypto.randomUUID(), projectId, run: { ...run(patch), id: null } });
}

async function openPilot(page: Page, name: string, example = false): Promise<string> {
  await openApp(page);
  const projectId = await seedProject(page, name, example);
  await gotoArea(page, projectId, 'piloto');
  await expect(page.getByRole('heading', { level: 1, name: 'Piloto e diário' })).toBeVisible();
  return projectId;
}

const sessions = (page: Page) => page.getByRole('list', { name: 'Sessões do piloto' }).getByRole('listitem');
const pairRows = (page: Page) => page.getByRole('region', { name: 'Pares' }).locator('tbody tr');
const result = (page: Page) => page.getByRole('region', { name: 'Resultado dos pares' });

test.describe('R12 · piloto e diário', () => {
  test('P01: seis sessões sintéticas pelo formulário, redução por par, mediana e CSV com rótulo de teste', async ({ page }) => {
    await openPilot(page, 'Projeto do piloto');
    await expect(page.getByText('Nenhuma sessão registrada neste projeto.')).toBeVisible();
    await expect(result(page)).toContainText('Mediana da redução: sem pares válidos');
    await expect(result(page)).toContainText('Sem sessões registradas.');

    // Exemplo de docs/PILOT.md: 10→7, 10→6 e 10→9 minutos, com a ordem alternada A/B, B/A, A/B.
    const plan = [
      { pair: '1', mode: 'direto', order: 'A/B', active: 600, total: 900 },
      { pair: '1', mode: 'estudio', order: 'A/B', active: 420, total: 1500 },
      { pair: '2', mode: 'direto', order: 'B/A', active: 600, total: 840 },
      { pair: '2', mode: 'estudio', order: 'B/A', active: 360, total: 1320 },
      { pair: '3', mode: 'direto', order: 'A/B', active: 600, total: 780 },
      { pair: '3', mode: 'estudio', order: 'A/B', active: 540, total: 1260 },
    ];
    const form = page.locator('#pilot-form');
    for (const [index, session] of plan.entries()) {
      await form.locator('#pilot-pair').fill(session.pair);
      await form.getByLabel('Modo').selectOption(session.mode);
      await form.getByLabel('Ordem').selectOption(session.order);
      await form.getByLabel('Tempo ativo (s)').fill(String(session.active));
      await form.getByLabel('Tempo total (s)').fill(String(session.total));
      await form.getByLabel('Identificador do pedido').fill(`pedido-${session.pair}`);
      await form.getByRole('checkbox', { name: /^Sessão sintética \(teste\)/ }).check();
      await form.getByRole('button', { name: 'Registrar sessão' }).click();
      await expect(sessions(page)).toHaveCount(index + 1);
      // O formulário volta em branco para a próxima sessão.
      await expect(form.locator('#pilot-pair')).toHaveValue('');
    }
    expect(await callsTo(page, 'save_pilot_run')).toHaveLength(6);

    // Redução por par = 100 × (direto − estúdio) ÷ direto, com o tempo ativo.
    await expect(pairRows(page)).toHaveCount(3);
    await expect(pairRows(page).nth(0)).toHaveText(/^\s*1\s*10:00 \(600 s\)\s*7:00 \(420 s\)\s*30,0%\s*Válido\s*$/);
    await expect(pairRows(page).nth(1)).toHaveText(/^\s*2\s*10:00 \(600 s\)\s*6:00 \(360 s\)\s*40,0%\s*Válido\s*$/);
    await expect(pairRows(page).nth(2)).toHaveText(/^\s*3\s*10:00 \(600 s\)\s*9:00 \(540 s\)\s*10,0%\s*Válido\s*$/);
    // Mediana de 30, 40 e 10 = 30. A média seria 26,7 e não aparece em lugar nenhum.
    await expect(result(page)).toContainText('Mediana da redução: 30,0%');
    await expect(page.locator('main.content')).not.toContainText('26,7');
    await expect(result(page)).toContainText('A redução de cada par usa o tempo ativo: 100 × (direto − estúdio) ÷ direto. O resumo usa a mediana, nunca a média.');

    // Toda sessão sintética leva o rótulo de teste, e o resumo avisa que não há conclusão de eficácia.
    await expect(sessions(page).getByText('Sintética (teste)', { exact: true })).toHaveCount(6);
    await expect(result(page).getByRole('note')).toHaveText('Há sessões sintéticas (teste). Dados sintéticos não sustentam nenhuma conclusão de eficácia.');
    await expect(result(page)).toContainText('Resumo calculado com sessões marcadas como teste.');
    // Custo não informado fica como desconhecido, nunca zero.
    await expect(sessions(page).getByText('desconhecido', { exact: true })).toHaveCount(6);
    await expect(sessions(page).first()).toContainText('Par 1 · Direto');
    await expect(sessions(page).first()).toContainText('10:00 (600 s)');
    await expect(sessions(page).first()).toContainText('15:00 (900 s)');

    const runs = page.getByRole('region', { name: /^Sessões/ });
    await runs.getByRole('button', { name: 'Exportar CSV do piloto', exact: true }).click();
    await expect(runs.getByRole('status')).toHaveText('CSV salvo em Pasta do projeto\\relatórios\\piloto.csv · 6 linha(s).');
    await runs.getByRole('button', { name: 'Exportar CSV do piloto em outra pasta' }).click();
    await expect(runs.getByRole('status')).toHaveText('CSV salvo em Pasta de teste\\Relatórios\\piloto.csv · 6 linha(s).');
    expect(await callsTo(page, 'export_pilot_csv')).toHaveLength(2);
  });

  test('par inválido mostra o motivo; editar e excluir recalculam os pares', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de pares');
    await seedRun(page, projectId, { pairId: '4', mode: 'direto', activeSeconds: 600, elapsedSeconds: 700, costValue: 1.5, costUnit: 'R$', qa: 'aprovado', creativeVerdict: 'empate', originalUnchanged: true, notes: 'Sessão real de aquecimento.' });
    await gotoArea(page, projectId, 'piloto');

    // Só o modo direto: o par não entra na mediana e diz por quê.
    await expect(pairRows(page)).toHaveCount(1);
    await expect(pairRows(page).first()).toContainText('Inválido');
    await expect(pairRows(page).first()).toContainText('Falta a sessão do modo estúdio.');
    await expect(pairRows(page).first().locator('td').nth(3)).toHaveText('—');
    await expect(result(page)).toContainText('Mediana da redução: sem pares válidos');
    // Sessão real não leva rótulo de teste nem o aviso de dados sintéticos.
    await expect(page.getByText('Sintética (teste)', { exact: true })).toHaveCount(0);
    await expect(result(page).getByRole('note')).toHaveCount(0);
    await expect(result(page)).toContainText('Com menos de três pares válidos o piloto ainda não dá sinal.');
    const direct = sessions(page).filter({ hasText: 'Par 4 · Direto' });
    await expect(direct).toContainText('1,50 R$');
    await expect(direct).toContainText('aprovado');
    await expect(direct).toContainText('empate');
    await expect(direct).toContainText('Sessão real de aquecimento.');

    // Sem o par, o botão explica o que falta e nada é enviado.
    const form = page.locator('#pilot-form');
    const submit = form.getByRole('button', { name: /^Registrar sessão/ });
    await expect(submit).toHaveAttribute('aria-disabled', 'true');
    await expect(submit).toHaveAccessibleDescription('Informe o par desta sessão.');
    await submit.click({ force: true });
    expect(await callsTo(page, 'save_pilot_run')).toHaveLength(1);

    // Sessão do estúdio sem tempo ativo: par inválido por dado ausente.
    await form.locator('#pilot-pair').fill('4');
    await form.getByLabel('Modo').selectOption('estudio');
    await submit.click();
    await expect(sessions(page)).toHaveCount(2);
    await expect(pairRows(page).first()).toContainText('Tempo ativo ausente em uma das sessões.');

    // Editar preenche o formulário com a sessão e salva na mesma linha.
    await page.getByRole('button', { name: 'Editar a sessão Estúdio do par 4' }).click();
    await expect(page.getByRole('heading', { name: 'Editar sessão' })).toBeVisible();
    await expect(form.locator('#pilot-pair')).toHaveValue('4');
    await expect(form.locator('#pilot-pair')).toBeFocused();
    await form.getByLabel('Tempo ativo (s)').fill('300');
    await form.getByRole('button', { name: 'Salvar sessão' }).click();
    await expect(page.getByRole('heading', { name: 'Registrar sessão' })).toBeVisible();
    await expect(sessions(page)).toHaveCount(2);
    await expect(pairRows(page).first()).toContainText('50,0%');
    await expect(pairRows(page).first()).toContainText('Válido');
    await expect(result(page)).toContainText('Mediana da redução: 50,0%');

    // Cancelar a edição não altera a sessão.
    await page.getByRole('button', { name: 'Editar a sessão Direto do par 4' }).click();
    await form.getByLabel('Tempo ativo (s)').fill('0');
    await form.getByRole('button', { name: 'Cancelar edição' }).click();
    await expect(form.locator('#pilot-pair')).toHaveValue('');
    await expect(pairRows(page).first()).toContainText('50,0%');

    // Tempo direto igual a zero invalida o par.
    await page.getByRole('button', { name: 'Editar a sessão Direto do par 4' }).click();
    await form.getByLabel('Tempo ativo (s)').fill('0');
    await form.getByRole('button', { name: 'Salvar sessão' }).click();
    await expect(pairRows(page).first()).toContainText('Tempo ativo do modo direto igual a zero.');
    await expect(result(page)).toContainText('Mediana da redução: sem pares válidos');

    // Excluir pede confirmação e recalcula.
    await page.getByRole('button', { name: 'Excluir a sessão Direto do par 4' }).click();
    const dialog = page.getByRole('dialog', { name: 'Excluir sessão' });
    await expect(dialog).toContainText('A sessão direta do par 4 sai do piloto e do próximo CSV. Os pares são recalculados.');
    await dialog.getByRole('button', { name: 'Excluir' }).click();
    await expect(dialog).toBeHidden();
    await expect(sessions(page)).toHaveCount(1);
    await expect(pairRows(page).first()).toContainText('Falta a sessão do modo direto.');
    expect(await callsTo(page, 'delete_pilot_run')).toHaveLength(1);

    // Duas sessões do mesmo modo no mesmo par também invalidam.
    await seedRun(page, projectId, { pairId: '4', mode: 'estudio', activeSeconds: 200 });
    await expect(sessions(page)).toHaveCount(2);
    await expect(pairRows(page).first()).toContainText('Há mais de uma sessão do mesmo modo neste par.');
  });

  test('cronômetro conta só a atenção ativa e preenche a sessão ao encerrar', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-22T09:00:00') });
    const projectId = await openPilot(page, 'Projeto do cronômetro');
    const watch = page.getByRole('region', { name: 'Cronômetro de atenção' });
    const timer = watch.getByRole('timer', { name: 'Tempo de atenção ativa' });
    await expect(timer).toHaveText('0:00');
    await expect(watch.getByRole('status')).toHaveText('Parado · tempo total 0:00');

    // Com o relógio do teste parado, cada avanço é exato.
    await page.clock.pauseAt(new Date('2026-12-22T10:00:00'));
    await watch.getByRole('button', { name: 'Iniciar' }).click();
    await page.clock.runFor(125_000);
    await expect(timer).toHaveText('2:05');
    await expect(watch.getByRole('status')).toHaveText('Contando atenção ativa · tempo total 2:05');

    // Pausa (espera de render): só o tempo total anda.
    await watch.getByRole('button', { name: 'Pausar' }).click();
    await page.clock.runFor(60_000);
    await expect(timer).toHaveText('2:05');
    await expect(watch.getByRole('status')).toHaveText('Pausado (a espera conta só no tempo total) · tempo total 3:05');

    // O cronômetro continua valendo depois de visitar outra área do projeto.
    await gotoArea(page, projectId, 'mapa');
    await gotoArea(page, projectId, 'piloto');
    await expect(timer).toHaveText('2:05');

    await watch.getByRole('button', { name: 'Retomar' }).click();
    await page.clock.runFor(30_000);
    await expect(timer).toHaveText('2:35');
    await watch.getByRole('button', { name: 'Encerrar e preencher a sessão' }).click();
    await expect(watch.getByRole('status')).toHaveText('Encerrado · tempo total 3:35');
    await page.clock.runFor(10_000);
    await expect(timer).toHaveText('2:35');

    const form = page.locator('#pilot-form');
    await expect(form.getByLabel('Tempo ativo (s)')).toHaveValue('155');
    await expect(form.getByLabel('Tempo total (s)')).toHaveValue('215');

    // Registrar a sessão medida, já com o relógio andando de novo.
    await page.clock.resume();
    await form.locator('#pilot-pair').fill('9');
    await form.getByRole('checkbox', { name: /^Sessão sintética \(teste\)/ }).check();
    await form.getByRole('button', { name: 'Registrar sessão' }).click();
    const session = sessions(page).filter({ hasText: 'Par 9 · Estúdio' });
    await expect(session).toContainText('2:35 (155 s)');
    await expect(session).toContainText('3:35 (215 s)');
    await expect(session.getByText('Sintética (teste)', { exact: true })).toBeVisible();

    await watch.getByRole('button', { name: 'Zerar' }).click();
    await expect(timer).toHaveText('0:00');
    await expect(watch.getByRole('status')).toHaveText('Parado · tempo total 0:00');
  });

  test('diário lista cada passo com tentativa, resultado, duração e erro, e exporta em CSV', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto do diário', true);
    await setMockSpeed(page, 0);
    await setNextOutcome(page, 'job_fail');
    await sendByBridge(page, projectId, '@Modelagem reduza o estilingue em 10% mantendo a empunhadura na mão');
    await waitForIdle(page, projectId);
    await gotoArea(page, projectId, 'piloto');

    const journal = page.getByRole('region', { name: /^Diário do projeto/ });
    await expect(journal.getByRole('heading', { level: 2 })).toHaveText(/Diário do projeto\s*4/);
    const rows = journal.locator('tbody tr');
    await expect(rows).toHaveCount(4);
    // O mais recente vem primeiro: o passo que falhou, com o código do erro.
    await expect(rows.first()).toContainText('Falhou');
    await expect(rows.first().locator('code')).toHaveText('worker_failed');
    await expect(rows.nth(1)).toContainText('Concluído');
    await expect(rows.filter({ hasText: 'Renderizar vistas' })).toContainText('9 vistas');
    await expect(rows.filter({ hasText: 'Renderizar vistas' })).toContainText('5,4 s');

    await journal.getByRole('button', { name: 'Exportar CSV do diário', exact: true }).click();
    await expect(journal.getByRole('status')).toHaveText('CSV salvo em Pasta do projeto\\relatórios\\diario.csv · 4 linha(s).');
    await journal.getByRole('button', { name: 'Exportar CSV do diário em outra pasta' }).click();
    await expect(journal.getByRole('status')).toHaveText('CSV salvo em Pasta de teste\\Relatórios\\diario.csv · 4 linha(s).');
  });

  test('diário longo mostra os 30 passos mais recentes e abre todos a pedido', async ({ page }) => {
    await openApp(page);
    const projectId = await seedProject(page, 'Projeto de diário longo', true);
    await page.evaluate((id) => {
      const journal = (window.__vultorMock as MockHooks).state.projects[id]?.journal;
      const sample = journal?.[0];
      if (!journal || !sample) return;
      for (let extra = 0; extra < 35; extra += 1) journal.push({ ...sample, id: journal.length + 1, step: `Passo extra ${extra + 1}` });
    }, projectId);
    await gotoArea(page, projectId, 'piloto');

    const journal = page.getByRole('region', { name: /^Diário do projeto/ });
    const rows = journal.locator('tbody tr');
    await expect(rows).toHaveCount(30);
    await expect(rows.first()).toContainText('Passo extra 35');
    await journal.getByRole('button', { name: 'Mostrar todos os 38 passos' }).click();
    await expect(rows).toHaveCount(38);
    await journal.getByRole('button', { name: 'Mostrar só os 30 mais recentes' }).click();
    await expect(rows).toHaveCount(30);
  });

  test('projeto sem dados: estados vazios e exportação recusada com explicação', async ({ page }) => {
    await openPilot(page, 'Projeto sem piloto');
    await expect(page.getByText('Nenhum par ainda. Registre uma sessão no modo direto e outra no modo estúdio com o mesmo identificador de par.')).toBeVisible();
    await expect(page.getByText('O diário está vazio. Cada passo executado neste projeto aparece aqui com tentativa, resultado, duração e erro.')).toBeVisible();

    await page.getByRole('button', { name: 'Exportar CSV do piloto', exact: true }).click();
    await expect(page.getByText('Não há sessões do piloto para exportar.')).toBeVisible();
    await page.getByRole('button', { name: 'Exportar CSV do diário', exact: true }).click();
    await expect(page.getByText('O diário deste projeto ainda está vazio.')).toBeVisible();
    await expect(page.locator('main.content').getByText(/CSV salvo em/)).toHaveCount(0);
  });
});
