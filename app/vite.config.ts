import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { defineConfig, type Plugin } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';

const host = process.env.TAURI_DEV_HOST;
const at = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/**
 * A build de uso não leva nenhuma URL remota (conferido por `scripts/verify-dist.mjs`).
 * As bibliotecas embutem duas referências de documentação que nunca são abertas pelo app:
 * o prefixo de erros do Vue e o endereço no cabeçalho de licença do Tailwind.
 * Aqui só o esquema `https://` é removido; o texto de atribuição continua.
 */
const DOC_URLS: [from: string, to: string][] = [
  ['https://vuejs.org/error-reference/', 'vuejs.org/error-reference/'],
  ['https://tailwindcss.com', 'tailwindcss.com'],
];

function stripDocUrls(): Plugin {
  const clean = (text: string) => DOC_URLS.reduce((out, [from, to]) => out.replaceAll(from, to), text);
  return {
    name: 'vultor:strip-doc-urls',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') {
          item.code = clean(item.code);
        } else if (typeof item.source === 'string') {
          item.source = clean(item.source);
        } else if (/\.(css|html|js)$/.test(item.fileName)) {
          item.source = new TextEncoder().encode(clean(new TextDecoder().decode(item.source)));
        }
      }
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ command }) => {
  // A ponte de teste vive fora de `src/` e só entra pelo alias abaixo, no servidor de desenvolvimento.
  const useTestBridge = process.env.VITE_BRIDGE === 'mock';
  if (useTestBridge && command === 'build') {
    throw new Error('VITE_BRIDGE=mock só vale no servidor de desenvolvimento dos testes. A build usa sempre a ponte Tauri.');
  }

  // Servidor iniciado pelos testes de tela (tests/e2e/playwright.config.ts): sem recarga a quente, para que
  // um arquivo salvo durante a execução não recarregue uma página em teste, e com cache próprio, para que
  // execuções paralelas não disputem a mesma pasta.
  const e2eServer = command === 'serve' && process.env.VS_E2E_SERVER === '1';
  const e2eTag = (process.env.VS_E2E_TAG ?? '').replace(/[^A-Za-z0-9_-]/g, '');

  return {
    cacheDir: e2eServer ? `node_modules/.vite-e2e${e2eTag ? `-${e2eTag}` : ''}` : undefined,
    plugins: [vue(), tailwindcss(), stripDocUrls()],
    resolve: {
      alias: {
        '@': at('./src'),
        '@bridge-impl': useTestBridge ? at('./tests/e2e/mock/bridge.ts') : at('./src/bridge/tauri.ts'),
      },
    },

    // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
    //
    // 1. prevent Vite from obscuring rust errors
    clearScreen: false,
    // 2. tauri expects a fixed port, fail if that port is not available
    server: {
      port: 1420,
      strictPort: true,
      host: host || '127.0.0.1',
      hmr: e2eServer
        ? false
        : host
          ? {
              protocol: 'ws',
              host,
              port: 1421,
            }
          : undefined,
      watch: {
        // 3. tell Vite to ignore watching `src-tauri`
        ignored: ['**/src-tauri/**'],
      },
    },
    build: {
      target: 'es2022',
      sourcemap: false,
    },
  };
});
