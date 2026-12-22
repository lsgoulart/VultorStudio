// Apoio de desenvolvimento: abre o executável de uso em pasta descartável e roda um roteiro curto
// de exploração, imprimindo os nomes acessíveis da tela. Não faz parte da verificação.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';
import { launchNative } from './native.mjs';

const appDir = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const script = process.argv[2];
if (!script) {
  console.error('Uso: node scripts/lib/explore.mjs <roteiro.mjs> [pasta de capturas]');
  process.exit(1);
}
const shots = process.argv[3] ? resolve(process.argv[3]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const sandbox = mkdtempSync(join(tmpdir(), 'VultorStudio exploração '));
const app = await launchNative({ exe: join(appDir, 'src-tauri', 'target', 'release', 'vultorstudio.exe'), port: 9351, dataDir: join(sandbox, 'dados'), env: { VULTOR_EXPORT_DIR: join(sandbox, 'export'), ...JSON.parse(process.env.VS_EXPLORE_ENV ?? '{}') }, timeoutMs: 45000 });
const page = app.page;
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
const helpers = {
  page,
  shot: async (name) => shots && page.screenshot({ path: join(shots, `${name}.png`), animations: 'disabled' }),
  read: (command, payload) => page.evaluate(([c, p]) => window.__TAURI_INTERNALS__.invoke('studio', { command: c, payload: p }), [command, payload]),
  /** Nomes acessíveis dos controles visíveis dentro de um seletor. */
  controls: (selector = 'main.content') =>
    page.locator(selector).first().evaluate((root) => {
      const out = [];
      const name = (el) => (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || el.innerText || el.getAttribute('title') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 90);
      for (const el of root.querySelectorAll('button, a[href], input, select, textarea, [role=tab], [role=radio], [role=slider], [role=dialog], h1, h2, h3, [role=status], [role=alert], [data-testid]')) {
        if (el.offsetParent === null && el.getAttribute('role') !== 'dialog') continue;
        const role = el.getAttribute('role') || el.tagName.toLowerCase() + (el.type ? `:${el.type}` : '');
        const flags = [el.disabled ? 'disabled' : '', el.getAttribute('aria-disabled') === 'true' ? 'aria-disabled' : '', el.getAttribute('aria-pressed') ? `pressed=${el.getAttribute('aria-pressed')}` : '', el.dataset.testid ? `testid=${el.dataset.testid}` : ''].filter(Boolean).join(' ');
        out.push(`${role} | ${name(el)}${flags ? ` | ${flags}` : ''}`);
      }
      return out;
    }),
};
try {
  const mod = await import(pathToFileURL(resolve(script)).href);
  await mod.default(helpers);
} catch (error) {
  console.log('ROTEIRO FALHOU:', String(error?.message ?? error).split('\n').slice(0, 8).join('\n'));
  if (shots) await page.screenshot({ path: join(shots, 'falha.png') }).catch(() => {});
} finally {
  if (errors.length) console.log('ERROS DE CONSOLE:', errors.slice(0, 8).join(' | '));
  await app.close();
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
}
