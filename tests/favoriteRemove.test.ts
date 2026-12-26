import { describe, expect, it, vi } from 'vitest';
import { hookFavoriteRemove } from '../src/favoriteRemove';
import type { MirrorRecord } from '../src/types';
import { createHost } from './helpers/host';

function rec(key = 'tmdb_1'): MirrorRecord {
  return {
    key, id: key, title: 'Film', img: '/film.jpg', source: 'tmdb', season: 0, episode: 0,
    time: 50, duration: 100, percent: 50, completed: false, hash: 'hash-' + key,
    component: 'online', card: null, updatedAt: 1, device: 'd1',
  };
}

describe('hookFavoriteRemove', () => {
  it('calls the handler when Favorite.listener removes history from a row card', () => {
    const host = createHost();
    const removed: MirrorRecord[] = [];
    hookFavoriteRemove(record => removed.push(record));
    const record = rec();

    host.Lampa.Favorite.listener.send('remove', {
      where: 'history', method: 'id', card: { id: 1, lwsync: record },
    });

    expect(removed).toEqual([record]);
  });

  it('ignores other bookmark changes and cards not from our row', () => {
    const host = createHost();
    const onRemove = vi.fn();
    hookFavoriteRemove(onRemove);
    const listener = host.Lampa.Favorite.listener;

    listener.send('remove', { where: 'like', method: 'id', card: { lwsync: rec() } });
    listener.send('remove', { where: 'history', method: 'card', card: { lwsync: rec() } });
    listener.send('remove', { where: 'history', method: 'id', card: { id: 2 } });
    listener.send('remove', { where: 'history', method: 'id', card: { lwsync: { key: '' } } });
    listener.send('remove', { where: 'history', method: 'id' });

    expect(onRemove).not.toHaveBeenCalled();
  });

  it('falls back to state:changed when Favorite.listener is missing', () => {
    const host = createHost();
    host.Lampa.Favorite.listener = undefined;
    const removed: MirrorRecord[] = [];
    hookFavoriteRemove(record => removed.push(record));

    host.Lampa.Listener.send('state:changed', {
      target: 'favorite', reason: 'update', method: 'remove', type: 'history',
      card: { lwsync: rec('tmdb_2') },
    });
    expect(removed.map(record => record.key)).toEqual(['tmdb_2']);

    host.Lampa.Listener.send('state:changed', { target: 'favorite', reason: 'read' });
    host.Lampa.Listener.send('state:changed', {
      target: 'favorite', reason: 'update', method: 'remove', type: 'like',
      card: { lwsync: rec('tmdb_3') },
    });
    host.Lampa.Listener.send('state:changed', {
      target: 'timeline', reason: 'update', type: 'history', method: 'remove',
      card: { lwsync: rec('tmdb_4') },
    });
    expect(removed).toHaveLength(1);
  });
});
