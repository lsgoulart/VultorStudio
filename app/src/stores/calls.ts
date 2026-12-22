/**
 * Chamadas que alteram estado: `requestId` por intenção, sem duplicar em duplo clique.
 *
 * - Uma intenção é o par (comando, payload). Enquanto ela não tiver sucesso, repetir o mesmo
 *   payload reutiliza o mesmo `requestId`, para o núcleo reconhecer a repetição.
 * - Depois do sucesso a intenção é encerrada: repetir a ação gera `requestId` novo.
 * - Mudar o payload é outra intenção, com outro `requestId` (reusar ID com payload diferente é conflito).
 * - Duas chamadas idênticas simultâneas compartilham a mesma Promise.
 * - `options.intent` nomeia a intenção quando o payload é grande (anexo em base64) ou quando repetir
 *   o mesmo payload é proposital (anexar duas vezes o mesmo arquivo). Quem passa `intent` garante
 *   que o payload não muda dentro da mesma intenção.
 */
import { bridge } from '@/bridge';
import { toStudioError } from '@/bridge/errors';
import type { CommandName, Commands, StudioError } from '@/bridge/types';

export type MutatingCommand = {
  [K in CommandName]: Commands[K]['in'] extends { requestId: string } ? K : never;
}[CommandName];

export type QueryCommand = Exclude<CommandName, MutatingCommand>;

export type WithoutRequestId<K extends MutatingCommand> = Omit<Commands[K]['in'], 'requestId'>;

/** Serialização estável (chaves ordenadas) para comparar payloads. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export function newRequestId(): string {
  return crypto.randomUUID();
}

const MAX_OPEN_INTENTS = 200;

export class IntentRegistry {
  private readonly open = new Map<string, string>();

  constructor(private readonly makeId: () => string = newRequestId) {}

  /** Chave da intenção. Com `intent`, o payload fica de fora (pode ser grande). */
  static keyOf(command: string, payload: unknown, intent?: string): string {
    return intent ? `${command}\u0000#${intent}` : `${command}\u0000${stableStringify(payload)}`;
  }

  /** `requestId` da intenção: o mesmo enquanto ela não for encerrada. */
  requestId(key: string): string {
    const existing = this.open.get(key);
    if (existing) return existing;
    const id = this.makeId();
    this.open.set(key, id);
    if (this.open.size > MAX_OPEN_INTENTS) {
      const oldest = this.open.keys().next().value;
      if (oldest !== undefined) this.open.delete(oldest);
    }
    return id;
  }

  settle(key: string): void {
    this.open.delete(key);
  }

  get size(): number {
    return this.open.size;
  }
}

export interface CallOptions {
  /** Nome da intenção. Veja o comentário no topo do arquivo. */
  intent?: string;
  /** Não mostra aviso na tela. Quem chama exibe o erro no próprio lugar. */
  silent?: boolean;
}

export interface CallFailure {
  error: StudioError;
  command: CommandName;
  silent: boolean;
}

export interface Caller {
  run<K extends MutatingCommand>(command: K, payload: WithoutRequestId<K>, options?: CallOptions): Promise<Commands[K]['out']>;
  query<K extends QueryCommand>(command: K, payload: Commands[K]['in'], options?: CallOptions): Promise<Commands[K]['out']>;
}

export function createCaller(onError: (failure: CallFailure) => void, registry = new IntentRegistry()): Caller {
  const inflight = new Map<string, Promise<unknown>>();

  function run<K extends MutatingCommand>(command: K, payload: WithoutRequestId<K>, options: CallOptions = {}): Promise<Commands[K]['out']> {
    const key = IntentRegistry.keyOf(command, payload, options.intent);
    const running = inflight.get(key);
    if (running) return running as Promise<Commands[K]['out']>;

    const requestId = registry.requestId(key);
    const promise = (async () => {
      try {
        const input = { ...payload, requestId } as unknown as Commands[K]['in'];
        const out = await bridge.call(command, input);
        registry.settle(key);
        return out;
      } catch (raw) {
        const error = toStudioError(raw);
        onError({ error, command, silent: options.silent === true });
        throw error;
      } finally {
        inflight.delete(key);
      }
    })();
    inflight.set(key, promise);
    return promise;
  }

  async function query<K extends QueryCommand>(command: K, payload: Commands[K]['in'], options: CallOptions = {}): Promise<Commands[K]['out']> {
    try {
      return await bridge.call(command, payload);
    } catch (raw) {
      const error = toStudioError(raw);
      onError({ error, command, silent: options.silent === true });
      throw error;
    }
  }

  return { run, query };
}
