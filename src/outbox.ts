import { KEYS } from './config';
import { readMap } from './storage';
import type { KeyValueStore, RecordDraft } from './types';

export interface OutboxEntry {
  profileId: string;
  key: string;
  record: RecordDraft;
}

type OutboxTree = Record<string, Record<string, RecordDraft>>;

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

export class Outbox {
  private store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  private read(): OutboxTree {
    const raw = readMap<unknown>(this.store, KEYS.OUTBOX);
    const tree: OutboxTree = {};
    Object.keys(raw).forEach((profileId) => {
      const branch = raw[profileId];
      if (!isPlainObject(branch)) return;
      const records: Record<string, RecordDraft> = {};
      Object.keys(branch).forEach((key) => {
        const record = branch[key];
        if (isPlainObject(record)) {
          setOwn(records, key, cloneValue(record));
        }
      });
      setOwn(tree, profileId, records);
    });
    return tree;
  }

  private write(tree: OutboxTree): void {
    this.store.set(KEYS.OUTBOX, tree);
  }

  entries(): OutboxEntry[] {
    const tree = this.read();
    const result: OutboxEntry[] = [];
    Object.keys(tree).forEach((profileId) => {
      const branch = tree[profileId];
      Object.keys(branch).forEach((key) => {
        result.push({ profileId: profileId, key: key, record: branch[key] });
      });
    });
    return result;
  }

  get(profileId: string, key: string): RecordDraft | null {
    if (!isValidText(profileId) || !isValidText(key)) return null;
    const tree = this.read();
    if (!hasOwn(tree, profileId)) return null;
    const branch = tree[profileId];
    if (!hasOwn(branch, key)) return null;
    return branch[key] || null;
  }

  put(profileId: string, key: string, record: RecordDraft): void {
    if (!isValidText(profileId) || !isValidText(key) || !isPlainObject(record)) return;
    const tree = this.read();
    const branch: Record<string, RecordDraft> = hasOwn(tree, profileId) ? tree[profileId] : {};
    setOwn(branch, key, cloneValue(record));
    setOwn(tree, profileId, branch);
    this.write(tree);
  }

  remove(profileId: string, key: string): void {
    if (!isValidText(profileId) || !isValidText(key)) return;
    const tree = this.read();
    if (!hasOwn(tree, profileId)) return;
    const branch = tree[profileId];
    if (!hasOwn(branch, key)) return;
    delete branch[key];
    if (Object.keys(branch).length === 0) delete tree[profileId];
    this.write(tree);
  }

  removeProfile(profileId: string): void {
    if (!isValidText(profileId)) return;
    const tree = this.read();
    if (hasOwn(tree, profileId)) delete tree[profileId];
    this.write(tree);
  }
}
