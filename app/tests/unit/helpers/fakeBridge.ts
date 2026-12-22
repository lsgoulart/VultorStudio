/**
 * Dublê da ponte para testes de unidade. Entra pelo alias `@bridge-impl` no vitest.config.ts.
 * Registra chamadas, responde com o que o teste programar e permite emitir `studio:change`.
 */
import type { Bridge, ChangeEvent, CommandName, Commands, Digest, PickPurpose, Selection } from '@/bridge/types';

export interface CallRecord {
  command: CommandName;
  payload: Record<string, unknown>;
}

type Handler<K extends CommandName> = (payload: Commands[K]['in']) => Commands[K]['out'] | Promise<Commands[K]['out']>;

class FakeBridge implements Bridge {
  calls: CallRecord[] = [];
  blobRequests: { projectId: string; digest: Digest; maxSide: number }[] = [];
  pickRequests: PickPurpose[] = [];
  revealRequests: { projectId: string; exportId: string }[] = [];
  nextPick: Selection | null = null;
  blobFails = false;
  private handlers = new Map<string, Handler<CommandName>>();
  private listeners = new Set<(event: ChangeEvent) => void>();

  /** Programa a resposta de um comando. Lançar dentro do handler rejeita a chamada. */
  on<K extends CommandName>(command: K, handler: Handler<K>): void {
    this.handlers.set(command, handler as unknown as Handler<CommandName>);
  }

  reset(): void {
    this.calls = [];
    this.blobRequests = [];
    this.pickRequests = [];
    this.revealRequests = [];
    this.nextPick = null;
    this.blobFails = false;
    this.handlers.clear();
    this.listeners.clear();
  }

  emit(event: ChangeEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }

  callsTo(command: CommandName): CallRecord[] {
    return this.calls.filter((c) => c.command === command);
  }

  async call<K extends CommandName>(command: K, payload: Commands[K]['in']): Promise<Commands[K]['out']> {
    this.calls.push({ command, payload: { ...(payload as Record<string, unknown>) } });
    const handler = this.handlers.get(command) as Handler<K> | undefined;
    if (!handler) {
      throw { code: 'unhandled', message: `Comando sem resposta no teste: ${command}`, action: null, retryable: false, traceId: 'test' };
    }
    return handler(payload);
  }

  async blob(projectId: string, digest: Digest, maxSide = 0): Promise<Blob> {
    this.blobRequests.push({ projectId, digest, maxSide });
    if (this.blobFails) throw { code: 'blob_missing', message: 'Imagem não encontrada.', action: null, retryable: false, traceId: 'test' };
    return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
  }

  async pick(purpose: PickPurpose): Promise<Selection | null> {
    this.pickRequests.push(purpose);
    return this.nextPick;
  }

  async reveal(projectId: string, exportId: string): Promise<void> {
    this.revealRequests.push({ projectId, exportId });
  }

  async onChange(handler: (event: ChangeEvent) => void): Promise<() => void> {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }
}

export const fake = new FakeBridge();
export default fake;
