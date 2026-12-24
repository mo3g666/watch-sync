import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KEYS } from '../src/config';
import {
  applyProfileTimeline,
  buildTimelineMap,
  deleteTimelineSnapshot,
  loadTimelineSnapshot,
  saveTimelineSnapshot,
  snapshotKey,
  switchTimelineProfile,
  timelineFilename,
} from '../src/snapshots';
import { lampaStore } from '../src/storage';
import type { RecordData } from '../src/types';
import { createHost } from './helpers/host';

let host: ReturnType<typeof createHost>;
let store: ReturnType<typeof lampaStore>;

const initialMap = { h1: { time: 100, percent: 10, updated: 1 } };
const movie: RecordData = {
  key: 'tmdb_123', id: 123, title: 'Film', img: '', source: 'tmdb', season: 0, episode: 0,
  time: 90, duration: 300, percent: 30, completed: false, hash: 'movieHash',
  component: 'online', card: null, updatedAt: 1234, device: 'device1',
};

function seedTimeline(map: Record<string, unknown> = initialMap): void {
  host.storageSet('file_view', map);
  host.Lampa.Timeline.read();
}

function countReads(): () => number {
  const original = host.Lampa.Timeline.read;
  let reads = 0;
  host.Lampa.Timeline.read = () => {
    reads += 1;
    original();
  };
  return () => reads;
}

beforeEach(() => {
  host = createHost();
  store = lampaStore();
});

describe('snapshots', () => {
  it('builds Lampa roads keyed by hash with normalized card links and progress', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(5678);
    try {
      expect(buildTimelineMap([
        movie,
        { ...movie, hash: 'series', id: 'AB/CD', season: 2, episode: 3, completed: true,
          card: { id: 'AB/CD', source: 'My-Source', title: 'Series' } },
        { ...movie, hash: 'named', source: 'cub', card: { id: 123, source: '', title: 'Series', original_name: 'Series' },
          percent: NaN, updatedAt: 0 },
        { ...movie, hash: 'high', source: '', id: 'x'.repeat(70), percent: 120 },
        { ...movie, hash: '__proto__', percent: -5 },
        { ...movie, hash: '' },
        { ...movie, hash: 'badId', id: '' },
      ])).toEqual({
        movieHash: { time: 90, duration: 300, percent: 30, profile: 0, updated: 1234, card: 'movie_123' },
        series: { time: 90, duration: 300, percent: 100, profile: 0, updated: 1234, card: 'mysource_tv_abcd', season: 2, episode: 3 },
        named: { time: 90, duration: 300, percent: 30, profile: 0, updated: 5678, card: 'tv_123' },
        high: { time: 90, duration: 300, percent: 100, profile: 0, updated: 1234, card: 'movie_' + 'x'.repeat(58) },
        ['__proto__']: { time: 90, duration: 300, percent: 0, profile: 0, updated: 1234, card: 'movie_123' },
      });
    } finally {
      now.mockRestore();
    }
  });

  it('replaces live history, saves an independent profile snapshot and reloads Timeline', () => {
    seedTimeline();
    const reads = countReads();
    applyProfileTimeline(store, 'p1', [movie]);

    const live = host.storageGet<Record<string, any>>('file_view');
    const snapshot = host.storageGet<Record<string, any>>('lws_snap_file_view_p1');
    expect(Object.keys(live)).toEqual(['movieHash']);
    expect(host.Lampa.Timeline.views).toEqual(live);
    expect(reads()).toBe(1);
    expect(snapshot).toEqual(live);
    live.movieHash.time = 999;
    expect(snapshot.movieHash.time).toBe(90);
  });

  it('skips rewriting live history and reloading Timeline when the map is unchanged', () => {
    seedTimeline();
    const reads = countReads();
    applyProfileTimeline(store, 'p1', [movie]);
    expect(reads()).toBe(1);

    const set = vi.spyOn(store, 'set');
    applyProfileTimeline(store, 'p1', [movie]);
    expect(set).not.toHaveBeenCalled();
    expect(reads()).toBe(1);

    applyProfileTimeline(store, 'p1', [{ ...movie, time: 150 }]);
    expect(set).toHaveBeenCalledTimes(2);
    expect(reads()).toBe(2);
  });

  it('reloads live history even when writing its snapshot fails', () => {
    const set = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === 'lws_snap_file_view_p1') throw new Error('quota');
      set(key, value);
    });
    expect(() => applyProfileTimeline(store, 'p1', [movie])).not.toThrow();
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(['movieHash']);
  });

  it('saves the current Timeline map into the profile snapshot key', () => {
    seedTimeline();
    saveTimelineSnapshot(store, 'p1');

    expect(KEYS.SNAPSHOT_PREFIX).toBe('lws_snap_');
    expect(host.storageGet('lws_snap_file_view_p1')).toEqual(initialMap);
    expect(store.get(snapshotKey('file_view', 'p1'), null)).toEqual(initialMap);
    expect(host.storageGet('file_view')).toEqual(initialMap);
  });

  it('saves the old profile, loads the empty target profile and switches back with its map', () => {
    const reads = countReads();
    seedTimeline();
    const before = reads();

    switchTimelineProfile(store, 'p1', 'p2');
    expect(host.storageGet('lws_snap_file_view_p1')).toEqual(initialMap);
    expect(host.storageGet('file_view')).toEqual({});
    expect(host.Lampa.Timeline.views).toEqual({});
    expect(reads()).toBe(before + 1);

    const secondMap = { h2: { time: 200, percent: 20, updated: 2 } };
    store.set('file_view', secondMap);
    switchTimelineProfile(store, 'p2', 'p1');
    expect(host.storageGet('lws_snap_file_view_p2')).toEqual(secondMap);
    expect(host.storageGet('file_view')).toEqual(initialMap);
    expect(host.Lampa.Timeline.views).toEqual(initialMap);
    expect(reads()).toBe(before + 2);
  });

  it('loads the target snapshot without saving when fromProfileId is null', () => {
    seedTimeline();
    saveTimelineSnapshot(store, 'p1');
    store.set('file_view', {});

    switchTimelineProfile(store, null, 'p1');
    expect(host.storage.has('lws_snap_file_view_p1')).toBe(true);
    expect(host.storageGet('file_view')).toEqual(initialMap);
    expect(host.Lampa.Timeline.views).toEqual(initialMap);
  });

  it('deletes only the profile snapshot key and leaves the live Timeline map alone', () => {
    seedTimeline();
    saveTimelineSnapshot(store, 'p1');
    saveTimelineSnapshot(store, 'p2');

    deleteTimelineSnapshot(store, 'p1');
    expect(host.storage.has('lws_snap_file_view_p1')).toBe(false);
    expect(host.storageGet('lws_snap_file_view_p1')).toBeUndefined();
    expect(host.storageGet('lws_snap_file_view_p2')).toEqual(initialMap);
    expect(host.storageGet('file_view')).toEqual(initialMap);
  });

  it('isolates snapshots per CUB filename and encodes the filename in the key', () => {
    seedTimeline();
    saveTimelineSnapshot(store, 'p1');

    host.Lampa.Timeline.filename = () => 'file_view_7';
    expect(timelineFilename()).toBe('file_view_7');
    const cubMap = { h7: { time: 700, percent: 70, updated: 7 } };
    host.storageSet('file_view_7', cubMap);
    saveTimelineSnapshot(store, 'p1');

    expect(host.storageGet('lws_snap_file_view_p1')).toEqual(initialMap);
    expect(host.storageGet('lws_snap_file_view_7_p1')).toEqual(cubMap);
    expect('lws_snap_file_view_p1').not.toBe('lws_snap_file_view_7_p1');
    expect(snapshotKey('a/b c', 'p1')).toBe('lws_snap_a%2Fb%20c_p1');
  });

  it('does not throw when Lampa.Timeline.read is missing or throws', () => {
    seedTimeline();
    host.Lampa.Timeline.read = undefined;

    expect(() => loadTimelineSnapshot(store, 'p2')).not.toThrow();
    expect(host.storageGet('file_view')).toEqual({});
    expect(() => saveTimelineSnapshot(store, 'p2')).not.toThrow();

    host.Lampa.Timeline.read = () => {
      throw new Error('read failed');
    };
    expect(() => loadTimelineSnapshot(store, 'p3')).not.toThrow();
    expect(host.storageGet('file_view')).toEqual({});
  });

  it('does not alias live and snapshot maps in in-memory stores', () => {
    const live = { h1: { time: 100, percent: 10, updated: 1 } };
    host.storageSet('file_view', live);
    host.Lampa.Timeline.read();
    saveTimelineSnapshot(store, 'p1');

    live.h1.time = 999;
    (live as Record<string, unknown>).extra = { time: 1 };
    const saved = host.storageGet<Record<string, any>>('lws_snap_file_view_p1');
    expect(saved).toEqual(initialMap);
    expect(saved).not.toBe(live);
    expect(saved.h1).not.toBe(live.h1);

    const fresh = { h2: { time: 200, percent: 20, updated: 2 } };
    host.storageSet('file_view', fresh);
    host.Lampa.Timeline.read();
    switchTimelineProfile(store, 'p2', 'p1');
    const loaded = host.storageGet<Record<string, any>>('file_view');
    expect(loaded).toEqual(initialMap);
    loaded.h1.time = 777;
    loaded.injected = { time: 3 };
    expect(host.storageGet('lws_snap_file_view_p1')).toEqual(initialMap);

    const secondSaved = { h3: { time: 300, percent: 30, updated: 3 } };
    host.storageSet('file_view', secondSaved);
    saveTimelineSnapshot(store, 'p3');
    const snap = host.storageGet<Record<string, any>>('lws_snap_file_view_p3');
    snap.h3.time = 888;
    snap.injected = { time: 4 };
    expect(host.storageGet('file_view')).toEqual({ h3: { time: 300, percent: 30, updated: 3 } });
    expect(secondSaved).toEqual({ h3: { time: 300, percent: 30, updated: 3 } });
  });

  it('stores an empty map snapshot when the live value is not serializable', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    host.storageSet('file_view', circular);

    expect(() => saveTimelineSnapshot(store, 'p1')).not.toThrow();
    expect(host.storageGet('lws_snap_file_view_p1')).toEqual({});

    host.storageSet('file_view', undefined);
    saveTimelineSnapshot(store, 'p2');
    expect(host.storageGet('lws_snap_file_view_p2')).toEqual({});
  });

  it('falls back to file_view when Timeline or filename is unavailable', () => {
    const timeline = host.Lampa.Timeline;
    host.Lampa.Timeline.filename = undefined;
    expect(timelineFilename()).toBe('file_view');
    host.Lampa.Timeline = undefined;
    expect(timelineFilename()).toBe('file_view');
    expect(() => loadTimelineSnapshot(store, 'p1')).not.toThrow();
    host.Lampa.Timeline = timeline;
  });
});
