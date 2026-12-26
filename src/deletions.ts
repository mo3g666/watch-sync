import { KEYS } from './config';
import { readMap } from './storage';
import type { KeyValueStore } from './types';

export interface DeletionEntry {
  profileId: string;
  key: string;
  space: string;
}

type DeletionTree = Record<string, Record<string, Record<string, number>>>;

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

  entries(space?: string): DeletionEntry[] {
    const tree = this.read();
    const spaces = typeof space === 'string' ? (hasOwn(tree, space) ? [space] : []) : Object.keys(tree);
    const result: DeletionEntry[] = [];
    spaces.forEach((spaceId) => {
      const profiles = tree[spaceId];
      Object.keys(profiles).forEach((profileId) => {
        const branch = profiles[profileId];
        Object.keys(branch).forEach((key) => {
          result.push({ profileId, key, space: spaceId });
        });
      });
    });
    return result;
  }

  has(profileId: string, key: string, space: string): boolean {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(space)) return false;
    const tree = this.read();
    if (!hasOwn(tree, space)) return false;
    const profiles = tree[space];
    if (!hasOwn(profiles, profileId)) return false;
    return hasOwn(profiles[profileId], key);
  }

  add(profileId: string, key: string, space: string): void {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(space)) return;
    const tree = this.read();
    const profiles: Record<string, Record<string, number>> = hasOwn(tree, space) ? tree[space] : {};
    const branch: Record<string, number> = hasOwn(profiles, profileId) ? profiles[profileId] : {};
    setOwn(branch, key, Date.now());
    setOwn(profiles, profileId, branch);
    setOwn(tree, space, profiles);
    this.write(tree);
  }

  remove(profileId: string, key: string, space: string): void {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(space)) return;
    const tree = this.read();
    if (!hasOwn(tree, space)) return;
    const profiles = tree[space];
    if (!hasOwn(profiles, profileId)) return;
    const branch = profiles[profileId];
    if (!hasOwn(branch, key)) return;
    delete branch[key];
    if (Object.keys(branch).length === 0) delete profiles[profileId];
    if (Object.keys(profiles).length === 0) delete tree[space];
    this.write(tree);
  }

  removeProfile(profileId: string, space: string): void {
    if (!isValidText(profileId) || !isValidText(space)) return;
    const tree = this.read();
    if (!hasOwn(tree, space)) return;
    const profiles = tree[space];
    if (!hasOwn(profiles, profileId)) return;
    delete profiles[profileId];
    if (Object.keys(profiles).length === 0) delete tree[space];
    this.write(tree);
  }

  private read(): DeletionTree {
    const raw = readMap<unknown>(this.store, KEYS.DELETES);
    const tree: DeletionTree = {};
    Object.keys(raw).forEach((space) => {
      if (!isValidText(space)) return;
      const spaceBranch = raw[space];
      if (!isPlainObject(spaceBranch)) return;
      const profiles: Record<string, Record<string, number>> = {};
      Object.keys(spaceBranch).forEach((profileId) => {
        if (!isValidText(profileId)) return;
        const branch = spaceBranch[profileId];
        if (!isPlainObject(branch)) return;
        const keys: Record<string, number> = {};
        Object.keys(branch).forEach((key) => {
          if (!isValidText(key)) return;
          const value = branch[key];
          if (typeof value === 'number' && isFinite(value)) setOwn(keys, key, value);
        });
        if (Object.keys(keys).length > 0) setOwn(profiles, profileId, keys);
      });
      if (Object.keys(profiles).length > 0) setOwn(tree, space, profiles);
    });
    return tree;
  }

  private write(tree: DeletionTree): void {
    this.store.set(KEYS.DELETES, tree);
  }
}
