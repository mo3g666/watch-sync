import type { KeyValueStore } from './types';

export function lampaStore(): KeyValueStore {
  return {
    get<T>(key: string, def: T): T {
      return Lampa.Storage.get(key, def);
    },
    set(key, value): void {
      Lampa.Storage.set(key, value);
    },
    remove(key): void {
      Lampa.Storage.remove(key);
    },
  };
}

export function readMap<T>(store: KeyValueStore, key: string): Record<string, T> {
  const value = store.get<unknown>(key, null);
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, T>
    : {};
}

let intentSequence = 0;
export function newIntentId(): string {
  return Date.now().toString(36) + '-' + (++intentSequence).toString(36)
    + '-' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}
