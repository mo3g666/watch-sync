import { describe, it, expect, vi } from 'vitest';
import { createHost } from './helpers/host';
import { lampaStore, readMap } from '../src/storage';
import { Deletions } from '../src/deletions';
import { connectionFingerprint } from '../src/space';
import { getConfig } from '../src/config';

describe('connectionFingerprint', () => {
  it('isolates different backends, urls and keys without exposing the key', () => {
    const base = { enabled: true, backend: 'pocketbase' as const, url: 'https://a.test/', key: 'secret-a' };
    const fp = connectionFingerprint(base);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).not.toContain('secret');
    expect(connectionFingerprint({ ...base, url: 'https://a.test' })).toBe(fp);
    expect(connectionFingerprint({ ...base, url: 'https://b.test' })).not.toBe(fp);
    expect(connectionFingerprint({ ...base, key: 'secret-b' })).not.toBe(fp);
    expect(connectionFingerprint({ ...base, backend: 'firebase' })).not.toBe(fp);
    expect(connectionFingerprint({ ...base, url: '', key: '' })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('Deletions', () => {
  it('does not confirm a new deletion with an orphaned ack after a clock rollback', () => {
    const host = createHost();
    const store = lampaStore();
    const entry = { profileId: 'p1', key: 'film', space: 'space-a' };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(2000);
    try {
      const before = new Deletions(store);
      before.add(entry.profileId, entry.key, entry.space);
      const old = before.get(entry.profileId, entry.key, entry.space)!;
      before.acknowledge(entry, old);
      const remove = vi.spyOn(store, 'remove').mockImplementation(() => { throw Error('quota'); });
      before.removeProfile(entry.profileId, entry.space);
      clock.mockReturnValue(1000);
      const after = new Deletions(store);
      after.add(entry.profileId, entry.key, entry.space);
      const fresh = after.get(entry.profileId, entry.key, entry.space)!;
      expect(fresh.id).not.toBe(old.id);
      expect(after.isAcknowledged(entry, fresh)).toBe(false);
      remove.mockRestore();
      after.removeProfile(entry.profileId, entry.space);
      expect(Array.from(host.storage.keys()).filter(key => key.startsWith('lws_ack_'))).toEqual([]);
    } finally { clock.mockRestore(); }
  });
  it('does not accept an old same-time ack for a new intent after restart', () => {
    const host = createHost();
    const store = lampaStore();
    const entry = { profileId: 'p1', key: 'film', space: 'space-a' };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(2000);
    try {
      const before = new Deletions(store);
      before.add(entry.profileId, entry.key, entry.space);
      const old = before.get(entry.profileId, entry.key, entry.space)!;
      before.acknowledge(entry, old);
      const ackKey = 'lws_ack_' + entry.space + JSON.stringify([entry.profileId, entry.key]);
      expect(host.storageGet(ackKey)).toBe(old.id);
      const remove = vi.spyOn(store, 'remove').mockImplementation(() => { throw Error('quota'); });
      before.removeProfile(entry.profileId, entry.space);
      expect(host.storageGet(ackKey)).toBe(old.id);

      const after = new Deletions(store);
      after.add(entry.profileId, entry.key, entry.space);
      const fresh = after.get(entry.profileId, entry.key, entry.space)!;
      expect(fresh.stamp).toBe(old.stamp);
      expect(fresh.id).not.toBe(old.id);
      expect(host.storageGet(ackKey)).toBe(old.id);
      expect(after.isAcknowledged(entry, fresh)).toBe(false);
      remove.mockRestore();
      after.removeProfile(entry.profileId, entry.space);
      expect(Array.from(host.storage.keys()).filter(key => key.startsWith('lws_ack_'))).toEqual([]);
    } finally { clock.mockRestore(); }
  });

  it('adds, checks and removes space-scoped pending deletions persisted in lws_deletes', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);
    const space = 'space-a';

    deletions.add('p1', 'tmdb_1', space);
    deletions.add('p1', 'tmdb_2', space);
    deletions.add('p2', 'tmdb_3', space);

    expect(deletions.has('p1', 'tmdb_1', space)).toBe(true);
    expect(deletions.has('p1', 'missing', space)).toBe(false);
    expect(deletions.has('p2', 'tmdb_3', space)).toBe(true);
    expect(deletions.has('p2', 'tmdb_3', 'space-b')).toBe(false);
    expect(deletions.entries(space)).toEqual([
      { profileId: 'p1', key: 'tmdb_1', space },
      { profileId: 'p1', key: 'tmdb_2', space },
      { profileId: 'p2', key: 'tmdb_3', space },
    ]);
    expect(deletions.entries('space-b')).toEqual([]);
    const raw = readMap<Record<string, Record<string, { id: string; stamp: number }>>>(store, 'lws_deletes');
    expect(raw[space].p1.tmdb_1.id).toEqual(expect.any(String));
    expect(raw[space].p1.tmdb_1.stamp).toBeGreaterThan(0);

    deletions.remove('p1', 'tmdb_1', space);
    expect(deletions.has('p1', 'tmdb_1', space)).toBe(false);
    deletions.remove('p1', 'tmdb_2', space);
    expect(readMap(store, 'lws_deletes')).toMatchObject({ [space]: { p2: { tmdb_3: { id: expect.any(String) } } } });

    deletions.removeProfile('p2', space);
    expect(deletions.entries()).toEqual([]);
    expect(readMap(store, 'lws_deletes')).toEqual({});
  });

  it('keeps entries from another connection space intact', () => {
    createHost();
    const deletions = new Deletions(lampaStore());

    deletions.add('main', 'tmdb_1', 'space-a');
    deletions.add('main', 'tmdb_1', 'space-b');

    expect(deletions.entries('space-a')).toEqual([{ profileId: 'main', key: 'tmdb_1', space: 'space-a' }]);
    expect(deletions.entries('space-b')).toEqual([{ profileId: 'main', key: 'tmdb_1', space: 'space-b' }]);

    deletions.remove('main', 'tmdb_1', 'space-a');
    expect(deletions.has('main', 'tmdb_1', 'space-a')).toBe(false);
    expect(deletions.has('main', 'tmdb_1', 'space-b')).toBe(true);

    deletions.removeProfile('main', 'space-b');
    expect(deletions.entries()).toEqual([]);
  });

  it('survives corrupted lws_deletes and ignores legacy unscoped entries', () => {
    const host = createHost();
    host.storage.set('lws_deletes', 'oops');
    expect(new Deletions(lampaStore()).entries()).toEqual([]);

    host.storage.set('lws_deletes', { p1: { tmdb_1: 123 } });
    expect(new Deletions(lampaStore()).entries()).toEqual([]);
    expect(new Deletions(lampaStore()).has('p1', 'tmdb_1', 'p1')).toBe(false);
  });

  it('handles __proto__/constructor/prototype keys without polluting prototypes', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);

    deletions.add('__proto__', 'k', 'space');
    expect(deletions.has('__proto__', 'k', 'space')).toBe(true);
    expect(deletions.entries()).toEqual([{ profileId: '__proto__', key: 'k', space: 'space' }]);
    expect(({} as any).k).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'k')).toBe(false);
    const raw = readMap<any>(store, 'lws_deletes');
    expect(Object.prototype.hasOwnProperty.call(raw, 'space')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(raw.space, '__proto__')).toBe(true);

    deletions.add('p', '__proto__', 'space');
    deletions.add('constructor', 'constructor', 'space');
    deletions.add('p', 'prototype', 'space');
    expect(deletions.has('p', '__proto__', 'space')).toBe(true);
    expect(deletions.has('constructor', 'constructor', 'space')).toBe(true);
    expect(deletions.has('p', 'prototype', 'space')).toBe(true);
    expect(({} as any).title).toBeUndefined();

    deletions.remove('__proto__', 'k', 'space');
    expect(deletions.has('__proto__', 'k', 'space')).toBe(false);
    expect(deletions.has('p', '__proto__', 'space')).toBe(true);

    deletions.removeProfile('__proto__', 'space');
    expect(deletions.has('__proto__', 'k', 'space')).toBe(false);
    expect(deletions.has('p', '__proto__', 'space')).toBe(true);
    expect(({} as any).proto_should_not_exist).toBeUndefined();
  });

  it('ignores invalid inputs without writing', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);

    deletions.add('', 'k', 's');
    deletions.add('p', '', 's');
    deletions.add('p', 'k', '');
    deletions.add(undefined as any, 'k', 's');
    deletions.add('p', undefined as any, 's');
    expect(deletions.entries()).toEqual([]);
    expect(store.get('lws_deletes', null)).toBeNull();

    deletions.add('p', 'k', 's');
    deletions.remove('', 'k', 's');
    deletions.remove('p', '', 's');
    deletions.remove('p', 'k', '');
    deletions.removeProfile('', 's');
    expect(deletions.has('p', 'k', 's')).toBe(true);
    expect(deletions.has('', 'k', 's')).toBe(false);
  });

  it('filters corrupted entries with invalid profile ids or keys or timestamps', () => {
    const host = createHost();
    host.storage.set('lws_deletes', {
      s: {
        p: { '': 1, valid: 5, badtime: 'x' },
        '': { k: 2 },
      },
      '': { p: { k: 1 } },
      bad: 'oops',
    });

    const deletions = new Deletions(lampaStore());

    expect(deletions.entries()).toEqual([{ profileId: 'p', key: 'valid', space: 's' }]);
    expect(deletions.has('p', 'valid', 's')).toBe(true);
    expect(deletions.has('p', '', 's')).toBe(false);
  });

  it('does not mutate storage when removing a missing profile or key', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);
    deletions.add('p1', 'k', 's');

    const before = JSON.stringify(readMap(store, 'lws_deletes'));
    deletions.remove('p1', 'missing', 's');
    deletions.remove('missing', 'k', 's');
    deletions.removeProfile('missing', 's');
    expect(JSON.stringify(readMap(store, 'lws_deletes'))).toBe(before);
  });

  it('defines a usable fingerprint for the default config', () => {
    createHost();
    expect(connectionFingerprint(getConfig())).toMatch(/^[0-9a-f]{64}$/);
  });
});
