import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Capture } from '../src/capture';
import { getConfig, KEYS, LIMITS } from '../src/config';
import { Deletions } from '../src/deletions';
import { MirrorStore } from '../src/mirror';
import { Outbox } from '../src/outbox';
import { connectionFingerprint } from '../src/space';
import { lampaStore } from '../src/storage';
import { withTimelineSuppressed } from '../src/timelineGuard';
import { createHost } from './helpers/host';

let host: ReturnType<typeof createHost>;
let store: ReturnType<typeof lampaStore>;
let outbox: Outbox;
let deletions: Deletions;
let mirror: MirrorStore;
let capture: Capture;
let queued: Array<{ profileId: string; key: string }>;
let destroyed: number;
let changed: number;
let space: string;

function makeCapture(): Capture {
  return new Capture({
    outbox,
    deletions,
    mirrorFor: (profileId: string) => new MirrorStore(store, profileId),
    getActiveProfileId: () => 'p1',
    getDeviceId: () => 'dev1',
    getConfig,
    onQueued: (profileId: string, key: string) => {
      queued.push({ profileId, key });
    },
    onChanged: () => {
      changed += 1;
    },
    onPlayerDestroyed: () => {
      destroyed += 1;
    },
  });
}

const firstPlay = {
  card: { id: 123, title: 'BB', source: 'tmdb' },
  season: 1,
  episode: 5,
  timeline: { hash: 'h1' },
};

beforeEach(() => {
  host = createHost();
  store = lampaStore();
  space = connectionFingerprint(getConfig());
  outbox = new Outbox(store);
  deletions = new Deletions(store);
  mirror = new MirrorStore(store, 'p1');
  queued = [];
  destroyed = 0;
  changed = 0;
  capture = makeCapture();
});

describe('capture', () => {
  it('captures a timeline update after player start into outbox and mirror', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    const record = outbox.get('p1', 'tmdb_123');
    expect(record).not.toBeNull();
    expect(record?.time).toBe(100);
    expect(record?.title).toBe('BB');
    expect(record?.season).toBe(1);
    expect(record?.episode).toBe(5);
    expect(record?.device).toBe('dev1');
    expect(record).not.toHaveProperty('pending');
    expect(record).not.toHaveProperty('updatedAt');

    const mirrorRecord = mirror.get('tmdb_123');
    expect(mirrorRecord).not.toBeNull();
    expect(mirrorRecord?.pending).toBe(true);
    expect(mirrorRecord?.updatedAt).toBeGreaterThan(0);
    expect(mirrorRecord?.time).toBe(100);
    expect(queued).toEqual([{ profileId: 'p1', key: 'tmdb_123' }]);
  });

  it('evicts the oldest mirror entry when new progress exceeds the limit', () => {
    capture.handlePlayerStart(firstPlay);
    capture.handleTimelineUpdate('h1', { time: 100, duration: 1000 });
    const template = mirror.get('tmdb_123')!;
    mirror.clear();
    for (let i = 0; i < LIMITS.MIRROR_LIMIT; i += 1) {
      mirror.put({ ...template, key: 'old-' + i, updatedAt: i });
    }

    capture.handleTimelineUpdate('h1', { time: 120, duration: 1000 });

    expect(Object.keys(mirror.all())).toHaveLength(LIMITS.MIRROR_LIMIT);
    expect(mirror.get('old-0')).toBeNull();
    expect(mirror.get('tmdb_123')).toMatchObject({ time: 120, pending: true });
  });

  it('keeps progress queued when the mirror write hits a storage quota', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    const set = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === KEYS.MIRROR_PREFIX + 'p1') throw new Error('quota');
      set(key, value);
    });

    expect(() => host.emitTimelineUpdate('h1', { time: 100, duration: 1000 })).not.toThrow();
    expect(outbox.get('p1', 'tmdb_123')).toMatchObject({ time: 100 });
    expect(queued).toEqual([{ profileId: 'p1', key: 'tmdb_123' }]);
  });

  it('ignores updates when no play metadata is available', () => {
    capture.start();
    host.emitPlayer('start', {});
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    expect(outbox.entries()).toEqual([]);
    expect(mirror.all()).toEqual({});
    expect(queued).toEqual([]);
  });

  it('marks near-finished playback as completed at full duration', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 950, duration: 1000, updated: 1 });

    const record = outbox.get('p1', 'tmdb_123');
    expect(record?.completed).toBe(true);
    expect(record?.time).toBe(1000);
    expect(record?.percent).toBe(100);
  });

  it('keeps a completed series visible when the next episode starts before the 30-second threshold', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 950, duration: 1000, updated: 1 });
    expect(mirror.get('tmdb_123')).toMatchObject({ completed: true, episode: 5 });

    const nextPlay = {
      card: { id: 123, title: 'BB', source: 'tmdb' },
      season: 1,
      episode: 6,
      timeline: { hash: 'h2' },
    };
    host.emitPlayer('start', nextPlay);

    expect(mirror.get('tmdb_123')).toMatchObject({
      completed: false, started: true, season: 1, episode: 6, hash: 'h2',
      time: 0, duration: 0, percent: 0,
    });
    expect(changed).toBe(1);

    host.emitTimelineUpdate('h2', { time: 10, duration: 1000, updated: 2 });
    expect(mirror.get('tmdb_123')).toMatchObject({ started: true, episode: 6, time: 0 });

    host.emitTimelineUpdate('h2', { time: 100, duration: 1000, updated: 3 });
    expect(mirror.get('tmdb_123')).toMatchObject({ episode: 6, time: 100, completed: false, pending: true });
    expect(mirror.get('tmdb_123')?.started).toBeUndefined();
  });

  it('clears a pending deletion when new progress is captured', () => {
    capture.start();
    deletions.add('p1', 'tmdb_123', space);
    deletions.add('p1', 'other', space);
    deletions.add('p2', 'tmdb_123', space);
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    expect(deletions.has('p1', 'tmdb_123', space)).toBe(false);
    expect(deletions.has('p1', 'other', space)).toBe(true);
    expect(deletions.has('p2', 'tmdb_123', space)).toBe(true);
  });

  it('clears a pending deletion when the next episode of a completed series starts', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 950, duration: 1000, updated: 1 });
    deletions.add('p1', 'tmdb_123', space);

    host.emitPlayer('start', {
      card: { id: 123, title: 'BB', source: 'tmdb' },
      season: 1,
      episode: 6,
      timeline: { hash: 'h2' },
    });

    expect(deletions.has('p1', 'tmdb_123', space)).toBe(false);
    expect(mirror.get('tmdb_123')).toMatchObject({ started: true, episode: 6 });
  });

  it('does not clear a pending deletion for the same completed episode', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 950, duration: 1000, updated: 1 });
    deletions.add('p1', 'tmdb_123', space);

    host.emitPlayer('start', firstPlay);

    expect(deletions.has('p1', 'tmdb_123', space)).toBe(true);
    expect(mirror.get('tmdb_123')).toMatchObject({ completed: true });
    expect(mirror.get('tmdb_123')?.started).toBeUndefined();
  });

  it('does not clear a pending deletion when episode metadata is missing', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 950, duration: 1000, updated: 1 });
    deletions.add('p1', 'tmdb_123', space);

    host.emitPlayer('start', {
      card: { id: 123, title: 'BB', source: 'tmdb' },
      timeline: { hash: 'h2' },
    });

    expect(deletions.has('p1', 'tmdb_123', space)).toBe(true);
    expect(mirror.get('tmdb_123')).toMatchObject({ completed: true, season: 1, episode: 5 });
  });

  it('keeps a pending deletion when the player is opened without new progress', () => {
    capture.start();
    deletions.add('p1', 'tmdb_123', space);

    host.emitPlayer('start', firstPlay);
    expect(deletions.has('p1', 'tmdb_123', space)).toBe(true);

    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    expect(deletions.has('p1', 'tmdb_123', space)).toBe(false);
  });

  it('does not clear a pending deletion from a late update after player destroy', () => {
    capture.start();
    deletions.add('p1', 'tmdb_123', space);
    host.emitPlayer('start', firstPlay);
    host.emitPlayer('destroy');

    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    expect(deletions.has('p1', 'tmdb_123', space)).toBe(true);
    expect(outbox.get('p1', 'tmdb_123')).toBeNull();
  });

  it('skips updates below the minimum watch time', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 10, duration: 1000, updated: 1 });

    expect(outbox.entries()).toEqual([]);
    expect(mirror.all()).toEqual({});
    expect(queued).toEqual([]);
  });

  it('re-reads metadata for a new hash from the current play data', () => {
    capture.start();
    host.emitPlayer('start', { ...firstPlay, card: { id: 123, title: 'First', source: 'tmdb' } });
    host.Lampa.Player.play({
      card: { id: 456, title: 'Second', source: 'tmdb' },
      timeline: { hash: 'h2' },
    });
    host.emitTimelineUpdate('h2', { time: 200, duration: 1000, updated: 2 });

    const record = outbox.get('p1', 'tmdb_456');
    expect(record).not.toBeNull();
    expect(record?.title).toBe('Second');
    expect(record?.time).toBe(200);
    expect(record?.hash).toBe('h2');
    expect(outbox.get('p1', 'tmdb_123')).toBeNull();
    expect(queued).toEqual([{ profileId: 'p1', key: 'tmdb_456' }]);
  });

  it('does not store discovered metadata whose hash differs from the update hash', () => {
    capture.start();
    host.emitPlayer('start', {});
    host.Lampa.Player.play({
      card: { id: 456, title: 'Second', source: 'tmdb' },
      timeline: { hash: 'h2' },
    });
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    expect(outbox.entries()).toEqual([]);
    expect(mirror.all()).toEqual({});
    expect(queued).toEqual([]);

    host.Lampa.Player.play({
      card: { id: 789, title: 'Third', source: 'tmdb' },
      timeline: { hash: 'h1' },
    });
    host.emitTimelineUpdate('h1', { time: 150, duration: 1000, updated: 2 });

    expect(outbox.get('p1', 'tmdb_456')).toBeNull();
    expect(outbox.get('p1', 'tmdb_789')?.title).toBe('Third');
    expect(outbox.get('p1', 'tmdb_789')?.time).toBe(150);
  });

  it('ignores a late update when current player data belongs to another title', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.Lampa.Player.play({
      card: { id: 456, title: 'Second', source: 'tmdb' },
      timeline: { hash: 'h2' },
    });
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });

    expect(outbox.get('p1', 'tmdb_123')).toBeNull();
    expect(outbox.get('p1', 'tmdb_456')).toBeNull();
    expect(queued).toEqual([]);
  });

  it('captures metadata from the Player.listener ready event', () => {
    capture.start();
    host.emitPlayer('ready', {
      card: { id: 456, title: 'Ready', source: 'tmdb' },
      timeline: { hash: 'h9' },
    });
    host.emitTimelineUpdate('h9', { time: 120, duration: 1000, updated: 1 });

    const record = outbox.get('p1', 'tmdb_456');
    expect(record).not.toBeNull();
    expect(record?.title).toBe('Ready');
    expect(record?.time).toBe(120);
    expect(queued).toEqual([{ profileId: 'p1', key: 'tmdb_456' }]);
  });

  it('allows ready to fill the hash of the same title after start', () => {
    capture.start();
    host.emitPlayer('start', { card: firstPlay.card });
    host.emitPlayer('ready', {
      card: firstPlay.card,
      timeline: { hash: 'h2' },
    });
    host.emitTimelineUpdate('h2', { time: 200, duration: 1000, updated: 2 });

    expect(outbox.get('p1', 'tmdb_123')).toMatchObject({ hash: 'h2', time: 200 });
  });

  it('accepts a distinct ready-only session after destroy, but not late ready for the retired one', () => {
    capture.start();
    host.emitPlayer('ready', firstPlay);
    host.emitPlayer('destroy', firstPlay);
    host.emitPlayer('ready', firstPlay);
    host.emitTimelineUpdate('h1', { time: 120, duration: 1000 });
    expect(outbox.get('p1', 'tmdb_123')).toBeNull();
    host.emitPlayer('ready', { card: { id: 456, title: 'Second' }, timeline: { hash: 'h2' } });
    host.emitTimelineUpdate('h2', { time: 210, duration: 1000 });
    expect(outbox.get('p1', 'tmdb_456')).toMatchObject({ time: 210 });
  });

  it('falls back to Lampa.Listener player channel when Player.listener is missing', () => {
    (host.Lampa.Player as any).listener = undefined;
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 110, duration: 1000, updated: 1 });

    const record = outbox.get('p1', 'tmdb_123');
    expect(record).not.toBeNull();
    expect(record?.time).toBe(110);
    expect(record?.title).toBe('BB');

    host.emitPlayer('destroy');
    expect(destroyed).toBe(1);
  });

  it('skips updates while timeline synchronization is suppressed', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    withTimelineSuppressed(() => {
      capture.handleTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    });

    expect(outbox.entries()).toEqual([]);
    expect(mirror.all()).toEqual({});
    expect(queued).toEqual([]);
  });

  it('deduplicates repeated update events and notifies once', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    const road = { time: 100, duration: 1000, updated: 1 };
    host.emitTimelineUpdate('h1', road);
    host.emitTimelineUpdate('h1', road);

    expect(queued).toHaveLength(1);
    expect(outbox.get('p1', 'tmdb_123')?.time).toBe(100);
  });

  it('falls back to Lampa.Listener state:changed when Timeline.listener is missing', () => {
    (host.Lampa.Timeline as any).listener = undefined;
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 120, duration: 1000, updated: 3 });

    const record = outbox.get('p1', 'tmdb_123');
    expect(record?.time).toBe(120);
    expect(queued).toHaveLength(1);
  });

  it('wraps Timeline.update when both listeners are unavailable', () => {
    (host.Lampa.Timeline as any).listener = undefined;
    (host.Lampa.Listener as any).follow = undefined;
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.Lampa.Timeline.update({ hash: 'h1', time: 130, duration: 1000, updated: 4 });

    const record = outbox.get('p1', 'tmdb_123');
    expect(record?.time).toBe(130);
    expect(queued).toHaveLength(1);
  });

  it('notifies once and clears state when the player is destroyed', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    host.emitPlayer('destroy');

    expect(destroyed).toBe(1);
  });

  it('does not capture a late update from a stopped session without a deletion marker', () => {
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitPlayer('destroy');
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000 });
    expect(outbox.entries()).toEqual([]);
  });

  it('does not lose a deletion when persisting a replacement fails', () => {
    capture.start();
    deletions.add('p1', 'tmdb_123', space);
    host.emitPlayer('start', firstPlay);
    const set = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === KEYS.OUTBOX) throw new Error('quota');
      set(key, value);
    });
    expect(() => host.emitTimelineUpdate('h1', { time: 100, duration: 1000 })).not.toThrow();
    expect(deletions.has('p1', 'tmdb_123', space)).toBe(true);
    expect(deletions.get('p1', 'tmdb_123', space)?.replacement).toMatchObject({ key: 'tmdb_123', hash: 'h1', time: 100 });
  });

  it('subscribes only once when start is called twice', () => {
    capture.start();
    capture.start();
    host.emitPlayer('start', firstPlay);
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    host.emitPlayer('destroy');

    expect(queued).toHaveLength(1);
    expect(destroyed).toBe(1);
  });
});
