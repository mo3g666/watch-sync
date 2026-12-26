import { KEYS } from './config';
import { newIntentId, readMap } from './storage';
import type { KeyValueStore, RecordDraft } from './types';

export interface OutboxEntry {
  profileId: string;
  key: string;
  record: RecordDraft;
  id?: string;
}

type StoredAttempt = { id: string; base: string; sent: string };
type StoredDraft = RecordDraft & { lwsIntentId?: string };
type OutboxTree = Record<string, Record<string, StoredDraft>>;

export const PUT_ACK_PREFIX = 'lws_put_ack_';
export const PUT_ATTEMPT_PREFIX = 'lws_put_attempt_';

function ackKey(profileId: string): string {
  return PUT_ACK_PREFIX + profileId;
}

function attemptKey(profileId: string, key: string): string {
  return PUT_ATTEMPT_PREFIX + JSON.stringify([profileId, key]);
}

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
      const records: Record<string, StoredDraft> = {};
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
        const { lwsIntentId, ...record } = branch[key];
        result.push({ profileId, key, record, id: lwsIntentId });
      });
    });
    return result;
  }

  get(profileId: string, key: string): RecordDraft | null {
    return this.getEntry(profileId, key)?.record || null;
  }

  getEntry(profileId: string, key: string): OutboxEntry | null {
    if (!isValidText(profileId) || !isValidText(key)) return null;
    const raw = readMap<unknown>(this.store, KEYS.OUTBOX);
    const branch = hasOwn(raw, profileId) ? raw[profileId] : null;
    if (!isPlainObject(branch) || !hasOwn(branch, key) || !isPlainObject(branch[key])) return null;
    const { lwsIntentId, ...record } = cloneValue(branch[key]) as StoredDraft;
    return { profileId, key, record, id: lwsIntentId };
  }

  /** Remembers the remote version a PUT started from, so an unknown outcome
   * cannot be blindly replayed over a record changed by another client. */
  preparePut(profileId: string, key: string, id: string, version: string, content: string): 'send' | 'applied' | 'superseded' | 'blocked' {
    if (!isValidText(profileId) || !isValidText(key) || !isValidText(id)) return 'blocked';
    if (typeof version !== 'string' || typeof content !== 'string') return 'blocked';
    const entry = this.getEntry(profileId, key);
    if (!entry || entry.id !== id) return 'blocked';
    const path = attemptKey(profileId, key);
    const raw = this.store.get<unknown>(path, null);
    const previous = isPlainObject(raw) ? raw : null;
    if (previous && previous.id === id && typeof previous.base === 'string' && typeof previous.sent === 'string') {
      if (previous.sent === content) return 'applied';
      if (previous.base === version) return 'send';
      return 'superseded';
    }
    this.store.set(path, { id, base: version, sent: content });
    return 'send';
  }

  put(profileId: string, key: string, record: RecordDraft, id = newIntentId()): void {
    if (!isValidText(profileId) || !isValidText(key) || !isPlainObject(record)) return;
    const tree = this.read();
    const branch: Record<string, StoredDraft> = hasOwn(tree, profileId) ? tree[profileId] : {};
    setOwn(branch, key, { ...cloneValue(record) as RecordDraft, lwsIntentId: id });
    setOwn(tree, profileId, branch);
    this.write(tree);
    this.clearAck(profileId, key, id);
    try { this.store.remove(attemptKey(profileId, key)); } catch { /* Identity prevents a stale match. */ }
  }

  acknowledge(entry: OutboxEntry): void {
    const { profileId, key, id } = entry;
    const current = this.getEntry(profileId, key);
    if (!id || current?.id !== id) return;
    const acks = { ...readMap<string>(this.store, ackKey(profileId)) };
    setOwn(acks, key, id);
    this.store.set(ackKey(profileId), acks);
  }

  isAcknowledged(entry: OutboxEntry): boolean {
    return !!entry.id && readMap<string>(this.store, ackKey(entry.profileId))[entry.key] === entry.id;
  }

  private clearAck(profileId: string, key: string, keep?: string): void {
    try {
      const path = ackKey(profileId);
      const acks = { ...readMap<string>(this.store, path) };
      if (!hasOwn(acks, key) || acks[key] === keep) return;
      delete acks[key];
      if (Object.keys(acks).length) this.store.set(path, acks);
      else this.store.remove(path);
    } catch { /* An old acknowledgement cannot match a new identifier. */ }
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
    this.clearAck(profileId, key);
    try { this.store.remove(attemptKey(profileId, key)); } catch { /* Identity prevents a stale match. */ }
  }

  removeProfile(profileId: string): void {
    if (!isValidText(profileId)) return;
    const tree = this.read();
    const keys = hasOwn(tree, profileId) ? Object.keys(tree[profileId]) : [];
    if (hasOwn(tree, profileId)) delete tree[profileId];
    this.write(tree);
    this.store.remove(ackKey(profileId));
    keys.forEach(key => { try { this.store.remove(attemptKey(profileId, key)); } catch { /* Identity prevents a stale match. */ } });
  }
}
