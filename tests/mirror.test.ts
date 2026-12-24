import { describe, it, expect } from 'vitest';
import { createHost } from './helpers/host';
import { lampaStore } from '../src/storage';
import { MirrorStore } from '../src/mirror';

const baseRecord = (k: string, u: number) => ({
  key: k, id: k, title: k, img: '', source: 'tmdb', season: 0, episode: 0,
  time: 40, duration: 100, percent: 40, completed: false, hash: 'h' + k,
  component: '', card: null, updatedAt: u, device: 'd',
});

describe('MirrorStore', () => {
  it('round-trips, prunes to latest, and uses per-profile key', () => {
    createHost(); const store = lampaStore(); const m = new MirrorStore(store, 'p1');
    const rec = (k:string, u:number) => ({ key:k, id:k, title:k, img:'', source:'tmdb', season:0, episode:0, time:40, duration:100, percent:40, completed:false, hash:'h'+k, component:'', card:null, updatedAt:u, device:'d' });
    m.put(rec('a', 10)); m.put(rec('b', 20));
    expect(m.get('a')!.updatedAt).toBe(10);
    expect(new MirrorStore(store, 'p2').all()).toEqual({});
    m.prune(1); expect(Object.keys(m.all())).toEqual(['b']);
    m.clear(); expect(m.all()).toEqual({});
    expect(store.get('lws_mirror_p1', {})).toEqual({});
  });

  it('survives corrupted mirror storage', () => {
    const host = createHost(); host.storage.set('lws_mirror_p1', 'oops');
    const m = new MirrorStore(lampaStore(), 'p1');
    expect(m.all()).toEqual({});
    expect(m.get('a')).toBeNull();
    m.put(baseRecord('a', 10));
    expect(m.get('a')!.updatedAt).toBe(10);
  });

  it('removes keys and overwrites existing keys', () => {
    createHost(); const store = lampaStore(); const m = new MirrorStore(store, 'p1');
    m.put(baseRecord('a', 10)); m.put(baseRecord('b', 20));
    m.put({ ...baseRecord('a', 30), title: 'new' });
    expect(Object.keys(m.all())).toEqual(['a', 'b']);
    expect(m.get('a')!.updatedAt).toBe(30);
    expect(m.get('a')!.title).toBe('new');
    m.remove('a');
    expect(m.get('a')).toBeNull();
    expect(Object.keys(m.all())).toEqual(['b']);
    expect(m.get('b')!.updatedAt).toBe(20);
  });

  it('filters non-object values in all() and get()', () => {
    const host = createHost();
    host.storage.set('lws_mirror_p1', {
      good: baseRecord('good', 5),
      arr: [baseRecord('arr', 6)],
      str: 'text',
      fn: () => 1,
      num: 3,
      nul: null,
    });
    const m = new MirrorStore(lampaStore(), 'p1');
    expect(Object.keys(m.all())).toEqual(['good']);
    expect(m.get('arr')).toBeNull();
    expect(m.get('str')).toBeNull();
    expect(m.get('fn')).toBeNull();
    expect(m.get('nul')).toBeNull();
  });

  it('prune keeps all when limit >= count', () => {
    const host = createHost(); const m = new MirrorStore(lampaStore(), 'p1');
    m.put(baseRecord('a', 10)); m.put(baseRecord('b', 20));
    const before = host.storage.get('lws_mirror_p1');
    m.prune(5);
    expect(host.storage.get('lws_mirror_p1')).toBe(before);
    expect(Object.keys(m.all()).sort()).toEqual(['a', 'b']);
  });

  it('prune(0) clears records explicitly', () => {
    const host = createHost(); const store = lampaStore(); const m = new MirrorStore(store, 'p1');
    m.put(baseRecord('a', 10)); m.put(baseRecord('b', 20));
    m.prune(0);
    expect(m.all()).toEqual({});
    expect(host.storage.get('lws_mirror_p1')).toEqual({});
  });

  it('prune ignores invalid limits without writing', () => {
    const host = createHost(); const store = lampaStore(); const m = new MirrorStore(store, 'p1');
    m.put(baseRecord('a', 10)); m.put(baseRecord('b', 20));
    const before = host.storage.get('lws_mirror_p1');
    m.prune(NaN);
    m.prune(undefined as any);
    m.prune(Infinity);
    m.prune(-1);
    expect(host.storage.get('lws_mirror_p1')).toBe(before);
    expect(Object.keys(m.all()).sort()).toEqual(['a', 'b']);
  });

  it('prune normalizes updatedAt and breaks ties deterministically by key', () => {
    createHost(); const m = new MirrorStore(lampaStore(), 'p1');
    const withTime = (k: string, u: any) => ({ ...baseRecord(k, 0), updatedAt: u });
    m.put(withTime('a', 50)); m.put(withTime('b', 50)); m.put(withTime('c', 50));
    m.prune(2);
    expect(Object.keys(m.all()).sort()).toEqual(['a', 'b']);

    m.clear();
    m.put(baseRecord('a', 10));
    m.put(withTime('b', NaN));
    m.put(withTime('c', Infinity));
    m.put(withTime('d', '20'));
    m.prune(2);
    expect(Object.keys(m.all()).sort()).toEqual(['a', 'b']);
  });

  it('handles own __proto__ storage key and keeps it across put/remove', () => {
    const host = createHost();
    const seeded = JSON.parse('{"__proto__":{"key":"__proto__","title":"X","updatedAt":5}}');
    host.storage.set('lws_mirror_p1', seeded);
    const m = new MirrorStore(lampaStore(), 'p1');

    expect(m.get('__proto__')!.title).toBe('X');
    const all = m.all();
    expect(Object.prototype.hasOwnProperty.call(all, '__proto__')).toBe(true);
    expect(all['__proto__'].title).toBe('X');

    m.put(baseRecord('b', 20));
    expect(m.get('__proto__')!.title).toBe('X');
    expect(m.get('b')!.updatedAt).toBe(20);
    expect(host.storage.has('lws_mirror_p1') && Object.prototype.hasOwnProperty.call(
      host.storage.get('lws_mirror_p1') as object, '__proto__',
    )).toBe(true);
    expect(({} as any).title).toBeUndefined();

    m.remove('__proto__');
    expect(m.get('__proto__')).toBeNull();
    expect(m.get('b')!.updatedAt).toBe(20);
  });

  it('ignores invalid put inputs without writing', () => {
    const host = createHost(); const store = lampaStore(); const m = new MirrorStore(store, 'p1');
    m.put(null as any);
    m.put(undefined as any);
    m.put([] as any);
    m.put('text' as any);
    m.put({ ...baseRecord('a', 10), key: '' } as any);
    m.put({ ...baseRecord('a', 10), key: 5 } as any);
    m.put({} as any);
    expect(m.all()).toEqual({});
    expect(host.storage.has('lws_mirror_p1')).toBe(false);

    m.put(baseRecord('a', 10));
    m.put({ ...baseRecord('a', 99), key: '' } as any);
    expect(m.get('a')!.updatedAt).toBe(10);
  });

  it('isolates stored records from caller and reader mutations', () => {
    createHost(); const m = new MirrorStore(lampaStore(), 'p1');
    const input: any = { ...baseRecord('a', 10), card: { id: 1, source: 'tmdb', title: 'Card' } };
    m.put(input);
    input.title = 'changed';
    input.card.title = 'changed';
    expect(m.get('a')!.title).toBe('a');
    expect((m.get('a')!.card as any).title).toBe('Card');

    const got = m.get('a')!;
    got.title = 'mutated';
    (got.card as any).title = 'mutated';
    expect(m.get('a')!.title).toBe('a');
    expect((m.get('a')!.card as any).title).toBe('Card');

    const all = m.all();
    all['a'].title = 'all-mutated';
    (all['a'].card as any).title = 'all-mutated';
    expect(m.get('a')!.title).toBe('a');
    expect((m.get('a')!.card as any).title).toBe('Card');
  });
});
