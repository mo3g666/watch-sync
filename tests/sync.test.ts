import { describe, expect, it, vi } from 'vitest';
import { getConfig, KEYS, LIMITS } from '../src/config';
import { Deletions } from '../src/deletions';
import { MirrorStore } from '../src/mirror';
import { Outbox } from '../src/outbox';
import { ProfileManager } from '../src/profiles';
import { snapshotKey } from '../src/snapshots';
import { connectionFingerprint } from '../src/space';
import { lampaStore } from '../src/storage';
import { SyncEngine } from '../src/sync';
import type { SyncDeps } from '../src/sync';
import type { Callback, RecordData } from '../src/types';
import { FakeAdapter } from './helpers/fakeAdapter';
import { createHost } from './helpers/host';

const main = { id: 'main', name: 'Основной', avatar: 'a1', createdAt: 1 };
const second = { id: 'p2', name: 'Семья', avatar: 'a2', createdAt: 2 };
const offline = { status: 503, message: 'Unavailable' };
const mainViews = { 'hash-main': { time: 60, duration: 300, percent: 20 } };
const secondViews = { 'hash-second': { time: 90, duration: 300, percent: 30 } };

function record(key: string, updatedAt = 200): RecordData {
  return {
    key, id: key, title: 'Film', img: '/film.jpg', source: 'tmdb', season: 0, episode: 0,
    time: 120, duration: 300, percent: 40, completed: false, hash: 'hash-' + key,
    component: 'online', card: null, updatedAt, device: 'device1',
  };
}

function setup(activeId = 'main', extra: Partial<SyncDeps> = {}) {
  const host = createHost();
  const store = lampaStore();
  store.set(KEYS.URL, 'https://storage.example');
  store.set(KEYS.KEY, 'test-user');
  store.set(KEYS.ACTIVE_PROFILE, activeId);
  const space = connectionFingerprint(getConfig());
  const adapter = new FakeAdapter();
  adapter.seedProfile(main);
  adapter.seedProfile(second);
  adapter.setDefaultRaw('main');
  const profiles = new ProfileManager(adapter, store);
  const outbox = new Outbox(store);
  const deletions = new Deletions(store);
  const mirrorFor = (id: string) => new MirrorStore(store, id);
  const onChange = vi.fn();
  const onProfileFallback = vi.fn();
  let now = 0;
  let nextId = 0;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const setTimer = vi.fn((fn: () => void, ms: number) => {
    const id = nextId++;
    timers.set(id, { fn, ms });
    return id;
  });
  const clearTimer = vi.fn((id: number) => { timers.delete(id); });
  const engine = new SyncEngine({
    adapter, profiles, outbox, deletions, store, mirrorFor, getConfig,
    isPlayerOpen: host.Lampa.Player.opened, notify: host.Lampa.Noty.show, onChange, onProfileFallback,
    now: () => now, setTimer, clearTimer, ...extra,
  });

  function fire(ms: number, elapsed = ms): void {
    const matching = [...timers.values()].filter(timer => timer.ms === ms);
    expect(matching).toHaveLength(1);
    now += elapsed;
    matching[0].fn();
  }

  function enqueue(profileId: string, key: string) {
    const { updatedAt, ...draft } = record(key);
    outbox.put(profileId, key, draft);
    mirrorFor(profileId).put({ ...draft, updatedAt, pending: true });
    return draft;
  }

  return {
    engine, adapter, profiles, host, store, outbox, deletions, mirrorFor, onChange, onProfileFallback, space,
    timers, setTimer, clearTimer, fire, enqueue, advance: (ms: number) => { now += ms; },
  };
}

describe('SyncEngine', () => {
  it.each(['success', 'error'])('replaces foreign history from the mirror before and after a history %s', outcome => {
    const { engine, adapter, host, mirrorFor, enqueue, outbox, onChange } = setup();
    host.storageSet('file_view', secondViews);
    host.Lampa.Timeline.read();
    const read = vi.spyOn(host.Lampa.Timeline, 'read');
    mirrorFor('main').put(record('A'));
    enqueue('main', 'pending');
    adapter.injectError('putRecord', offline);
    let finish!: Callback<RecordData[]>;
    vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => { finish = cb; });

    engine.refresh(true);
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(['hash-A', 'hash-pending']);
    expect(read).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();

    host.storageSet('file_view', secondViews);
    if (outcome === 'error') finish(offline);
    else finish(null, [record('B')]);
    const expected = outcome === 'error' ? ['hash-A', 'hash-pending'] : ['hash-pending', 'hash-B'];
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(expected);
    expect(host.storageGet('file_view')).toEqual(host.Lampa.Timeline.views);
    expect(host.storageGet('lws_snap_file_view_main')).toEqual(host.Lampa.Timeline.views);
    expect(read).toHaveBeenCalledTimes(2);
    expect(outbox.get('main', 'pending')).not.toBeNull();
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('switches immediately to the target mirror and pulls it after a late response for the old profile', () => {
    const { engine, adapter, host, mirrorFor } = setup();
    mirrorFor('main').put(record('main'));
    mirrorFor('p2').put(record('second'));
    adapter.seedRecord('p2', record('second-cloud'));
    let finish!: Callback<RecordData[]>;
    const list = vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => { finish = cb; });

    engine.refresh(true);
    expect(engine.switchProfile('p2')).toBe(true);
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(['hash-second']);

    finish(null, [record('late-main')]);
    expect(list.mock.calls.map(([id]) => id)).toEqual(['main', 'p2']);
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(['hash-second-cloud']);
  });

  it('pulls at most 50 records for the active profile and merges them into Timeline and mirror', () => {
    const { engine, adapter, host, mirrorFor, onChange } = setup('p2');
    const getState = vi.spyOn(adapter, 'getState');
    const listHistory = vi.spyOn(adapter, 'listHistory');
    const cloud = record('cloud');
    adapter.seedRecord('p2', cloud);
    adapter.seedRecord('main', record('other'));

    engine.refresh();

    expect(getState).toHaveBeenCalledTimes(1);
    expect(listHistory.mock.calls.map(([id, limit]) => [id, limit])).toEqual([['p2', 50]]);
    expect(host.timelineUpdateCalls).toEqual([{
      data: { hash: 'hash-cloud', time: 120, duration: 300, percent: 40, updated: 200, received: true },
      suppressed: true,
    }]);
    expect(mirrorFor('p2').get('cloud')).toEqual({ ...cloud, pending: false });
    expect(mirrorFor('main').all()).toEqual({});
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('flushes known profiles sequentially, saving server timestamps and acknowledging completion', () => {
    const { engine, adapter, profiles, enqueue, outbox, mirrorFor, onChange } = setup();
    profiles.load(vi.fn());
    const first = enqueue('main', 'first');
    const second = enqueue('p2', 'second');
    enqueue('deleted', 'unknown');
    const put = adapter.putRecord.bind(adapter);
    const complete: Array<() => void> = [];
    const putRecord = vi.spyOn(adapter, 'putRecord').mockImplementation((id, key, draft, cb) => {
      complete.push(() => put(id, key, draft, cb));
    });
    const done = vi.fn();

    engine.flushOutbox(done);
    expect(putRecord.mock.calls.map(args => args.slice(0, 3))).toEqual([['main', 'first', first]]);
    expect(done).not.toHaveBeenCalled();
    complete[0]();
    expect(putRecord.mock.calls[1].slice(0, 3)).toEqual(['p2', 'second', second]);
    expect(done).not.toHaveBeenCalled();
    complete[1]();

    expect(outbox.get('main', 'first')).toBeNull();
    expect(outbox.get('p2', 'second')).toBeNull();
    expect(outbox.entries().map(entry => entry.profileId)).toEqual(['deleted']);
    expect(mirrorFor('main').get('first')).toEqual({ ...first, updatedAt: 10000, pending: false });
    expect(mirrorFor('p2').get('second')).toEqual({ ...second, updatedAt: 10001, pending: false });
    expect(putRecord).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('keeps a started episode placeholder when an older completed draft finishes uploading', () => {
    const { engine, profiles, outbox, mirrorFor } = setup();
    profiles.load(vi.fn());
    const completed = {
      ...record('series'), completed: true, time: 300, percent: 100,
      season: 2, episode: 4, hash: 'old-hash',
    };
    const { updatedAt, ...draft } = completed;
    outbox.put('main', 'series', draft);
    const placeholder = {
      ...completed, completed: false, started: true, season: 2, episode: 5,
      hash: 'new-hash', time: 0, duration: 0, percent: 0, updatedAt: 100, pending: true,
    };
    mirrorFor('main').put(placeholder);
    const done = vi.fn();

    engine.flushOutbox(done);

    expect(done).toHaveBeenCalledTimes(1);
    expect(outbox.get('main', 'series')).toBeNull();
    expect(mirrorFor('main').get('series')).toEqual(placeholder);
  });

  it.each(['flush', 'pull'])('bounds the mirror after a %s adds new history', (path) => {
    const { engine, adapter, profiles, outbox, mirrorFor } = setup();
    profiles.load(vi.fn());
    const mirror = mirrorFor('main');
    for (let i = 0; i < LIMITS.MIRROR_LIMIT; i += 1) mirror.put(record('old-' + i, i));
    const { updatedAt, ...draft } = record('new');
    if (path === 'flush') {
      outbox.put('main', draft.key, draft);
      engine.flushOutbox();
    } else {
      for (let i = 0; i < LIMITS.MIRROR_LIMIT; i += 1) adapter.seedRecord('main', record('old-' + i, i));
      adapter.seedRecord('main', { ...draft, updatedAt });
      engine.refresh();
    }

    expect(Object.keys(mirror.all())).toHaveLength(LIMITS.MIRROR_LIMIT);
    expect(mirror.get('old-0')).toBeNull();
    expect(mirror.get('new')).toMatchObject({ pending: false });
  });

  it('finishes saving all queued records when an acknowledged mirror write throws', () => {
    const { engine, adapter, profiles, enqueue, outbox, store, onChange } = setup();
    profiles.load(vi.fn());
    enqueue('main', 'first');
    enqueue('p2', 'second');
    const set = store.set.bind(store);
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === KEYS.MIRROR_PREFIX + 'main') throw new Error('quota');
      set(key, value);
    });
    const done = vi.fn();

    expect(() => engine.flushOutbox(done)).not.toThrow();
    expect(outbox.entries()).toEqual([]);
    expect(adapter.history.main.first).toBeDefined();
    expect(adapter.history.p2.second).toBeDefined();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledOnce();
  });

  it('keeps a failed write pending, completes the flush and retries after 5 seconds', () => {
    const { engine, adapter, profiles, enqueue, outbox, mirrorFor, host, timers, fire } = setup();
    profiles.load(vi.fn());
    const draft = enqueue('main', 'film');
    const done = vi.fn();
    const putRecord = vi.spyOn(adapter, 'putRecord');
    adapter.injectError('putRecord', offline);

    engine.flushOutbox(done);

    expect(outbox.get('main', 'film')).toEqual(draft);
    expect(mirrorFor('main').get('film')).toMatchObject({ updatedAt: 200, pending: true });
    expect(done).toHaveBeenCalledTimes(1);
    expect(host.noty).toEqual(['Ошибка сохранения']);
    expect(putRecord).toHaveBeenCalledTimes(1);
    fire(5000);

    expect(timers.size).toBe(0);
    expect(putRecord.mock.calls.map(args => args.slice(0, 3))).toEqual([
      ['main', 'film', draft], ['main', 'film', draft],
    ]);
    expect(outbox.entries()).toEqual([]);
    expect(mirrorFor('main').get('film')).toMatchObject({ updatedAt: 10000, pending: false });
    expect(done).toHaveBeenCalledTimes(1);
    const emptyDone = vi.fn();
    engine.flushOutbox(emptyDone);
    expect(emptyDone).toHaveBeenCalledTimes(1);
  });

  it('automatically saves newer progress after its first queue timer fires during an older write', () => {
    const { engine, adapter, profiles, enqueue, outbox, mirrorFor, fire, timers } = setup();
    profiles.load(vi.fn());
    const original = enqueue('main', 'film');
    const put = adapter.putRecord.bind(adapter);
    let finish!: () => void;
    const putRecord = vi.spyOn(adapter, 'putRecord').mockImplementationOnce((id, key, draft, cb) => {
      finish = () => put(id, key, draft, cb);
    });
    engine.queueFlush('main', 'film');
    fire(15000);

    const latest = { ...original, time: 180, percent: 60 };
    const pending = { ...latest, updatedAt: 300, pending: true };
    outbox.put('main', 'film', latest);
    mirrorFor('main').put(pending);
    engine.queueFlush('main', 'film');
    fire(15000);
    expect(putRecord).toHaveBeenCalledTimes(1);
    finish();

    expect(outbox.get('main', 'film')).toEqual(latest);
    expect(mirrorFor('main').get('film')).toEqual(pending);
    fire(15000);
    expect(putRecord).toHaveBeenCalledTimes(2);
    expect(adapter.history.main.film).toEqual({ ...latest, updatedAt: 10001 });
    expect(timers.size).toBe(0);
    expect(outbox.entries()).toEqual([]);
    expect(mirrorFor('main').get('film')).toEqual({ ...latest, updatedAt: 10001, pending: false });
  });

  it('coalesces queued writes for the same key and bypasses debounce on a forced refresh', () => {
    const { engine, adapter, profiles, enqueue, advance, fire, setTimer, timers, outbox } = setup();
    profiles.load(vi.fn());
    enqueue('main', 'film');
    const putRecord = vi.spyOn(adapter, 'putRecord');
    const listHistory = vi.spyOn(adapter, 'listHistory');

    engine.queueFlush('main', 'film');
    advance(1000);
    engine.queueFlush('main', 'film');
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toEqual([15000]);
    expect(putRecord).not.toHaveBeenCalled();
    fire(15000, 14000);
    expect(timers.size).toBe(0);
    expect(putRecord).toHaveBeenCalledTimes(1);

    const latest = { ...enqueue('main', 'film'), time: 180, percent: 60 };
    outbox.put('main', 'film', latest);
    engine.queueFlush('main', 'film');
    engine.refresh(false);
    expect(putRecord).toHaveBeenCalledTimes(1);
    expect(outbox.get('main', 'film')).toEqual(latest);
    engine.refresh(true);
    expect(putRecord).toHaveBeenCalledTimes(2);
    expect(adapter.history.main.film).toMatchObject({ time: 180, updatedAt: 10001 });
    expect(putRecord.mock.invocationCallOrder[1]).toBeLessThan(listHistory.mock.invocationCallOrder[1]);
    fire(15000);
    expect(putRecord).toHaveBeenCalledTimes(2);
  });

  it('saves on the original queue timer even when a forced flush recently saved the same key', () => {
    const { engine, adapter, profiles, enqueue, advance, fire, timers, outbox } = setup();
    profiles.load(vi.fn());
    const original = enqueue('main', 'film');
    engine.queueFlush('main', 'film');
    advance(14000);
    engine.flushOutbox(undefined, true);
    const latest = { ...original, time: 180, percent: 60 };
    outbox.put('main', 'film', latest);
    engine.queueFlush('main', 'film');

    fire(15000, 1000);
    expect(adapter.history.main.film).toEqual({ ...latest, updatedAt: 10001 });
    expect(outbox.entries()).toEqual([]);
    expect(timers.size).toBe(0);
  });

  it('schedules one follow-up for the remaining debounce time when a non-forced flush skips a draft', () => {
    const { engine, adapter, profiles, enqueue, advance, fire, setTimer, timers, outbox } = setup();
    profiles.load(vi.fn());
    const original = enqueue('main', 'film');
    engine.flushOutbox(undefined, true);
    advance(4000);
    const latest = { ...original, time: 180, percent: 60 };
    outbox.put('main', 'film', latest);

    const done = vi.fn();
    engine.flushOutbox(done);
    advance(1000);
    engine.flushOutbox();
    expect(done).toHaveBeenCalledOnce();
    expect(adapter.history.main.film).toEqual({ ...original, updatedAt: 10000 });
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toEqual([11000]);

    fire(11000, 10000);
    expect(adapter.history.main.film).toEqual({ ...latest, updatedAt: 10001 });
    expect(outbox.entries()).toEqual([]);
    expect(timers.size).toBe(0);
  });

  it('notifies once across repeated save failures while retrying, then notifies again after a success', () => {
    const { engine, adapter, profiles, enqueue, outbox, host, fire } = setup();
    profiles.load(vi.fn());
    enqueue('main', 'film');
    const putRecord = vi.spyOn(adapter, 'putRecord');
    adapter.injectError('putRecord', offline);
    engine.flushOutbox();
    adapter.injectError('putRecord', offline);
    fire(5000);
    expect(putRecord).toHaveBeenCalledTimes(2);
    expect(host.noty).toEqual(['Ошибка сохранения']);

    fire(5000);
    expect(putRecord).toHaveBeenCalledTimes(3);
    expect(outbox.entries()).toEqual([]);
    enqueue('main', 'film');
    adapter.injectError('putRecord', offline);
    engine.flushOutbox(undefined, true);
    expect(putRecord).toHaveBeenCalledTimes(4);
    expect(host.noty).toEqual(['Ошибка сохранения', 'Ошибка сохранения']);
  });

  it('notifies once across repeated polling load failures, then notifies again after a successful load', () => {
    const { engine, adapter, host, fire } = setup();
    const getState = vi.spyOn(adapter, 'getState');
    adapter.injectError('getState', offline);
    engine.start();
    adapter.injectError('getState', offline);
    fire(60000);
    expect(getState).toHaveBeenCalledTimes(2);
    expect(host.noty).toEqual(['Ошибка чтения профилей']);

    fire(60000);
    adapter.injectError('getState', offline);
    fire(60000);
    expect(getState).toHaveBeenCalledTimes(4);
    expect(host.noty).toEqual(['Ошибка чтения профилей', 'Ошибка чтения профилей']);
  });

  it('throttles ordinary pulls, rejects overlapping forced pulls and recovers from pull errors', () => {
    const { engine, adapter, advance, host } = setup();
    const getState = vi.spyOn(adapter, 'getState');
    const list = adapter.listHistory.bind(adapter);
    const listHistory = vi.spyOn(adapter, 'listHistory');
    engine.refresh(false);
    engine.refresh(false);
    advance(1999);
    engine.refresh(false);
    expect(getState).toHaveBeenCalledTimes(1);
    advance(1);
    engine.refresh(false);
    expect(getState).toHaveBeenCalledTimes(2);

    let finish!: () => void;
    listHistory.mockImplementationOnce((id, limit, cb) => { finish = () => list(id, limit, cb); });
    engine.refresh(true);
    expect(getState).toHaveBeenCalledTimes(3);
    engine.refresh(true);
    expect(getState).toHaveBeenCalledTimes(3);
    finish();

    adapter.injectError('getState', offline);
    engine.refresh(true);
    expect(host.noty).toEqual(['Ошибка чтения профилей']);
    expect(listHistory).toHaveBeenCalledTimes(3);
    adapter.injectError('listHistory', offline);
    engine.refresh(true);
    expect(host.noty).toEqual(['Ошибка чтения профилей', 'Ошибка чтения истории']);
    engine.refresh(true);
    expect(getState).toHaveBeenCalledTimes(6);
    expect(listHistory).toHaveBeenCalledTimes(5);
  });

  it('polls every minute when enabled and clears polling, queue and retry timers at the right lifecycle steps', () => {
    const { engine, adapter, store, timers, setTimer, clearTimer, fire, onChange, enqueue } = setup();
    const getState = vi.spyOn(adapter, 'getState');
    engine.start();
    expect(setTimer.mock.calls.map(([, ms]) => ms)).toEqual([60000]);
    expect(getState.mock.invocationCallOrder[0]).toBeLessThan(setTimer.mock.invocationCallOrder[0]);
    fire(60000);
    expect(getState).toHaveBeenCalledTimes(2);
    engine.start();
    expect(clearTimer).toHaveBeenCalledWith(0);
    expect(timers.size).toBe(1);

    store.set(KEYS.ENABLED, false);
    const previousChanges = onChange.mock.calls.length;
    engine.applyConfig();
    expect(clearTimer).toHaveBeenCalledWith(1);
    expect(setTimer).toHaveBeenCalledTimes(2);
    expect(timers.size).toBe(0);
    expect(onChange).toHaveBeenCalledTimes(previousChanges + 1);
    engine.refresh(true);
    expect(getState).toHaveBeenCalledTimes(3);

    store.set(KEYS.ENABLED, true);
    engine.applyConfig();
    enqueue('main', 'film');
    enqueue('p2', 'film');
    engine.queueFlush('main', 'film');
    engine.queueFlush('p2', 'film');
    adapter.injectError('putRecord', offline);
    engine.flushOutbox();
    adapter.injectError('putRecord', offline);
    engine.flushOutbox(undefined, true);
    expect([...timers.values()].map(timer => timer.ms).sort((a, b) => a - b)).toEqual([5000, 15000, 15000, 60000]);
    engine.stop();
    expect(timers.size).toBe(0);
  });

  it('falls back to the default mirror when another client deletes the active profile', () => {
    const { engine, adapter, profiles, host, store, onProfileFallback, enqueue, outbox } = setup('p2');
    const mainSnapshot = snapshotKey('file_view', 'main');
    const secondSnapshot = snapshotKey('file_view', 'p2');
    store.set(mainSnapshot, mainViews);
    store.set(secondSnapshot, { previous: { time: 100 } });
    store.set('file_view', secondViews);
    host.Lampa.Timeline.read();
    engine.refresh();
    expect(profiles.getActiveId()).toBe('p2');
    enqueue('p2', 'film');

    const otherStore = {
      get: <T>(_key: string, fallback: T) => fallback,
      set: vi.fn(),
      remove: vi.fn(),
    };
    const other = new ProfileManager(adapter, otherStore);
    other.load(vi.fn());
    const deleted = vi.fn();
    other.deleteProfile('p2', deleted);
    expect(deleted).toHaveBeenCalledWith(null, { activeSwitched: false });
    engine.refresh(true);

    expect(profiles.getActiveId()).toBe('main');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('main');
    expect(store.get('file_view', null)).toEqual({});
    expect(host.Lampa.Timeline.views).toEqual({});
    expect(store.get(mainSnapshot, null)).toEqual({});
    expect(store.get(secondSnapshot, null)).toBeNull();
    expect(store.get(KEYS.MIRROR_PREFIX + 'p2', null)).toBeNull();
    expect(outbox.entries()).toEqual([]);
    expect(onProfileFallback.mock.calls).toEqual([['p2', 'main']]);
    expect(host.noty).toEqual(['Профиль удалён — переключено на «Основной»']);
  });

  it('cleans the missing stored active profile on the first successful load', () => {
    const { engine, adapter, profiles, store, enqueue, outbox, host } = setup('p2');
    adapter.deleteProfile('p2', vi.fn());
    store.set(snapshotKey('file_view', 'main'), mainViews);
    store.set(snapshotKey('file_view', 'p2'), secondViews);
    enqueue('p2', 'film');

    engine.refresh();

    expect(profiles.getActiveId()).toBe('main');
    expect(host.Lampa.Timeline.views).toEqual({});
    expect(store.get(snapshotKey('file_view', 'p2'), null)).toBeNull();
    expect(store.get(KEYS.MIRROR_PREFIX + 'p2', null)).toBeNull();
    expect(outbox.entries()).toEqual([]);
    expect(host.noty).toHaveLength(1);
  });

  it('cleans an inactive remote deletion without switching or resurrecting its mirror on a late save', () => {
    const { engine, adapter, profiles, host, store, enqueue, outbox, mirrorFor } = setup('p2');
    adapter.seedProfile({ id: 'p3', name: 'Third', avatar: 'a3', createdAt: 3 });
    mirrorFor('p2').put({ ...record('second'), ...secondViews['hash-second'] });
    adapter.seedRecord('p2', { ...record('second'), ...secondViews['hash-second'] });
    engine.refresh();
    store.set('file_view', secondViews);
    store.set(snapshotKey('file_view', 'p3'), mainViews);
    host.Lampa.Timeline.read();
    enqueue('p3', 'film');
    let acknowledge!: () => void;
    vi.spyOn(adapter, 'putRecord').mockImplementationOnce((_id, _key, draft, cb) => {
      acknowledge = () => cb(null, { ...draft, updatedAt: 10000 });
    });
    engine.flushOutbox();
    adapter.deleteProfile('p3', vi.fn());

    engine.refresh(true);
    expect(store.get(KEYS.MIRROR_PREFIX + 'p3', null)).toBeNull();
    acknowledge();

    expect(store.get(KEYS.MIRROR_PREFIX + 'p3', null)).toBeNull();
    expect(store.get(snapshotKey('file_view', 'p3'), null)).toBeNull();
    expect(outbox.entries()).toEqual([]);
    expect(profiles.getActiveId()).toBe('p2');
    expect(host.Lampa.Timeline.views).toEqual({
      'hash-second': { ...secondViews['hash-second'], updated: 200, profile: 0, card: 'movie_second' },
    });
    expect(host.noty).toEqual([]);
  });

  it.each(['active id write', 'switch', 'cleanup'])('retries local profile work after %s throws', (failure) => {
    const { engine, adapter, host, store, enqueue, outbox } = setup('p2');
    engine.refresh();
    adapter.deleteProfile('p2', vi.fn());
    store.set(snapshotKey('file_view', 'main'), mainViews);
    store.set(snapshotKey('file_view', 'p2'), secondViews);
    store.set('file_view', secondViews);
    host.Lampa.Timeline.read();
    enqueue('p2', 'film');
    const listHistory = vi.spyOn(adapter, 'listHistory');
    const getState = adapter.getState.bind(adapter);
    let finish!: () => void;
    vi.spyOn(adapter, 'getState').mockImplementationOnce(cb => { finish = () => getState(cb); });
    const set = store.set.bind(store);
    if (failure === 'cleanup') {
      vi.spyOn(store, 'remove').mockImplementationOnce(() => { throw new Error('quota'); });
    } else {
      const failedKey = failure === 'switch' ? 'file_view' : KEYS.ACTIVE_PROFILE;
      const write = vi.spyOn(store, 'set').mockImplementation((key, value) => {
        if (key === failedKey) {
          write.mockRestore();
          throw new Error('quota');
        }
        set(key, value);
      });
    }

    engine.refresh(true);
    expect(finish).not.toThrow();
    expect(listHistory).not.toHaveBeenCalled();
    adapter.seedRecord('main', record('new'));
    engine.refresh(true);

    expect(listHistory.mock.calls.map(([id]) => id)).toEqual(['main']);
    expect(host.timelineUpdateCalls[0].data).toMatchObject({ hash: 'hash-new' });
    expect(Object.keys(host.Lampa.Timeline.views)).toEqual(['hash-new']);
    expect(store.get(snapshotKey('file_view', 'p2'), null)).toBeNull();
    expect(store.get(KEYS.MIRROR_PREFIX + 'p2', null)).toBeNull();
    expect(outbox.entries()).toEqual([]);
    expect(host.noty.filter((msg) => msg.startsWith('Профиль удалён'))).toHaveLength(1);
  });

  it('rejects unknown profiles and open-player switches, otherwise applies the target mirror and forces a pull', () => {
    const { engine, adapter, profiles, host, store, onChange, mirrorFor } = setup();
    const listHistory = vi.spyOn(adapter, 'listHistory');
    mirrorFor('p2').put({ ...record('second'), ...secondViews['hash-second'] });
    adapter.seedRecord('p2', { ...record('second'), ...secondViews['hash-second'] });
    engine.refresh();
    store.set('file_view', mainViews);
    store.set(snapshotKey('file_view', 'p2'), secondViews);
    host.Lampa.Timeline.read();
    host.emitPlayer('start');
    expect(engine.switchProfile('unknown')).toBe(false);
    expect(host.noty).toEqual([]);
    expect(engine.switchProfile('p2')).toBe(false);
    expect(host.noty).toEqual(['Сначала закройте плеер']);
    expect(profiles.getActiveId()).toBe('main');
    expect(host.Lampa.Timeline.views).toEqual(mainViews);
    expect(listHistory).toHaveBeenCalledTimes(1);
    host.emitPlayer('destroy');

    expect(engine.switchProfile('p2')).toBe(true);
    expect(profiles.getActiveId()).toBe('p2');
    const expected = { 'hash-second': { ...secondViews['hash-second'], updated: 200, profile: 0, card: 'movie_second' } };
    expect(store.get(snapshotKey('file_view', 'main'), null)).toEqual({});
    expect(store.get('file_view', null)).toEqual(expected);
    expect(host.Lampa.Timeline.views).toEqual(expected);
    expect(listHistory.mock.calls.map(([id]) => id)).toEqual(['main', 'p2']);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('reflects the active profile mirror in Lampa favorite history on refresh', () => {
    const { engine, adapter, host, mirrorFor } = setup();
    host.storageSet('favorite', {
      card: [{ id: 'like-1', title: 'Liked' }],
      history: ['stale'],
      like: ['like-1'],
    });
    mirrorFor('main').put({ ...record('older', 100), title: 'Older' });
    mirrorFor('main').put({ ...record('newer', 300), title: 'Newer' });
    adapter.seedRecord('main', { ...record('older', 100), title: 'Older' });
    adapter.seedRecord('main', { ...record('newer', 300), title: 'Newer' });

    engine.refresh(true);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.history).toEqual(['newer', 'older']);
    expect(favorite.card.map((card: any) => card.id)).toEqual(['like-1', 'newer', 'older']);
    expect(favorite.like).toEqual(['like-1']);
    expect(favorite.card.find((card: any) => card.id === 'newer')).toMatchObject({
      id: 'newer', source: 'tmdb', title: 'Newer', img: '/film.jpg',
    });
    expect('name' in favorite.card.find((card: any) => card.id === 'newer')).toBe(false);
    expect(host.favoriteReads.length).toBeGreaterThan(0);
  });

  it('does not repeat favorite reads or timeline reads when refresh data is unchanged', () => {
    const { engine, host, mirrorFor } = setup();
    const events: Array<Record<string, unknown>> = [];
    host.Lampa.Listener.follow('state:changed', (event: Record<string, unknown>) => events.push(event));
    const timelineRead = vi.spyOn(host.Lampa.Timeline, 'read');
    mirrorFor('main').put({ ...record('film', 200), title: 'Film' });

    engine.refresh(true);
    const favoriteReads = host.favoriteReadCalls.length;
    const timelineReads = timelineRead.mock.calls.length;
    const eventCount = events.length;
    expect(favoriteReads).toBeGreaterThan(0);
    expect(timelineReads).toBeGreaterThan(0);
    expect(host.favoriteReadCalls.every(args => args[0] === true)).toBe(true);
    expect(events.filter(event => event.target === 'favorite')).toEqual([]);

    engine.refresh(true);
    expect(host.favoriteReadCalls).toHaveLength(favoriteReads);
    expect(timelineRead).toHaveBeenCalledTimes(timelineReads);
    expect(events).toHaveLength(eventCount);
    expect(events.filter(event => event.target === 'favorite')).toEqual([]);
  });

  it('adds a cloud-merged record to Lampa favorite history after a pull', () => {
    const { engine, adapter, host, mirrorFor } = setup();
    mirrorFor('main').put({ ...record('local', 100), title: 'Local', pending: true, started: true });
    adapter.seedRecord('main', { ...record('cloud', 500), title: 'Cloud' });

    engine.refresh(true);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.history).toEqual(['cloud', 'local']);
    expect(favorite.card.map((card: any) => card.id)).toEqual(['cloud', 'local']);
    expect(favorite.card[0]).toMatchObject({ id: 'cloud', title: 'Cloud' });
  });

  it('replaces Lampa favorite history on profile switch and preserves like and book cards', () => {
    const { engine, adapter, host, mirrorFor } = setup('main');
    host.storageSet('favorite', {
      card: [
        { id: 'like-1', title: 'Liked', poster_path: '/like.jpg' },
        { id: 'book-1', title: 'Bookmarked', poster_path: '/book.jpg' },
      ],
      history: ['stale-main'],
      like: ['like-1'],
      book: ['book-1'],
    });
    mirrorFor('main').put({ ...record('main-film', 200), title: 'Main film' });
    mirrorFor('p2').put({ ...record('second-film', 400), title: 'Second film' });
    adapter.seedRecord('main', { ...record('main-film', 200), title: 'Main film' });
    adapter.seedRecord('p2', { ...record('second-film', 400), title: 'Second film' });
    engine.refresh(true);
    expect(host.storageGet<any>('favorite').history).toEqual(['main-film']);

    expect(engine.switchProfile('p2')).toBe(true);

    const favorite = host.storageGet<any>('favorite');
    expect(favorite.history).toEqual(['second-film']);
    expect(favorite.card.map((card: any) => card.id)).toEqual(['like-1', 'book-1', 'second-film']);
    expect(favorite.like).toEqual(['like-1']);
    expect(favorite.book).toEqual(['book-1']);
    expect(favorite.card.some((card: any) => card.id === 'main-film')).toBe(false);
  });

  it('cleans remote history only after a successful load without waiting, and isolates local profile cleanup', () => {
    const { engine, adapter, store, enqueue, outbox, mirrorFor, onChange } = setup();
    const listHistory = vi.spyOn(adapter, 'listHistory');
    let finishCleanup!: Callback<void>;
    const cleanup = vi.spyOn(adapter, 'cleanup').mockImplementation((_ids, cb) => { finishCleanup = cb; });
    adapter.injectError('getState', offline);
    engine.refresh();
    expect(cleanup).not.toHaveBeenCalled();
    expect(listHistory).not.toHaveBeenCalled();

    engine.refresh(true);
    expect(cleanup.mock.calls.map(([ids]) => ids)).toEqual([['main', 'p2']]);
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(listHistory.mock.invocationCallOrder[0]);
    expect(listHistory).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    finishCleanup(offline);
    expect(onChange).toHaveBeenCalledTimes(1);

    enqueue('p2', 'film');
    enqueue('main', 'film');
    store.set(snapshotKey('file_view', 'p2'), secondViews);
    store.set(snapshotKey('file_view', 'main'), mainViews);
    engine.cleanupLocalProfile('p2');
    expect(outbox.entries().map(entry => entry.profileId)).toEqual(['main']);
    expect(mirrorFor('p2').all()).toEqual({});
    expect(store.get(snapshotKey('file_view', 'p2'), null)).toBeNull();
    expect(mirrorFor('main').get('film')).toMatchObject({ pending: true });
    expect(store.get(snapshotKey('file_view', 'main'), {})).toEqual(mainViews);
  });

  it('removes a record locally, rebuilds history, queues and sends the deletion', () => {
    const { engine, adapter, profiles, host, mirrorFor, outbox, deletions, onChange, enqueue, space } = setup();
    profiles.load(() => {});
    const cloud = record('film', 300);
    adapter.seedRecord('main', cloud);
    enqueue('main', 'film');
    host.noty.length = 0;
    onChange.mockClear();

    engine.removeActiveRecord('film');

    expect(mirrorFor('main').get('film')).toBeNull();
    expect(outbox.get('main', 'film')).toBeNull();
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(adapter.history.main.film).toBeUndefined();
    expect(host.Lampa.Timeline.views).toEqual({});
    expect(host.storageGet<any>('favorite').history || []).toEqual([]);
    expect(onChange).toHaveBeenCalledOnce();
    expect(host.noty).toEqual(['Удалено из продолжения просмотра']);
  });

  it('retries a failed deletion automatically after 5 seconds and clears the queue', () => {
    const { engine, adapter, profiles, host, mirrorFor, deletions, fire, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    adapter.injectError('deleteRecord', offline);
    host.noty.length = 0;

    engine.removeActiveRecord('film');
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(host.noty).toEqual(['Удалено из продолжения просмотра', 'Ошибка удаления']);

    fire(LIMITS.RETRY_DELAY_MS);
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(adapter.history.main.film).toBeUndefined();
    expect(host.noty).toEqual(['Удалено из продолжения просмотра', 'Ошибка удаления']);
  });

  it('does not re-merge a cloud record while its deletion is pending', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, host, space } = setup();
    profiles.load(() => {});
    const cloud = record('film');
    adapter.seedRecord('main', cloud);
    mirrorFor('main').put({ ...cloud, pending: false });
    const realDelete = adapter.deleteRecord.bind(adapter);
    const deleteSpy = vi.spyOn(adapter, 'deleteRecord').mockImplementation((_p, _k, cb) => cb(offline));
    host.noty.length = 0;

    engine.removeActiveRecord('film');
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(mirrorFor('main').get('film')).toBeNull();

    engine.refresh(true);
    expect(mirrorFor('main').get('film')).toBeNull();
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(host.noty).toEqual(['Удалено из продолжения просмотра', 'Ошибка удаления']);

    deleteSpy.mockImplementation(realDelete);
    engine.refresh(true);
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(mirrorFor('main').get('film')).toBeNull();
    expect(adapter.history.main.film).toBeUndefined();
  });

  it('flushes pending deletions before queued progress writes on refresh', () => {
    const { engine, adapter, enqueue, deletions, space } = setup();
    enqueue('main', 'draft');
    deletions.add('main', 'gone', space);
    const calls: string[] = [];
    const realDelete = adapter.deleteRecord.bind(adapter);
    const realPut = adapter.putRecord.bind(adapter);
    vi.spyOn(adapter, 'deleteRecord').mockImplementation((profileId, key, cb) => {
      calls.push('delete:' + key);
      realDelete(profileId, key, cb);
    });
    vi.spyOn(adapter, 'putRecord').mockImplementation((profileId, key, draft, cb) => {
      calls.push('put:' + key);
      realPut(profileId, key, draft, cb);
    });

    engine.refresh(true);

    expect(calls).toEqual(['delete:gone', 'put:draft']);
  });

  it('reconciles the mirror with a successful cloud pull while protecting local work', () => {
    const { engine, adapter, profiles, mirrorFor, enqueue, host } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('fresh', 500));
    mirrorFor('main').put({ ...record('stale', 100), pending: false });
    mirrorFor('main').put({ ...record('pendingLocal', 100), pending: true, started: true });
    enqueue('main', 'queued');
    adapter.injectError('putRecord', offline);

    engine.refresh(true);

    expect(Object.keys(mirrorFor('main').all()).sort()).toEqual(['fresh', 'pendingLocal', 'queued']);
    expect(mirrorFor('main').get('stale')).toBeNull();
    expect(host.storageGet<any>('favorite').history).toEqual(['fresh', 'queued', 'pendingLocal']);
  });

  it('keeps mirror records when the cloud history read fails', () => {
    const { engine, adapter, mirrorFor } = setup();
    mirrorFor('main').put({ ...record('stale', 100), pending: false });
    adapter.injectError('listHistory', offline);

    engine.refresh(true);

    expect(mirrorFor('main').get('stale')).not.toBeNull();
  });

  it('does not start local cleanup when publication cannot be revoked first', () => {
    const revokePublish = vi.fn(() => { throw Error('quota'); });
    const { engine, outbox, store, enqueue, mirrorFor } = setup('main', { revokePublish });
    enqueue('p2', 'film');
    store.set(snapshotKey('file_view', 'p2'), secondViews);
    expect(engine.cleanupLocalProfile('p2')).toBe(false);
    expect(revokePublish).toHaveBeenCalledWith('p2');
    expect(outbox.get('p2', 'film')).not.toBeNull();
    expect(mirrorFor('p2').get('film')).not.toBeNull();
    expect(store.get(snapshotKey('file_view', 'p2'), null)).toEqual(secondViews);
  });

  it('clears pending deletions for a cleaned profile only', () => {
    const { engine, deletions, space } = setup();
    deletions.add('p2', 'film', space);
    deletions.add('main', 'film', space);

    engine.cleanupLocalProfile('p2');

    expect(deletions.has('p2', 'film', space)).toBe(false);
    expect(deletions.has('main', 'film', space)).toBe(true);
  });

  it('queues deletion locally while sync is disabled and sends it once re-enabled', () => {
    const { engine, adapter, profiles, store, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    mirrorFor('main').put({ ...record('film'), pending: false });
    store.set(KEYS.ENABLED, false);
    const deleteSpy = vi.spyOn(adapter, 'deleteRecord');

    engine.removeActiveRecord('film');
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(mirrorFor('main').get('film')).toBeNull();

    store.set(KEYS.ENABLED, 'true');
    engine.refresh(true);
    expect(deleteSpy).toHaveBeenCalledWith('main', 'film', expect.any(Function));
    expect(deletions.has('main', 'film', space)).toBe(false);
  });

  it('waits for an in-flight upload before deleting and does not resurrect the mirror', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, outbox, enqueue, space } = setup();
    profiles.load(() => {});
    enqueue('main', 'film');
    let finishPut!: () => void;
    const realPut = adapter.putRecord.bind(adapter);
    vi.spyOn(adapter, 'putRecord').mockImplementationOnce((profileId, key, draft, cb) => {
      finishPut = () => realPut(profileId, key, draft, cb);
    });
    const realDelete = adapter.deleteRecord.bind(adapter);
    const deleteSpy = vi.spyOn(adapter, 'deleteRecord').mockImplementation(realDelete);

    engine.flushOutbox();
    expect(typeof finishPut).toBe('function');
    engine.removeActiveRecord('film');

    expect(deleteSpy).not.toHaveBeenCalled();
    expect(mirrorFor('main').get('film')).toBeNull();
    expect(deletions.has('main', 'film', space)).toBe(true);

    finishPut();

    expect(deleteSpy).toHaveBeenCalledWith('main', 'film', expect.any(Function));
    expect(mirrorFor('main').get('film')).toBeNull();
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(outbox.get('main', 'film')).toBeNull();
    expect(adapter.history.main.film).toBeUndefined();
  });

  it('ignores a stale cloud response when the record is deleted during the pull', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, host, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    let finishList!: Callback<RecordData[]>;
    vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => { finishList = cb; });

    engine.refresh(true);
    engine.removeActiveRecord('film');
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(mirrorFor('main').get('film')).toBeNull();

    finishList(null, [record('film')]);

    expect(mirrorFor('main').get('film')).toBeNull();
    expect(host.Lampa.Timeline.views['hash-film']).toBeUndefined();
  });

  it('ignores a cloud response that started while the deletion was still in flight', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, host, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    let finishDelete!: () => void;
    const realDelete = adapter.deleteRecord.bind(adapter);
    vi.spyOn(adapter, 'deleteRecord').mockImplementationOnce((profileId, key, cb) => {
      finishDelete = () => realDelete(profileId, key, cb);
    });

    engine.removeActiveRecord('film');
    expect(deletions.has('main', 'film', space)).toBe(true);
    let finishList!: Callback<RecordData[]>;
    vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => { finishList = cb; });
    engine.refresh(true);
    expect(typeof finishList).toBe('function');

    finishDelete();
    expect(deletions.has('main', 'film', space)).toBe(false);
    finishList(null, [record('film')]);

    expect(mirrorFor('main').get('film')).toBeNull();
    expect(host.Lampa.Timeline.views['hash-film']).toBeUndefined();
  });

  it('waits for an in-flight deletion before uploading progress from a new viewing', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, outbox, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film', 200));
    mirrorFor('main').put({ ...record('film', 200), pending: false });
    let finishDelete!: () => void;
    const realDelete = adapter.deleteRecord.bind(adapter);
    vi.spyOn(adapter, 'deleteRecord').mockImplementationOnce((profileId, key, cb) => {
      finishDelete = () => realDelete(profileId, key, cb);
    });
    const realPut = adapter.putRecord.bind(adapter);
    const putSpy = vi.spyOn(adapter, 'putRecord').mockImplementation(realPut);

    engine.removeActiveRecord('film');
    expect(typeof finishDelete).toBe('function');

    deletions.remove('main', 'film', space);
    const draft = { ...record('film', 400) } as any;
    delete draft.updatedAt;
    draft.time = 200;
    draft.percent = 67;
    outbox.put('main', 'film', draft);
    mirrorFor('main').put({ ...draft, updatedAt: 400, pending: true });
    engine.flushOutbox(undefined, true);
    expect(putSpy).not.toHaveBeenCalled();

    finishDelete();

    expect(putSpy).toHaveBeenCalledWith('main', 'film', expect.anything(), expect.any(Function));
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(outbox.get('main', 'film')).toBeNull();
    expect(mirrorFor('main').get('film')).toMatchObject({ time: 200, pending: false });
    expect(adapter.history.main.film?.time).toBe(200);
  });

  it('keeps deletion occupancy across stop and accepts the delayed success once', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    const realDelete = adapter.deleteRecord.bind(adapter);
    const deleteSpy = vi.spyOn(adapter, 'deleteRecord');
    let finishFirst!: () => void;
    let lateFirst!: Callback<void>;
    deleteSpy.mockImplementationOnce((profileId, key, cb) => {
      lateFirst = cb;
      finishFirst = () => realDelete(profileId, key, cb);
    });

    engine.removeActiveRecord('film');
    expect(typeof finishFirst).toBe('function');
    engine.stop();
    engine.start();
    expect(deleteSpy).toHaveBeenCalledTimes(1);

    finishFirst();
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deletions.has('main', 'film', space)).toBe(false);
    lateFirst(null);
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deletions.has('main', 'film', space)).toBe(false);
  });

  it('does not send pending deletions to a different connection space', () => {
    const { engine, adapter, profiles, store, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    adapter.injectError('deleteRecord', offline);
    const deleteSpy = vi.spyOn(adapter, 'deleteRecord');

    engine.removeActiveRecord('film');
    expect(deleteSpy).toHaveBeenCalledTimes(1);
    expect(deletions.has('main', 'film', space)).toBe(true);

    deleteSpy.mockClear();
    store.set(KEYS.URL, 'https://other.example');
    engine.flushDeletions();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(deletions.has('main', 'film', space)).toBe(true);

    store.set(KEYS.URL, 'https://storage.example');
    engine.flushDeletions();
    expect(deleteSpy).toHaveBeenCalledWith('main', 'film', expect.any(Function));
    expect(deletions.has('main', 'film', space)).toBe(false);
  });

  it('keeps a freshly uploaded record when an older pull returns without it', () => {
    const { engine, adapter, profiles, mirrorFor, host, enqueue } = setup();
    profiles.load(() => {});
    enqueue('main', 'film');
    let finishPut!: () => void;
    const realPut = adapter.putRecord.bind(adapter);
    vi.spyOn(adapter, 'putRecord').mockImplementationOnce((profileId, key, draft, cb) => {
      finishPut = () => realPut(profileId, key, draft, cb);
    });
    let finishList!: Callback<RecordData[]>;
    vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => { finishList = cb; });

    engine.flushOutbox();
    expect(typeof finishPut).toBe('function');
    engine.refresh(true);
    expect(typeof finishList).toBe('function');

    finishPut();
    expect(mirrorFor('main').get('film')).toMatchObject({ pending: false });
    finishList(null, []);

    expect(mirrorFor('main').get('film')).toMatchObject({ pending: false });
    expect(host.Lampa.Timeline.views['hash-film']).toBeDefined();
  });

  it('ignores removal requests for another profile or a missing record', () => {
    const { engine, adapter, profiles, mirrorFor, deletions, host, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    host.noty.length = 0;

    engine.removeActiveRecord('film', 'p2');
    expect(host.noty).toEqual([]);
    expect(deletions.entries(space)).toEqual([]);
    expect(mirrorFor('main').get('film')).not.toBeNull();

    engine.removeActiveRecord('missing');
    expect(host.noty).toEqual([]);
    expect(deletions.entries(space)).toEqual([]);

    adapter.injectError('deleteRecord', offline);
    engine.removeActiveRecord('film', 'main');
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(deletions.entries(space)).toEqual([{ profileId: 'main', key: 'film', space }]);
  });

  it('replays a pending deletion locally and hides it from views', () => {
    const { engine, adapter, profiles, host, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: true });
    deletions.add('main', 'film', space);
    adapter.injectError('deleteRecord', offline);

    engine.refresh(true);

    expect(mirrorFor('main').get('film')).toBeNull();
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(host.Lampa.Timeline.views['hash-film']).toBeUndefined();
  });

  it('keeps the deletion queued when mirror removal throws', () => {
    const { engine, adapter, profiles, host, store, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('film'));
    mirrorFor('main').put({ ...record('film'), pending: false });
    adapter.injectError('deleteRecord', offline);
    const set = store.set.bind(store);
    const mirrorKey = KEYS.MIRROR_PREFIX + 'main';
    vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === mirrorKey) throw new Error('quota');
      set(key, value);
    });

    expect(() => engine.removeActiveRecord('film')).not.toThrow();
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(host.Lampa.Timeline.views['hash-film']).toBeUndefined();
  });

  it('does not rebuild Lampa Timeline or history when sync is disabled', () => {
    const { engine, store, profiles, mirrorFor, deletions, space } = setup();
    profiles.load(() => {});
    mirrorFor('main').put({ ...record('film'), pending: false });
    store.set(KEYS.ENABLED, false);
    store.set('file_view', { native: { time: 11, duration: 100, percent: 11 } });
    store.set('favorite', { history: ['native'] });

    engine.removeActiveRecord('film');

    expect(store.get<any>('file_view')).toEqual({ native: { time: 11, duration: 100, percent: 11 } });
    expect(store.get<any>('favorite')).toEqual({ history: ['native'] });
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(mirrorFor('main').get('film')).toBeNull();
  });

  it('keeps the mirror when cloud history returns a non-array response', () => {
    const { engine, adapter, profiles, mirrorFor, host } = setup();
    profiles.load(() => {});
    adapter.seedRecord('main', record('cloud'));
    mirrorFor('main').put({ ...record('stale'), pending: false });
    vi.spyOn(adapter, 'listHistory').mockImplementationOnce((_id, _limit, cb) => cb(null, undefined as any));

    engine.refresh(true);

    expect(mirrorFor('main').get('stale')).not.toBeNull();
    expect(host.noty).toContain('Ошибка чтения истории');
  });

  it.each([true, false])('blocks the older PUT when local deletion cleanup fails (cloud success: %s)', success => {
    const { engine, adapter, host, store, mirrorFor, deletions, outbox, enqueue, space } = setup();
    adapter.seedRecord('main', record('film'));
    engine.refresh(true);
    expect(host.Lampa.Timeline.views['hash-film']).toBeDefined();
    enqueue('main', 'film');
    if (!success) adapter.injectError('deleteRecord', offline);
    const set = store.set.bind(store);
    const fail = vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === KEYS.OUTBOX || key === KEYS.MIRROR_PREFIX + 'main') throw new Error('quota');
      set(key, value);
    });
    const put = vi.spyOn(adapter, 'putRecord');
    const del = vi.spyOn(adapter, 'deleteRecord');
    engine.removeActiveRecord('film');
    engine.flushOutbox(undefined, true);
    expect(put).not.toHaveBeenCalled();
    expect(deletions.has('main', 'film', space)).toBe(true);
    expect(host.Lampa.Timeline.views['hash-film']).toBeUndefined();
    expect(outbox.get('main', 'film')).not.toBeNull();
    expect(!!adapter.history.main.film).toBe(!success);
    if (!success) return;
    fail.mockRestore();
    engine.stop();
    engine.start();
    expect(del).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    expect(adapter.history.main.film).toBeUndefined();
    expect(mirrorFor('main').get('film')).toBeNull();
    expect(outbox.get('main', 'film')).toBeNull();
  });

  it.each(['get', 'set'] as const)('continues refresh on a storage %s failure inside a delayed DELETE callback', method => {
    const { engine, adapter, store, mirrorFor, deletions, space } = setup();
    adapter.seedRecord('main', record('film'));
    deletions.add('main', 'film', space);
    let finish!: () => void;
    const realDelete = adapter.deleteRecord.bind(adapter);
    const del = vi.spyOn(adapter, 'deleteRecord').mockImplementationOnce((id, key, cb) => {
      finish = () => realDelete(id, key, cb);
    });
    const list = vi.spyOn(adapter, 'listHistory');
    engine.refresh(true);
    expect(list).not.toHaveBeenCalled();
    const read = store.get.bind(store);
    const write = store.set.bind(store);
    const storage = method === 'get' ? vi.spyOn(store, 'get').mockImplementation((key, fallback) => {
      if (key === KEYS.DELETES) throw Error('read fault');
      return read(key, fallback);
    }) : vi.spyOn(store, 'set').mockImplementation((key, value) => {
      if (key === KEYS.DELETES) throw Error('write fault');
      write(key, value);
    });
    expect(() => finish()).not.toThrow();
    storage.mockRestore();
    engine.refresh(true);
    expect(list).toHaveBeenCalledTimes(method === 'get' ? 1 : 2);
    expect(del).toHaveBeenCalledTimes(1);
    expect(deletions.has('main', 'film', space)).toBe(false);
    expect(mirrorFor('main').get('film')).toBeNull();
  });

  it('releases the mutation slot after a synchronous throw and retries without losing the queue', () => {
    const { engine, adapter, enqueue, outbox, fire } = setup();
    enqueue('main', 'film');
    vi.spyOn(adapter, 'putRecord').mockImplementationOnce(() => { throw Error('adapter interrupted'); });
    const list = vi.spyOn(adapter, 'listHistory');
    engine.refresh(true);
    expect(list).toHaveBeenCalledTimes(1);
    expect(outbox.get('main', 'film')).not.toBeNull();
    fire(LIMITS.RETRY_DELAY_MS);
    expect(outbox.get('main', 'film')).toBeNull();
    expect(adapter.history.main.film).toBeDefined();
  });

  it('defers a contrary PUT after an indeterminate DELETE result and ignores its late success callback', () => {
    const { engine, adapter, profiles, enqueue, mirrorFor, deletions, space, fire } = setup();
    profiles.load(() => {});
    mirrorFor('main').put(record('film'));
    let finish!: Callback<void>;
    vi.spyOn(adapter, 'deleteRecord').mockImplementationOnce((_id, _key, cb) => { finish = cb; });
    const put = vi.spyOn(adapter, 'putRecord');
    engine.removeActiveRecord('film');
    const draft = enqueue('main', 'film');
    deletions.remove('main', 'film', space);
    finish({ status: 0, message: 'timeout' });
    engine.flushOutbox(undefined, true);
    expect(put).not.toHaveBeenCalled();
    fire(LIMITS.RETRY_DELAY_MS);
    finish(null);
    expect(put).toHaveBeenCalledTimes(1);
    expect(adapter.history.main.film).toMatchObject({ time: draft.time });
  });

  it('validates a cleanup candidate inside its slot and wakes a queued PUT without deleting it', () => {
    const { engine, adapter, enqueue, profiles, mirrorFor } = setup();
    profiles.load(() => {});
    const old = { ...record('film'), completed: true };
    adapter.seedRecord('main', old);
    let recheck!: () => void;
    const remove = vi.spyOn(adapter, 'deleteRecord');
    vi.spyOn(adapter, 'cleanup').mockImplementationOnce((_ids, done, gate) => {
      gate!({ profileId: 'main', key: 'film', updatedAt: old.updatedAt, orphan: false }, (safe, release) => {
        recheck = () => safe() ? adapter.deleteRecord('main', 'film', release) : release(null);
      }, done);
    });
    engine.refresh(true);
    const draft = enqueue('main', 'film');
    engine.flushOutbox(undefined, true);
    expect(adapter.history.main.film).toMatchObject({ completed: true });
    recheck();
    expect(remove).not.toHaveBeenCalled();
    expect(adapter.history.main.film).toMatchObject({ completed: false, time: draft.time });
    expect(mirrorFor('main').get('film')).toMatchObject({ completed: false, time: draft.time, pending: false });
  });
});
