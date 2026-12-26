import { describe, it, expect } from 'vitest';
import { createHost } from './helpers/host';
import { lampaStore, readMap } from '../src/storage';
import { Outbox } from '../src/outbox';

const draft = (key: string, time: number) => ({
  key, id: 1, title: 'A', source: 'tmdb', time,
} as any);

describe('Outbox', () => {
  it('keeps latest record per profile+key and persists in lws_outbox', () => {
    createHost(); const store = lampaStore(); const ob = new Outbox(store);
    ob.put('p1', 'tmdb_1', { key:'tmdb_1', id:1, title:'A', source:'tmdb', time:100 } as any);
    ob.put('p1', 'tmdb_1', { key:'tmdb_1', id:1, title:'A', source:'tmdb', time:140 } as any);
    ob.put('p2', 'tmdb_2', { key:'tmdb_2', id:2, title:'B', source:'tmdb', time:50 } as any);
    expect(ob.entries().length).toBe(2);
    expect(ob.get('p1','tmdb_1')!.time).toBe(140);
    expect(readMap(store, 'lws_outbox')['p1']).toBeTruthy();
    ob.remove('p1','tmdb_1'); expect(ob.get('p1','tmdb_1')).toBeNull();
    ob.removeProfile('p2'); expect(ob.entries().length).toBe(0);
  });
  it('survives corrupted lws_outbox', () => {
    const host = createHost(); host.storage.set('lws_outbox', 'oops');
    expect(new Outbox(lampaStore()).entries()).toEqual([]);
  });

  it('handles __proto__/constructor/prototype keys without polluting prototypes', () => {
    createHost(); const store = lampaStore(); const ob = new Outbox(store);
    const rec = draft('k', 100);

    ob.put('__proto__', 'k', rec);
    expect(ob.get('__proto__', 'k')).toEqual(rec);
    expect(ob.entries()).toHaveLength(1);
    expect(ob.entries()[0].profileId).toBe('__proto__');
    expect(({} as any).k).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'k')).toBe(false);
    const raw = readMap<any>(store, 'lws_outbox');
    expect(Object.prototype.hasOwnProperty.call(raw, '__proto__')).toBe(true);

    ob.put('p', '__proto__', rec);
    expect(ob.get('p', '__proto__')).toEqual(rec);
    expect(ob.entries()).toHaveLength(2);

    ob.put('constructor', 'constructor', rec);
    expect(ob.get('constructor', 'constructor')).toEqual(rec);
    ob.put('p', 'prototype', rec);
    expect(ob.get('p', 'prototype')).toEqual(rec);
    expect(({} as any).title).toBeUndefined();

    ob.remove('__proto__', 'k');
    expect(ob.get('__proto__', 'k')).toBeNull();
    expect(ob.get('p', '__proto__')).toEqual(rec);

    ob.removeProfile('__proto__');
    expect(ob.get('__proto__', 'k')).toBeNull();
    expect(ob.get('p', '__proto__')).toEqual(rec);
    expect(({} as any).proto_should_not_exist).toBeUndefined();
  });

  it('ignores invalid put inputs without writing', () => {
    createHost(); const store = lampaStore(); const ob = new Outbox(store);
    const rec = draft('k', 100);
    ob.put('', 'k', rec);
    ob.put('p', '', rec);
    ob.put(undefined as any, 'k', rec);
    ob.put('p', undefined as any, rec);
    ob.put('p', 'k', null as any);
    ob.put('p', 'k', [] as any);
    ob.put('p', 'k', 'text' as any);
    expect(ob.entries()).toEqual([]);
    expect(store.get('lws_outbox', null)).toBeNull();

    ob.put('p', 'k', rec);
    ob.put('p', 'k', null as any);
    expect(ob.get('p', 'k')).toEqual(rec);
  });

  it('preserves the PUT attempt version across instances and detects applied or superseded writes', () => {
    createHost();
    const store = lampaStore();
    const first = new Outbox(store);
    const draft = { key: 'tmdb_1', id: 1, title: 'A', source: 'tmdb', time: 100 } as any;
    first.put('p1', 'tmdb_1', draft);
    const id = first.getEntry('p1', 'tmdb_1')!.id!;
    expect(first.preparePut('p1', 'tmdb_1', id, 'v-base', 'content-A')).toBe('send');
    expect(first.preparePut('p1', 'tmdb_1', id, 'v-base', 'content-base')).toBe('send');
    expect(first.preparePut('p1', 'tmdb_1', id, 'v-A', 'content-A')).toBe('applied');
    expect(first.preparePut('p1', 'tmdb_1', id, 'v-B', 'content-B')).toBe('superseded');
    const restarted = new Outbox(store);
    expect(restarted.preparePut('p1', 'tmdb_1', id, 'v-B', 'content-B')).toBe('superseded');
    expect(restarted.preparePut('p1', 'tmdb_1', id, 'v-base', 'content-base')).toBe('send');
    restarted.remove('p1', 'tmdb_1');
    expect(store.get('lws_put_attempt_' + JSON.stringify(['p1', 'tmdb_1']), null)).toBeNull();
  });

  it('isolates stored records from caller and reader mutations', () => {
    createHost(); const store = lampaStore(); const ob = new Outbox(store);
    const input: any = { ...draft('k', 100), card: { id: 1, source: 'tmdb', title: 'Card' } };
    ob.put('p', 'k', input);
    input.title = 'changed';
    input.card.title = 'changed';
    expect(ob.get('p', 'k')!.title).toBe('A');
    expect((ob.get('p', 'k')!.card as any).title).toBe('Card');

    const got = ob.get('p', 'k')!;
    got.title = 'mutated';
    (got.card as any).title = 'mutated';
    expect(ob.get('p', 'k')!.title).toBe('A');
    expect((ob.get('p', 'k')!.card as any).title).toBe('Card');

    const entries = ob.entries();
    entries[0].record.title = 'entries-mutated';
    expect(ob.get('p', 'k')!.title).toBe('A');
  });
});
