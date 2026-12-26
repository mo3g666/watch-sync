import { describe, expect, it, vi } from 'vitest';
import { createAdapter } from '../src/adapters';
import { FirebaseAdapter } from '../src/adapters/firebase';
import { LIMITS } from '../src/config';
import { Deletions } from '../src/deletions';
import { ProfileManager } from '../src/profiles';
import { lampaStore } from '../src/storage';
import { createHost } from './helpers/host';
import type { httpJson, HttpRequestOptions } from '../src/http';
import type { BackendId, BackendState, Callback, FavoriteData, HttpError, RecordData, RecordDraft } from '../src/types';
import { call, runAdapterContract, runAdapterErrorContract } from './helpers/adapterContract';

const config = { url: 'https://fb.test', key: 'sec' };
const draft: RecordDraft = {
  key: 'tmdb_1', id: 1, title: 'A', img: '', source: 'tmdb', season: 0, episode: 0,
  time: 100, duration: 1000, percent: 10, completed: false, hash: 'h1', component: '',
  card: null, device: 'd1',
};
type Tree = Record<string, unknown>;

function dictionary(value: unknown): value is Tree {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function makeFresh({ tree = {}, serverNow = 10000, indexed = true, echoTimestamp = true }: {
  tree?: Tree;
  serverNow?: number;
  indexed?: boolean;
  echoTimestamp?: boolean;
} = {}) {
  const requests: HttpRequestOptions[] = [];
  const read = (parts: string[]) => parts.reduce<unknown>((node, part) =>
    dictionary(node) && Object.hasOwn(node, part) ? node[part] : null, tree);
  function write(parts: string[], value: unknown, node: Tree = tree): void {
    const [part, ...rest] = parts;
    if (rest.length === 0 && value === null) delete node[part];
    else if (rest.length === 0) Object.defineProperty(node, part, { value, writable: true, enumerable: true, configurable: true });
    else {
      if (!Object.hasOwn(node, part) || !dictionary(node[part])) {
        if (value === null) return;
        write([part], {}, node);
      }
      const child = node[part] as Tree;
      write(rest, value, child);
      if (Object.keys(child).length === 0) delete node[part];
    }
  }
  function resolveTimestamps(value: unknown): unknown {
    if (!dictionary(value)) return value;
    if (value['.sv'] === 'timestamp') return serverNow++;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolveTimestamps(child)]));
  }
  const http: typeof httpJson = <T>(opts: HttpRequestOptions, cb: Callback<T>): void => {
    requests.push(opts);
    let result: unknown;
    let failure: HttpError | null = null;
    try {
      const url = new URL(opts.url);
      const match = /^\/lampa_sync\/([^/]+)\/(.+)\.json$/.exec(url.pathname);
      if (url.origin !== config.url || !match || decodeURIComponent(match[1]) !== config.key) throw new Error('Bad REST path');
      const parts = match[2].split('/').map(decodeURIComponent);
      result = read(parts);
      switch (opts.method) {
        case 'GET': {
          const query = url.searchParams;
          if (query.get('shallow') === 'true') {
            if (dictionary(result)) result = Object.fromEntries(Object.keys(result).map(key => [key, true]));
          } else if (url.search) {
            const limit = Number(query.get('limitToLast'));
            if (parts[0] !== 'history' || parts.length !== 2 || query.get('orderBy') !== '"updatedAt"' || !Number.isInteger(limit) || limit < 1) {
              throw new Error('Bad history query');
            }
            if (!indexed) failure = { status: 400, message: 'Index not defined' };
            else if (dictionary(result)) {
              const stamp = (value: unknown) => dictionary(value) ? Number(value.updatedAt) : 0;
              result = Object.fromEntries(Object.entries(result).sort((a, b) => stamp(a[1]) - stamp(b[1])).slice(-limit));
            }
          }
          break;
        }
        case 'PUT': {
          if (opts.headers?.['If-Match'] && opts.headers['If-Match'] !== 'null_etag' && opts.headers['If-Match'] !== JSON.stringify(result)) {
            failure = { status: 412, message: 'Precondition failed' };
            break;
          }
          if (opts.headers?.['If-Match'] === 'null_etag' && result !== null) {
            failure = { status: 412, message: 'Precondition failed' };
            break;
          }
          result = resolveTimestamps(opts.data);
          write(parts, result);
          if (!echoTimestamp) result = opts.data;
          break;
        }
        case 'PATCH':
          if (!dictionary(opts.data)) throw new Error('Bad PATCH payload');
          for (const [key, value] of Object.entries(opts.data)) write([...parts, ...key.split('/')], resolveTimestamps(value));
          result = read(parts);
          break;
        case 'DELETE':
          if (opts.headers?.['If-Match'] && opts.headers['If-Match'] !== JSON.stringify(result)) {
            failure = { status: 412, message: 'Precondition failed' };
            break;
          }
          write(parts, null);
          result = null;
          break;
        default:
          throw new Error('Unsupported method');
      }
    } catch {
      failure = { status: 400, message: 'Invalid fake REST request' };
    }
    if (failure) cb(failure);
    else {
      opts.onEtag?.(JSON.stringify(result));
      cb(null, structuredClone(result) as T);
    }
  };
  return { adapter: new FirebaseAdapter(config, http, () => serverNow), requests, http };
}

runAdapterContract('firebase', () => makeFresh().adapter);

describe('Firebase REST adapter', () => {
  it('does not overwrite the generation when renaming a recreated profile from a stale cache', async () => {
    createHost();
    const profiles = { main: { id: 'main', name: 'Old', avatar: 'a1', createdAt: 1 } };
    const { adapter } = makeFresh({ tree: { profiles, meta: { default: 'main' } } });
    const manager = new ProfileManager(adapter, lampaStore());
    await call(cb => manager.load(cb));
    profiles.main = { ...profiles.main, name: 'Restored', createdAt: 2 };
    await expect(call<void>(cb => manager.rename('main', 'Stale', cb))).rejects.toMatchObject({ status: 409 });
    expect(profiles.main).toMatchObject({ name: 'Restored', createdAt: 2 });
  });
  it('rejects a malformed favorites response instead of treating it as empty', async () => {
    const { adapter } = makeFresh({ tree: { favorites: { main: { book: { 42: { key: '42', category: 'book', updatedAt: 10, device: 'd1', card: { id: '42', source: 'tmdb', title: 'A' } } } } } } });
    expect(await call<FavoriteData[]>(cb => adapter.listFavorites('main', 200, cb))).toHaveLength(1);
    const broken = makeFresh({ tree: { favorites: { main: { book: { 42: { key: '42', category: 'book', updatedAt: 'bad', device: 'd1', card: { id: '42', source: 'tmdb', title: 'A' } } } } } } });
    await expect(call<FavoriteData[]>(cb => broken.adapter.listFavorites('main', 200, cb))).rejects.toMatchObject({ status: 0 });
    const wrongKey = makeFresh({ tree: { favorites: { main: { book: { 43: { key: '43', category: 'book', updatedAt: 10, device: 'd1', card: { id: '42', source: 'tmdb', title: 'A' } } } } } } });
    await expect(call<FavoriteData[]>(cb => wrongKey.adapter.listFavorites('main', 200, cb))).rejects.toMatchObject({ status: 0 });
  });

  it('strips local flags and untrusted nested card fields from cloud DTOs', async () => {
    const tree = { history: { main: { tmdb_1: {
      ...draft, updatedAt: 123, started: true, pending: true,
      card: { id: 1, source: 'tmdb', title: 'A', poster_path: { broken: true }, privateField: 42 },
    } } } };
    const { adapter } = makeFresh({ tree });
    const [row] = await call<RecordData[]>(cb => adapter.listHistory('main', 50, cb));
    expect(row).not.toHaveProperty('started');
    expect(row).not.toHaveProperty('pending');
    expect(row.card).toEqual({ id: 1, source: 'tmdb', title: 'A' });
  });

  it.each([{ season: '3' }, { episode: -1 }, { hash: {} }, { source: [] }])('rejects malformed record field %j', async fields => {
    const tree = { history: { main: { tmdb_1: { ...draft, updatedAt: 123, ...fields } } } };
    const { adapter } = makeFresh({ tree });
    await expect(call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).rejects.toMatchObject({ status: 0 });
  });
  it('creates a Firebase adapter with the main initial profile', () => {
    const adapter = createAdapter('firebase', config);
    expect(adapter).toBeInstanceOf(FirebaseAdapter);
    expect(adapter.initialProfileId).toBe('main');
    expect(() => createAdapter('unknown' as BackendId, config)).toThrow(/unsupported/i);
  });

  it('reads legacy profile ids from their object keys', async () => {
    const { adapter } = makeFresh({ tree: { profiles: { main: { name: 'Основной', avatar: 'a1', createdAt: 1000 } } } });
    expect(await call<BackendState>(cb => adapter.getState(cb))).toEqual({
      profiles: [{ id: 'main', name: 'Основной', avatar: 'a1', createdAt: 1000 }], defaultProfileId: null,
    });
  });

  it('uses the updatedAt index query and a server timestamp', async () => {
    const { adapter, requests } = makeFresh();
    const saved = await call<RecordData>(cb => adapter.putRecord('main', draft.key, draft, cb));
    expect(saved.updatedAt).toBe(10000);
    expect(await call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).toEqual([saved]);
    expect(requests).toEqual([
      { method: 'PUT', url: 'https://fb.test/lampa_sync/sec/history/main/tmdb_1.json', data: { ...draft, updatedAt: { '.sv': 'timestamp' } } },
      { method: 'GET', url: 'https://fb.test/lampa_sync/sec/history/main.json?orderBy=%22updatedAt%22&limitToLast=50' },
    ]);
  });

  it('sorts indexed history newest first and restores missing record keys', async () => {
    const { adapter } = makeFresh({ tree: { history: { main: {
      tmdb_1: { ...draft, updatedAt: 100 }, tmdb_2: { ...draft, key: null, updatedAt: 200 },
    } } } });
    expect((await call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).map(r => r.key)).toEqual(['tmdb_2', 'tmdb_1']);
  });

  it('falls back to an unindexed read on HTTP 400 without logging secrets', async () => {
    const { adapter, requests } = makeFresh({ indexed: false, tree: { history: { main: {
      tmdb_1: { ...draft, updatedAt: 100 }, tmdb_2: { ...draft, key: null, updatedAt: 200 },
    } } } });
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      expect((await call<RecordData[]>(cb => adapter.listHistory('main', 1, cb))).map(r => r.key)).toEqual(['tmdb_2']);
      expect(requests.map(r => r.url)).toEqual([
        'https://fb.test/lampa_sync/sec/history/main.json?orderBy=%22updatedAt%22&limitToLast=1',
        'https://fb.test/lampa_sync/sec/history/main.json',
      ]);
      expect(logged).toHaveBeenCalledOnce();
      expect(JSON.stringify(logged.mock.calls)).not.toContain(config.key);
    } finally {
      logged.mockRestore();
    }
  });

  it('reads back the record when PUT does not echo the resolved timestamp', async () => {
    const { adapter, requests } = makeFresh({ echoTimestamp: false });
    expect(await call<RecordData>(cb => adapter.putRecord('main', draft.key, draft, cb))).toEqual({ ...draft, updatedAt: 10000 });
    expect(requests.map(r => [r.method, r.url])).toEqual([
      ['PUT', 'https://fb.test/lampa_sync/sec/history/main/tmdb_1.json'],
      ['GET', 'https://fb.test/lampa_sync/sec/history/main/tmdb_1.json'],
    ]);
  });

  it('cleans orphaned history and expired completed records only', async () => {
    const { adapter, requests } = makeFresh({ serverNow: LIMITS.COMPLETED_RETENTION_MS + 100, tree: { history: {
      main: {
        expired: { ...draft, key: 'expired', updatedAt: 99, completed: true },
        edge: { ...draft, key: 'edge', updatedAt: 100, completed: true },
        fresh: { ...draft, key: 'fresh', updatedAt: 101, completed: true },
        inProgress: { ...draft, key: 'inProgress', updatedAt: 50, completed: false },
      },
      other: { expired: { ...draft, key: 'expired', updatedAt: 80, completed: true } },
      orphan: { stray: { ...draft, key: 'stray', updatedAt: 200, completed: false } },
    } } });
    await call<void>(cb => adapter.cleanup(['main', 'other', 'absent'], cb));
    expect(requests.map(r => [r.method, new URL(r.url).pathname + new URL(r.url).search])).toEqual([
      ['GET', '/lampa_sync/sec/history.json?shallow=true'],
      ['GET', '/lampa_sync/sec/history/orphan.json'],
      ['GET', '/lampa_sync/sec/profiles/orphan.json'],
      ['GET', '/lampa_sync/sec/history/orphan/stray.json'],
      ['DELETE', '/lampa_sync/sec/history/orphan/stray.json'],
      ['GET', '/lampa_sync/sec/history/main.json'],
      ['GET', '/lampa_sync/sec/history/main/expired.json'],
      ['DELETE', '/lampa_sync/sec/history/main/expired.json'],
      ['GET', '/lampa_sync/sec/history/other.json'],
      ['GET', '/lampa_sync/sec/history/other/expired.json'],
      ['DELETE', '/lampa_sync/sec/history/other/expired.json'],
      ['GET', '/lampa_sync/sec/history/absent.json'],
      ['GET', '/lampa_sync/sec/favorites.json?shallow=true'],
    ]);
    expect((await call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).map(r => r.key)).toEqual(['fresh', 'edge', 'inProgress']);
    expect(await call<RecordData[]>(cb => adapter.listHistory('other', 50, cb))).toEqual([]);
    expect(await call<RecordData[]>(cb => adapter.listHistory('orphan', 50, cb))).toEqual([]);
  });

  it('pings through the profiles endpoint', async () => {
    const { adapter, requests } = makeFresh();
    await expect(call<void>(cb => adapter.ping(cb))).resolves.toBeUndefined();
    expect(requests).toEqual([{ method: 'GET', url: 'https://fb.test/lampa_sync/sec/profiles.json' }]);
  });

  runAdapterErrorContract(() => {
    const http: typeof httpJson = (_opts, cb) => cb({ status: 403, message: 'HTTP 403' });
    return new FirebaseAdapter(config, http);
  });

  it.each([401, 403])('does not make follow-up requests after HTTP %i', (status) => {
    const denied = { status, message: 'HTTP ' + status };
    const sent = vi.fn();
    const http: typeof httpJson = (opts, cb) => {
      sent(opts);
      cb(denied);
    };
    const adapter = new FirebaseAdapter(config, http);
    const state = vi.fn();
    const ping = vi.fn();
    const history = vi.fn();
    adapter.getState(state);
    adapter.ping(ping);
    adapter.listHistory('main', 50, history);
    for (const cb of [state, ping, history]) {
      expect(cb).toHaveBeenCalledExactlyOnceWith(denied);
    }
    expect(sent).toHaveBeenCalledTimes(3);
  });

  it('encodes path segments without putting the secret key in the body', () => {
    const sent = vi.fn();
    const http: typeof httpJson = (opts, cb) => {
      sent(opts);
      cb(null);
    };
    const adapter = new FirebaseAdapter({ url: 'https://fb.test///', key: 'some key%' }, http);
    const profile = { id: 'my profile%', name: 'A', avatar: 'a1', createdAt: 1 };
    const cb = vi.fn();
    adapter.putProfile(profile, cb);
    expect(sent).toHaveBeenCalledExactlyOnceWith({ method: 'PUT', url: 'https://fb.test/lampa_sync/some%20key%25/profiles/my%20profile%25.json', data: profile });
    expect(cb).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('reports malformed path segments through the callback without sending a request', () => {
    const http = vi.fn<(opts: HttpRequestOptions) => void>();
    const cb = vi.fn();
    new FirebaseAdapter(config, http).listHistory('\uD800', 50, cb);
    new FirebaseAdapter({ ...config, key: '\uD800' }, http).ping(cb);
    expect(http).not.toHaveBeenCalled();
    expect(cb.mock.calls).toEqual([
      [{ status: 0, message: 'Invalid Firebase path' }],
      [{ status: 0, message: 'Invalid Firebase path' }],
    ]);
  });

  it('reports a malformed history response as an error instead of an empty history', async () => {
    const http: typeof httpJson = <T>(_opts: HttpRequestOptions, cb: Callback<T>) => {
      cb(null, 'oops' as unknown as T);
    };
    const adapter = new FirebaseAdapter(config, http);
    await expect(call<RecordData[]>(cb => adapter.listHistory('main', 50, cb)))
      .rejects.toMatchObject({ status: 0, message: 'Invalid Firebase response' });
  });
  it.each([null, 'bad', [], { key: 'different', id: 1 }, { key: 'film' }])('rejects a malformed history child: %j', async child => {
    const { adapter } = makeFresh({ tree: { history: { main: { film: child } } } });
    await expect(call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).rejects.toMatchObject({ status: 0 });
  });

  it('rejects damaged profiles instead of reporting an empty database', async () => {
    const { adapter, requests } = makeFresh({ tree: { profiles: { main: 1 } } });
    await expect(call<BackendState>(cb => adapter.getState(cb))).rejects.toMatchObject({ status: 0 });
    expect(requests).toHaveLength(1);
  });

  it('does not delete an updated record after receiving an older cleanup snapshot', async () => {
    const now = LIMITS.COMPLETED_RETENTION_MS + 100;
    const fake = makeFresh({ serverNow: now, tree: { history: { main: {
      [draft.key]: { ...draft, completed: true, updatedAt: 99 },
    } } } });
    let finish!: () => void;
    const adapter = new FirebaseAdapter(config, (opts, cb) => fake.http(opts, (err, data) => {
      if (opts.url.endsWith('/history/main.json') && opts.method === 'GET') finish = () => cb(err, data as any);
      else cb(err, data as any);
    }), () => now);
    const cleaning = call<void>(cb => adapter.cleanup(['main'], cb));
    await call<RecordData>(cb => adapter.putRecord('main', draft.key, { ...draft, time: 200 }, cb));
    finish();
    await cleaning;
    expect(await call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).toMatchObject([{ time: 200 }]);
  });

  it('rejects a profile rename recreated after the control GET', async () => {
    createHost();
    const profiles = { main: { id: 'main', name: 'Old', avatar: 'a1', createdAt: 1 } };
    const tree = { profiles, meta: { default: 'main' } };
    const original = JSON.stringify(profiles.main);
    const fake = makeFresh({ tree });
    let controlGets = 0;
    let putTag = '';
    const adapter = new FirebaseAdapter(config, (opts, cb) => {
      const path = new URL(opts.url).pathname;
      if (opts.method === 'GET' && path.endsWith('/profiles/main.json')) {
        controlGets += 1;
        fake.http(opts, (err, data) => {
          if (controlGets === 1) profiles.main = { ...profiles.main, name: 'Restored', createdAt: 2 };
          cb(err, data as any);
        });
        return;
      }
      if (opts.method === 'PUT') putTag = opts.headers?.['If-Match'] || '';
      fake.http(opts, cb);
    }, () => 10000);
    const manager = new ProfileManager(adapter, lampaStore());
    await call(cb => manager.load(cb));
    await expect(call<void>(cb => manager.rename('main', 'Stale', cb))).rejects.toMatchObject({ status: 412 });
    expect(putTag).toBe(original);
    expect(profiles.main).toMatchObject({ name: 'Restored', createdAt: 2 });
  });

  it('keeps the original DELETE ETag after a 412 caused by a normalized-away field', async () => {
    createHost();
    const deletions = new Deletions(lampaStore());
    const entry = { profileId: 'main', key: draft.key, space: 'space-delete' };
    deletions.add(entry.profileId, entry.key, entry.space);
    const intent = deletions.get(entry.profileId, entry.key, entry.space)!;
    const tree = {
      profiles: { main: { id: 'main', name: 'A', avatar: 'a1', createdAt: 1 } },
      history: { main: { [draft.key]: { ...draft, updatedAt: 100, ignoredField: 1 } } },
    };
    const originalTag = JSON.stringify(tree.history.main[draft.key]);
    const fake = makeFresh({ tree });
    const deleteTags: string[] = [];
    const adapter = new FirebaseAdapter(config, (opts, cb) => {
      if (opts.method === 'DELETE') {
        deleteTags.push(opts.headers?.['If-Match'] || '');
        if (deleteTags.length === 1) {
          (tree.history.main[draft.key] as Record<string, unknown>).ignoredField = 2;
          cb({ status: 412, message: 'HTTP 412' });
          return;
        }
      }
      fake.http(opts, cb);
    }, () => 10000);
    const guard = {
      createdAt: 1,
      current: () => true,
      applied: () => {},
      prepareDelete: (version: string) => deletions.prepareDelete(entry, intent, version),
    };
    await expect(call<void>(cb => adapter.deleteRecord('main', draft.key, cb, guard))).rejects.toMatchObject({ status: 412 });
    await call<void>(cb => adapter.deleteRecord('main', draft.key, cb, guard));
    expect(deleteTags).toEqual([originalTag]);
    expect(tree.history.main[draft.key]).toMatchObject({ time: 100, ignoredField: 2 });
  });

  it('sends a guarded PUT with the record ETag and returns the winner on 412', async () => {
    createHost();
    const draftKey = draft.key;
    const makeTree = (time: number, ignored: number) => ({
      profiles: { main: { id: 'main', name: 'A', avatar: 'a1', createdAt: 1 } },
      history: { main: { [draftKey]: { ...draft, time, updatedAt: 50, ignoredField: ignored } } },
    });
    const tree = makeTree(100, 1);
    const initialTag = JSON.stringify(tree.history.main[draftKey]);
    const fake = makeFresh({ tree });
    const putTags: Array<string | undefined> = [];
    let applied = 0;
    const adapter = new FirebaseAdapter(config, (opts, cb) => {
      if (opts.method === 'PUT') putTags.push(opts.headers?.['If-Match']);
      fake.http(opts, cb);
    }, () => 10000);
    const guard = { createdAt: 1, current: () => true, applied: () => { applied += 1; }, preparePut: () => 'send' as const };
    const saved = await call<RecordData>(cb => adapter.putRecord('main', draftKey, { ...draft, time: 200 }, cb, guard));
    expect(saved.time).toBe(200);
    expect(putTags).toEqual([initialTag]);
    expect(applied).toBe(1);

    const racedTree = makeTree(100, 3);
    const racedFake = makeFresh({ tree: racedTree });
    const raced = new FirebaseAdapter(config, (opts, cb) => {
      if (opts.method === 'PUT') racedTree.history.main[draftKey] = { ...draft, time: 300, updatedAt: 500, ignoredField: 4 };
      racedFake.http(opts, cb);
    }, () => 10000);
    let racedApplied = 0;
    const racedGuard = { createdAt: 1, current: () => true, applied: () => { racedApplied += 1; }, preparePut: () => 'send' as const };
    const winner = await call<RecordData>(cb => raced.putRecord('main', draftKey, { ...draft, time: 200 }, cb, racedGuard));
    expect(winner.time).toBe(300);
    expect(racedTree.history.main[draftKey]).toMatchObject({ time: 300, ignoredField: 4 });
    expect(racedApplied).toBe(0);
  });

  it.each(['changed', 'no ETag', 'restored profile', 'unchanged'])('uses conditional cleanup for %s', async mode => {
    const now = LIMITS.COMPLETED_RETENTION_MS + 100;
    const original = { ...draft, completed: true, updatedAt: 99 };
    const branch = { [draft.key]: original };
    const tree = { profiles: {}, history: { main: branch } };
    const { http, requests } = makeFresh({ serverNow: now, tree });
    const tag = JSON.stringify(original);
    let response: number | undefined;
    const adapter = new FirebaseAdapter(config, (opts, cb) => {
      const path = new URL(opts.url).pathname;
      if (opts.method === 'GET' && path.endsWith('/' + draft.key + '.json')) {
        expect(opts.headers?.['X-Firebase-ETag']).toBe('true');
        http({ ...opts, onEtag: mode === 'no ETag' ? undefined : opts.onEtag }, cb);
      } else if (opts.method === 'DELETE') {
        expect(opts.headers?.['If-Match']).toBe(tag);
        if (mode === 'changed') branch[draft.key] = { ...draft, completed: false, time: 350, updatedAt: now };
        http(opts, (err, data) => { response = err?.status; cb(err, data as never); });
      } else if (mode === 'restored profile' && path.endsWith('/profiles/main.json')) {
        cb(null, { id: 'main', name: 'Restored', avatar: 'a1', createdAt: 2 } as never);
      } else http(opts, cb);
    }, () => now);
    await call<void>(cb => adapter.cleanup(mode === 'restored profile' ? [] : ['main'], cb));
    expect(requests.filter(opts => opts.method === 'DELETE')).toHaveLength(mode === 'changed' || mode === 'unchanged' ? 1 : 0);
    if (mode === 'changed') {
      expect(response).toBe(412);
      expect(branch[draft.key].time).toBe(350);
    } else if (mode === 'unchanged') expect(branch[draft.key]).toBeUndefined();
    else expect(branch[draft.key]).toEqual(original);
  });
});
