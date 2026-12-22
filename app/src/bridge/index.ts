/**
 * Ponto único de acesso ao núcleo. A implementação vem do alias `@bridge-impl`:
 * `src/bridge/tauri.ts` na build e no `tauri dev`; a ponte de teste (fora de `src/`) só no
 * servidor de desenvolvimento dos testes de interface.
 */
import impl from '@bridge-impl';
import type { Bridge } from './types';

export const bridge: Bridge = impl;

export * from './errors';
export type * from './types';
