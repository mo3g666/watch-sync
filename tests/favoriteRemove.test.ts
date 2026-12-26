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
  it('calls the handler with the card profile when Favorite.listener removes history', () => {
    const host = createHost();
    const removed: Array<{ key: string; profileId: string }> = [];
    hookFavoriteRemove((record, profileId) => removed.push({ key: record.key, profileId }));
    const record = rec();

    host.Lampa.Favorite.listener.send('remove', {
      where: 'history', method: 'id', card: { id: 1, lwsync: record, lwsyncProfileId: 'p1' },
    });

    expect(removed).toEqual([{ key: record.key, profileId: 'p1' }]);
  });

  it('ignores other bookmark changes and cards not from our row', () => {
    const host = createHost();
    const onRemove = vi.fn();
    hookFavoriteRemove(onRemove);
    const listener = host.Lampa.Favorite.listener;

    listener.send('remove', { where: 'like', method: 'id', card: { lwsync: rec(), lwsyncProfileId: 'p1' } });
    listener.send('remove', { where: 'history', method: 'card', card: { lwsync: rec(), lwsyncProfileId: 'p1' } });
    listener.send('remove', { where: 'history', method: 'id', card: { id: 2 } });
    listener.send('remove', { where: 'history', method: 'id', card: { lwsync: { key: '' }, lwsyncProfileId: 'p1' } });
    listener.send('remove', { where: 'history', method: 'id', card: { lwsync: rec() } });
    listener.send('remove', { where: 'history', method: 'id', card: { lwsync: rec(), lwsyncProfileId: '' } });
    listener.send('remove', { where: 'history', method: 'id' });

    expect(onRemove).not.toHaveBeenCalled();
  });

  it('falls back to state:changed when Favorite.listener is missing', () => {
    const host = createHost();
    host.Lampa.Favorite.listener = undefined;
    const removed: Array<{ key: string; profileId: string }> = [];
    hookFavoriteRemove((record, profileId) => removed.push({ key: record.key, profileId }));

    host.Lampa.Listener.send('state:changed', {
      target: 'favorite', method: 'remove', type: 'history',
      card: { lwsync: rec('tmdb_2'), lwsyncProfileId: 'p2' },
    });
    expect(removed).toEqual([{ key: 'tmdb_2', profileId: 'p2' }]);

    host.Lampa.Listener.send('state:changed', { target: 'favorite', reason: 'read' });
    host.Lampa.Listener.send('state:changed', {
      target: 'favorite', reason: 'update', method: 'remove', type: 'like',
      card: { lwsync: rec('tmdb_3'), lwsyncProfileId: 'p2' },
    });
    host.Lampa.Listener.send('state:changed', {
      target: 'timeline', reason: 'update', type: 'history', method: 'remove',
      card: { lwsync: rec('tmdb_4'), lwsyncProfileId: 'p2' },
    });
    expect(removed).toHaveLength(1);
  });
});
