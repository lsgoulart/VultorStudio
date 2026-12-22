import { expect, type Page } from '@playwright/test';
import type { CommandName, Commands, SubmitResult } from '../../../src/bridge/types';
import type { MockHooks } from '../mock/bridge';

/** Abre o aplicativo na lista de projetos, com a ponte de teste limpa (cada teste tem contexto novo). */
export async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Projetos' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__vultorMock?.sentinel)).toBe('__VULTOR_MOCK_BRIDGE__');
}

/** Executa um comando direto na ponte de teste, para preparar o cenário sem passar pela tela. */
export function mockRun<K extends CommandName>(page: Page, command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']> {
  return page.evaluate(([c, p]) => (window.__vultorMock as MockHooks).run(c as never, p as never), [command, payload] as const) as Promise<Commands[K]['out']>;
}

/** Cria um projeto pela ponte e devolve o id. */
export async function seedProject(page: Page, name: string, example = false): Promise<string> {
  const project = await mockRun(page, 'create_project', { requestId: crypto.randomUUID(), name, example });
  return project.id;
}

/**
 * Abre uma área do projeto pela rota e espera o conteúdo estar pronto.
 * Trocar só o hash não recarrega a página e a rota carrega sob demanda: a navegação só terminou
 * quando a moldura do projeto marca a área como página atual.
 */
export async function gotoArea(page: Page, projectId: string, area: string): Promise<void> {
  await page.goto(`/#/p/${projectId}/${area}`);
  const name = area.split(/[/?]/)[0] ?? area;
  await expect(page.locator(`nav[aria-label="Áreas do projeto"] a[aria-current="page"][href="#/p/${projectId}/${name}"]`)).toHaveCount(1);
  await expect(page.locator('main.content')).toBeVisible();
  await expect(page.getByText('Abrindo o projeto…')).toHaveCount(0);
}

/** Chamadas que a ponte recebeu para um comando. */
export function callsTo(page: Page, command: CommandName): Promise<{ command: string; requestId: string | null }[]> {
  return page.evaluate((c) => (window.__vultorMock as MockHooks).callsTo(c as never), command);
}

/** Acelera os trabalhos simulados (0 = quase imediato). */
export async function setMockSpeed(page: Page, speed: number): Promise<void> {
  await page.evaluate((s) => {
    (window.__vultorMock as MockHooks).controls.speed = s;
  }, speed);
}

/** Força o resultado do próximo trabalho simulado: QA reprova, o passo falha ou a cópia da exportação falha. */
export async function setNextOutcome(page: Page, outcome: 'qa_fail' | 'job_fail' | 'export_fail'): Promise<void> {
  await page.evaluate((o) => {
    (window.__vultorMock as MockHooks).controls.nextOutcome = o;
  }, outcome);
}

/** Envia uma mensagem ao Gestor direto pela ponte, para montar cenário. */
export function sendByBridge(page: Page, projectId: string, text: string, assetId: string | null = null): Promise<SubmitResult> {
  return mockRun(page, 'submit_message', { requestId: crypto.randomUUID(), projectId, text, attachmentIds: [], assetId });
}

/** Espera a fila simulada do projeto esvaziar (todos os passos terminaram). */
export async function waitForIdle(page: Page, projectId: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const jobs = (window.__vultorMock as MockHooks).state.projects[id]?.jobs;
        return jobs ? jobs.filter((job) => job.status === 'queued' || job.status === 'running').length : -1;
      }, projectId),
    )
    .toBe(0);
}

/** Id da versão que espera a revisão do diretor no projeto, ou null. */
export function revisionInReview(page: Page, projectId: string): Promise<string | null> {
  return page.evaluate((id) => {
    const works = (window.__vultorMock as MockHooks).state.projects[id]?.works ?? [];
    return works.find((work) => work.state === 'in_review' && work.currentRevisionId)?.currentRevisionId ?? null;
  }, projectId);
}

/** PNG válido desenhado na própria página, com tamanho e cor escolhidos pelo teste. */
export async function testPng(page: Page, width: number, height: number, color: string): Promise<Buffer> {
  const base64 = await page.evaluate(
    ([w, h, c]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d');
      if (g) {
        g.fillStyle = c;
        g.fillRect(0, 0, w, h);
      }
      return canvas.toDataURL('image/png').split(',')[1] ?? '';
    },
    [width, height, color] as const,
  );
  return Buffer.from(base64, 'base64');
}
