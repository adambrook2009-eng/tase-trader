/** Minimal strongly-typed event emitter. */
export type EventMap = Record<string, unknown[]>;

type AnyListener = (...args: unknown[]) => void;

export class TypedEmitter<E extends EventMap> {
  private readonly listeners = new Map<keyof E, Set<AnyListener>>();

  on<K extends keyof E>(event: K, fn: (...args: E[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    const l = fn as unknown as AnyListener;
    set.add(l);
    return () => {
      set.delete(l);
    };
  }

  emit<K extends keyof E>(event: K, ...args: E[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) fn(...args);
  }
}

let seq = 0;
/** Short, sortable, process-unique id. */
export function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${seq.toString().padStart(5, '0')}`;
}
