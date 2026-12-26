import { expect, it } from 'vitest';
import { favoriteInitializedKey, FavoriteMirror, scopedFavoriteStore } from '../src/favoriteStore';
import { Deletions } from '../src/deletions';
import { Outbox } from '../src/outbox';
import { lampaStore } from '../src/storage';
import type { FavoriteData, RecordDraft } from '../src/types';
import { createHost } from './helpers/host';

it('isolates scoped journals and proofs from history', () => {
  createHost();
  const store = lampaStore(), scoped = scopedFavoriteStore(store);
  const history = new Outbox(store), favorite = new Outbox(scoped);
  const draft = { key: '42' } as RecordDraft;
  history.put('p', '42', draft);
  expect(favorite.entries()).toEqual([]);
  favorite.put('p', '42', draft);
  favorite.acknowledge(favorite.entries()[0]);
  expect(store.get('lws_fav_outbox', null)).not.toBeNull();
  expect(store.get('lws_fav_put_ack_p', null)).not.toBeNull();
  new Deletions(scoped).add('p', '42', 's');
  expect(new Deletions(store).entries()).toEqual([]);
  expect(new Deletions(scoped).entries('s')).toEqual([{ profileId: 'p', key: '42', space: 's' }]);
  scoped.set('favorite', 123);
  expect(store.get('favorite', 0)).toBe(123);
});

it('roundtrips valid entries per profile and removes only the requested entry', () => {
  createHost();
  const store = lampaStore();
  const entry: FavoriteData = { key: '42', category: 'book', card: { id: 42, title: 'Film', source: 'tmdb' }, updatedAt: 20, device: 'd' };
  const mirror = new FavoriteMirror(store, 'p');
  mirror.put(entry);
  expect(new FavoriteMirror(store, 'p').get('book|42')).toEqual(entry);
  expect(new FavoriteMirror(store, 'q').all()).toEqual({});
  expect(store.get('lws_fav_mirror_p', null)).toEqual({ 'book|42': entry });
  mirror.remove('book|42');
  expect(mirror.all()).toEqual({});
  expect(favoriteInitializedKey('s', 'p')).toBe('lws_fav_initialized_s_p');
});
