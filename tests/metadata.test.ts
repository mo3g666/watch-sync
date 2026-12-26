import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildRecordDraft,
  compactCard,
  describePlay,
  detectEpisode,
  isValidRecord,
  itemKey,
  sanitizeKey,
  validTitle,
} from '../src/metadata';
import type { PlayMeta } from '../src/metadata';
import type { RecordData } from '../src/types';
import { createHost } from './helpers/host';

let host: ReturnType<typeof createHost>;

beforeEach(() => {
  host = createHost();
});

function makeMeta(overrides: Record<string, unknown> = {}): PlayMeta {
  const card = compactCard({ id: 123, title: 'Breaking Bad', source: 'tmdb' }, {
    id: '123', source: 'tmdb', title: 'Breaking Bad',
  });
  return {
    component: 'showy',
    hash: 'meta-hash',
    id: '123',
    title: 'Breaking Bad',
    img: 'https://image.tmdb.org/t/p/w300/bb.jpg',
    source: 'tmdb',
    season: 1,
    episode: 5,
    card,
    ...overrides,
  };
}

describe('validTitle', () => {
  it('accepts real titles and rejects empty, non-string and placeholder values', () => {
    expect(validTitle('Breaking Bad')).toBe(true);
    expect(validTitle('  Breaking Bad  ')).toBe(true);
    expect(validTitle('')).toBe(false);
    expect(validTitle('   ')).toBe(false);
    expect(validTitle('Без названия')).toBe(false);
    expect(validTitle('  Без названия  ')).toBe(false);
    expect(validTitle(null)).toBe(false);
    expect(validTitle(undefined)).toBe(false);
    expect(validTitle(42)).toBe(false);
  });
});

describe('sanitizeKey', () => {
  it('replaces unsafe characters, truncates to 120 and tolerates junk', () => {
    expect(sanitizeKey('a.b$c#d[e]f/g h')).toBe('a_b_c_d_e_f_g_h');
    expect(sanitizeKey('  spaced  ')).toBe('__spaced__');
    expect(sanitizeKey(null)).toBe('');
    expect(sanitizeKey(undefined)).toBe('');
    expect(sanitizeKey(123)).toBe('123');
    expect(sanitizeKey('x'.repeat(200)).length).toBe(120);
  });
});

describe('compactCard', () => {
  it('returns null when neither card nor fallback has an id', () => {
    expect(compactCard({}, { id: '', source: 'tmdb', title: 'Show' })).toBeNull();
    expect(compactCard(null, { id: '', source: 'tmdb', title: 'Show' })).toBeNull();
    expect(compactCard(undefined, { id: '', source: 'tmdb', title: '' })).toBeNull();
  });

  it('keeps known card fields and fills defaults for the rest', () => {
    expect(compactCard({
      id: 5,
      title: 'Show',
      poster_path: '/p.jpg',
      backdrop_path: '/b.jpg',
      release_date: '2020-01-01',
      first_air_date: '2020-02-02',
      original_title: 'Orig',
      original_name: 'OrigName',
      number_of_seasons: 2,
      vote_average: 7.5,
    }, { id: 'fb', source: 'tmdb', title: 'Fallback' })).toEqual({
      id: 5,
      source: 'tmdb',
      title: 'Show',
      name: 'Show',
      original_title: 'Orig',
      original_name: 'OrigName',
      poster_path: '/p.jpg',
      backdrop_path: '/b.jpg',
      release_date: '2020-01-01',
      first_air_date: '2020-02-02',
      number_of_seasons: 2,
      vote_average: 7.5,
    });

    expect(compactCard({ id: 5 }, { id: 'fb', source: 'tmdb', title: 'Fallback' })).toEqual({
      id: 5,
      source: 'tmdb',
      title: 'Fallback',
      name: 'Fallback',
      original_title: '',
      original_name: '',
      poster_path: '',
      backdrop_path: '',
      release_date: '',
      first_air_date: '',
      number_of_seasons: 0,
      vote_average: 0,
    });
  });

  it('prefers card id/source over fallback and defaults source to tmdb', () => {
    expect(compactCard({ id: 9, source: 'kinopoisk', title: 'A' }, {
      id: 'fb', source: 'tmdb', title: 'FB',
    })?.source).toBe('kinopoisk');
    expect(compactCard({ id: 9, title: 'A' }, { id: 'fb', source: '', title: 'FB' })?.source)
      .toBe('tmdb');
  });
});

describe('detectEpisode', () => {
  it('takes the first ready source as base and returns a complete ready pair', () => {
    expect(detectEpisode({ season_number: 3, episode_number: 4, title: 'Show S01E02' }, {}, {}))
      .toEqual({ season: 3, episode: 4 });
    expect(detectEpisode({}, { season: 9, episode: 9 }, { season: 5, episode: 6 }))
      .toEqual({ season: 5, episode: 6 });
    expect(detectEpisode({}, {}, { season: 9, episode: 9 }))
      .toEqual({ season: 9, episode: 9 });
  });

  it('does not mix fields from different ready sources', () => {
    expect(detectEpisode({ season: 2 }, {}, { episode: 9 }))
      .toEqual({ season: 2, episode: 0 });
    expect(detectEpisode({ season: 2 }, { season: 9, episode: 9 }, { season: 5, episode: 6 }))
      .toEqual({ season: 2, episode: 0 });
    expect(detectEpisode({}, {}, { episode: 4 }))
      .toEqual({ season: 0, episode: 4 });
  });

  it('fills a missing or conflicting base from a complete title match', () => {
    expect(detectEpisode({ season: 2, title: 'Show S02E07' }, {}, {}))
      .toEqual({ season: 2, episode: 7 });
    expect(detectEpisode({ season: 2, title: 'Show S09E07' }, {}, {}))
      .toEqual({ season: 2, episode: 0 });
    expect(detectEpisode({ season: 2 }, {}, { title: 'Other show S02E07' }))
      .toEqual({ season: 2, episode: 0 });
  });

  it('parses season and episode from titles in several formats', () => {
    expect(detectEpisode({ title: '1 сезон 5 серия' }, {}, {})).toEqual({ season: 1, episode: 5 });
    expect(detectEpisode({}, { name: 'Сезон 2, Серия 9' }, {})).toEqual({ season: 2, episode: 9 });
    expect(detectEpisode({ title: 'Some Show S02E07' }, {}, {})).toEqual({ season: 2, episode: 7 });
    expect(detectEpisode({}, {}, { title: 'Show.s01.e02' })).toEqual({ season: 1, episode: 2 });
    expect(detectEpisode({ title: 'Show S1E2' }, {}, {})).toEqual({ season: 1, episode: 2 });
  });

  it('returns zeros when nothing matches', () => {
    expect(detectEpisode({}, {}, {})).toEqual({ season: 0, episode: 0 });
    expect(detectEpisode(null, null, null)).toEqual({ season: 0, episode: 0 });
    expect(detectEpisode({ title: 'Plain Movie' }, { title: 'Another' }, { name: 'Third' }))
      .toEqual({ season: 0, episode: 0 });
  });
});

describe('describePlay', () => {
  it('returns null for empty input and for a placeholder title without id', () => {
    expect(describePlay({}, {})).toBeNull();
    expect(describePlay(null, null)).toBeNull();
    expect(describePlay(undefined, undefined)).toBeNull();
    expect(describePlay({ title: 'Без названия' }, {})).toBeNull();
    expect(describePlay({ title: 'Без названия', id: 'x' }, {})).toBeNull();
  });

  it('builds meta from a card with id, title, poster_path and ready season/episode', () => {
    const meta = describePlay({
      card: { id: 123, title: 'Breaking Bad', source: 'tmdb', poster_path: '/bb.jpg' },
      season: 1,
      episode: 5,
    }, {});
    expect(meta).not.toBeNull();
    expect(meta!.id).toBe('123');
    expect(meta!.title).toBe('Breaking Bad');
    expect(meta!.season).toBe(1);
    expect(meta!.episode).toBe(5);
    expect(meta!.source).toBe('tmdb');
    expect(meta!.img).toBe('https://image.tmdb.org/t/p/w300/bb.jpg');
    expect(meta!.card).not.toBeNull();
    expect(meta!.card!.id).toBe(123);
    expect(meta!.card!.title).toBe('Breaking Bad');
    expect(meta!.card!.poster_path).toBe('/bb.jpg');
  });

  it('derives id from the title and episode from card.name when card has no id', () => {
    const meta = describePlay({
      card: { title: 'Some Show', name: 'Some Show S02E07' },
    }, {});
    expect(meta).not.toBeNull();
    expect(meta!.id).toBe(sanitizeKey('Some Show'));
    expect(meta!.title).toBe('Some Show');
    expect(meta!.season).toBe(2);
    expect(meta!.episode).toBe(7);
    expect(meta!.source).toBe('tmdb');
    expect(meta!.card).not.toBeNull();
    expect(meta!.card!.id).toBe(meta!.id);
    expect(meta!.card!.source).toBe('tmdb');
    expect(meta!.card!.title).toBe('Some Show');
    expect(meta!.card!.name).toBe('Some Show S02E07');
  });

  it('picks the card by priority: first with id, else first with title/name', () => {
    const withIds = describePlay({
      card: { title: 'No Id Card' },
      movie: { id: 77, title: 'Movie Card', source: 'cub' },
    }, { card: { id: 99, title: 'Act Card' } });
    expect(withIds!.id).toBe('77');
    expect(withIds!.title).toBe('Movie Card');
    expect(withIds!.source).toBe('cub');

    const titled = describePlay({
      card: { title: 'Titled Card' },
      movie: { name: 'Named Only' },
    }, {});
    expect(titled!.id).toBe(sanitizeKey('Titled Card'));
    expect(titled!.title).toBe('Titled Card');

    const noCardId = describePlay({
      card: { name: 'Named Only' },
    }, { card: { title: 'Act Card' } });
    expect(noCardId!.id).toBe(sanitizeKey('Named Only'));
    expect(noCardId!.title).toBe('Named Only');

    const fromParams = describePlay({}, {
      params: { card: { id: 42, title: 'Params Card' } },
    });
    expect(fromParams!.id).toBe('42');
    expect(fromParams!.title).toBe('Params Card');
  });

  it('falls back through title sources and keeps original_title', () => {
    const fromAct = describePlay({}, { title: 'Act Title' });
    expect(fromAct!.title).toBe('Act Title');
    expect(fromAct!.id).toBe(sanitizeKey('Act Title'));

    const fromParams = describePlay({}, { params: { title: 'Params Title' } });
    expect(fromParams!.title).toBe('Params Title');

    const fromData = describePlay({ title: 'Data Title' }, {});
    expect(fromData!.title).toBe('Data Title');

    const original = describePlay({ movie: { id: 3, original_title: 'Original Title' } }, {});
    expect(original!.title).toBe('Original Title');
  });

  it('keeps absolute img and leaves relative img untouched without Lampa TMDB', () => {
    const absolute = describePlay({
      card: { id: 1, title: 'A', img: 'https://cdn.example/poster.jpg' },
    }, {});
    expect(absolute!.img).toBe('https://cdn.example/poster.jpg');

    const fallbackImg = describePlay({
      card: { id: 2, title: 'B', poster_path: '/p.jpg' },
      img: '/data.jpg',
    }, {});
    expect(fallbackImg!.img).toBe('https://image.tmdb.org/t/p/w300/p.jpg');

    host.Lampa.TMDB = undefined;
    const noTmdb = describePlay({ card: { id: 3, title: 'C', poster_path: '/raw.jpg' } }, {});
    expect(noTmdb!.img).toBe('/raw.jpg');

    host.Lampa.TMDB = { image: () => { throw new Error('boom'); } };
    const throwing = describePlay({ card: { id: 4, title: 'D', poster_path: '/raw2.jpg' } }, {});
    expect(throwing!.img).toBe('/raw2.jpg');
  });

  it('normalizes source and defaults it to tmdb', () => {
    expect(describePlay({ card: { id: 1, title: 'A', source: 'TMDB' } }, {})!.source).toBe('tmdb');
    expect(describePlay({ card: { id: 1, title: 'A', source: 'Kinopoisk' } }, {})!.source)
      .toBe('kinopoisk');
    expect(describePlay({ card: { id: 1, title: 'A' } }, { source: 'CUB' })!.source).toBe('cub');
  });

  it('resolves component: act component unless main/player, otherwise data component', () => {
    const card = { id: 1, title: 'A' };
    expect(describePlay({ card }, { component: 'showy' })!.component).toBe('showy');
    expect(describePlay({ card, component: 'data-comp' }, { component: 'main' })!.component)
      .toBe('data-comp');
    expect(describePlay({ card, component: 'data-comp' }, { component: 'player' })!.component)
      .toBe('data-comp');
    expect(describePlay({ card }, { component: 'player' })!.component).toBe('');
    expect(describePlay({ card, component: 'data-only' }, {})!.component).toBe('data-only');
    expect(describePlay({ card }, {})!.component).toBe('');
  });

  it('reads hash from data.timeline.hash and falls back to data.hash', () => {
    const card = { id: 1, title: 'A' };
    expect(describePlay({ card, timeline: { hash: 'h-tl' }, hash: 'h-root' }, {})!.hash)
      .toBe('h-tl');
    expect(describePlay({ card, hash: 'h-root' }, {})!.hash).toBe('h-root');
    expect(describePlay({ card }, {})!.hash).toBe('');
  });
});

describe('itemKey', () => {
  it('builds a sanitized source_id key', () => {
    expect(itemKey({ source: 'tmdb', id: 123 })).toBe('tmdb_123');
    expect(itemKey({ source: '', id: 'a b' })).toBe('tmdb_a_b');
    expect(itemKey({ source: 'tmdb', id: '' })).toBe('');
    expect(itemKey({ source: 'tmdb', id: 0 })).toBe('');
    expect(itemKey(null as any)).toBe('');
  });
});

describe('buildRecordDraft', () => {
  it('builds a draft for a mid-progress position', () => {
    const draft = buildRecordDraft({
      meta: makeMeta(),
      hash: 'input-hash',
      time: 100,
      duration: 1000,
      device: 'device-1',
    });
    expect(draft).not.toBeNull();
    expect(draft!.key).toBe('tmdb_123');
    expect(draft!.id).toBe('123');
    expect(draft!.title).toBe('Breaking Bad');
    expect(draft!.time).toBe(100);
    expect(draft!.duration).toBe(1000);
    expect(draft!.percent).toBe(10);
    expect(draft!.completed).toBe(false);
    expect(draft!.hash).toBe('input-hash');
    expect(draft!.device).toBe('device-1');
    expect(draft!.component).toBe('showy');
    expect(draft!.source).toBe('tmdb');
    expect(draft!.season).toBe(1);
    expect(draft!.episode).toBe(5);
    expect(draft!.img).toBe('https://image.tmdb.org/t/p/w300/bb.jpg');
    expect(draft!.card).toEqual(makeMeta().card);
    expect('updatedAt' in draft!).toBe(false);
  });

  it('marks a nearly finished record as completed', () => {
    const draft = buildRecordDraft({
      meta: makeMeta(),
      hash: 'h',
      time: 950,
      duration: 1000,
      device: 'd',
    });
    expect(draft).not.toBeNull();
    expect(draft!.completed).toBe(true);
    expect(draft!.time).toBe(1000);
    expect(draft!.percent).toBe(100);
  });

  it('treats exactly MAX_PERCENT as not completed and rounds percentages', () => {
    const atLimit = buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: 920, duration: 1000, device: 'd',
    });
    expect(atLimit!.completed).toBe(false);
    expect(atLimit!.percent).toBe(92);

    const above = buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: 921, duration: 1000, device: 'd',
    });
    expect(above!.completed).toBe(true);
    expect(above!.percent).toBe(100);

    const rounded = buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: 333, duration: 1000, device: 'd',
    });
    expect(rounded!.percent).toBe(33);
    expect(rounded!.time).toBe(333);
  });

  it('rejects too-short, invalid time or invalid duration records', () => {
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: 10, duration: 1000, device: 'd' }))
      .toBeNull();
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: 29, duration: 1000, device: 'd' }))
      .toBeNull();
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: 30, duration: 1000, device: 'd' }))
      .not.toBeNull();
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: -5, duration: 1000, device: 'd' }))
      .toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: Number.NaN, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: 100, duration: 0, device: 'd' }))
      .toBeNull();
    expect(buildRecordDraft({ meta: makeMeta(), hash: 'h', time: 100, duration: -1, device: 'd' }))
      .toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: 100, duration: Number.NaN, device: 'd',
    })).toBeNull();
  });

  it('rejects invalid meta and non-numeric time/duration inputs', () => {
    expect(buildRecordDraft({
      meta: makeMeta({ id: '' }), hash: 'h', time: 100, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta({ title: 'Без названия' }), hash: 'h', time: 100, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta({ title: '' }), hash: 'h', time: 100, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: null as any, hash: 'h', time: 100, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: '100' as any, duration: 1000, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: 100, duration: '1000' as any, device: 'd',
    })).toBeNull();
    expect(buildRecordDraft({
      meta: makeMeta(), hash: 'h', time: null as any, duration: 1000, device: 'd',
    })).toBeNull();
  });

  it('falls back from undefined/null input hash to the meta hash and accepts empty hash', () => {
    const fromUndefined = buildRecordDraft({
      meta: makeMeta({ hash: 'mh' }),
      hash: undefined as any,
      time: 100,
      duration: 1000,
      device: 'd',
    });
    expect(fromUndefined!.hash).toBe('mh');

    const fromNull = buildRecordDraft({
      meta: makeMeta({ hash: 'meta-hash' }),
      hash: null as any,
      time: 100,
      duration: 1000,
      device: 'd',
    });
    expect(fromNull!.hash).toBe('meta-hash');

    const bothEmpty = buildRecordDraft({
      meta: makeMeta({ hash: '' }),
      hash: '',
      time: 100,
      duration: 1000,
      device: 'd',
    });
    expect(bothEmpty).not.toBeNull();
    expect(bothEmpty!.hash).toBe('');
  });

  it('uses the meta hash when the input hash is empty', () => {
    const draft = buildRecordDraft({
      meta: makeMeta({ hash: 'meta-hash' }),
      hash: '',
      time: 100,
      duration: 1000,
      device: 'd',
    });
    expect(draft!.hash).toBe('meta-hash');
  });
});

describe('isValidRecord', () => {
  const valid: RecordData = {
    key: 'tmdb_123',
    id: '123',
    title: 'Breaking Bad',
    img: 'https://image.tmdb.org/t/p/w300/bb.jpg',
    source: 'tmdb',
    season: 1,
    episode: 5,
    time: 100,
    duration: 1000,
    percent: 10,
    completed: false,
    hash: 'h',
    component: 'showy',
    card: null,
    updatedAt: 1700000000000,
    device: 'd',
  };

  it('accepts a valid record with string or numeric id', () => {
    expect(isValidRecord(valid)).toBe(true);
    expect(isValidRecord({ ...valid, id: 123 })).toBe(true);
  });

  it('rejects non-objects, missing or invalid id/title, duration, time and updatedAt', () => {
    expect(isValidRecord(null)).toBe(false);
    expect(isValidRecord(undefined)).toBe(false);
    expect(isValidRecord('record')).toBe(false);
    expect(isValidRecord([])).toBe(false);
    expect(isValidRecord({})).toBe(false);
    expect(isValidRecord({ ...valid, key: '' })).toBe(false);
    expect(isValidRecord({ ...valid, key: null })).toBe(false);
    expect(isValidRecord({ ...valid, id: '' })).toBe(false);
    expect(isValidRecord({ ...valid, id: '   ' })).toBe(false);
    expect(isValidRecord({ ...valid, id: Number.NaN })).toBe(false);
    expect(isValidRecord({ ...valid, id: null })).toBe(false);
    expect(isValidRecord({ ...valid, title: '' })).toBe(false);
    expect(isValidRecord({ ...valid, title: 'Без названия' })).toBe(false);
    expect(isValidRecord({ ...valid, title: null })).toBe(false);
    expect(isValidRecord({ ...valid, percent: '10' })).toBe(false);
    expect(isValidRecord({ ...valid, percent: null })).toBe(false);
    expect(isValidRecord({ ...valid, percent: Number.NaN })).toBe(false);
    expect(isValidRecord({ ...valid, completed: 'false' })).toBe(false);
    expect(isValidRecord({ ...valid, completed: 0 })).toBe(false);
    expect(isValidRecord({ ...valid, completed: null })).toBe(false);
    expect(isValidRecord({ ...valid, duration: 0 })).toBe(false);
    expect(isValidRecord({ ...valid, duration: -10 })).toBe(false);
    expect(isValidRecord({ ...valid, duration: '1000' })).toBe(false);
    expect(isValidRecord({ ...valid, duration: 'abc' })).toBe(false);
    expect(isValidRecord({ ...valid, duration: true })).toBe(false);
    expect(isValidRecord({ ...valid, duration: null })).toBe(false);
    expect(isValidRecord({ ...valid, duration: [1000] })).toBe(false);
    expect(isValidRecord({ ...valid, time: -1 })).toBe(false);
    expect(isValidRecord({ ...valid, time: Number.NaN })).toBe(false);
    expect(isValidRecord({ ...valid, time: null })).toBe(false);
    expect(isValidRecord({ ...valid, time: '' })).toBe(false);
    expect(isValidRecord({ ...valid, time: true })).toBe(false);
    expect(isValidRecord({ ...valid, updatedAt: 0 })).toBe(false);
    expect(isValidRecord({ ...valid, updatedAt: -5 })).toBe(false);
    expect(isValidRecord({ ...valid, updatedAt: Number.NaN })).toBe(false);
    expect(isValidRecord({ ...valid, updatedAt: true })).toBe(false);
    expect(isValidRecord({ ...valid, updatedAt: '1700000000000' })).toBe(false);
  });

  it('rejects partial records missing key, percent or completed', () => {
    const partial = { ...valid } as Record<string, unknown>;
    delete partial.key;
    expect(isValidRecord(partial)).toBe(false);
    const noPercent = { ...valid } as Record<string, unknown>;
    delete noPercent.percent;
    expect(isValidRecord(noPercent)).toBe(false);
    const noCompleted = { ...valid } as Record<string, unknown>;
    delete noCompleted.completed;
    expect(isValidRecord(noCompleted)).toBe(false);
  });
});
