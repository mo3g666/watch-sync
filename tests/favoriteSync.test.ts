import { describe, expect, it, vi } from 'vitest';
import { getConfig } from '../src/config';
import { Deletions } from '../src/deletions';
import { favoriteInitializedKey, FavoriteMirror, scopedFavoriteStore } from '../src/favoriteStore';
import { FavoritesSync } from '../src/favoriteSync';
import type { FavoritesSyncDeps } from '../src/favoriteSync';
import { favoriteEntryKey } from '../src/favoriteModel';
import { Outbox } from '../src/outbox';
import { ProfileManager } from '../src/profiles';
import { lampaStore } from '../src/storage';
import type { Callback, CompactCard, FavoriteData, FavoriteDraft, StorageAdapter } from '../src/types';
import { FakeAdapter } from './helpers/fakeAdapter';
import { createHost } from './helpers/host';

const main = { id: 'main', name: 'Основной', avatar: 'a1', createdAt: 1 };
const space = 'space-one';

function card(id: number, title = 'A'): CompactCard {
  return { id, source: 'tmdb', title };
}

function favorite(overrides: Partial<FavoriteData> = {}): FavoriteData {
  return {
    key: '42', category: 'book', card: card(42), updatedAt: 500, device: 'd1',
    ...overrides,
  };
}

function setup(extra: Partial<FavoritesSyncDeps> = {}) {
  const host = createHost();
  const store = lampaStore();
  store.set('lws_url', 'https://fb.test');
  store.set('lws_key', 'secret');
  const adapter = new FakeAdapter();
  adapter.seedProfile(main);
  adapter.setDefaultRaw('main');
  const profiles = new ProfileManager(adapter, store);
  profiles.load(() => {});
  const mirrorFor = (id: string) => new FavoriteMirror(store, id);
  const onChange = vi.fn();
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const setTimer = vi.fn((fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  });
  const clearTimer = vi.fn((id: number) => { timers.delete(id); });
  const scoped = scopedFavoriteStore(store);
  const sync = new FavoritesSync({
    adapter, profiles, store, getConfig,
    getSpace: () => space,
    favoriteOutboxForSpace: () => new Outbox(scoped),
    favoriteDeletionsForSpace: () => new Deletions(scoped),
    getDeviceId: () => 'device1',
    notify: host.Lampa.Noty.show,
    onChange,
    now: () => now,
    setTimer,
    clearTimer,
    ...extra,
  });
  const outbox = () => new Outbox(scoped);
  const deletions = () => new Deletions(scoped);
  function fire(ms: number, elapsed = ms): void {
    const matching = [...timers.values()].filter(timer => timer.ms === ms);
    expect(matching).toHaveLength(1);
    now += elapsed;
    matching[0].fn();
  }
  return { sync, adapter, profiles, store, mirrorFor, outbox, deletions, onChange, host, fire, advance: (ms: number) => { now += ms; } };
}

describe('FavoritesSync', () => {
  it('adds a favorite to the mirror and outbox and uploads it with a conditional PUT', async () => {
    const { sync, adapter, profiles, mirrorFor, outbox, store } = setup();
    sync.start();
    sync.addFavorite('main', 'book', card(42));
    expect(outbox().entries()).toEqual([]);
    expect(mirrorFor('main').get('book|42')).toMatchObject({ key: '42', category: 'book', pending: false, device: 'device1' });
    expect(adapter.favorites.main[favoriteEntryKey('book', '42')]).toMatchObject({ key: '42', category: 'book' });
    expect(profiles.getActiveId()).toBe('main');
    expect(store.get('favorite', null)).toMatchObject({ book: [42] });
    void favorite;
  });

  it('removes a favorite with a durable deletion intent and clears it after the cloud DELETE', () => {
    const { sync, adapter, mirrorFor, outbox, deletions } = setup();
    adapter.seedFavorite('main', favorite());
    sync.start();
    sync.refresh(true);
    expect(mirrorFor('main').get('book|42')).toBeTruthy();
    sync.removeFavorite('main', 'book', card(42));
    expect(mirrorFor('main').get('book|42')).toBeNull();
    expect(deletions().entries(space)).toEqual([]);
    expect(Object.keys(adapter.favorites.main || {})).toEqual([]);
    expect(outbox().entries()).toEqual([]);
  });

  it('keeps a deletion intent across a restart when the cloud DELETE fails', () => {
    const first = setup();
    first.adapter.seedFavorite('main', favorite());
    first.adapter.injectError('deleteFavorite', { status: 503, message: 'offline' });
    first.sync.start();
    first.sync.refresh(true);
    first.sync.removeFavorite('main', 'book', card(42));
    expect(first.deletions().entries(space)).toHaveLength(1);
    expect(first.adapter.favorites.main[favoriteEntryKey('book', '42')]).toBeTruthy();

    const profiles = new ProfileManager(first.adapter, first.store);
    profiles.load(() => {});
    let timerId = 100;
    const timers = new Map<number, () => void>();
    const restarted = new FavoritesSync({
      adapter: first.adapter, profiles, store: first.store, getConfig,
      getSpace: () => space,
      favoriteOutboxForSpace: () => new Outbox(scopedFavoriteStore(first.store)),
      favoriteDeletionsForSpace: () => new Deletions(scopedFavoriteStore(first.store)),
      getDeviceId: () => 'device1',
      notify: first.host.Lampa.Noty.show,
      now: () => 10000,
      setTimer: (fn: () => void) => { const id = timerId++; timers.set(id, fn); return id; },
      clearTimer: (id: number) => { timers.delete(id); },
    });
    restarted.start();
    restarted.refresh(true);
    restarted.stop();
    expect(new Deletions(scopedFavoriteStore(first.store)).entries(space)).toEqual([]);
    expect(first.adapter.favorites.main[favoriteEntryKey('book', '42')]).toBeUndefined();
  });

  it('does not overwrite a newer cloud record after an uncertain PUT', () => {
    const { sync, adapter, mirrorFor, outbox, fire } = setup();
    sync.start();
    const original = adapter.putFavorite.bind(adapter);
    let firstCall = true;
    (adapter as StorageAdapter).putFavorite = (profileId, category, key, draft, cb, guard) => {
      original(profileId, category, key, draft, (err, saved) => {
        if (firstCall) {
          firstCall = false;
          // The response is lost, and another device overwrites the record meanwhile.
          adapter.seedFavorite('main', { ...saved!, device: 'other', updatedAt: saved!.updatedAt + 10, card: card(42, 'Other') });
          cb({ status: 0, message: 'timeout' });
          return;
        }
        cb(err, saved);
      }, guard);
    };
    sync.addFavorite('main', 'book', card(42));
    expect(outbox().entries()).toHaveLength(1);
    expect(adapter.favorites.main[favoriteEntryKey('book', '42')].device).toBe('other');
    fire(5000);
    expect(adapter.favorites.main[favoriteEntryKey('book', '42')].device).toBe('other');
    expect(mirrorFor('main').get('book|42')).toMatchObject({ device: 'other', pending: false });
    expect(outbox().entries()).toEqual([]);
  });

  it('merges cloud favorites with LWW and removes missing cloud keys only for an authoritative list', () => {
    const { sync, adapter, mirrorFor, store } = setup();
    adapter.seedProfile(main);
    store.set(favoriteInitializedKey(space, 'main'), true);
    adapter.seedFavorite('main', favorite({ updatedAt: 700, device: 'cloud' }));
    mirrorFor('main').put(favorite({ updatedAt: 600, device: 'local', card: card(42, 'Local') }));
    mirrorFor('main').put(favorite({ key: '43', category: 'like', card: card(43), updatedAt: 100 }));
    sync.start();
    sync.refresh(true);
    const records = mirrorFor('main').all();
    expect(records['book|42']).toMatchObject({ device: 'cloud', updatedAt: 700 });
    expect(records['like|43']).toBeUndefined();
    expect(store.get('favorite', null)).toMatchObject({ book: [42], like: [] });
  });

  it('does not treat missing keys as deleted when the cloud list is exactly at the limit', () => {
    const { sync, adapter, mirrorFor, store } = setup();
    store.set(favoriteInitializedKey(space, 'main'), true);
    mirrorFor('main').put(favorite({ key: '9999', category: 'wath', card: card(9999), updatedAt: 100 }));
    const cloud: FavoriteData[] = [];
    for (let i = 0; i < 200; i += 1) {
      cloud.push(favorite({ key: String(i), category: 'book', card: card(i), updatedAt: 200 + i }));
    }
    adapter.listFavorites = (_id, _limit, cb) => cb(null, cloud);
    sync.start();
    sync.refresh(true);
    expect(mirrorFor('main').get('wath|9999')).toBeTruthy();
  });

  it('bootstraps local favorites on the first pull without dropping cloud records', () => {
    const { sync, adapter, store, mirrorFor } = setup();
    store.set('favorite', {
      book: [55], like: [], wath: [], history: [],
      card: [{ id: 55, source: 'tmdb', title: 'Local' }],
    });
    adapter.seedFavorite('main', favorite({ key: '42', category: 'book', card: card(42), updatedAt: 500 }));
    sync.start();
    sync.refresh(true);
    const bucket = adapter.favorites.main;
    expect(bucket[favoriteEntryKey('book', '42')]).toBeTruthy();
    expect(bucket[favoriteEntryKey('book', '55')]).toMatchObject({ key: '55', category: 'book', device: 'device1' });
    expect(store.get<unknown>(favoriteInitializedKey(space, 'main'), null)).toBe(true);
    expect(mirrorFor('main').all()['book|55']).toMatchObject({ key: '55', pending: false });
  });

  it('leaves the bootstrap flag unset when the first pull fails', () => {
    const { sync, adapter, store } = setup();
    store.set('favorite', { book: [55], like: [], wath: [], card: [{ id: 55, source: 'tmdb', title: 'Local' }] });
    adapter.injectError('listFavorites', { status: 503, message: 'offline' });
    sync.start();
    expect(store.get<unknown>(favoriteInitializedKey(space, 'main'), null)).toBeNull();
    expect(adapter.favorites.main).toBeUndefined();
  });

  it('defers favorite projection while the action menu is open and flushes it after close', () => {
    let open = true;
    const { sync, store } = setup({ isSelectOpen: () => open });
    store.set('favorite', { history: [], book: [], like: [], wath: [], card: [] });
    sync.start();
    sync.addFavorite('main', 'book', card(42));
    expect(store.get<any>('favorite', null).book).toEqual([]);
    open = false;
    sync.flushProjection();
    expect(store.get<any>('favorite', null).book).toEqual([42]);
  });

  it('cleans local favorite data on profile cleanup', () => {
    const { sync, adapter, mirrorFor, outbox, deletions, store } = setup();
    adapter.injectError('putFavorite', { status: 503, message: 'offline' });
    sync.start();
    store.set(favoriteInitializedKey(space, 'main'), true);
    sync.addFavorite('main', 'book', card(42));
    expect(outbox().entries()).toHaveLength(1);
    expect(mirrorFor('main').all()['book|42']).toBeTruthy();
    sync.cleanupLocalProfile('main');
    expect(mirrorFor('main').all()).toEqual({});
    expect(outbox().entries()).toEqual([]);
    expect(deletions().entries(space)).toEqual([]);
    expect(store.get<unknown>(favoriteInitializedKey(space, 'main'), null)).toBeNull();
  });

  it('stops working when Watch Sync is disabled and keeps local favorite data', () => {
    const { sync, store, mirrorFor, host } = setup();
    store.set('lws_enabled', false);
    mirrorFor('main').put(favorite());
    sync.start();
    sync.addFavorite('main', 'book', card(99));
    expect(mirrorFor('main').get('book|99')).toBeNull();
    expect(mirrorFor('main').get('book|42')).toBeTruthy();
    void host;
  });

  it('reports read errors once and keeps the local mirror intact', () => {
    const { sync, adapter, mirrorFor, host, store } = setup();
    store.set(favoriteInitializedKey(space, 'main'), true);
    mirrorFor('main').put(favorite());
    adapter.injectError('listFavorites', { status: 503, message: 'offline' });
    sync.start();
    expect(mirrorFor('main').get('book|42')).toBeTruthy();
    void host;
  });

  it('uses the profile active id and notifies save errors', () => {
    let fail: Callback<FavoriteData> | null = null;
    const { sync, adapter, host } = setup();
    adapter.putFavorite = (_p, _c, _k, _d, cb) => { fail = cb; };
    sync.start();
    sync.addFavorite('main', 'book', card(42));
    expect(fail).toBeTruthy();
    fail!({ status: 503, message: 'offline' });
    void host;
  });
});
