import { KEYS } from './config';
import { readMap } from './storage';
import type { KeyValueStore } from './types';

export interface DeletionEntry {
  profileId: string;
  key: string;
}

type DeletionTree = Record<string, Record<string, number>>;

function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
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

function isValidText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export class Deletions {
  private store: KeyValueStore;

  constructor(store: KeyValueStore) {
    this.store = store;
  }

  private read(): DeletionTree {
    const raw = readMap<unknown>(this.store, KEYS.DELETES);
    const tree: DeletionTree = {};
    Object.keys(raw).forEach((profileId) => {
      if (!isValidText(profileId)) return;
      const branch = raw[profileId];
      if (!isPlainObject(branch)) return;
      const keys: Record<string, number> = {};
      Object.keys(branch).forEach((key) => {
        if (!isValidText(key)) return;
        const value = branch[key];
        if (typeof value === 'number' && isFinite(value)) {
          setOwn(keys, key, value);
        }
      });
      setOwn(tree, profileId, keys);
    });
    return tree;
  }

  private write(tree: DeletionTree): void {
    this.store.set(KEYS.DELETES, tree);
  }

  entries(): DeletionEntry[] {
    const tree = this.read();
    const result: DeletionEntry[] = [];
    Object.keys(tree).forEach((profileId) => {
      const branch = tree[profileId];
      Object.keys(branch).forEach((key) => {
        result.push({ profileId, key });
      });
    });
    return result;
  }

  has(profileId: string, key: string): boolean {
    if (!isValidText(profileId) || !isValidText(key)) return false;
    const tree = this.read();
    if (!hasOwn(tree, profileId)) return false;
    return hasOwn(tree[profileId], key);
  }

  add(profileId: string, key: string): void {
    if (!isValidText(profileId) || !isValidText(key)) return;
    const tree = this.read();
    const branch: Record<string, number> = hasOwn(tree, profileId) ? tree[profileId] : {};
    setOwn(branch, key, Date.now());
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
    if (!hasOwn(tree, profileId)) return;
    delete tree[profileId];
    this.write(tree);
  }
}
