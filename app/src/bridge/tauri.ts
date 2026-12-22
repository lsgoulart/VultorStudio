/**
 * Ponte de produção: fala só com os comandos `studio*` do núcleo Rust e com o evento `studio:change`.
 * Nenhuma outra API do Tauri é usada pela interface.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { toStudioError } from './errors';
import type { Bridge, ChangeEvent, CommandName, Commands, Digest, PickPurpose, Selection } from './types';

function sniffImageMime(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return 'application/octet-stream';
}

async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw toStudioError(error);
  }
}

const tauriBridge: Bridge = {
  call<K extends CommandName>(command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']> {
    return guarded(() => invoke<Commands[K]['out']>('studio', { command, payload }));
  },

  async blob(projectId: string, digest: Digest, maxSide = 0): Promise<Blob> {
    const raw = await guarded(() => invoke<ArrayBuffer | number[]>('studio_blob', { projectId, digest, maxSide }));
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : Uint8Array.from(raw);
    return new Blob([bytes], { type: sniffImageMime(bytes) });
  },

  pick(purpose: PickPurpose): Promise<Selection | null> {
    return guarded(() => invoke<Selection | null>('studio_pick', { purpose }));
  },

  async reveal(projectId: string, exportId: string): Promise<void> {
    await guarded(() => invoke<void>('studio_reveal', { projectId, exportId }));
  },

  async onChange(handler: (event: ChangeEvent) => void): Promise<() => void> {
    const unlisten = await guarded(() => listen<ChangeEvent>('studio:change', (event) => handler(event.payload)));
    return unlisten;
  },
};

export default tauriBridge;
