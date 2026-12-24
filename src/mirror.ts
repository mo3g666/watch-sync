import { KEYS } from './config';
import { readMap } from './storage';
import type { KeyValueStore, MirrorRecord } from './types';

function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value: value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    Object.keys(value).forEach((key) => {
      setOwn(copy, key, cloneValue(value[key]));
    });
    return copy;
  }
  return value;
}

function isValidText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function updatedAtOf(record: MirrorRecord): number {
  const candidate: unknown = record.updatedAt;
  return typeof candidate === 'number' && isFinite(candidate) ? candidate : 0;
}

export class MirrorStore {
  private store: KeyValueStore;
  private storageKey: string;

  constructor(store: KeyValueStore, profileId: string) {
    this.store = store;
    this.storageKey = KEYS.MIRROR_PREFIX + profileId;
  }

  all(): Record<string, MirrorRecord> {
    const raw = readMap<unknown>(this.store, this.storageKey);
    const records: Record<string, MirrorRecord> = {};
    Object.keys(raw).forEach((key) => {
      const value = raw[key];
      if (isPlainObject(value)) {
        setOwn(records, key, cloneValue(value) as MirrorRecord);
      }
    });
    return records;
  }

  get(key: string): MirrorRecord | null {
    if (!isValidText(key)) return null;
    const raw = readMap<unknown>(this.store, this.storageKey);
    if (!hasOwn(raw, key)) return null;
    const value = raw[key];
    return isPlainObject(value) ? cloneValue(value) as MirrorRecord : null;
  }

  put(record: MirrorRecord): void {
    if (!isPlainObject(record)) return;
    if (!isValidText(record.key)) return;
    const records = this.all();
    setOwn(records, record.key, cloneValue(record));
    this.store.set(this.storageKey, records);
  }

  remove(key: string): void {
    if (!isValidText(key)) return;
    const records = this.all();
    if (!hasOwn(records, key)) return;
    delete records[key];
    this.store.set(this.storageKey, records);
  }

  clear(): void {
    this.store.set(this.storageKey, {});
  }

  prune(limit: number): void {
    // Only finite numbers >= 0 are accepted. Invalid limits do not write.
    // A limit of 0 (or a fraction below 1) clears the stored records.
    if (typeof limit !== 'number' || !isFinite(limit) || limit < 0) return;
    const records = this.all();
    const keys = Object.keys(records);
    const max = Math.floor(limit);
    if (max > 0 && keys.length <= max) return;
    keys.sort((left, right) => {
      const diff = updatedAtOf(records[right]) - updatedAtOf(records[left]);
      if (diff !== 0) return diff;
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    });
    const kept: Record<string, MirrorRecord> = {};
    keys.slice(0, max).forEach((key) => {
      setOwn(kept, key, records[key]);
    });
    this.store.set(this.storageKey, kept);
  }
}
