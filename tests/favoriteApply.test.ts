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
