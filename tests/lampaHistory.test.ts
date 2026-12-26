import { describe, expect, it, vi } from 'vitest';
import { applyProfileHistory, buildFavoriteHistory } from '../src/lampaHistory';
import { lampaStore } from '../src/storage';
import type { RecordData } from '../src/types';
import { createHost } from './helpers/host';

function record(
  id: string | number,
  updatedAt: number,
  overrides: Partial<RecordData> = {},
): RecordData {
  return {
    key: 'tmdb_' + String(id),
    id,
    title: 'Film ' + String(id),
    img: '/img-' + String(id) + '.jpg',
    source: 'tmdb',
    season: 0,
    episode: 0,
    time: 120,
    duration: 300,
    percent: 40,
    completed: false,
    hash: 'hash-' + String(id),
    component: 'online',
    card: {
      id,
      source: 'tmdb',
      title: 'Film ' + String(id),
      name: 'Film ' + String(id),
      poster_path: '/p-' + String(id) + '.jpg',
    },
    updatedAt,
    device: 'device1',
    ...overrides,
  };
}

describe('lampaHistory', () => {
  it('replaces local history with active records sorted by updatedAt and deduplicated', () => {
    const host = createHost();
    const store = lampaStore();
    host.storageSet('favorite', { card: [], history: ['old'], like: [] });

    applyProfileHistory(store, [
      record('A', 100),
      record('B', 300),
      record('A', 50),
      record('C', 200),
    ]);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.history).toEqual(['B', 'C', 'A']);
    expect(favorite.card.map((card: any) => card.id)).toEqual(['B', 'C', 'A']);
    expect(favorite.card[0]).toMatchObject({
      id: 'B',
      source: 'tmdb',
      title: 'Film B',
      poster_path: '/p-B.jpg',
      img: '/img-B.jpg',
    });
    expect('name' in favorite.card[0]).toBe(false);
    expect(host.favoriteReads).toHaveLength(1);
    expect(host.favoriteReadCalls).toEqual([[true]]);
  });

  it('caps history at 100 newest unique cards', () => {
    createHost();
    const store = lampaStore();
    const records: RecordData[] = [];
    for (let i = 0; i < 105; i += 1) records.push(record('item-' + i, i + 1));

    const built = buildFavoriteHistory(records);
    expect(built.history).toHaveLength(100);
    expect(built.history[0]).toBe('item-104');
    expect(built.history[99]).toBe('item-5');
    expect(built.cards).toHaveLength(100);

    applyProfileHistory(store, records);
    expect(store.get<any>('favorite', {}).history).toHaveLength(100);
  });

  it('preserves other categories, their cards, extra keys and prunes orphan old-history cards', () => {
    const host = createHost();
    const store = lampaStore();
    const original = {
      card: [
        { id: 'like-1', title: 'Liked', poster_path: '/like.jpg' },
        { id: 'old-history', title: 'Old history' },
        { id: 'book-1', title: 'Bookmarked', poster_path: '/book.jpg' },
      ],
      history: ['old-history'],
      like: ['like-1'],
      book: ['book-1'],
      viewed: ['viewer-id'],
      scheduled: [],
      wath: ['x', 7],
      extraKey: { nested: true },
      custom: 'keep',
    };
    host.storageSet('favorite', original);

    applyProfileHistory(store, [record('new', 500)]);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.like).toEqual(['like-1']);
    expect(favorite.book).toEqual(['book-1']);
    expect(favorite.viewed).toEqual(['viewer-id']);
    expect(favorite.scheduled).toEqual([]);
    expect(favorite.wath).toEqual(['x', 7]);
    expect(favorite.extraKey).toEqual({ nested: true });
    expect(favorite.custom).toBe('keep');
    expect(favorite.history).toEqual(['new']);
    expect(favorite.card.map((card: any) => card.id)).toEqual(['like-1', 'book-1', 'new']);
    expect(favorite.card.some((card: any) => card.id === 'old-history')).toBe(false);
    expect(original.card).toHaveLength(3);
    expect(original.history).toEqual(['old-history']);
  });

  it('updates an existing card with fresh title and poster while keeping extra fields', () => {
    const host = createHost();
    const store = lampaStore();
    host.storageSet('favorite', {
      card: [{ id: 'film', title: 'Old title', poster_path: '/old.jpg', overview: 'keep me' }],
      history: ['film'],
    });

    applyProfileHistory(store, [record('film', 500, {
      title: 'Fresh title',
      img: '/fresh.jpg',
      card: {
        id: 'film', source: 'tmdb', title: 'Old title', name: 'Card name',
        poster_path: '/fresh.jpg',
      },
    })]);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.history).toEqual(['film']);
    expect(favorite.card).toHaveLength(1);
    expect(favorite.card[0]).toMatchObject({
      id: 'film',
      title: 'Fresh title',
      poster_path: '/fresh.jpg',
      img: '/fresh.jpg',
      overview: 'keep me',
    });
    expect('name' in favorite.card[0]).toBe(false);
  });

  it('keeps only valid poster paths and falls back to img', () => {
    const host = createHost();
    const store = lampaStore();
    const base = (id: string, cardOverrides: Record<string, unknown>, overrides: Partial<RecordData> = {}) =>
      record(id, 100, {
        img: '',
        card: { id, source: 'tmdb', title: 'T ' + id, ...cardOverrides } as any,
        ...overrides,
      });

    applyProfileHistory(store, [
      base('abs', { poster_path: 'https://cdn.example/poster.jpg' }),
      base('proto', { poster_path: '//cdn.example/poster.jpg' }, { img: '/record.jpg' }),
      base('fallback', { poster_path: '', img: '/card-img.jpg' }),
      base('valid', { poster_path: '/valid.jpg' }),
      base('invalid', { poster_path: 'poster.jpg' }),
    ]);

    const favorite = host.storageGet<any>('favorite');
    const byId: Record<string, any> = {};
    favorite.card.forEach((card: any) => { byId[String(card.id)] = card; });

    expect(byId.abs.poster_path).toBeUndefined();
    expect(byId.abs.img).toBe('https://cdn.example/poster.jpg');
    expect(byId.proto.poster_path).toBeUndefined();
    expect(byId.proto.img).toBe('/record.jpg');
    expect(byId.fallback.poster_path).toBeUndefined();
    expect(byId.fallback.img).toBe('/card-img.jpg');
    expect(byId.valid.poster_path).toBe('/valid.jpg');
    expect(byId.valid.img).toBeUndefined();
    expect(byId.invalid.poster_path).toBeUndefined();
    expect(byId.invalid.img).toBeUndefined();
  });

  it('sets original_name for TV cards and prefers a numeric card id', () => {
    createHost();
    const built = buildFavoriteHistory([
      record('named', 300, {
        title: 'Named series',
        card: {
          id: 'named', source: 'tmdb', title: 'Named series',
          original_name: 'Original series',
        },
      }),
      record('episode', 200, {
        title: 'Episode show', season: 1, episode: 2,
        card: { id: 'episode', source: 'tmdb', title: 'Episode show' },
      }),
      record('movie', 100, {
        title: 'Movie',
        card: { id: 'movie', source: 'tmdb', title: 'Movie' },
      }),
      record('series-id', 400, {
        title: 'Numeric',
        card: { id: 42, source: 'tmdb', title: 'Numeric' },
      }),
    ]);

    expect(built.history).toEqual([42, 'named', 'episode', 'movie']);
    expect(built.cards[0]).toMatchObject({ id: 42, title: 'Numeric' });
    expect(built.cards[1].original_name).toBe('Original series');
    expect(built.cards[2].original_name).toBe('Episode show');
    expect('original_name' in built.cards[3]).toBe(false);
    expect('name' in built.cards[3]).toBe(false);
  });

  it('refreshes Lampa through silent Favorite.read(true) and never emits state:changed favorite read', () => {
    const host = createHost();
    const store = lampaStore();
    const events: Array<Record<string, unknown>> = [];
    host.Lampa.Listener.follow('state:changed', (event: Record<string, unknown>) => events.push(event));

    applyProfileHistory(store, [record('A', 100)]);
    expect(host.favoriteReads).toHaveLength(1);
    expect(host.favoriteReadCalls).toEqual([[true]]);
    expect(events).toEqual([]);

    const favoriteApi = host.Lampa.Favorite;
    host.Lampa.Favorite = undefined;
    try {
      applyProfileHistory(store, [record('B', 200)]);
    } finally {
      host.Lampa.Favorite = favoriteApi;
    }
    expect(host.favoriteReadCalls).toEqual([[true]]);
    expect(host.favoriteReads).toHaveLength(1);
    expect(events).toEqual([]);
    expect(host.storageGet<any>('favorite').history).toEqual(['B']);
  });

  it('skips rewriting favorite and refreshing when the computed favorite is unchanged', () => {
    const host = createHost();
    const store = lampaStore();
    const set = vi.spyOn(store, 'set');

    applyProfileHistory(store, [record('A', 100)]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(host.favoriteReadCalls).toEqual([[true]]);

    applyProfileHistory(store, [record('A', 100)]);
    expect(set).toHaveBeenCalledTimes(1);
    expect(host.favoriteReadCalls).toHaveLength(1);

    applyProfileHistory(store, [record('A', 100), record('B', 200)]);
    expect(set).toHaveBeenCalledTimes(2);
    expect(host.favoriteReadCalls).toHaveLength(2);
  });

  it('leaves malformed favorite storage alone and ignores storage write failures', () => {
    const host = createHost();
    const store = lampaStore();
    host.storageSet('favorite', 'broken');
    expect(() => applyProfileHistory(store, [record('A', 100)])).not.toThrow();
    expect(host.storageGet('favorite')).toBe('broken');

    host.storageSet('favorite', {
      card: [{ id: 'like-1' }],
      history: ['keep'],
      like: ['like-1'],
    });
    const set = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === 'favorite') throw new Error('quota');
      set(key, value);
    });
    expect(() => applyProfileHistory(store, [record('B', 200)])).not.toThrow();
    expect(host.favoriteReads).toHaveLength(0);
    expect(host.storageGet<any>('favorite')).toEqual({
      card: [{ id: 'like-1' }],
      history: ['keep'],
      like: ['like-1'],
    });
  });
});
