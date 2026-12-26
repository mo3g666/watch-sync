import { KEYS, LIMITS } from './config';
import { readMap } from './storage';
import type { MirrorStore } from './mirror';
import type { Outbox } from './outbox';
import type { KeyValueStore, MirrorRecord } from './types';

export interface DeletionEntry {
  profileId: string;
  key: string;
  space: string;
}

export interface DeletionIntent {
  stamp: number;
  acknowledged?: boolean;
  cleared?: boolean;
  previous?: MirrorRecord;
  replacement?: MirrorRecord;
}

type ProfileBranch = Record<string, number | DeletionIntent>;
type DeletionTree = Record<string, Record<string, ProfileBranch>>;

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
  private lastStamp = 0;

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
          const entry = branch[key];
          if (typeof entry === 'number' || !entry.cleared) result.push({ profileId, key, space: spaceId });
        });
      });
    });
    return result;
  }

  has(profileId: string, key: string, space: string): boolean {
    const intent = this.get(profileId, key, space);
    return !!intent && !intent.cleared;
  }

  get(profileId: string, key: string, space: string): DeletionIntent | null {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(space)) return null;
    const tree = this.read();
    if (!hasOwn(tree, space)) return null;
    const profiles = tree[space];
    if (!hasOwn(profiles, profileId) || !hasOwn(profiles[profileId], key)) return null;
    const entry = profiles[profileId][key];
    return typeof entry === 'number' ? { stamp: entry } : entry;
  }

  add(profileId: string, key: string, space: string, previous?: MirrorRecord): void {
    this.lastStamp = Math.max(Date.now(), this.lastStamp + 1);
    // Keep only episode metadata useful for a subsequent start, never in the live mirror.
    const episode = previous && previous.season > 0 && previous.episode > 0 ? previous : undefined;
    this.put(profileId, key, space, episode ? { stamp: this.lastStamp, previous: episode } : this.lastStamp);
  }

  update(profileId: string, key: string, space: string, intent: DeletionIntent): void {
    this.put(profileId, key, space, intent);
  }

  // The journal remains authoritative until both projections are durable. An
  // interrupted replacement is replayed as a replacement, not as a DELETE.
  replay(entry: DeletionEntry, intent: DeletionIntent, outbox: Outbox, mirror: MirrorStore): void {
    const { profileId, key, space } = entry;
    if (intent.cleared) return;
    if (intent.replacement) {
      const { updatedAt, pending, started, ...draft } = intent.replacement;
      if (started) outbox.remove(profileId, key);
      else outbox.put(profileId, key, draft);
      mirror.put(intent.replacement);
      this.remove(profileId, key, space);
      return;
    }
    outbox.remove(profileId, key);
    mirror.remove(key);
    if (!intent.acknowledged) return;
    if (intent.previous) this.update(profileId, key, space, { stamp: intent.stamp, previous: intent.previous, cleared: true });
    else this.remove(profileId, key, space);
  }

  private put(profileId: string, key: string, space: string, value: number | DeletionIntent): void {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(space)) return;
    const tree = this.read();
    const profiles: Record<string, ProfileBranch> = hasOwn(tree, space) ? tree[space] : {};
    const branch: ProfileBranch = hasOwn(profiles, profileId) ? profiles[profileId] : {};
    setOwn(branch, key, value);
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
      const profiles: Record<string, ProfileBranch> = {};
      Object.keys(spaceBranch).forEach((profileId) => {
        if (!isValidText(profileId)) return;
        const branch = spaceBranch[profileId];
        if (!isPlainObject(branch)) return;
        const keys: ProfileBranch = {};
        Object.keys(branch).forEach((key) => {
          if (!isValidText(key)) return;
          const value = branch[key];
          if (typeof value === 'number' && isFinite(value)) setOwn(keys, key, value);
          else if (isPlainObject(value) && typeof value.stamp === 'number' && isFinite(value.stamp)) {
            if (value.cleared !== true || Date.now() - value.stamp <= LIMITS.COMPLETED_RETENTION_MS) setOwn(keys, key, value);
          }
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
