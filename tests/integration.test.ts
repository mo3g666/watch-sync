import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as vm from 'node:vm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost } from './helpers/host';
import { connectionFingerprint, connectionStorageKey } from '../src/space';

const base = 'https://fb.test/lampa_sync/secret';
const main = { id: 'main', name: 'Основной', avatar: 'a1', createdAt: 1 };
const p2 = { id: 'p2', name: 'Второй', avatar: 'a2', createdAt: 2 };
let code: string;

function scoped(key: string, url = 'https://fb.test'): string {
  return connectionStorageKey(connectionFingerprint({ backend: 'firebase', url, key: 'secret' }), key);
}

function setup(appReady: boolean, configured = true) {
  const host = createHost({ appReady });
  if (configured) {
    host.storageSet('lws_enabled', true);
    host.storageSet('lws_backend', 'firebase');
    host.storageSet('lws_url', 'https://fb.test');
    host.storageSet('lws_key', 'secret');
  }
  host.onAjax = opts => {
    const url = new URL(opts.url);
    expect(opts.dataType).toBe('json');
    expect(url.pathname.startsWith('/lampa_sync/secret/')).toBe(true);
    const path = url.pathname.slice('/lampa_sync/secret/'.length);
    if (opts.type === 'GET') {
      if (path === 'profiles.json') return opts.success({ main });
      if (path === 'meta/default.json') return opts.success('main');
      if (path === 'history.json' || path === 'history/main.json') return opts.success({});
      if (path === 'profiles/main.json') return opts.success(main);
      if (path === 'history/main/tmdb_123.json') return opts.success(null);
      if (path === 'favorites.json' || path === 'favorites/main.json') return opts.success(null);
    }
    if (path.indexOf('favorites/') === 0 && (opts.type === 'DELETE' || opts.type === 'PUT')) return opts.success(null);
    if (opts.type === 'PUT' && path === 'history/main/tmdb_123.json') {
      return opts.success({ ...JSON.parse(opts.data!), updatedAt: 2 });
    }
    throw new Error('Unexpected AJAX operation: ' + opts.type + ' ' + path);
  };
  vm.runInNewContext(code, host.sandboxGlobals);
  return host;
}

function twoProfiles() {
  const host = setup(false);
  const respond = host.onAjax;
  const remote: Record<string, typeof main> = { main, p2 };
  host.onAjax = opts => {
    const path = new URL(opts.url).pathname;
    if (path.endsWith('/profiles.json') && opts.type === 'GET') return opts.success(remote);
    if (path.endsWith('/profiles/p2.json') && opts.type === 'DELETE') {
      delete remote.p2;
      return opts.success(null);
    }
    if (path.endsWith('/history/p2.json')) return opts.success(null);
    respond(opts);
  };
  return { host, remote };
}

function choose(host: ReturnType<typeof setup>, title: string): void {
  const select = host.selectCalls[host.selectCalls.length - 1];
  const item = select?.items.find(entry => entry.title === title);
  expect(item).toBeDefined();
  select.onSelect!(item!);
}

function change(host: ReturnType<typeof setup>, name: string, value: unknown): void {
  const setting = host.settingsParams.find(item => item.param.name === name);
  expect(setting).toBeDefined();
  host.storageSet(name, value);
  setting!.onChange(value);
}

function seedMirror(
  host: ReturnType<typeof setup>,
  profileId: string,
  record: Record<string, unknown>,
): void {
  const records: Record<string, unknown> = {};
  records[String(record.key)] = record;
  // Create the object inside the sandbox realm so mirror validation sees the
  // same Object prototype as the bundle.
  vm.runInNewContext(
    'Lampa.Storage.set(' + JSON.stringify(scoped('lws_mirror_' + profileId)) + ', '
      + JSON.stringify(records) + ')',
    host.sandboxGlobals,
  );
}

const film = {
  key: 'tmdb_123', id: 123, title: 'BB', img: '', source: 'tmdb', season: 0, episode: 0,
  time: 120, duration: 1000, percent: 12, completed: false, hash: 'h1', component: '', card: null,
  updatedAt: 100, device: 'd1',
};

function filmDatabase(remoteProfiles: Record<string, typeof main>, records: Record<string, typeof film | undefined>) {
  return (opts: Parameters<ReturnType<typeof setup>['onAjax']>[0]): void => {
    const url = new URL(opts.url);
    const path = url.pathname.substring('/lampa_sync/secret/'.length);
    if (path === 'profiles.json') return opts.success({ ...remoteProfiles });
    const profilePath = /^profiles\/([^/.]+)\.json$/.exec(path);
    if (profilePath && opts.type === 'GET') return opts.success(remoteProfiles[profilePath[1]] || null);
    if (path === 'meta/default.json') return opts.success('main');
    if (path === 'history.json') return opts.success(null);
    const match = /^history\/([^/.]+)(\/tmdb_123)?\.json$/.exec(path);
    if (!match) throw new Error('Unexpected mocked route');
    const id = match[1];
    if (opts.type === 'DELETE') { delete records[id]; return opts.success(null); }
    if (opts.type === 'PUT') {
      const saved = { ...JSON.parse(opts.data!), updatedAt: Date.now() };
      records[id] = saved;
      return opts.success(saved);
    }
    const row = records[id];
    opts.success(row ? (match[2] ? { ...row } : { tmdb_123: { ...row } }) : null);
  };
}

function currentCard(host: ReturnType<typeof setup>): any {
  return host.interactionLines[host.interactionLines.length - 1].opts.results![0];
}

function pocketFixture() {
  const host = setup(false);
  Object.assign(host.sandboxGlobals, { Date });
  const url = 'https://pb.test';
  const space = connectionFingerprint({ backend: 'pocketbase', url, key: 'secret' });
  const local = (key: string) => connectionStorageKey(space, key);
  const profile = 'lwsdefault00001';
  const secondId = 'lwssecond000001';
  host.storageSet('lws_backend', 'pocketbase');
  host.storageSet('lws_url', url);
  const first = { id: profile, name: 'Основной', avatar: 'a1', created: '2026-01-01 00:00:00.001Z' };
  let second = { id: secondId, name: 'Второй', avatar: 'a2', created: '2026-01-01 00:00:00.002Z' };
  const row = { ...film, id: 'historyrow00001', profile: secondId, content_id: film.id, content_key: film.key,
    updated: '2026-01-02 00:00:00.002Z' };
  const db = { row: { ...row } as typeof row | undefined };
  const state = { hidden: false, truncated: false, hideHistory: false, lookupEmpty: false, deferLookup: false };
  let finish: (() => void) | undefined;
  host.storageSet(local('lws_active_profile'), secondId);
  host.onAjax = opts => {
    const request = new URL(opts.url);
    const path = request.pathname;
    const size = Number(request.searchParams.get('perPage'));
    const page = (items: unknown[], total = items.length) => opts.success({ page: 1, perPage: size,
      totalItems: total, totalPages: Math.ceil(total / size), items });
    if (path.endsWith('/sync_profiles/records')) {
      return state.hidden ? page([]) : state.truncated ? page([first], 2) : page([first, second]);
    }
    if (path.endsWith('/sync_settings/records/lwssyncsettings')) {
      return state.hidden ? opts.error({ status: 404 }) : opts.success({ id: 'lwssyncsettings', default_profile: profile });
    }
    if (path.endsWith('/sync_profiles/records/' + secondId)) return opts.success(second);
    if (path.endsWith('/sync_history/records') && opts.type === 'GET') {
      if (size === 1 && state.deferLookup) {
        finish = () => page(db.row ? [{ ...db.row }] : []);
        return;
      }
      if (size === 1 && state.lookupEmpty) return page([]);
      return page(!state.hideHistory && db.row ? [{ ...db.row }] : []);
    }
    if (path.endsWith('/sync_history/records/' + row.id)) {
      if (opts.type === 'GET') return opts.success(db.row);
      if (opts.type === 'DELETE') db.row = undefined;
      if (opts.type === 'PATCH') db.row = { ...db.row!, ...JSON.parse(opts.data!), updated: '2026-01-03 00:00:00.002Z' };
      return opts.success(db.row);
    }
    throw Error('Unexpected PocketBase fixture request: ' + opts.type + ' ' + path);
  };
  return { host, local, secondId, state, db, space, release: () => finish!(),
    recreate: () => {
      second = { ...second, created: '2026-01-02 00:00:00.004Z' };
      db.row = { ...row, time: 410, updated: '2026-01-04 00:00:00.002Z' };
    } };
}

function removeCard(host: ReturnType<typeof setup>, card = currentCard(host)): void {
  host.Lampa.Favorite.listener.send('remove', { where: 'history', method: 'id', card });
}

function restart(old: ReturnType<typeof setup>): ReturnType<typeof setup> {
  vi.clearAllTimers();
  const host = setup(false);
  vm.runInNewContext('(' + JSON.stringify(Array.from(old.storage.entries())) + ').forEach(function (pair) { Lampa.Storage.set(pair[0], pair[1]); });', host.sandboxGlobals);
  return host;
}

function favoriteDatabase(favorites: Record<string, any>) {
  return (opts: Parameters<ReturnType<typeof setup>['onAjax']>[0]): void => {
    const url = new URL(opts.url);
    const path = url.pathname.substring('/lampa_sync/secret/'.length);
    if (path === 'profiles.json') return opts.success({ main });
    if (path === 'profiles/main.json') return opts.success(main);
    if (path === 'meta/default.json') return opts.success('main');
    if (path === 'history.json' || path === 'history/main.json') return opts.success(null);
    const list = /^favorites\/([^/]+)\.json$/.exec(path);
    if (list) return opts.success(favorites[list[1]] || null);
    const one = /^favorites\/([^/]+)\/(book|like|wath)\/([^/]+)\.json$/.exec(path);
    if (!one) throw new Error('Unexpected favorites route: ' + opts.type + ' ' + path);
    const [, profileId, category, key] = one;
    if (!favorites[profileId]) favorites[profileId] = {};
    const branch = favorites[profileId];
    if (!branch[category]) branch[category] = {};
    const current = branch[category][key] || null;
    if (opts.type === 'GET') return opts.success(current);
    if (opts.type === 'PUT') {
      const match = opts.headers?.['If-Match'];
      if (match === 'null_etag' && current) return opts.error({ status: 412 });
      if (match && match !== 'null_etag' && match !== JSON.stringify(current)) return opts.error({ status: 412 });
      const saved = { ...JSON.parse(opts.data!), updatedAt: Date.now() };
      branch[category][key] = saved;
      return opts.success(saved);
    }
    if (opts.type === 'DELETE') {
      const match = opts.headers?.['If-Match'];
      if (match && match !== JSON.stringify(current)) return opts.error({ status: 412 });
      delete branch[category][key];
      return opts.success(null);
    }
    throw new Error('Unexpected favorites method');
  };
}

function favoriteCloud(id: number, category = 'book', updatedAt = 100): any {
  return { key: String(id), category, card: { id, source: 'tmdb', title: 'Film ' + id }, updatedAt, device: 'd1' };
}

describe('plugin bundle integration', () => {
  beforeAll(() => {
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: process.cwd() });
    code = readFileSync('dist/watch-sync.js', 'utf8');
  });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('mounts silently with empty storage and connects once settings are supplied', () => {
    const host = setup(false, false);
    host.emitApp({ type: 'ready' });
    expect(host.ajaxCalls).toEqual([]);
    expect(host.noty).toEqual([]);
    expect(host.settingsComponents.map(item => item.component)).toEqual(['lwsync']);
    expect(host.domHas('.lws-profile-btn')).toBe(true);

    host.storageSet('lws_backend', 'firebase');
    host.storageSet('lws_url', 'https://fb.test');
    host.storageSet('lws_key', 'secret');
    change(host, 'lws_enabled', 'true');
    expect(host.ajaxCalls[0]).toMatchObject({ type: 'GET', url: base + '/profiles.json' });
    expect(host.storageGet(scoped('lws_active_profile'))).toBe('main');
    expect(host.noty).toEqual([]);
  });

  it('boots once after app readiness and flushes captured progress from the outbox', () => {
    const host = setup(false);
    expect(host.settingsComponents).toHaveLength(0);
    expect(host.domHas('.lws-profile-btn')).toBe(false);
    expect(host.ajaxCalls).toHaveLength(0);

    host.emitApp({ type: 'ready' });
    host.emitApp({ type: 'ready' });
    vm.runInNewContext(code, host.sandboxGlobals);
    expect(host.settingsComponents.map(item => item.component)).toEqual(['lwsync']);
    expect(host.domHas('.lws-profile-btn')).toBe(true);
    expect(host.settingsParams.map(item => item.param)).toEqual([
      { name: 'lws_enabled', type: 'trigger', default: true },
      { name: 'lws_backend', type: 'select', values: { firebase: 'Firebase', pocketbase: 'PocketBase' }, default: 'firebase' },
      { name: 'lws_url', type: 'input', values: '', default: '', placeholder: 'https://...' },
      { name: 'lws_key', type: 'input', values: '', default: '', placeholder: 'секретный ключ' },
      { name: 'lws_row', type: 'trigger', default: true },
      { name: 'lws_hide_cub', type: 'trigger', default: true },
      { name: 'lws_debug', type: 'trigger', default: false },
    ]);

    host.emitPlayer('start', { card: { id: 123, title: 'BB', source: 'tmdb' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    const draft = { key: 'tmdb_123', title: 'BB', time: 100, duration: 1000, hash: 'h1' };
    expect(host.storageGet(scoped('lws_outbox'))).toMatchObject({ main: { tmdb_123: draft } });
    expect(host.storageGet('lws_device')).toMatch(/^d[a-z0-9]+$/);
    expect(host.ajaxCalls.filter(call => call.type === 'PUT')).toHaveLength(0);

    vi.advanceTimersByTime(15000);
    const writes = host.ajaxCalls.filter(call => call.type === 'PUT');
    expect(writes).toHaveLength(1);
    expect(writes[0].url).toBe(base + '/history/main/tmdb_123.json');
    expect(JSON.parse(writes[0].data!)).toMatchObject(draft);
    expect(host.storageGet(scoped('lws_outbox'))).toEqual({});
  });

  it('inserts the row on main activity start after boot, without waiting for a retry', () => {
    const host = setup(false);
    const active = host.Lampa.Activity.active;
    host.Lampa.Activity.active = () => ({ component: 'full', activity: {} });
    seedMirror(host, 'main', {
      key: 'tmdb_123', id: 123, title: 'BB', img: 'https://img.test/bb.jpg', source: 'tmdb',
      season: 0, episode: 0, time: 120, duration: 1000, percent: 12, completed: false,
      hash: 'h1', card: null, updatedAt: 100, pending: true, started: true,
    });
    host.emitApp({ type: 'ready' });
    expect(host.domHas('.lwsync-row')).toBe(false);

    host.Lampa.Activity.active = active;
    host.emitActivity({ type: 'start', component: 'full' });
    expect(host.domHas('.lwsync-row')).toBe(false);
    host.emitActivity({ type: 'start', component: 'main' });
    expect(host.domHas('.lwsync-row')).toBe(true);
  });

  it('boots synchronously if ready and uses new connection settings immediately', () => {
    const host = setup(true);
    expect(host.domHas('.lws-profile-btn')).toBe(true);
    expect(host.ajaxCalls.some(call => call.url === base + '/profiles.json')).toBe(true);

    host.ajaxCalls.length = 0;
    change(host, 'lws_url', 'https://other.test');
    expect(host.ajaxCalls.length).toBeGreaterThan(0);
    expect(host.ajaxCalls.every(call => call.url.startsWith('https://other.test/'))).toBe(true);
  });

  it('does not treat inactive profiles from the previous database as remotely deleted', () => {
    const host = setup(false);
    const respond = host.onAjax;
    host.onAjax = opts => {
      if (opts.url === base + '/profiles.json') return opts.success({ main, p2 });
      if (opts.url === base + '/history/p2.json') return opts.success({});
      respond(opts);
    };
    host.storageSet(scoped('lws_snap_file_view_p2'), { prior: { time: 100 } });
    host.emitApp({ type: 'ready' });

    change(host, 'lws_url', 'https://other.test');

    expect(host.ajaxCalls.some(call => call.url === 'https://other.test/lampa_sync/secret/history/main.json')).toBe(true);
    expect(host.storageGet(scoped('lws_snap_file_view_p2'))).toEqual({ prior: { time: 100 } });
  });

  it('does not use an old profile list to clean history after switching databases', () => {
    const host = setup(false);
    const respond = host.onAjax;
    let finishOldRead: (() => void) | undefined;
    host.onAjax = opts => {
      if (opts.url === base + '/profiles.json') {
        finishOldRead = () => opts.success({ old: { id: 'old', name: 'Old', avatar: 'a1', createdAt: 1 } });
      } else if (opts.url === base + '/meta/default.json') {
        opts.success('old');
      } else if (opts.url.endsWith('/history.json?shallow=true')) {
        opts.success({ main: true });
      } else if (opts.type === 'DELETE' || opts.url.includes('/history/old.json')) {
        opts.success(null);
      } else {
        respond(opts);
      }
    };
    host.emitApp({ type: 'ready' });
    const marker = host.ajaxCalls.length;
    change(host, 'lws_url', 'https://other.test');
    const callsAfterApply = host.ajaxCalls.length;
    expect(finishOldRead).toBeDefined();
    finishOldRead!();
    vi.advanceTimersByTime(0);

    const newCalls = host.ajaxCalls.slice(marker);
    expect(newCalls.filter(call => new URL(call.url).hostname === 'fb.test')).toEqual([]);
    expect(host.ajaxCalls).toHaveLength(callsAfterApply);
    expect(newCalls[0]?.url).toBe('https://other.test/lampa_sync/secret/profiles.json');
    expect(newCalls.every(call => call.type === 'GET')).toBe(true);
    expect(newCalls.some(call => call.url.includes('/history/old.json'))).toBe(false);
    expect(host.storageGet(scoped('lws_active_profile', 'https://other.test'))).toBe('main');
    expect(host.noty).toEqual([]);
  });

  it('aborts an old profile deletion chain without a user toast after an endpoint switch', () => {
    const { host } = twoProfiles();
    host.emitApp({ type: 'ready' });
    const respond = host.onAjax;
    let finishDelete: (() => void) | undefined;
    host.onAjax = opts => {
      if (opts.type === 'DELETE' && opts.url === base + '/history/p2.json') {
        finishDelete = () => opts.success(null);
      } else {
        respond(opts);
      }
    };
    host.$('.lws-profile-btn').trigger('hover:enter');
    choose(host, 'Управление профилями');
    choose(host, 'Второй');
    choose(host, 'Удалить');
    choose(host, 'Удалить навсегда');

    change(host, 'lws_url', 'https://other.test');
    const count = host.ajaxCalls.length;
    expect(finishDelete).toBeDefined();
    finishDelete!();
    expect(host.ajaxCalls).toHaveLength(count);
    expect(host.noty).toEqual([]);
  });

  it('resumes refresh and polling when sync is re-enabled', () => {
    const host = setup(false);
    const respond = host.onAjax;
    let finishOldRead: (() => void) | undefined;
    host.onAjax = opts => {
      if (opts.url === base + '/profiles.json' && !finishOldRead) {
        finishOldRead = () => opts.success(null);
      } else {
        respond(opts);
      }
    };
    host.emitApp({ type: 'ready' });
    change(host, 'lws_enabled', false);
    host.ajaxCalls.length = 0;
    vi.advanceTimersByTime(60000);
    expect(host.ajaxCalls).toEqual([]);

    change(host, 'lws_enabled', 'true');
    const stateReads = () => host.ajaxCalls.filter(call => call.type === 'GET' && call.url === base + '/profiles.json');
    expect(stateReads()).toHaveLength(1);
    const count = host.ajaxCalls.length;
    expect(finishOldRead).toBeDefined();
    finishOldRead!();
    expect(host.ajaxCalls).toHaveLength(count);
    vi.advanceTimersByTime(60000);
    expect(stateReads()).toHaveLength(2);
    expect(host.noty).toEqual([]);
  });

  it('announces fallback to the named default once if the active profile disappears', () => {
    const { host, remote } = twoProfiles();
    host.storageSet(scoped('lws_active_profile'), 'p2');
    host.emitApp({ type: 'ready' });
    expect(host.$('.lws-profile-btn').attr('title')).toBe('Второй');
    delete remote.p2;
    vi.advanceTimersByTime(60000);

    expect(host.storageGet(scoped('lws_active_profile'))).toBe('main');
    expect(host.$('.lws-profile-btn').attr('title')).toBe('Основной');
    expect(host.noty).toEqual(['Профиль удалён — переключено на «Основной»']);
  });

  it('blocks switching profiles while the player is open and shows one notice', () => {
    const { host } = twoProfiles();
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB', source: 'tmdb' }, timeline: { hash: 'h1' } });
    host.$('.lws-profile-btn').trigger('hover:enter');
    choose(host, 'Второй');

    expect(host.storageGet(scoped('lws_active_profile'))).toBe('main');
    expect(host.selectCalls[host.selectCalls.length - 1].title).toBe('Профили');
    expect(host.noty).toEqual(['Сначала закройте плеер']);
  });

  it('removes an active non-default profile and rebuilds Timeline from the default mirror', () => {
    const { host, remote } = twoProfiles();
    host.storageSet(scoped('lws_active_profile'), 'p2');
    host.storageSet(scoped('lws_snap_file_view_main'), { stale: { time: 100, duration: 1000 } });
    seedMirror(host, 'main', {
      key: 'tmdb_321', id: 321, title: 'Main', img: '', source: 'tmdb', season: 0, episode: 0,
      time: 100, duration: 1000, percent: 10, completed: false, hash: 'mainHash', updatedAt: 1,
      pending: true, started: true,
    });
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB', source: 'tmdb' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    expect(host.storageGet(scoped('lws_outbox'))).toMatchObject({ p2: { tmdb_123: { time: 100 } } });
    expect(host.storageGet(scoped('lws_mirror_p2'))).toBeDefined();
    host.storageSet(scoped('lws_snap_file_view_p2'), { h1: { time: 100, duration: 1000 } });

    const marker = host.ajaxCalls.length;
    host.$('.lws-profile-btn').trigger('hover:enter');
    choose(host, 'Управление профилями');
    choose(host, 'Второй');
    choose(host, 'Удалить');
    choose(host, 'Удалить навсегда');

    expect(remote.p2).toBeUndefined();
    expect(host.ajaxCalls.slice(marker, marker + 4).map(call => [call.type, call.url])).toEqual([
      ['DELETE', base + '/history/p2.json'],
      ['DELETE', base + '/favorites/p2.json'],
      ['DELETE', base + '/profiles/p2.json'],
      ['GET', base + '/profiles.json'],
    ]);
    expect(host.storageGet(scoped('lws_active_profile'))).toBe('main');
    expect(host.storageGet(scoped('lws_outbox'))).toEqual({});
    expect(host.storageGet(scoped('lws_mirror_p2'))).toBeUndefined();
    expect(host.storageGet(scoped('lws_snap_file_view_p2'))).toBeUndefined();
    expect(host.Lampa.Timeline.views).toEqual({
      mainHash: { time: 100, duration: 1000, percent: 10, profile: 0, updated: 1, card: 'movie_321' },
    });
  });

  it('reports a sanitized debug error for empty connection settings', () => {
    const host = setup(true, false);
    change(host, 'lws_debug', 'true');
    expect(host.ajaxCalls).toEqual([]);
    expect(host.noty).toEqual(['WS: Ошибка подключения']);
  });

  it('pings even if sync is off and reports a sanitized debug error', () => {
    const host = setup(true);
    change(host, 'lws_enabled', false);
    host.ajaxCalls.length = 0;
    host.noty.length = 0;
    host.onAjax = opts => opts.error({ status: 403, responseText: 'secret' });

    change(host, 'lws_debug', 'true');
    expect(host.ajaxCalls.map(call => [call.type, call.url])).toEqual([['GET', base + '/profiles.json']]);
    expect(host.noty).toEqual(['WS: Ошибка подключения']);
  });

  const offlineCases = [
    {
      profileId: 'main',
      stored: {
        key: 'tmdb_123', id: 123, title: 'BB', img: 'https://img.test/bb.jpg', source: 'tmdb',
        season: 0, episode: 0, time: 120, duration: 1000, percent: 12, completed: false,
        hash: 'h1', component: '', card: { id: 123, title: 'BB', source: 'tmdb' },
        updatedAt: 100, device: 'dev1', pending: true,
      },
      next: { id: 456, title: 'CC', hash: 'h2', key: 'tmdb_456' },
    },
    {
      profileId: 'p2',
      stored: {
        key: 'tmdb_456', id: 456, title: 'CC', img: 'https://img.test/cc.jpg', source: 'tmdb',
        season: 0, episode: 0, time: 120, duration: 1000, percent: 12, completed: false,
        hash: 'h4', component: '', card: { id: 456, title: 'CC', source: 'tmdb' },
        updatedAt: 100, device: 'dev1', pending: true,
      },
      next: { id: 789, title: 'DD', hash: 'h3', key: 'tmdb_789' },
    },
  ];

  it.each(offlineCases)(
    'shows the continue row and launches offline from the "$profileId" mirror on a cold start',
    ({ profileId, stored, next }) => {
      const host = createHost({ appReady: false });
      host.storageSet('lws_enabled', true);
      host.storageSet('lws_backend', 'firebase');
      host.storageSet('lws_url', 'https://fb.test');
      host.storageSet('lws_key', 'secret');
      host.storageSet(scoped('lws_active_profile'), profileId);
      host.onAjax = opts => opts.error({ status: 0, responseText: 'offline' });

      vm.runInNewContext(code, host.sandboxGlobals);
      seedMirror(host, profileId, stored);
      host.emitApp({ type: 'ready' });

      expect(host.ajaxCalls.length).toBeGreaterThan(0);
      expect(host.domHas('.lwsync-row')).toBe(true);
      expect(host.interactionLines).toHaveLength(1);
      const results = host.interactionLines[0].opts.results || [];
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ lwsync: stored });
      expect(host.noty).toEqual([]);

      const line = host.interactionLines[0];
      expect(typeof line.onSelect).toBe('function');
      line.onSelect!(null, results[0]);
      expect(host.pushed[host.pushed.length - 1]).toMatchObject({
        component: 'full', id: stored.id, title: stored.title,
      });
      expect(host.noty).toEqual(['Продолжаем с 2:00']);

      host.emitPlayer('start', { card: { id: next.id, title: next.title, source: 'tmdb' }, timeline: { hash: next.hash } });
      host.emitTimelineUpdate(next.hash, { time: 200, duration: 1000, updated: 1 });
      const outbox = host.storageGet<Record<string, Record<string, unknown>>>(scoped('lws_outbox'));
      expect(Object.keys(outbox)).toEqual([profileId]);
      expect(outbox[profileId][next.key]).toMatchObject({ key: next.key, time: 200, duration: 1000 });
      const mirror = host.storageGet<Record<string, Record<string, unknown>>>(scoped('lws_mirror_' + profileId));
      expect(mirror[stored.key]).toMatchObject({ time: stored.time, pending: true });
      expect(mirror[next.key]).toMatchObject({
        key: next.key, id: String(next.id), title: next.title, time: 200, duration: 1000, pending: true,
      });
      expect(host.noty).toEqual(['Продолжаем с 2:00']);
    },
  );

  it('does not send a queued write or debug probe to an HTTP endpoint', () => {
    const host = setup(true);
    host.emitPlayer('start', { card: { id: 123, title: 'BB', source: 'tmdb' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 100, duration: 1000, updated: 1 });
    host.ajaxCalls.length = 0;

    change(host, 'lws_url', 'http://fb.test');
    change(host, 'lws_debug', true);
    vi.advanceTimersByTime(60000);
    expect(host.ajaxCalls).toHaveLength(0);
    expect(host.storageGet(scoped('lws_outbox'))).toMatchObject({ main: { tmdb_123: { time: 100 } } });
  });

  it('disables CUB sync and hides the built-in main continue row while sync is configured', () => {
    const host = setup(false);
    host.sandboxGlobals.lampa_settings.account_sync = true;
    host.emitApp({ type: 'ready' });
    expect(host.sandboxGlobals.lampa_settings.account_sync).toBe(false);

    const mainCalls: Array<Record<string, unknown>> = [{ row_name: 'continue_watch' }, { row_name: 'other' }];
    host.Lampa.ContentRows.call('main', {}, mainCalls);
    expect(mainCalls).toEqual([{ row_name: 'other' }]);
    const categoryCalls: Array<Record<string, unknown>> = [{ row_name: 'continue_watch' }, { row_name: 'other' }];
    host.Lampa.ContentRows.call('category', {}, categoryCalls);
    expect(categoryCalls).toHaveLength(2);

    change(host, 'lws_enabled', false);
    expect(host.sandboxGlobals.lampa_settings.account_sync).toBe(true);
    const laterCalls: Array<Record<string, unknown>> = [{ row_name: 'continue_watch' }, { row_name: 'other' }];
    host.Lampa.ContentRows.call('main', {}, laterCalls);
    expect(laterCalls).toHaveLength(2);
  });

  it('removes a title when the history bookmark is unchecked on a row card', () => {
    const host = createHost({ appReady: false });
    host.storageSet('lws_enabled', true);
    host.storageSet('lws_backend', 'firebase');
    host.storageSet('lws_url', 'https://fb.test');
    host.storageSet('lws_key', 'secret');
    const record = {
      key: 'tmdb_123', id: 123, title: 'BB', img: 'https://img.test/bb.jpg', source: 'tmdb',
      season: 0, episode: 0, time: 120, duration: 1000, percent: 12, completed: false,
      hash: 'h1', component: '', card: { id: 123, title: 'BB', source: 'tmdb' },
      updatedAt: 100, device: 'dev1',
    };
    const remote: Record<string, unknown> = { tmdb_123: record };
    host.onAjax = opts => {
      const url = new URL(opts.url);
      const path = url.pathname.slice('/lampa_sync/secret/'.length);
      if (opts.type === 'GET') {
        if (path === 'profiles.json') return opts.success({ main });
        if (path === 'profiles/main.json') return opts.success(main);
        if (path === 'meta/default.json') return opts.success('main');
        if (path === 'history.json') return opts.success({});
        if (path === 'history/main.json') return opts.success(remote);
        if (path === 'history/main/tmdb_123.json') return opts.success(remote.tmdb_123 || null);
      }
      if (opts.type === 'DELETE' && path === 'history/main/tmdb_123.json') {
        delete remote.tmdb_123;
        return opts.success(null);
      }
      throw new Error('Unexpected AJAX operation: ' + opts.type + ' ' + path);
    };
    vm.runInNewContext(code, host.sandboxGlobals);
    host.emitApp({ type: 'ready' });
    expect(host.domHas('.lwsync-row')).toBe(true);
    const results = host.interactionLines[0].opts.results as any[];
    expect(results).toHaveLength(1);
    host.noty.length = 0;

    host.Lampa.Favorite.listener.send('remove', { where: 'history', method: 'id', card: results[0] });

    expect(host.storageGet<any>(scoped('lws_mirror_main')).tmdb_123).toBeUndefined();
    expect(host.storageGet<any>(scoped('lws_outbox')) || {}).toEqual({});
    expect(host.storageGet<any>('lws_deletes')).toEqual({});
    expect(remote.tmdb_123).toBeUndefined();
    expect(host.noty).toEqual(['Удалено из продолжения просмотра']);
    expect(host.domHas('.lwsync-row')).toBe(false);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE').map(call => call.url))
      .toEqual([base + '/history/main/tmdb_123.json']);
  });

  it('rejects a stale card across two databases, including after returning to its original database', () => {
    const host = setup(false);
    const record = { ...film };
    const a: Record<string, typeof record> = { tmdb_123: record };
    const b: Record<string, typeof record> = { tmdb_123: { ...record, time: 230, percent: 23 } };
    let finishB: (() => void) | undefined;
    host.onAjax = opts => {
      const url = new URL(opts.url);
      const db = url.hostname === 'fb.test' ? a : b;
      if (opts.type === 'DELETE') { delete db.tmdb_123; return opts.success(null); }
      if (opts.type === 'PUT') {
        db.tmdb_123 = { ...JSON.parse(opts.data!), updatedAt: Date.now() };
        return opts.success(db.tmdb_123);
      }
      if (url.pathname.endsWith('/profiles.json')) return opts.success({ main });
      if (url.pathname.endsWith('/profiles/main.json')) return opts.success(main);
      if (url.pathname.endsWith('/meta/default.json')) return opts.success('main');
      if (url.pathname.endsWith('/history/main.json') && url.search) {
        if (db === b && !finishB) { finishB = () => opts.success({ ...b }); return; }
        return opts.success({ ...db });
      }
      return opts.success(null);
    };
    const card = () => host.interactionLines[host.interactionLines.length - 1].opts.results![0] as any;
    const remove = (value: unknown) => host.Lampa.Favorite.listener.send('remove', { where: 'history', method: 'id', card: value });
    host.emitApp({ type: 'ready' });
    const old = card();
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
    change(host, 'lws_url', 'https://other.test');
    remove(old);
    expect(host.domHas('.lwsync-row')).toBe(false);
    finishB!();
    remove(old);
    const currentB = card();
    expect(currentB.lwsync.time).toBe(230);
    remove(Object.create(currentB));
    remove({ ...currentB, lwsyncCardToken: 'foreign' });
    host.emitTimelineUpdate('h1', { time: 500, duration: 1000 });
    expect(host.storageGet(scoped('lws_outbox'))).toMatchObject({ main: { tmdb_123: { time: 160 } } });
    expect(host.storageGet(scoped('lws_outbox', 'https://other.test'))).toBeUndefined();
    change(host, 'lws_url', 'https://fb.test');
    remove(old);
    remove(currentB);
    expect(card().lwsync.time).toBe(160);
    expect(a.tmdb_123.time).toBe(160);
    expect(b.tmdb_123.time).toBe(230);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toEqual([]);
    expect(host.ajaxCalls.filter(call => call.type === 'PUT').map(call => call.url)).toEqual([base + '/history/main/tmdb_123.json']);
  });

  it('does not publish Watch Sync state into the native CUB Timeline or favorite while disabled', () => {
    const { host } = twoProfiles();
    const settings = host.sandboxGlobals.lampa_settings;
    settings.account_sync = true;
    host.Lampa.Timeline.filename = () => settings.account_sync ? 'file_view_cub' : 'file_view';
    host.emitApp({ type: 'ready' });
    change(host, 'lws_enabled', false);
    host.storageSet('file_view_cub', { native: { time: 3 } });
    host.storageSet('favorite', { history: ['native'] });
    host.$('.lws-profile-btn').trigger('hover:enter');
    choose(host, 'Второй');
    expect(host.storageGet('file_view_cub')).toEqual({ native: { time: 3 } });
    expect(host.storageGet('favorite')).toEqual({ history: ['native'] });
  });

  it('fails closed when the scoped active profile cannot be read during reconnect', () => {
    const host = setup(false);
    const a = { main: { ...film } };
    const b = { main: { ...film, time: 230 } };
    const respondA = filmDatabase({ main }, a);
    const respondB = filmDatabase({ main }, b);
    host.onAjax = opts => (new URL(opts.url).hostname === 'fb.test' ? respondA : respondB)(opts);
    host.emitApp({ type: 'ready' });
    const url = 'https://other.test';
    const { updatedAt, ...draft } = b.main;
    host.storageSet(scoped('lws_active_profile', url), 'main');
    vm.runInNewContext('Lampa.Storage.set(' + JSON.stringify(scoped('lws_outbox', url)) + ', '
      + JSON.stringify({ main: { tmdb_123: draft } }) + ')', host.sandboxGlobals);
    const get = host.Lampa.Storage.get;
    let fail = true;
    host.Lampa.Storage.get = (key, def) => {
      if (fail && key === scoped('lws_active_profile', url)) { fail = false; throw Error('read'); }
      return get(key, def);
    };
    try { change(host, 'lws_url', url); } catch { /* Continue with the next settings event. */ }
    change(host, 'lws_row', false);
    expect(a.main).toEqual(film);
    expect(b.main.time).toBe(230);
    expect(host.ajaxCalls.filter(call => call.type === 'PUT').map(call => new URL(call.url).hostname)).toEqual(['other.test']);
    expect(host.storageGet(scoped('lws_outbox', url))).toEqual({});
    expect(host.storageGet(scoped('lws_outbox')) || {}).toEqual({});
  });

  it.each(['restart session', 'switch away and back', 'reply in other space', 'timeout'])('preserves new cloud progress after DELETE with %s', mode => {
    const host = setup(false);
    Object.assign(host.sandboxGlobals, { Date });
    const db: Record<string, typeof film | undefined> = { main: { ...film } };
    const respond = filmDatabase({ main }, db);
    let reply!: () => void;
    host.onAjax = opts => {
      const { hostname, pathname } = new URL(opts.url);
      if (pathname.endsWith('/profiles/main.json')) return opts.success(main);
      if (hostname === 'other.test' && pathname.endsWith('/history/main.json')) return opts.success(null);
      if (opts.type === 'DELETE' && !reply) {
        delete db.main;
        reply = () => mode === 'timeout' ? opts.error({ status: 0 }) : opts.success(null);
        return;
      }
      respond(opts);
    };
    host.emitApp({ type: 'ready' });
    removeCard(host);
    expect(db.main).toBeUndefined();
    if (mode === 'restart session') change(host, 'lws_enabled', false);
    if (mode.indexOf('space') !== -1 || mode.indexOf('switch') !== -1) change(host, 'lws_url', 'https://other.test');
    db.main = { ...film, time: 460, updatedAt: 200 };
    if (mode === 'restart session') change(host, 'lws_enabled', true);
    if (mode === 'switch away and back') change(host, 'lws_url', 'https://fb.test');
    reply();
    if (mode === 'reply in other space') change(host, 'lws_url', 'https://fb.test');
    vi.advanceTimersByTime(120000);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toHaveLength(1);
    expect(db.main).toMatchObject({ time: 460 });
    expect(currentCard(host).lwsync.time).toBe(460);
    expect(host.storageGet('lws_deletes')).toEqual({});
  });

  it('does not replay a confirmed PUT after a quota failure and restart', () => {
    const host = setup(false);
    const db = { main: { ...film } };
    const respond = filmDatabase({ main }, db);
    host.onAjax = respond;
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
    const set = host.Lampa.Storage.set;
    host.Lampa.Storage.set = (key, value) => {
      if (key === scoped('lws_outbox')) throw Error('quota');
      set(key, value);
    };
    host.emitPlayer('destroy');
    expect(db.main.time).toBe(160);
    expect(host.storageGet(scoped('lws_outbox'))).toMatchObject({ main: { tmdb_123: { time: 160 } } });
    db.main = { ...film, time: 460, updatedAt: db.main.updatedAt + 1 };
    const next = restart(host);
    next.onAjax = respond;
    next.emitApp({ type: 'ready' });
    expect(next.ajaxCalls.filter(call => call.type === 'PUT')).toHaveLength(0);
    expect(db.main.time).toBe(460);
    expect(currentCard(next).lwsync.time).toBe(460);
    expect(next.storageGet(scoped('lws_outbox'))).toEqual({});
  });

  it('lets only one of two delayed Firebase bootstraps establish the generation', () => {
    const a = setup(false);
    const b = setup(false);
    let profile: typeof main | undefined;
    let defaultId: string | null = null;
    const waiting: Array<() => void> = [];
    const respond: typeof a.onAjax = opts => {
      const path = new URL(opts.url).pathname;
      if (path.endsWith('/profiles.json')) return opts.success(profile ? { main: profile } : null);
      if (path.endsWith('/meta/default.json')) {
        if (opts.type === 'PUT') defaultId = JSON.parse(opts.data!);
        return opts.success(defaultId);
      }
      if (path.endsWith('/profiles/main.json') && opts.type === 'PUT') {
        waiting.push(() => {
          if (opts.headers?.['If-Match'] === 'null_etag' && profile) return opts.error({ status: 412 });
          profile = JSON.parse(opts.data!);
          opts.success(profile);
        });
        return;
      }
      if (path.endsWith('/profiles/main.json')) return opts.success(profile || null);
      if (opts.type === 'PUT') return opts.error({ status: 503 });
      return opts.success(null);
    };
    a.onAjax = b.onAjax = respond;
    Object.assign(a.sandboxGlobals, { Date: class extends Date { static now() { return 1000; } } });
    Object.assign(b.sandboxGlobals, { Date: class extends Date { static now() { return 2000; } } });
    a.emitApp({ type: 'ready' });
    vi.advanceTimersByTime(1);
    b.emitApp({ type: 'ready' });
    expect(waiting).toHaveLength(2);
    waiting[0]();
    const winner = profile!.createdAt;
    a.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    a.emitTimelineUpdate('h1', { time: 150, duration: 1000 });
    waiting[1]();
    a.emitPlayer('destroy');
    expect(profile!.createdAt).toBe(winner);
    expect(a.storageGet(scoped('lws_outbox'))).toMatchObject({ main: { tmdb_123: { time: 150 } } });
    expect(a.storageGet(scoped('lws_mirror_main'))).toMatchObject({ tmdb_123: { time: 150 } });
    expect(b.storageGet(scoped('lws_profile_incarnations'))).toEqual({ main: winner });
  });

  it.each(['DELETE', 'PUT'])('does not continue a delayed PocketBase %s lookup into a recreated profile', method => {
    const { host, local, secondId, state, db, recreate, release } = pocketFixture();
    host.emitApp({ type: 'ready' });
    state.deferLookup = true;
    if (method === 'DELETE') removeCard(host);
    else {
      host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
      host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
      vi.advanceTimersByTime(15000);
    }
    expect(host.ajaxCalls.some(call => new URL(call.url).searchParams.get('perPage') === '1')).toBe(true);
    recreate();
    host.emitPlayer('destroy');
    expect(host.storageGet<Record<string, number>>(local('lws_profile_incarnations'))[secondId]).toBe(Date.UTC(2026, 0, 2, 0, 0, 0, 4));
    release();
    expect(db.row).toMatchObject({ time: 410 });
    expect(host.ajaxCalls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.type))).toEqual([]);
    expect(host.storageGet(local('lws_outbox')) || {}).toEqual({});
    expect(host.storageGet('lws_deletes') || {}).toEqual({});
    expect(currentCard(host).lwsync.time).toBe(410);
  });

  it.each(['hidden', 'truncated'])('preserves the pending draft through a %s PocketBase profile list', mode => {
    const { host, local, secondId, state, db } = pocketFixture();
    host.emitApp({ type: 'ready' });
    state[mode as 'hidden' | 'truncated'] = true;
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
    host.emitPlayer('destroy');
    expect(host.storageGet(local('lws_outbox'))).toMatchObject({ [secondId]: { tmdb_123: { time: 160 } } });
    expect(db.row?.time).toBe(120);
    state[mode as 'hidden' | 'truncated'] = false;
    host.emitPlayer('destroy');
    expect(db.row?.time).toBe(160);
    expect(host.storageGet(local('lws_mirror_' + secondId))).toMatchObject({ tmdb_123: { time: 160, pending: false } });
    expect(host.storageGet(local('lws_outbox'))).toEqual({});
  });

  it('does not reconcile an empty PocketBase history or confirm a masked DELETE lookup', () => {
    const { host, local, secondId, state, db, space } = pocketFixture();
    host.emitApp({ type: 'ready' });
    state.hideHistory = true;
    host.emitPlayer('destroy');
    expect(host.storageGet(local('lws_mirror_' + secondId))).toMatchObject({ tmdb_123: { time: 120 } });
    expect(host.storageGet('favorite')).toMatchObject({ history: [123] });
    state.lookupEmpty = true;
    removeCard(host);
    expect(host.storageGet('lws_deletes')).toMatchObject({ [space]: { [secondId]: { tmdb_123: { id: expect.any(String) } } } });
    expect(db.row?.time).toBe(120);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toHaveLength(0);
    state.lookupEmpty = state.hideHistory = false;
    vi.advanceTimersByTime(6000);
    expect(db.row).toBeUndefined();
    expect(host.storageGet('lws_deletes')).toEqual({});
  });

  it.each(['cold', 'upgrade', 'new URL'])('preserves native data before a verified history on %s', mode => {
    const host = setup(false);
    if (mode === 'upgrade') host.storageSet('lws_active_profile', 'main');
    if (mode === 'new URL') host.emitApp({ type: 'ready' });
    const timeline = { native: { time: 177 } };
    const favorite = { history: [1], like: [2], card: [{ id: 1 }, { id: 2 }] };
    host.storageSet('file_view', timeline);
    host.storageSet('favorite', favorite);
    let reject!: () => void;
    host.onAjax = opts => { reject = () => opts.error({ status: 503 }); };
    if (mode === 'new URL') change(host, 'lws_url', 'https://new.test');
    else host.emitApp({ type: 'ready' });
    expect(host.storageGet('file_view')).toEqual(timeline);
    expect(host.storageGet('favorite')).toEqual(favorite);
    reject();
    expect(host.storageGet('file_view')).toEqual(timeline);
    expect(host.storageGet('favorite')).toEqual(favorite);
  });

  it('does not rewrite unrelated bookmarks when favorite cannot be read', () => {
    const host = setup(false);
    const favorite = { history: [1], like: [2], card: [{ id: 1 }, { id: 2 }] };
    host.storageSet('favorite', favorite);
    const get = host.Lampa.Storage.get;
    host.Lampa.Storage.get = (key, def) => {
      if (key === 'favorite') throw Error('read');
      return get(key, def);
    };
    host.emitApp({ type: 'ready' });
    expect(host.storageGet('favorite')).toEqual(favorite);
  });

  it('replays a confirmed DELETE after an offline restart despite failed outbox, mirror and journal writes', () => {
    const host = setup(false);
    const db = { main: { ...film } };
    const respond = filmDatabase({ main }, db);
    host.onAjax = respond;
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 150, duration: 1000 });
    const set = host.Lampa.Storage.set;
    let writeIntent = true;
    host.Lampa.Storage.set = (key, value) => {
      if (key === 'lws_deletes' && writeIntent) writeIntent = false;
      else if (key === 'lws_deletes' || key === scoped('lws_outbox') || key === scoped('lws_mirror_main')) throw Error('quota');
      set(key, value);
    };
    removeCard(host);
    expect(db.main).toBeUndefined();
    expect(host.domHas('.lwsync-row')).toBe(false);
    expect(host.storageGet<any>('favorite').history).toEqual([]);
    expect(host.storageGet<any>('file_view')).toEqual({});
    host.storageSet('file_view', { h1: { time: 150 } });
    host.storageSet('favorite', { history: [123] });
    const next = restart(host);
    next.onAjax = opts => opts.error({ status: 0 });
    next.emitApp({ type: 'ready' });
    expect(next.domHas('.lwsync-row')).toBe(false);
    expect(next.storageGet<any>('favorite').history).toEqual([]);
    expect(next.storageGet('file_view')).toEqual({});
    expect(next.storageGet(scoped('lws_outbox'))).toEqual({});
    next.onAjax = respond;
    next.emitPlayer('destroy');
    expect(next.ajaxCalls.filter(call => call.type === 'DELETE' || call.type === 'PUT')).toEqual([]);
    expect(db.main).toBeUndefined();
  });

  it('starts a new episode after a real successful delete without accepting a late old update', () => {
    const host = setup(false);
    const db = { main: { ...film, season: 1, episode: 4 } };
    host.onAjax = filmDatabase({ main }, db);
    host.emitApp({ type: 'ready' });
    const card = { id: 123, title: 'BB' };
    host.emitPlayer('start', { card, season: 1, episode: 4, timeline: { hash: 'h1' } });
    host.emitPlayer('destroy');
    removeCard(host);
    expect(db.main).toBeUndefined();
    host.emitTimelineUpdate('h1', { time: 300, duration: 1000 });
    host.emitPlayer('start', { card, episode: 5, timeline: { hash: 'partial' } });
    host.emitTimelineUpdate('partial', { time: 300, duration: 1000 });
    expect(host.domHas('.lwsync-row')).toBe(false);
    host.emitPlayer('start', { card, season: 1, episode: 5, timeline: { hash: 'h2' } });
    host.emitTimelineUpdate('h1', { time: 450, duration: 1000 });
    expect(host.storageGet(scoped('lws_outbox')) || {}).toEqual({});
    expect(currentCard(host).lwsync).toMatchObject({ season: 1, episode: 5, time: 0, started: true });
  });

  it('does not resurrect A after DELETE when late ready, playdata and destroy arrive during B', () => {
    const host = setup(false);
    const records: Record<string, typeof film> = { tmdb_123: { ...film } };
    host.onAjax = opts => {
      const { pathname } = new URL(opts.url);
      if (pathname.endsWith('/profiles.json')) return opts.success({ main });
      if (pathname.endsWith('/profiles/main.json')) return opts.success(main);
      if (pathname.endsWith('/meta/default.json')) return opts.success('main');
      if (pathname.endsWith('/history/main.json')) return opts.success({ ...records });
      const key = /\/history\/main\/([^/]+)\.json$/.exec(pathname)?.[1];
      if (!key) return opts.success(null);
      if (opts.type === 'DELETE') { delete records[key]; return opts.success(null); }
      if (opts.type === 'PUT') records[key] = { ...JSON.parse(opts.data!), updatedAt: Date.now() };
      return opts.success(records[key] || null);
    };
    host.emitApp({ type: 'ready' });
    const a = { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } };
    const b = { card: { id: 456, title: 'Second' }, timeline: { hash: 'h2' } };
    host.emitPlayer('start', a);
    removeCard(host);
    host.emitPlayer('start', b);
    host.emitPlayer('ready', a);
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
    host.emitPlayer('destroy', a);
    host.emitTimelineUpdate('h2', { time: 240, duration: 1000 });
    vi.advanceTimersByTime(60000);
    expect(records.tmdb_123).toBeUndefined();
    expect(records.tmdb_456).toMatchObject({ time: 240 });
    expect(host.storageGet(scoped('lws_outbox'))).toEqual({});
    expect(currentCard(host).lwsync.key).toBe('tmdb_456');
  });

  it('keeps the next-episode barrier across restart without sending the old DELETE', () => {
    const host = setup(false);
    const db = { main: { ...film, season: 1, episode: 4, updatedAt: 4102444800000 } };
    const respond = filmDatabase({ main }, db);
    host.onAjax = opts => opts.type === 'DELETE' ? opts.error({ status: 503 }) : respond(opts);
    host.emitApp({ type: 'ready' });
    removeCard(host);
    const nextEpisode = { card: { id: 123, title: 'BB' }, season: 1, episode: 5, timeline: { hash: 'h2' } };
    host.emitPlayer('start', nextEpisode);
    host.emitPlayer('destroy');
    expect(currentCard(host).lwsync).toMatchObject({ season: 1, episode: 5, started: true, time: 0 });
    const next = restart(host);
    next.onAjax = respond;
    next.emitApp({ type: 'ready' });
    expect(currentCard(next).lwsync).toMatchObject({ episode: 5, started: true });
    expect(next.ajaxCalls.filter(call => call.type === 'DELETE' || call.type === 'PUT')).toEqual([]);
    next.emitPlayer('start', nextEpisode);
    next.emitTimelineUpdate('h2', { time: 240, duration: 1000 });
    next.emitPlayer('destroy');
    expect(db.main).toMatchObject({ episode: 5, hash: 'h2', time: 240 });
    expect(next.ajaxCalls.filter(call => call.type === 'DELETE')).toEqual([]);
    expect(next.storageGet(scoped('lws_outbox'))).toEqual({});
  });

  it('rejects a matching token when the DOM line has been detached', () => {
    const host = setup(false);
    const db = { main: { ...film } };
    host.onAjax = filmDatabase({ main }, db);
    host.emitApp({ type: 'ready' });
    const card = currentCard(host);
    host.$('.lwsync-row').remove();
    removeCard(host, card);
    expect(db.main).toEqual(film);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toEqual([]);
  });

  it('keeps the row mounted while the action menu is open, then removes it after close', () => {
    const host = setup(false);
    const db = { main: { ...film } };
    host.onAjax = filmDatabase({ main }, db);
    host.emitApp({ type: 'ready' });
    const card = currentCard(host);
    let opened = true;
    (host.Lampa.Select as any).opened = () => opened;

    removeCard(host, card);

    expect(db.main).toEqual(film);
    expect(host.domHas('.lwsync-row')).toBe(true);
    expect(host.interactionLines).toHaveLength(1);

    opened = false;
    host.selectListener.send('close', { active: { items: [{ where: 'history', checkbox: true, checked: false }] } });

    expect(db.main).toBeUndefined();
    expect(host.domHas('.lwsync-row')).toBe(false);
  });

  it('cancels deferred removal when history is checked again before the menu closes', () => {
    const host = setup(false);
    const db = { main: { ...film } };
    host.onAjax = filmDatabase({ main }, db);
    host.emitApp({ type: 'ready' });
    const card = currentCard(host);
    let opened = true;
    (host.Lampa.Select as any).opened = () => opened;

    removeCard(host, card);
    expect(db.main).toEqual(film);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toEqual([]);

    opened = false;
    host.selectListener.send('close', { active: { items: [{ where: 'history', checkbox: true, checked: true }] } });

    expect(db.main).toEqual(film);
    expect(host.domHas('.lwsync-row')).toBe(true);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toEqual([]);
  });

  it('accepts a card whose source was rewritten by the Lampa card menu', () => {
    const host = setup(false);
    const db = { main: { ...film, source: 'cub' } };
    host.onAjax = filmDatabase({ main }, db);
    host.emitApp({ type: 'ready' });
    const card = currentCard(host);
    expect(card.source).toBe('cub');
    // Card.onMenu applies params.object.source before Favorite.toggle.
    card.source = 'tmdb';
    removeCard(host, card);
    expect(db.main).toBeUndefined();
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE').map(call => call.url))
      .toEqual([base + '/history/main/tmdb_123.json']);
  });

  it('remounts identical records on profile change and accepts copies only from the live mount', () => {
    const host = setup(false);
    const db = { main: { ...film }, p2: { ...film } };
    host.onAjax = filmDatabase({ main, p2 }, db);
    host.emitApp({ type: 'ready' });
    const old = currentCard(host);
    host.$('.lws-profile-btn').trigger('hover:enter');
    choose(host, 'Второй');
    expect(currentCard(host)).not.toBe(old);
    expect(currentCard(host).lwsyncProfileId).toBe('p2');
    removeCard(host, { ...old });
    expect(db.p2).toEqual(film);
    removeCard(host, { ...currentCard(host) });
    expect(db.p2).toBeUndefined();
    expect(db.main).toEqual(film);
  });

  it('does not overwrite a newer Firebase view after an uncertain PUT and restart', () => {
    const host = setup(false);
    const db: Record<string, typeof film | undefined> = { main: { ...film } };
    const base = filmDatabase({ main }, db);
    let puts = 0;
    const handler: typeof host.onAjax = opts => {
      const path = new URL(opts.url).pathname;
      if (opts.type === 'PUT' && path.endsWith('/history/main/tmdb_123.json')) {
        puts += 1;
        db.main = { ...JSON.parse(opts.data!), updatedAt: Date.now() };
        return opts.error({ status: 0 });
      }
      base(opts);
    };
    host.onAjax = handler;
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000, updated: 1 });
    host.emitPlayer('destroy');
    expect(puts).toBe(1);
    expect(db.main?.time).toBe(160);
    const newer = { ...film, time: 460, updatedAt: (db.main!.updatedAt as number) + 1 };
    db.main = newer;
    const next = restart(host);
    next.onAjax = handler;
    next.emitApp({ type: 'ready' });
    expect(puts).toBe(1);
    expect(db.main).toEqual(newer);
    expect(currentCard(next).lwsync.time).toBe(460);
    expect(next.storageGet(scoped('lws_outbox'))).toEqual({});
  });

  it('does not overwrite a newer PocketBase row after an uncertain PATCH and restart', () => {
    const host = setup(false);
    const url = 'https://pb.test';
    const space = connectionFingerprint({ backend: 'pocketbase', url, key: 'secret' });
    const local = (key: string) => connectionStorageKey(space, key);
    host.storageSet('lws_backend', 'pocketbase');
    host.storageSet('lws_url', url);
    const profile = 'lwsdefault00001';
    const first = { id: profile, name: 'Основной', avatar: 'a1', created: '2026-01-01 00:00:00.001Z' };
    const rowId = 'historyrow00001';
    let row = { ...film, id: rowId, profile, content_id: 123, content_key: film.key, updated: '2026-01-02 00:00:00.002Z' };
    let patches = 0;
    const handler: typeof host.onAjax = opts => {
      const request = new URL(opts.url);
      const path = request.pathname;
      const size = Number(request.searchParams.get('perPage'));
      const page = (items: unknown[]) => opts.success({ page: 1, perPage: size,
        totalItems: items.length, totalPages: items.length ? 1 : 0, items });
      if (path.endsWith('/sync_profiles/records') && opts.type === 'GET') return page([first]);
      if (path.endsWith('/sync_settings/records/lwssyncsettings')) {
        return opts.success({ id: 'lwssyncsettings', default_profile: profile });
      }
      if (path.endsWith('/sync_profiles/records/' + profile)) return opts.success(first);
      if (path.endsWith('/sync_history/records') && opts.type === 'GET') return page([row]);
      if (path.endsWith('/sync_history/records/' + rowId)) {
        if (opts.type === 'GET') return opts.success(row);
        if (opts.type === 'PATCH') {
          patches += 1;
          row = { ...row, ...JSON.parse(opts.data!), updated: '2026-01-03 00:00:00.00' + (patches + 1) + 'Z' };
          return patches === 1 ? opts.error({ status: 0 }) : opts.success({ ...row });
        }
      }
      throw Error('Unexpected PocketBase fixture request: ' + opts.type + ' ' + path);
    };
    host.onAjax = handler;
    host.emitApp({ type: 'ready' });
    host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
    host.emitTimelineUpdate('h1', { time: 160, duration: 1000, updated: 1 });
    vi.advanceTimersByTime(15000);
    host.emitPlayer('destroy');
    expect(patches).toBe(1);
    expect(row.time).toBe(160);
    const newer = { ...row, time: 460, updated: '2026-01-04 00:00:00.002Z' };
    row = newer;
    const next = restart(host);
    next.onAjax = handler;
    next.emitApp({ type: 'ready' });
    expect(patches).toBe(1);
    expect(row).toEqual(newer);
    expect(currentCard(next).lwsync.time).toBe(460);
    expect(next.storageGet(local('lws_outbox'))).toEqual({});
  });

  it('does not cancel a queued DELETE when Player.play throws before playback starts', () => {
    const host = setup(false);
    const db: Record<string, typeof film | undefined> = { main: { ...film, season: 1, episode: 4 } };
    const respond = filmDatabase({ main }, db);
    let allowDelete = false;
    host.onAjax = opts => {
      if (opts.type === 'DELETE') {
        if (!allowDelete) return opts.error({ status: 503 });
        delete db.main;
        return opts.success(null);
      }
      respond(opts);
    };
    host.Lampa.Player.play = () => { throw new Error('cannot play'); };
    host.emitApp({ type: 'ready' });
    removeCard(host);
    expect(db.main).toMatchObject({ season: 1, episode: 4 });
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toHaveLength(1);
    const intentBefore = host.storageGet<Record<string, any>>('lws_deletes');
    expect(JSON.stringify(intentBefore)).toContain('tmdb_123');

    expect(() => host.Lampa.Player.play({
      card: { id: 123, title: 'BB' }, season: 1, episode: 5, timeline: { hash: 'h5' },
    })).toThrow('cannot play');

    expect(JSON.stringify(host.storageGet<Record<string, any>>('lws_deletes'))).toContain('tmdb_123');
    expect(host.storageGet<any>(scoped('lws_mirror_main')).tmdb_123).toBeUndefined();
    expect(host.storageGet<any>(scoped('lws_mirror_main'))).toEqual({});
    allowDelete = true;
    vi.advanceTimersByTime(6000);
    expect(db.main).toBeUndefined();
    expect(JSON.stringify(host.storageGet<any>('lws_deletes'))).toContain('"cleared":true');
    expect(host.storageGet<any>(scoped('lws_mirror_main'))).toEqual({});
  });

  it('replaces a pending DELETE only after a confirmed start following Player.play', () => {
    const host = setup(false);
    const db: Record<string, typeof film | undefined> = { main: { ...film, season: 1, episode: 4 } };
    const respond = filmDatabase({ main }, db);
    host.onAjax = opts => opts.type === 'DELETE' ? opts.error({ status: 503 }) : respond(opts);
    host.emitApp({ type: 'ready' });
    removeCard(host);
    const nextPlay = { card: { id: 123, title: 'BB' }, season: 1, episode: 5, timeline: { hash: 'h5' } };
    host.Lampa.Player.play(nextPlay);
    expect(db.main).toMatchObject({ season: 1, episode: 4 });
    expect(host.storageGet<any>(scoped('lws_mirror_main'))).toEqual({});
    host.emitPlayer('start', nextPlay);
    expect(currentCard(host).lwsync).toMatchObject({ season: 1, episode: 5, started: true });
    vi.advanceTimersByTime(6000);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toHaveLength(1);
    expect(db.main).toMatchObject({ season: 1, episode: 4 });
  });

  it('revokes publication before cleanup and preserves native data offline after a cleanup failure', () => {
    const host = setup(false);
    const remoteProfiles: Record<string, typeof main> = { main };
    const db: Record<string, typeof film | undefined> = { main: { ...film } };
    host.onAjax = filmDatabase(remoteProfiles, db);
    host.emitApp({ type: 'ready' });
    expect(host.storageGet(scoped('lws_history_ready_main'))).toBe(1);
    const timeline = { native: { time: 177 } };
    const favorite = { history: [1], like: [2], card: [{ id: 1 }, { id: 2 }] };
    host.storageSet('file_view', timeline);
    host.storageSet('favorite', favorite);
    remoteProfiles.main = { ...main, createdAt: 2 };
    const remove = host.Lampa.Storage.remove;
    host.Lampa.Storage.remove = key => {
      if (key === scoped('lws_snap_file_view_main')) throw Error('quota');
      remove(key);
    };
    vi.advanceTimersByTime(60000);
    expect(host.storageGet(scoped('lws_history_ready_main'))).toBeUndefined();
    expect(host.storageGet(scoped('lws_mirror_main'))).toBeUndefined();
    expect(host.storageGet(scoped('lws_snap_file_view_main'))).toBeDefined();

    const next = restart(host);
    next.onAjax = opts => opts.error({ status: 0 });
    next.emitApp({ type: 'ready' });
    expect(next.storageGet('file_view')).toEqual(timeline);
    expect(next.storageGet('favorite')).toEqual(favorite);
    expect(next.storageGet(scoped('lws_history_ready_main'))).toBeUndefined();
  });

  it.each(['DELETE', 'PUT'])('does not mutate a recreated generation while the local index is stale (%s)', method => {
    const { host, local, secondId, state, db, recreate, release } = pocketFixture();
    host.emitApp({ type: 'ready' });
    state.deferLookup = true;
    if (method === 'DELETE') removeCard(host);
    else {
      host.emitPlayer('start', { card: { id: 123, title: 'BB' }, timeline: { hash: 'h1' } });
      host.emitTimelineUpdate('h1', { time: 160, duration: 1000 });
      vi.advanceTimersByTime(15000);
    }
    recreate();
    const set = host.Lampa.Storage.set;
    host.Lampa.Storage.set = (key, value) => {
      if (key === local('lws_profile_incarnations')) throw Error('quota');
      set(key, value);
    };
    host.emitPlayer('destroy');
    expect(host.storageGet<Record<string, number>>(local('lws_profile_incarnations'))[secondId]).toBe(Date.UTC(2026, 0, 1, 0, 0, 0, 2));
    release();
    expect(db.row).toMatchObject({ time: 410 });
    expect(host.ajaxCalls.filter(call => ['PATCH', 'POST', 'DELETE'].includes(call.type))).toEqual([]);
    expect(host.storageGet(local('lws_outbox')) || {}).toEqual({});
    expect(host.storageGet('lws_deletes') || {}).toEqual({});
  });

  it.each([false, true])('discards an old profile deletion across restart and ID reuse (missing first: %s)', missing => {
    const host = setup(false);
    const db = { p2: { ...film } };
    const profiles: Record<string, typeof main> = { main, p2 };
    const respond = filmDatabase(profiles, db);
    host.storageSet(scoped('lws_active_profile'), 'p2');
    host.onAjax = opts => opts.type === 'DELETE' ? opts.error({ status: 503 }) : respond(opts);
    host.emitApp({ type: 'ready' });
    removeCard(host);
    expect(host.ajaxCalls.filter(call => call.type === 'DELETE')).toHaveLength(1);
    const next = restart(host);
    if (missing) delete profiles.p2;
    else profiles.p2 = { ...p2, createdAt: 3 };
    next.onAjax = respond;
    next.emitApp({ type: 'ready' });
    profiles.p2 = { ...p2, createdAt: 3 };
    next.emitPlayer('destroy');
    expect(db.p2).toEqual(film);
    expect(next.ajaxCalls.some(call => call.type === 'DELETE')).toBe(false);
  });

  it('syncs checked favorite categories to the cloud and projects them on another device', () => {
    const favorites: Record<string, any> = {};
    const host = setup(false);
    host.onAjax = favoriteDatabase(favorites);
    host.emitApp({ type: 'ready' });
    host.Lampa.Favorite.listener.send('add', {
      where: 'book', card: { id: 42, source: 'tmdb', title: 'Film 42' },
    });
    expect(favorites.main.book['42']).toMatchObject({ key: '42', category: 'book' });
    expect(host.storageGet<any>('favorite').book).toEqual([42]);

    const second = setup(false);
    second.onAjax = favoriteDatabase(favorites);
    second.emitApp({ type: 'ready' });
    expect(second.storageGet<any>('favorite').book).toEqual([42]);
    expect(second.storageGet<any>('favorite').card.map((card: any) => card.id)).toContain(42);
  });

  it('applies menu category changes only after close by the final checked state', () => {
    const favorites: Record<string, any> = { main: { book: { '42': favoriteCloud(42) } } };
    const host = setup(false);
    host.onAjax = favoriteDatabase(favorites);
    let open = false;
    host.Lampa.Select.opened = () => open;
    host.emitApp({ type: 'ready' });
    expect(host.storageGet<any>('favorite').book).toEqual([42]);

    open = true;
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card: { id: 42 } });
    host.Lampa.Favorite.listener.send('add', { where: 'book', card: { id: 42 } });
    const before = host.ajaxCalls.filter(call => call.url.includes('/favorites/main/book/42.json')).length;
    open = false;
    host.selectListener.send('close', { active: { items: [{ where: 'book', checked: true }] } });
    expect(host.ajaxCalls.filter(call => call.url.includes('/favorites/main/book/42.json')).length).toBe(before);
    expect(favorites.main.book['42']).toBeTruthy();
    expect(host.storageGet<any>('favorite').book).toEqual([42]);

    open = true;
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card: { id: 42 } });
    open = false;
    host.selectListener.send('close', { active: { items: [{ where: 'book', checked: false }] } });
    expect(favorites.main.book['42']).toBeUndefined();
    expect(host.storageGet<any>('favorite').book).toEqual([]);
  });

  it('bootstraps local favorites on the first pull and preserves history and CUB marks', () => {
    const favorites: Record<string, any> = { main: { book: { '42': favoriteCloud(42, 'book', 900) } } };
    const host = setup(false);
    host.onAjax = favoriteDatabase(favorites);
    vm.runInNewContext('Lampa.Storage.set("favorite", ' + JSON.stringify({
      history: [], look: [7], viewed: [42], book: [55], like: [], wath: [],
      card: [{ id: 42, source: 'tmdb', title: 'Film 42' }, { id: 55, source: 'tmdb', title: 'Local 55' }, { id: 7, source: 'tmdb', title: 'Cub 7' }],
    }) + ')', host.sandboxGlobals);
    host.emitApp({ type: 'ready' });
    expect(favorites.main.book['55']).toMatchObject({ key: '55', category: 'book', device: expect.any(String) });
    expect(favorites.main.book['42']).toBeTruthy();
    expect(Object.keys(favorites.main.book)).toHaveLength(2);
    const stored = host.storageGet<any>('favorite');
    expect(stored.look).toEqual([7]);
    expect(stored.viewed).toEqual([42]);
    expect(stored.card.map((card: any) => card.id)).toEqual(expect.arrayContaining([42, 55, 7]));
    expect(host.storageGet<any>(scoped('lws_fav_initialized_' + connectionFingerprint({ backend: 'firebase', url: 'https://fb.test', key: 'secret' }) + '_main'))).toBe(true);
  });

  it('defers cloud favorite projection while the action menu is open and stops syncing when disabled', () => {
    const favorites: Record<string, any> = { main: { like: { '42': favoriteCloud(42, 'like') } } };
    const host = setup(false);
    host.onAjax = favoriteDatabase(favorites);
    let open = true;
    host.Lampa.Select.opened = () => open;
    host.emitApp({ type: 'ready' });
    expect(host.storageGet<any>('favorite')?.like || []).toEqual([]);
    open = false;
    host.selectListener.send('close', { active: { items: [] } });
    expect(host.storageGet<any>('favorite').like).toEqual([42]);

    change(host, 'lws_enabled', false);
    const puts = host.ajaxCalls.filter(call => call.type === 'PUT' && call.url.includes('/favorites/')).length;
    host.Lampa.Favorite.listener.send('add', { where: 'wath', card: { id: 900, source: 'tmdb', title: 'Nope' } });
    expect(host.ajaxCalls.filter(call => call.type === 'PUT' && call.url.includes('/favorites/')).length).toBe(puts);
    expect(host.storageGet<any>('favorite').like).toEqual([42]);
  });
});
