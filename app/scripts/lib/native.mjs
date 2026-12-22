// Abre o executavel nativo e anexa o Playwright por CDP (WebView2).
// Nao baixa navegador nem driver. O processo aberto aqui e encerrado por quem chamou.
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "@playwright/test";

/**
 * @param {{ exe: string, port?: number, dataDir?: string, env?: Record<string,string>, timeoutMs?: number }} options
 */
export async function launchNative(options) {
  const port = options.port ?? 9333;
  const env = {
    ...process.env,
    ...(options.env ?? {}),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  };
  if (options.dataDir) env.VULTOR_DATA_DIR = options.dataDir;
  const child = spawn(options.exe, [], { env, stdio: "ignore", windowsHide: false });
  let exited = false;
  child.on("exit", () => {
    exited = true;
  });
  const deadline = Date.now() + (options.timeoutMs ?? 30000);
  let browser = null;
  while (Date.now() < deadline && !exited) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        break;
      }
    } catch {
      // ainda subindo
    }
    await sleep(250);
  }
  if (!browser) {
    if (!exited) child.kill();
    throw new Error(exited ? "o aplicativo encerrou antes de aceitar conexao" : "CDP nao respondeu no prazo");
  }
  let page = null;
  while (Date.now() < deadline) {
    page = browser.contexts().flatMap((c) => c.pages()).find((p) => !p.url().startsWith("devtools://"));
    if (page) break;
    await sleep(200);
  }
  if (!page) {
    child.kill();
    throw new Error("nenhuma pagina encontrada no WebView2");
  }
  return {
    child,
    browser,
    page,
    pid: child.pid,
    /** Fecha a conexao e encerra somente o processo aberto aqui. */
    async close() {
      try {
        await browser.close();
      } catch {
        // conexao ja encerrada
      }
      if (!exited) {
        child.kill();
        for (let i = 0; i < 40 && !exited; i++) await sleep(100);
      }
    },
    /** Encerra abruptamente, para testes de queda. */
    killHard() {
      if (!exited) child.kill("SIGKILL");
    },
    hasExited: () => exited,
  };
}
