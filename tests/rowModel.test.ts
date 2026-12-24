import { describe, expect, it } from 'vitest';
import { buildContinueItems, toCardData } from '../src/rowModel';
import type { MirrorRecord } from '../src/types';

function rec(key: string, overrides: Partial<MirrorRecord> = {}): MirrorRecord {
  return {
    key, id: key, title: 'Film', img: '/film.jpg', source: 'tmdb', season: 0, episode: 0,
    time: 50, duration: 100, percent: 50, completed: false, hash: 'hash-' + key,
    component: 'online', card: null, updatedAt: 100, device: 'device1', ...overrides,
  };
}

describe('buildContinueItems', () => {
  it('filters by completion, minimum time, computed progress, id and title', () => {
    const minimum = rec('minimum', { time: 30, percent: 99, updatedAt: 200 });
    const maximum = rec('maximum', { time: 92, percent: 99 });

    expect(buildContinueItems([
      rec('completed', { completed: true }),
      rec('too-short', { time: 29 }),
      rec('too-far', { time: 923, duration: 1000, percent: 50 }),
      rec('missing-id', { id: '' }),
      rec('invalid-title', { title: 'Без названия' }),
      minimum,
      maximum,
    ])).toEqual([minimum, maximum]);
  });

  it('includes a freshly started episode before it reaches the minimum watch time', () => {
    const started = rec('started', {
      season: 2, episode: 6, time: 0, duration: 0, percent: 0,
      completed: false, started: true, updatedAt: 300,
    });
    const zero = rec('zero', { time: 0, duration: 0, percent: 0 });
    const completed = rec('completed', { completed: true, started: true });

    expect(buildContinueItems([zero, completed, started])).toEqual([started]);
  });

  it('uses the stored progress when duration is unavailable', () => {
    const resumable = rec('stored', { duration: 0, percent: 92 });
    const tooFar = rec('too-far', { duration: 0, percent: 93 });

    expect(buildContinueItems([tooFar, resumable])).toEqual([resumable]);
  });

  it('returns the four newest entries in descending order without changing the input', () => {
    const first = rec('first', { updatedAt: 500 });
    const second = rec('second', { updatedAt: 400 });
    const third = rec('third', { updatedAt: 300 });
    const fourth = rec('fourth', { updatedAt: 200 });
    const fifth = rec('fifth', { updatedAt: 100 });
    const entries = [fifth, second, fourth, first, third];

    const result = buildContinueItems(entries);

    expect(result).toEqual([first, second, third, fourth]);
    expect(result).not.toBe(entries);
    expect(entries).toEqual([fifth, second, fourth, first, third]);
  });

  it('returns no items for empty input', () => {
    expect(buildContinueItems([])).toEqual([]);
  });
});

describe('toCardData', () => {
  it('takes identity from the record and preserves poster and other fields from a copied card', () => {
    const card = Object.freeze({
      id: 'old', source: 'other', title: 'Old title', name: 'Old name',
      poster_path: '/poster.jpg', vote_average: 8,
    });
    const record = rec('film', { card });

    const data = toCardData(record);

    expect(data).toEqual({
      id: 'film', source: 'tmdb', title: 'Film', name: 'Film',
      poster_path: '/poster.jpg', img: '/film.jpg', vote_average: 8, lwsync: record,
    });
    expect(data).not.toBe(card);
    expect(data.lwsync).toBe(record);
  });

  it('uses the record image when the card has no poster', () => {
    const record = rec('film', { card: { id: 'film', source: 'tmdb', title: 'Film', original_title: 'Original' } });

    expect(toCardData(record)).toEqual({
      id: 'film', source: 'tmdb', title: 'Film', name: 'Film',
      original_title: 'Original', img: '/film.jpg', lwsync: record,
    });
  });

  it.each(['https://img.test/poster.jpg', '//img.test/poster.jpg', 'poster.jpg', 7])(
    'uses the record image instead of an invalid TMDB poster path (%s)', posterPath => {
      const card = { id: 'film', source: 'other', title: 'Film', poster_path: posterPath as string };
      const record = rec('film', { card, img: 'https://img.test/poster.jpg' });
      const result = toCardData(record);
      expect(result).not.toHaveProperty('poster_path');
      expect(result.img).toBe('https://img.test/poster.jpg');
      expect(card.poster_path).toBe(posterPath);
    },
  );

  it.each([{ card: null }, { card: ['unexpected'] }])('builds card data without a plain card (%j)', ({ card }) => {
    const record = rec('film', { card: card as unknown as MirrorRecord['card'] });

    expect(toCardData(record)).toEqual({
      id: 'film', source: 'tmdb', title: 'Film', name: 'Film', img: '/film.jpg', lwsync: record,
    });
  });
});
