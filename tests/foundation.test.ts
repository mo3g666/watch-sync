import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost } from './helpers/host';
import { getConfig, isEnabled, KEYS, LIMITS } from '../src/config';
import { headCss } from '../src/headUi';
import { httpJson } from '../src/http';
import { log, notify } from '../src/log';
import { lampaStore, readMap } from '../src/storage';
import { isTimelineSuppressed, setTimelineSuppressed, withTimelineSuppressed } from '../src/timelineGuard';

let host: ReturnType<typeof createHost>;

beforeEach(() => {
  host = createHost();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('config', () => {
  it('pins the exact watch-sync limits', () => {
    expect(LIMITS).toStrictEqual({
      SAVE_DEBOUNCE_MS: 15000,
      RETRY_DELAY_MS: 5000,
      PULL_INTERVAL_MS: 60000,
      THROTTLE_MS: 2000,
      REQUEST_TIMEOUT_MS: 15000,
      HISTORY_LIMIT: 50,
      FAVORITES_LIMIT: 200,
      MIRROR_LIMIT: 50,
      ROW_LIMIT: 4,
      MIN_TIME: 30,
      MAX_PERCENT: 92,
      COMPLETED_RETENTION_MS: 604800000,
      PENDING_RESUME_TTL_MS: 180000,
    });
  });

  it('pins the exact watch-sync storage keys and prefixes', () => {
    expect(KEYS).toStrictEqual({
      ENABLED: 'lws_enabled',
      BACKEND: 'lws_backend',
      URL: 'lws_url',
      KEY: 'lws_key',
      SHOW_ROW: 'lws_row',
      HIDE_CUB: 'lws_hide_cub',
      DEBUG: 'lws_debug',
      ACTIVE_PROFILE: 'lws_active_profile',
      DEVICE: 'lws_device',
      OUTBOX: 'lws_outbox',
      DELETES: 'lws_deletes',
      MIRROR_PREFIX: 'lws_mirror_',
      SNAPSHOT_PREFIX: 'lws_snap_',
      FAVORITE_INIT_PREFIX: 'lws_fav_initialized_',
    });
  });

  it('disables unconfigured storage and strips URL and key padding', () => {
    expect(isEnabled(getConfig())).toBe(false);
    host.storage.set('lws_enabled', true);
    host.storage.set('lws_backend', 'firebase');
    host.storage.set('lws_url', ' https://db.example/// ');
    host.storage.set('lws_key', ' secret ');

    const cfg = getConfig();
    expect(cfg).toMatchObject({ backend: 'firebase', url: 'https://db.example', key: 'secret' });
    expect(isEnabled(cfg)).toBe(true);
  });

  it.each([
    ['lws_url', 'http://db.example'],
    ['lws_key', '   '],
    ['lws_key', 'sec\nret'],
    ['lws_key', 'sec\rret'],
    ['lws_backend', 'unknown'],
  ])('rejects invalid %s (%j) with all other settings valid', (key, value) => {
    host.storage.set('lws_enabled', true);
    host.storage.set('lws_backend', 'pocketbase');
    host.storage.set('lws_url', 'https://db.example');
    host.storage.set('lws_key', 'secret');
    expect(isEnabled(getConfig())).toBe(true);

    host.storage.set(key, value);
    expect(isEnabled(getConfig())).toBe(false);
  });

  it.each([[true, true], ['true', true], [false, false], ['false', false], [0, false]])(
    'reads boolean flags from %j', (stored, expected) => {
      host.storage.set('lws_enabled', stored);
      host.storage.set('lws_row', stored);
      host.storage.set('lws_hide_cub', stored);
      host.storage.set('lws_debug', stored);
      expect(getConfig()).toMatchObject({
        enabled: expected, showRow: expected, hideCub: expected, debug: expected,
      });
    },
  );

  it('hides the CUB header button by default and only shows it when disabled', () => {
    expect(getConfig().hideCub).toBe(true);
    host.storage.set('lws_hide_cub', false);
    expect(getConfig().hideCub).toBe(false);
    expect(headCss(true)).toContain('.open--profile{display:none !important;}');
    expect(headCss(false)).not.toContain('display:none');
    expect(headCss(true)).toContain('width:2.4em !important');
  });
});

describe('http', () => {
  it('uses $.ajax with default timeout, headers, and no payload for GET', () => {
    host.onAjax = (opts) => opts.success({ ok: true });
    const cb = vi.fn();
    httpJson({ method: 'GET', url: 'https://x.test/a', headers: { 'X-Sync-Key': 'k' } }, cb);
    expect(host.ajaxCalls).toHaveLength(1);
    expect(host.ajaxCalls[0]).toMatchObject({
      type: 'GET', url: 'https://x.test/a', dataType: 'json', timeout: 15000,
      headers: { 'X-Sync-Key': 'k' },
    });
    expect(host.ajaxCalls[0].data).toBeUndefined();
    expect(host.ajaxCalls[0].contentType).toBeUndefined();
    expect(cb).toHaveBeenCalledExactlyOnceWith(null, { ok: true });
  });

  it('serializes a JSON body and preserves a custom timeout', () => {
    httpJson({ method: 'PATCH', url: 'https://x.test/a', timeoutMs: 0, data: { time: 42 } }, vi.fn());
    expect(host.ajaxCalls[0]).toMatchObject({
      type: 'PATCH', contentType: 'application/json', data: '{"time":42}', timeout: 0,
    });
  });

  it('maps failure to HttpError without leaking headers, URL or response text', () => {
    host.onAjax = (opts) => opts.error({ status: 403, responseText: 'supersecret' }, 'supersecret');
    const cb = vi.fn();
    httpJson({ method: 'GET', url: 'https://x.test/supersecret', headers: { 'X-Sync-Key': 'supersecret' } }, cb);
    expect(cb).toHaveBeenCalledExactlyOnceWith({ status: 403, message: 'HTTP 403' });
    expect(JSON.stringify(cb.mock.calls)).not.toContain('supersecret');
  });

  it('uses status zero for a missing response', () => {
    host.onAjax = (opts) => opts.error(undefined, 'timeout');
    const cb = vi.fn();
    httpJson({ method: 'DELETE', url: 'https://x.test/a' }, cb);
    expect(cb).toHaveBeenCalledExactlyOnceWith({ status: 0, message: 'HTTP 0' });
  });
});

describe('storage and guard', () => {
  it('readMap tolerates corrupted storage and retains an object', () => {
    const store = lampaStore();
    expect(readMap(store, 'absent')).toEqual({});
    for (const bad of ['not-an-object', null, [], 42]) {
      host.storage.set('bad', bad);
      expect(readMap(store, 'bad')).toEqual({});
    }
    host.storage.set('good', { example: 42 });
    expect(readMap<number>(store, 'good')).toEqual({ example: 42 });
  });

  it('writes and removes values in Lampa storage', () => {
    const store = lampaStore();
    store.set('example', 42);
    expect(host.storage.get('example')).toBe(42);
    store.remove('example');
    expect(store.get('example', 0)).toBe(0);
  });

  it('toggles suppression even when callback throws', () => {
    expect(() => withTimelineSuppressed(() => {
      expect(isTimelineSuppressed()).toBe(true);
      throw new Error('x');
    })).toThrow('x');
    expect(isTimelineSuppressed()).toBe(false);
  });

  it('preserves an existing suppression across nested callbacks', () => {
    setTimelineSuppressed(true);
    try {
      withTimelineSuppressed(() => withTimelineSuppressed(() => {
        expect(isTimelineSuppressed()).toBe(true);
      }));
      expect(isTimelineSuppressed()).toBe(true);
    } finally {
      setTimelineSuppressed(false);
    }
    expect(isTimelineSuppressed()).toBe(false);
  });
});

describe('log', () => {
  it('prefixes log messages', () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {});
    log('message', 42);
    expect(output).toHaveBeenCalledExactlyOnceWith('[Watch Sync]', 'message', 42);
  });

  it('notifies only when debug is on', () => {
    notify({ debug: false }, 'hidden');
    notify({ debug: true }, 'visible');
    expect(host.noty).toEqual(['WS: visible']);
  });
});

describe('test host', () => {
  it('exposes app, activity, player and timeline events to scripts in a VM', async () => {
    const { runInNewContext } = await import('node:vm');
    runInNewContext(`
      Lampa.Listener.follow('app', function (e) { Lampa.Storage.set('app', e.type); });
      Lampa.Listener.follow('activity', function (e) { Lampa.Storage.set('activity', e.type); });
      Lampa.Player.listener.follow('start', function (e) { Lampa.Storage.set('player', e); });
      Lampa.Timeline.listener.follow('update', function (e) { Lampa.Storage.set(e.data.hash, e.data.road); });
    `, host.sandboxGlobals);
    host.emitApp({ type: 'ready' });
    host.emitActivity({ type: 'main' });
    host.emitPlayer('start', { title: 'Movie' });
    host.emitTimelineUpdate('example', { time: 42 });
    expect(host.storageGet('app')).toBe('ready');
    expect(host.storageGet('activity')).toBe('main');
    expect(host.storageGet('player')).toEqual({ title: 'Movie' });
    expect(host.storageGet('example')).toEqual({ time: 42 });
  });

  it('finds inserted nodes and triggers registered event handlers', () => {
    const handler = vi.fn();
    const button = host.$('<div class="example"></div>').on('hover:enter', handler);
    expect(host.domHas('.example')).toBe(false);
    host.$('#app .head__actions').append(button);
    expect(host.domHas('.example')).toBe(true);
    host.$('.example').trigger('hover:enter');
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
