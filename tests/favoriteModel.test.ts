import { expect, it } from 'vitest';
import { favoriteCardFromEvent, favoriteCardFromRecord, favoriteEntryKey, favoriteFingerprint, isValidFavoriteCategory, isValidFavoriteData } from '../src/favoriteModel';
import type { FavoriteData, RecordData } from '../src/types';

const record: FavoriteData = { category: 'book', key: '42', card: { id: 42, source: 'tmdb', title: 'Film' }, device: 'a', updatedAt: 20 };

it('keys favorites by category and unmodified Lampa id', () => {
  expect(favoriteEntryKey('book', '42')).toBe('book|42');
  expect(['book', 'like', 'wath', 'watch', 'history', 'look'].filter(isValidFavoriteCategory)).toEqual(['book', 'like', 'wath']);
});

it('rejects malformed or mismatched cloud records', () => {
  expect(isValidFavoriteData(record)).toBe(true);
  for (const invalid of [null, [], { ...record, key: 'wrong' }, { ...record, card: {} }, { ...record, updatedAt: NaN }, { ...record, category: 'history' }]) {
    expect(isValidFavoriteData(invalid)).toBe(false);
  }
});

it('extracts a compact snapshot from an event or from a history record', () => {
  expect(favoriteCardFromEvent({ id: 42, name: 'Film', img: 'poster', unrelated: true })).toMatchObject({ id: 42, title: 'Film', img: 'poster' });
  expect(favoriteCardFromEvent({ name: 'No id' })).toBeNull();
  expect(favoriteCardFromRecord({ id: 42, source: 'tmdb', title: 'Film', card: null } as RecordData)).toMatchObject(record.card);
});

it('does not mark movies and full-length cartoons as TV series', () => {
  const movie = favoriteCardFromEvent({ id: 10, source: 'tmdb', title: 'Movie', poster_path: '/m.jpg' });
  expect(movie).toMatchObject({ id: 10, title: 'Movie' });
  expect('name' in (movie as any)).toBe(false);
  expect('original_name' in (movie as any)).toBe(false);

  const cartoon = favoriteCardFromRecord({
    id: 11, source: 'tmdb', title: 'Cartoon', season: 0, episode: 0,
    card: { id: 11, source: 'tmdb', title: 'Cartoon', name: 'Cartoon' },
  } as RecordData);
  expect(cartoon).toMatchObject({ id: 11, title: 'Cartoon' });
  expect('name' in (cartoon as any)).toBe(false);

  const show = favoriteCardFromRecord({
    id: 12, source: 'tmdb', title: 'Show', season: 1, episode: 2,
    card: { id: 12, source: 'tmdb', title: 'Show', original_name: 'Show' },
  } as RecordData);
  expect(show).toMatchObject({ id: 12, title: 'Show', name: 'Show', original_name: 'Show' });
});

it('ignores field ordering and server time in a mutation fingerprint', () => {
  expect(favoriteFingerprint(record)).toBe(favoriteFingerprint({ ...record, updatedAt: 30, card: { title: 'Film', source: 'tmdb', id: 42 } }));
  expect(favoriteFingerprint(record)).not.toBe(favoriteFingerprint({ ...record, device: 'b' }));
});
