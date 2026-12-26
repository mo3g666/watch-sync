import { expect, it, vi } from 'vitest';
import { applyProfileFavorites } from '../src/favoriteApply';
import type { FavoriteData } from '../src/types';
import { lampaStore } from '../src/storage';
import { createHost } from './helpers/host';

const entry = (id: number, category: FavoriteData['category'], updatedAt: number): FavoriteData => ({
  key: String(id), category, updatedAt, device: 'd', card: { id, title: 'Film ' + id, source: 'tmdb' },
});

it('projects ordered categories, preserving the history, CUB marks and their cards', () => {
  const host = createHost();
  host.storageSet('favorite', { book: [7], history: [5], look: [6], viewed: [5], scheduled: [], continued: [], thrown: [], card: [
    { id: 1, custom: true }, { id: 5, historyOnly: true }, { id: 6, cubOnly: true }, { id: 7 },
  ] });
  applyProfileFavorites(lampaStore(), [entry(1, 'book', 10), entry(1, 'wath', 11), entry(2, 'book', 12), entry(3, 'like', 13)]);
  const result = host.storageGet<any>('favorite');
  expect(result).toMatchObject({ book: [2, 1], like: [3], wath: [1], history: [5], look: [6], viewed: [5] });
  expect(result.card.map((card: any) => card.id).sort()).toEqual([1, 2, 3, 5, 6]);
  expect(result.card).toEqual(expect.arrayContaining([{ id: 5, historyOnly: true }, { id: 6, cubOnly: true }, expect.objectContaining({ id: 1, custom: true })]));
});

it.each([undefined, 'corrupt'])('repairs missing or corrupt favorite (%s) and refreshes only on change', initial => {
  const host = createHost();
  const read = vi.fn();
  (globalThis as any).Lampa.Favorite.read = read;
  if (initial !== undefined) host.storageSet('favorite', initial);
  const records = [entry(1, 'book', 10)];
  applyProfileFavorites(lampaStore(), records);
  applyProfileFavorites(lampaStore(), records);
  expect(host.storageGet('favorite')).toMatchObject({ card: [{ id: 1 }], book: [1], like: [], wath: [], history: [] });
  expect(read.mock.calls).toEqual([[true]]);
});

it('keeps movie cards without name in every favorite category and TV cards with name', () => {
  const host = createHost();
  const records: FavoriteData[] = [
    { key: '1', category: 'book', updatedAt: 30, device: 'd', card: { id: 1, title: 'Movie', source: 'tmdb' } },
    { key: '2', category: 'like', updatedAt: 31, device: 'd', card: { id: 2, title: 'Cartoon', source: 'tmdb' } },
    { key: '3', category: 'wath', updatedAt: 32, device: 'd', card: { id: 3, title: 'Movie later', source: 'tmdb' } },
    { key: '4', category: 'like', updatedAt: 33, device: 'd', card: { id: 4, title: 'Show', name: 'Show', original_name: 'Show', source: 'tmdb' } },
    { key: '5', category: 'book', updatedAt: 34, device: 'd', card: { id: 5, title: 'Legacy movie', name: 'Legacy movie', source: 'tmdb' } },
  ];
  applyProfileFavorites(lampaStore(), records);
  const cards = host.storageGet<any>('favorite').card;
  const byId = (id: number) => cards.find((card: any) => card.id === id);
  expect('name' in byId(1)).toBe(false);
  expect('name' in byId(2)).toBe(false);
  expect('name' in byId(3)).toBe(false);
  expect('name' in byId(5)).toBe(false);
  expect(byId(4).name).toBe('Show');
});

it('refreshes an already open Favorites screen but not unrelated activities', () => {
  const host = createHost();
  const refresh = vi.fn();
  (host.Lampa.Activity as any).active = () => ({ component: 'bookmarks', activity: { refresh } });
  applyProfileFavorites(lampaStore(), [entry(1, 'like', 10)]);
  expect(refresh).toHaveBeenCalledTimes(1);

  refresh.mockClear();
  (host.Lampa.Activity as any).active = () => ({ component: 'main', activity: { refresh } });
  applyProfileFavorites(lampaStore(), [entry(2, 'like', 11)]);
  expect(refresh).not.toHaveBeenCalled();

  (host.Lampa.Activity as any).active = () => ({ component: 'favorite', activity: { refresh } });
  applyProfileFavorites(lampaStore(), [entry(3, 'like', 12)]);
  expect(refresh).toHaveBeenCalledTimes(1);
});
