import { describe, expect, it, vi } from 'vitest';
import { mergeCloudRecords, reconcileCloudRecords } from '../src/merge';
import type { TimelineUpdateParams } from '../src/merge';
import { MirrorStore } from '../src/mirror';
import { Outbox } from '../src/outbox';
import { lampaStore } from '../src/storage';
import { isTimelineSuppressed } from '../src/timelineGuard';
import type { MirrorRecord, RecordData } from '../src/types';
import { createHost } from './helpers/host';

function rec(key: string, updatedAt: number, time = 101): RecordData {
  return {
    key, id: key, title: 'Film', img: '/film.jpg', source: 'tmdb', season: 0, episode: 0,
    time, duration: 300, percent: 0, completed: false, hash: 'hash-' + key,
    component: 'online', card: null, updatedAt, device: 'device1',
  };
}

function setup() {
  createHost();
  const store = lampaStore();
  const profileId = 'p1';
  const mirror = new MirrorStore(store, profileId);
  const outbox = new Outbox(store);
  const calls: TimelineUpdateParams[] = [];
  const suppression: boolean[] = [];
  const timeline = {
    update(params: TimelineUpdateParams) {
      calls.push(params);
      suppression.push(isTimelineSuppressed());
    },
  };
  return { deps: { profileId, mirror, outbox, timeline }, calls, suppression };
}

describe('mergeCloudRecords', () => {
  it('replaces older local data with a non-pending copy and sends rounded timeline progress', () => {
    const { deps, calls } = setup();
    deps.mirror.put({ ...rec('film', 100, 40), pending: true });
    const cloud = Object.freeze(rec('film', 200));

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
    expect(cloud).not.toHaveProperty('pending');
    expect(calls).toEqual([
      { hash: 'hash-film', time: 101, duration: 300, percent: 34, received: true, updated: 200 },
    ]);
  });

  it.each([50, 9999999999999])(
    'applies a newer cloud record with a smaller time regardless of the device clock (now=%i)',
    (deviceNow) => {
      const { deps, calls } = setup();
      deps.mirror.put(rec('film', 100, 200));
      const cloud = rec('film', 200, 50);
      const deviceClock = vi.spyOn(Date, 'now').mockReturnValue(deviceNow);

      try {
        expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
        expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
        expect(calls).toEqual([
          { hash: 'hash-film', time: 50, duration: 300, percent: 17, received: true, updated: 200 },
        ]);
      } finally {
        deviceClock.mockRestore();
      }
    },
  );

  it.each([50, 100])('keeps the local record when the cloud timestamp is %i', (updatedAt) => {
    const { deps, calls } = setup();
    const local = rec('film', 100, 40);
    deps.mirror.put(local);

    expect(mergeCloudRecords([rec('film', updatedAt)], deps)).toEqual({ appliedKeys: [] });
    expect(deps.mirror.get('film')).toEqual(local);
    expect(calls).toEqual([]);
  });

  it('does not overwrite a local record with an outbox entry for the same profile and key', () => {
    const { deps, calls } = setup();
    const local = { ...rec('film', 100, 40), pending: true };
    deps.mirror.put(local);
    const { updatedAt, pending, ...draft } = local;
    deps.outbox.put(deps.profileId, 'film', draft);

    expect(mergeCloudRecords([rec('film', 200)], deps)).toEqual({ appliedKeys: [] });
    expect(deps.mirror.get('film')).toEqual(local);
    expect(deps.outbox.get(deps.profileId, 'film')).toEqual(draft);
    expect(calls).toEqual([]);
  });

  it('keeps a freshly started local episode over a newer completed cloud record', () => {
    const { deps, calls } = setup();
    const local: MirrorRecord = {
      ...rec('series', 100, 0), season: 2, episode: 5, hash: 'h2',
      duration: 0, percent: 0, completed: false, started: true, pending: true,
    };
    deps.mirror.put(local);
    const cloud = { ...rec('series', 999, 1000), season: 2, episode: 4, hash: 'h1', completed: true, percent: 100 };

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: [] });
    expect(deps.mirror.get('series')).toEqual(local);
    expect(calls).toEqual([]);
  });

  it('accepts a newer non-completed cloud episode over a started placeholder', () => {
    const { deps, calls } = setup();
    const local: MirrorRecord = {
      ...rec('series', 100, 0), season: 2, episode: 5, hash: 'h2',
      duration: 0, percent: 0, completed: false, started: true, pending: true,
    };
    deps.mirror.put(local);
    const cloud = { ...rec('series', 200, 120), season: 2, episode: 6, hash: 'h3' };

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['series'] });
    expect(deps.mirror.get('series')).toEqual({ ...cloud, pending: false });
    expect(calls).toHaveLength(1);
  });

  it('does not let another profile’s pending entry block a cloud record', () => {
    const { deps, calls } = setup();
    const { updatedAt, ...draft } = rec('film', 100, 40);
    deps.outbox.put('p2', 'film', draft);
    const cloud = rec('film', 200);

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
    expect(calls).toHaveLength(1);
  });

  it('sends full-duration completed playback with 100 percent', () => {
    const { deps, calls } = setup();
    const cloud = { ...rec('film', 200, 300), completed: true, percent: 100 };

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
    expect(calls).toEqual([
      { hash: 'hash-film', time: 300, duration: 300, percent: 100, received: true, updated: 200 },
    ]);
  });

  it('normalizes completed playback to the duration in the mirror and Timeline', () => {
    const { deps, calls } = setup();
    const cloud = Object.freeze({ ...rec('film', 200, 270), completed: true, percent: 90 });

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false, time: 300, percent: 100 });
    expect(calls).toEqual([
      { hash: 'hash-film', time: 300, duration: 300, percent: 100, received: true, updated: 200 },
    ]);
  });

  it('caps non-completed Timeline progress at 100 percent without changing playback time', () => {
    const { deps, calls } = setup();
    const cloud = rec('film', 200, 350);

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
    expect(calls).toEqual([
      { hash: 'hash-film', time: 350, duration: 300, percent: 100, received: true, updated: 200 },
    ]);
  });

  it('applies a newer record without a hash to the mirror only', () => {
    const { deps, calls } = setup();
    deps.mirror.put(rec('film', 100, 40));
    const cloud = { ...rec('film', 200), hash: '' };

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: ['film'] });
    expect(deps.mirror.get('film')).toEqual({ ...cloud, pending: false });
    expect(calls).toEqual([]);
  });

  it.each([0, undefined])('skips a record with duration %s instead of mirroring it', (duration) => {
    const { deps, calls } = setup();
    const local = rec('film', 100, 40);
    deps.mirror.put(local);
    const cloud = { ...rec('film', 200), duration } as RecordData;

    expect(mergeCloudRecords([cloud], deps)).toEqual({ appliedKeys: [] });
    expect(deps.mirror.get('film')).toEqual(local);
    expect(calls).toEqual([]);
  });

  it('skips invalid records while continuing to apply valid records in the batch', () => {
    const { deps, calls } = setup();
    const invalid = { ...rec('invalid', 200), title: 'Без названия' };
    const cloud = rec('film', 200);
    const mirrorOnly = { ...rec('another', 201), hash: '' };

    expect(mergeCloudRecords([invalid, cloud, mirrorOnly], deps)).toEqual({ appliedKeys: ['film', 'another'] });
    expect(deps.mirror.all()).toEqual({
      film: { ...cloud, pending: false },
      another: { ...mirrorOnly, pending: false },
    });
    expect(calls).toHaveLength(1);
  });

  it('suppresses timeline capture during the update and restores it afterwards', () => {
    const { deps, suppression } = setup();
    expect(isTimelineSuppressed()).toBe(false);

    mergeCloudRecords([rec('film', 200)], deps);

    expect(suppression).toEqual([true]);
    expect(isTimelineSuppressed()).toBe(false);
  });

  it('warns and continues merging when the first timeline update throws', () => {
    const { deps, calls, suppression } = setup();
    const update = deps.timeline.update;
    const first = rec('first', 200);
    const second = rec('second', 201);
    deps.timeline.update = (params) => {
      if (params.hash === first.hash) throw new Error('private host error details');
      update(params);
    };
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});

    try {
      expect(mergeCloudRecords([first, second], deps)).toEqual({ appliedKeys: ['first', 'second'] });
      expect(deps.mirror.all()).toEqual({
        first: { ...first, pending: false },
        second: { ...second, pending: false },
      });
      expect(calls).toEqual([
        { hash: second.hash, time: 101, duration: 300, percent: 34, received: true, updated: 201 },
      ]);
      expect(suppression).toEqual([true]);
      expect(isTimelineSuppressed()).toBe(false);
      expect(logged.mock.calls).toEqual([['[Watch Sync]', expect.stringMatching(/^Warning:.*Timeline/)]]);
      expect(logged.mock.calls[0][1]).not.toContain('private host error details');
    } finally {
      logged.mockRestore();
    }
  });

  it('skips a cloud record whose key has a pending deletion', () => {
    const { deps, calls } = setup();
    deps.isDeleting = (profileId: string, key: string) => profileId === 'p1' && key === 'film';

    expect(mergeCloudRecords([rec('film', 200)], deps)).toEqual({ appliedKeys: [] });
    expect(deps.mirror.get('film')).toBeNull();
    expect(calls).toEqual([]);

    expect(mergeCloudRecords([rec('film', 200), rec('other', 201)], deps)).toEqual({ appliedKeys: ['other'] });
    expect(deps.mirror.get('film')).toBeNull();
    expect(deps.mirror.get('other')).toEqual({ ...rec('other', 201), pending: false });
  });
});

function reconcileSetup() {
  createHost();
  const store = lampaStore();
  const profileId = 'p1';
  return {
    profileId,
    mirror: new MirrorStore(store, profileId),
    outbox: new Outbox(store),
  };
}

describe('reconcileCloudRecords', () => {
  it('removes mirror records absent from cloud and keeps cloud, pending and outbox-backed ones', () => {
    const setup = reconcileSetup();
    const { mirror, outbox, profileId } = setup;
    mirror.put(rec('fresh', 500));
    mirror.put(rec('stale', 100));
    mirror.put({ ...rec('pendingLocal', 100), pending: true, started: true });
    mirror.put(rec('queued', 100));
    const { updatedAt, ...queuedDraft } = rec('queued', 100);
    outbox.put(profileId, 'queued', queuedDraft);
    outbox.put('p2', 'queuedOther', queuedDraft);
    mirror.put(rec('queuedOther', 100));
    mirror.put({ ...rec('completedStale', 50), completed: true, percent: 100 });

    const result = reconcileCloudRecords([rec('fresh', 500)], {
      profileId, mirror, outbox,
    });

    expect(result.removedKeys.sort()).toEqual(['completedStale', 'queuedOther', 'stale']);
    expect(Object.keys(mirror.all()).sort()).toEqual(['fresh', 'pendingLocal', 'queued']);
  });

  it('removes all non-protected records when cloud returns an empty list', () => {
    const { mirror, outbox, profileId } = reconcileSetup();
    mirror.put(rec('stale', 100));
    mirror.put({ ...rec('pendingLocal', 100), pending: true, started: true });

    expect(reconcileCloudRecords([], { profileId, mirror, outbox }).removedKeys).toEqual(['stale']);
    expect(Object.keys(mirror.all())).toEqual(['pendingLocal']);
  });

  it('removes orphaned pending records and honors isProtected', () => {
    const { mirror, outbox, profileId } = reconcileSetup();
    mirror.put({ ...rec('orphanPending', 100), pending: true });
    mirror.put(rec('protected', 100));

    const result = reconcileCloudRecords([], {
      profileId, mirror, outbox,
      isProtected: (_id, key) => key === 'protected',
    });

    expect(result.removedKeys).toEqual(['orphanPending']);
    expect(Object.keys(mirror.all())).toEqual(['protected']);
  });

  it('counts an invalid cloud record with a valid key as present', () => {
    const { mirror, outbox, profileId } = reconcileSetup();
    mirror.put(rec('film', 100));
    const invalid = { ...rec('film', 200), title: 'Без названия' };

    expect(reconcileCloudRecords([invalid], { profileId, mirror, outbox }).removedKeys).toEqual([]);
    expect(mirror.get('film')).not.toBeNull();
  });

  it('handles prototype-named cloud and mirror keys safely', () => {
    const { mirror, outbox, profileId } = reconcileSetup();
    mirror.put(rec('__proto__', 100));
    const cloud = rec('__proto__', 200);

    expect(() => reconcileCloudRecords([cloud], { profileId, mirror, outbox })).not.toThrow();
    expect(mirror.get('__proto__')).not.toBeNull();
    expect(({} as any).key).toBeUndefined();
  });
});
