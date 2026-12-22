import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

/**
 * Testes de interface com a ponte de teste (VITE_BRIDGE=mock) no servidor de desenvolvimento do Vite.
 * Usa o Edge instalado no Windows: nenhum navegador é baixado.
 * Ferramenta de teste de tela; não é evidência de integração com o núcleo nativo.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, '../..');
const kitDir = path.resolve(appDir, '..');

/** Porta vinda do ambiente só vale se for um inteiro entre 1024 e 65535. */
function portFrom(value: string | undefined, fallback: number): number {
  const port = Number(value);
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : fallback;
}

/**
 * Duas execuções ao mesmo tempo não colidem quando cada uma define as próprias portas e etiqueta:
 * `VS_E2E_PORT` (aplicativo), `VS_E2E_REF_PORT` (protótipo de referência) e `VS_E2E_TAG`
 * (sufixo da pasta de rastros e do cache do Vite). Sem variáveis, valem os padrões abaixo.
 */
export const APP_PORT = portFrom(process.env.VS_E2E_PORT, 5183);
export const REFERENCE_PORT = portFrom(process.env.VS_E2E_REF_PORT, 5184);
export const RUN_TAG = (process.env.VS_E2E_TAG ?? '').replace(/[^A-Za-z0-9_-]/g, '');
export const REFERENCE_URL = `http://127.0.0.1:${REFERENCE_PORT}`;
/** Evidências visuais desta execução. */
export const EVIDENCE_DIR = path.join(kitDir, 'reports', 'runs', '20261222-a', 'ui');

/** Testes marcados com @viewports rodam nas quatro larguras; os demais só em 1440×900. */
const allViewports = /@viewports/;

export default defineConfig({
  testDir: './specs',
  outputDir: path.join(appDir, RUN_TAG ? `test-results-${RUN_TAG}` : 'test-results'),
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [['list']],
  timeout: 45_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    channel: 'msedge',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    colorScheme: 'dark',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: '1440x900', use: { viewport: { width: 1440, height: 900 } } },
    { name: '1280x720', grep: allViewports, use: { viewport: { width: 1280, height: 720 } } },
    { name: '1024x768', grep: allViewports, use: { viewport: { width: 1024, height: 768 } } },
    { name: '390x844', grep: allViewports, use: { viewport: { width: 390, height: 844 } } },
  ],
  webServer: [
    {
      command: `npx vite --host 127.0.0.1 --port ${APP_PORT} --strictPort`,
      cwd: appDir,
      // VS_E2E_SERVER desliga a recarga a quente e separa o cache do Vite (ver vite.config.ts).
      env: { VITE_BRIDGE: 'mock', VS_E2E_SERVER: '1', VS_E2E_TAG: RUN_TAG },
      url: `http://127.0.0.1:${APP_PORT}/`,
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      // Protótipo aprovado, servido como está para as capturas de referência.
      command: `node scripts/serve-static.mjs "${path.join(kitDir, 'prototype')}" ${REFERENCE_PORT}`,
      cwd: appDir,
      url: `${REFERENCE_URL}/index.html`,
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
