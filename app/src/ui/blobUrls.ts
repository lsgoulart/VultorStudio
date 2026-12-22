/**
 * Ciclo de vida das URLs `blob:` de imagens do projeto.
 * Os bytes vêm só de `bridge.blob` (decodificados pelo núcleo). Como o digest é o conteúdo,
 * a mesma chave pode ser reutilizada com segurança. Cada uso conta uma referência; a URL é
 * revogada pouco depois de o último uso sair da tela.
 */
import { bridge } from '@/bridge';
import type { Digest } from '@/bridge/types';

interface Entry {
  promise: Promise<string>;
  url: string | null;
  refs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const GRACE_MS = 20_000;
const cache = new Map<string, Entry>();

function keyOf(projectId: string, digest: Digest, maxSide: number): string {
  return `${projectId}:${digest}:${maxSide}`;
}

/** Reserva a URL. Quem chama precisa devolver com `releaseBlobUrl` usando os mesmos argumentos. */
export function acquireBlobUrl(projectId: string, digest: Digest, maxSide = 0): Promise<string> {
  const key = keyOf(projectId, digest, maxSide);
  let entry = cache.get(key);
  if (!entry) {
    const created: Entry = {
      url: null,
      refs: 0,
      timer: null,
      promise: bridge.blob(projectId, digest, maxSide).then((blob) => {
        created.url = URL.createObjectURL(blob);
        return created.url;
      }),
    };
    created.promise.catch(() => {
      // Falha não fica em cache: a próxima tentativa refaz a leitura.
      if (cache.get(key) === created) cache.delete(key);
    });
    cache.set(key, created);
    entry = created;
  }
  entry.refs += 1;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  return entry.promise;
}

export function releaseBlobUrl(projectId: string, digest: Digest, maxSide = 0): void {
  const key = keyOf(projectId, digest, maxSide);
  const entry = cache.get(key);
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  if (entry.refs > 0 || entry.timer) return;
  entry.timer = setTimeout(() => {
    if (entry.refs > 0) return;
    if (entry.url) URL.revokeObjectURL(entry.url);
    if (cache.get(key) === entry) cache.delete(key);
  }, GRACE_MS);
}

/** Revoga tudo. Usado ao fechar um projeto. */
export function revokeAllBlobUrls(): void {
  for (const entry of cache.values()) {
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.url) URL.revokeObjectURL(entry.url);
  }
  cache.clear();
}

export function blobCacheSize(): number {
  return cache.size;
}
