import { describe, it, expect } from 'vitest';
import { createHost } from './helpers/host';
import { lampaStore, readMap } from '../src/storage';
import { Deletions } from '../src/deletions';

describe('Deletions', () => {
  it('adds, checks and removes pending deletions persisted in lws_deletes', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);

    deletions.add('p1', 'tmdb_1');
    deletions.add('p1', 'tmdb_2');
    deletions.add('p2', 'tmdb_3');

    expect(deletions.has('p1', 'tmdb_1')).toBe(true);
    expect(deletions.has('p1', 'missing')).toBe(false);
    expect(deletions.has('p2', 'tmdb_3')).toBe(true);
    expect(deletions.entries()).toEqual([
      { profileId: 'p1', key: 'tmdb_1' },
      { profileId: 'p1', key: 'tmdb_2' },
      { profileId: 'p2', key: 'tmdb_3' },
    ]);
    const raw = readMap<Record<string, number>>(store, 'lws_deletes');
    expect(typeof raw.p1.tmdb_1).toBe('number');
    expect(raw.p1.tmdb_1).toBeGreaterThan(0);

    deletions.remove('p1', 'tmdb_1');
    expect(deletions.has('p1', 'tmdb_1')).toBe(false);
    deletions.remove('p1', 'tmdb_2');
    expect(readMap(store, 'lws_deletes')).toEqual({ p2: { tmdb_3: expect.any(Number) } });

    deletions.removeProfile('p2');
    expect(deletions.entries()).toEqual([]);
    expect(readMap(store, 'lws_deletes')).toEqual({});
  });

  it('survives corrupted lws_deletes', () => {
    const host = createHost();
    host.storage.set('lws_deletes', 'oops');
    expect(new Deletions(lampaStore()).entries()).toEqual([]);
  });

  it('handles __proto__/constructor/prototype keys without polluting prototypes', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);

    deletions.add('__proto__', 'k');
    expect(deletions.has('__proto__', 'k')).toBe(true);
    expect(deletions.entries()).toEqual([{ profileId: '__proto__', key: 'k' }]);
    expect(({} as any).k).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'k')).toBe(false);
    const raw = readMap<any>(store, 'lws_deletes');
    expect(Object.prototype.hasOwnProperty.call(raw, '__proto__')).toBe(true);

    deletions.add('p', '__proto__');
    deletions.add('constructor', 'constructor');
    deletions.add('p', 'prototype');
    expect(deletions.has('p', '__proto__')).toBe(true);
    expect(deletions.has('constructor', 'constructor')).toBe(true);
    expect(deletions.has('p', 'prototype')).toBe(true);
    expect(({} as any).title).toBeUndefined();

    deletions.remove('__proto__', 'k');
    expect(deletions.has('__proto__', 'k')).toBe(false);
    expect(deletions.has('p', '__proto__')).toBe(true);

    deletions.removeProfile('__proto__');
    expect(deletions.has('__proto__', 'k')).toBe(false);
    expect(deletions.has('p', '__proto__')).toBe(true);
    expect(({} as any).proto_should_not_exist).toBeUndefined();
  });

  it('ignores invalid inputs without writing', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);

    deletions.add('', 'k');
    deletions.add('p', '');
    deletions.add(undefined as any, 'k');
    deletions.add('p', undefined as any);
    expect(deletions.entries()).toEqual([]);
    expect(store.get('lws_deletes', null)).toBeNull();

    deletions.add('p', 'k');
    deletions.remove('', 'k');
    deletions.remove('p', '');
    deletions.removeProfile('');
    expect(deletions.has('p', 'k')).toBe(true);
    expect(deletions.has('', 'k')).toBe(false);
  });

  it('filters corrupted entries with invalid profile ids or keys', () => {
    const host = createHost();
    host.storage.set('lws_deletes', {
      p: { '': 1, valid: 5, badtime: 'x' },
      '': { k: 2 },
    });

    const deletions = new Deletions(lampaStore());

    expect(deletions.entries()).toEqual([{ profileId: 'p', key: 'valid' }]);
    expect(deletions.has('p', 'valid')).toBe(true);
    expect(deletions.has('p', '')).toBe(false);
  });

  it('does not mutate storage when removing a missing profile or key', () => {
    createHost();
    const store = lampaStore();
    const deletions = new Deletions(store);
    deletions.add('p1', 'k');

    const before = JSON.stringify(readMap(store, 'lws_deletes'));
    deletions.remove('p1', 'missing');
    deletions.remove('missing', 'k');
    deletions.removeProfile('missing');
    expect(JSON.stringify(readMap(store, 'lws_deletes'))).toBe(before);
  });
});
