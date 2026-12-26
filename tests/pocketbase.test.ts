import { describe, expect, it, vi } from 'vitest';
import { createAdapter } from '../src/adapters';
import { PocketBaseAdapter } from '../src/adapters/pocketbase';
import { LIMITS } from '../src/config';
import type { httpJson, HttpRequestOptions } from '../src/http';
import type { BackendState, Callback, FavoriteData, HttpError, Profile, RecordData, RecordDraft } from '../src/types';
import { call, runAdapterContract, runAdapterErrorContract } from './helpers/adapterContract';

const config = { url: 'https://pb.test', key: 'sec' };
const draft: RecordDraft = {
  key: 'tmdb_1', id: 1, title: 'A', img: '', source: 'tmdb', season: 0, episode: 0,
  time: 100, duration: 1000, percent: 10, completed: false, hash: 'h1', component: '',
  card: null, device: 'd1',
};
type Tree = Record<string, unknown>;

function dictionary(value: unknown): value is Tree {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readQuoted(input: string, start: number): { value: string; end: number } | null {
  if (input.charAt(start) !== "'") return null;
  let value = '';
  let index = start + 1;
  while (index < input.length) {
    const ch = input.charAt(index);
    if (ch === '\\') {
      const escaped = input.charAt(index + 1);
      if (escaped !== '\\' && escaped !== "'") return null;
      value += escaped;
      index += 2;
    } else if (ch === "'") {
      return { value, end: index + 1 };
    } else {
      value += ch;
      index += 1;
    }
  }
  return null;
}

function parseHistoryFilter(filter: string): { profile: string; key: string | null } | null {
  const profilePrefix = "(profile='";
  if (filter.slice(0, profilePrefix.length) !== profilePrefix) return null;
  const profile = readQuoted(filter, profilePrefix.length - 1);
  if (!profile) return null;
  const rest = filter.slice(profile.end);
  if (rest === ')') return { profile: profile.value, key: null };
  const keyPrefix = " && content_key='";
  if (rest.slice(0, keyPrefix.length) !== keyPrefix) return null;
  const key = readQuoted(filter, profile.end + keyPrefix.length - 1);
  if (!key || filter.slice(key.end) !== ')') return null;
  return { profile: profile.value, key: key.value };
}

function expectReq(method: HttpRequestOptions['method'], path: string, data?: unknown): HttpRequestOptions {
  const request: HttpRequestOptions = {
    method,
    url: config.url + path,
    headers: { 'X-Sync-Key': config.key },
  };
  if (data !== undefined) request.data = data;
  return request;
}

function historyRow(profile: string, contentKey: string, extra: Tree = {}): Tree {
  return {
    profile,
    content_key: contentKey,
    content_id: 1,
    title: 'A',
    img: '',
    source: 'tmdb',
    season: 0,
    episode: 0,
    time: 100,
    duration: 1000,
    percent: 10,
    completed: false,
    hash: 'h1',
    component: '',
    card: null,
    device: 'd1',
    ...extra,
  };
}

function makeFake({ serverNow = 10000, key = config.key, ignoreSort = false }: {
  serverNow?: number;
  key?: string;
  ignoreSort?: boolean;
} = {}) {
  const db: Record<string, Tree[]> = { sync_profiles: [], sync_settings: [], sync_history: [], sync_favorites: [] };
  const requests: HttpRequestOptions[] = [];
  let tick = serverNow;
  let generated = 0;

  function stamp(): string {
    const value = new Date(tick).toISOString();
    tick += 1;
    return value;
  }

  function nextId(): string {
    generated += 1;
    let tail = generated.toString(36);
    while (tail.length < 13) tail = '0' + tail;
    return 'pb' + tail;
  }

  function seed(collection: string, record: Tree = {}): Tree {
    const created = stamp();
    const full: Tree = { id: nextId(), created, updated: created, ...record };
    if (typeof full.id !== 'string' || full.id.length === 0) full.id = nextId();
    db[collection].push(full);
    return full;
  }

  const http: typeof httpJson = <T>(opts: HttpRequestOptions, cb: Callback<T>): void => {
    requests.push(opts);
    let result: unknown = null;
    let failure: HttpError | null = null;
    try {
      const url = new URL(opts.url);
      if (url.origin !== new URL(config.url).origin) throw new Error('Bad origin');
      if (!opts.headers || opts.headers['X-Sync-Key'] !== key) {
        cb({ status: 403, message: 'HTTP 403' });
        return;
      }
      const match = /^\/api\/collections\/([^/]+)\/records(?:\/([^/]+))?$/.exec(url.pathname);
      if (!match) throw new Error('Bad path');
      const collection = match[1];
      if (!Object.prototype.hasOwnProperty.call(db, collection)) {
        cb({ status: 404, message: 'HTTP 404' });
        return;
      }
      const rows = db[collection];
      const recordId = match[2] === undefined ? null : decodeURIComponent(match[2]);
      const payload = opts.data;
      if (payload !== undefined && !dictionary(payload)) throw new Error('Bad payload');

      switch (opts.method) {
        case 'GET': {
          if (recordId !== null) {
            const found = rows.find(row => row.id === recordId);
            if (!found) {
              cb({ status: 404, message: 'HTTP 404' });
              return;
            }
            result = found;
          } else {
            let filtered = rows.slice();
            const filter = url.searchParams.get('filter');
            if (filter !== null) {
              if (collection !== 'sync_history' && collection !== 'sync_favorites') throw new Error('Unsupported filter');
              const category = collection === 'sync_favorites' ? / && category='(book|like|wath)'/.exec(filter) : null;
              const parsed = parseHistoryFilter(category ? filter.replace(category[0], '') : filter);
              if (!parsed) throw new Error('Bad filter');
              filtered = filtered.filter(row => row.profile === parsed.profile && (parsed.key === null || row.content_key === parsed.key) && (!category || row.category === category[1]));
            }
            const sort = url.searchParams.get('sort');
            if (sort !== null) {
              const desc = sort.charAt(0) === '-';
              const field = desc ? sort.slice(1) : sort;
              if (field !== 'created' && field !== 'updated') throw new Error('Bad sort');
              if (!ignoreSort) {
                filtered.sort((a, b) => {
                  const diff = Date.parse(String(a[field])) - Date.parse(String(b[field]));
                  return desc ? -diff : diff;
                });
              }
            }
            const perPageRaw = url.searchParams.get('perPage');
            const pageRaw = url.searchParams.get('page');
            const perPage = perPageRaw === null ? 30 : Number(perPageRaw);
            const page = pageRaw === null ? 1 : Number(pageRaw);
            if (!Number.isInteger(perPage) || perPage < 1 || perPage > 500 || !Number.isInteger(page) || page < 1) {
              throw new Error('Bad paging');
            }
            const start = (page - 1) * perPage;
            result = {
              items: filtered.slice(start, start + perPage),
              page,
              perPage,
              totalItems: filtered.length,
              totalPages: Math.ceil(filtered.length / perPage),
            };
          }
          break;
        }
        case 'POST': {
          if (recordId !== null || !dictionary(payload)) throw new Error('Bad POST');
          const row: Tree = { ...payload };
          if (row.id === undefined) row.id = nextId();
          if (typeof row.id !== 'string' || row.id.length === 0) throw new Error('Bad id');
          if (rows.some(existing => existing.id === row.id)) {
            cb({ status: 400, message: 'HTTP 400' });
            return;
          }
          if (collection === 'sync_profiles' && typeof row.name !== 'string') {
            cb({ status: 400, message: 'HTTP 400' });
            return;
          }
          if (collection === 'sync_history') {
            if (typeof row.profile !== 'string' || typeof row.content_key !== 'string') {
              cb({ status: 400, message: 'HTTP 400' });
              return;
            }
            if (rows.some(existing => existing.profile === row.profile && existing.content_key === row.content_key)) {
              cb({ status: 400, message: 'HTTP 400' });
              return;
            }
          }
          const created = stamp();
          row.created = created;
          row.updated = created;
          rows.push(row);
          result = row;
          break;
        }
        case 'PATCH': {
          if (recordId === null || !dictionary(payload)) throw new Error('Bad PATCH');
          const found = rows.find(row => row.id === recordId);
          if (!found) {
            cb({ status: 404, message: 'HTTP 404' });
            return;
          }
          Object.assign(found, payload);
          found.id = recordId;
          found.updated = stamp();
          result = found;
          break;
        }
        case 'DELETE': {
          if (recordId === null) throw new Error('Bad DELETE');
          const index = rows.findIndex(row => row.id === recordId);
          if (index === -1) {
            cb({ status: 404, message: 'HTTP 404' });
            return;
          }
          rows.splice(index, 1);
          if (collection === 'sync_profiles') {
            db.sync_history = db.sync_history.filter(row => row.profile !== recordId);
            db.sync_favorites = db.sync_favorites.filter(row => row.profile !== recordId);
          }
          result = null;
          break;
        }
        default:
          throw new Error('Unsupported method');
      }
    } catch {
      failure = { status: 400, message: 'Invalid fake PocketBase request' };
    }
    if (failure) cb(failure);
    else cb(null, structuredClone(result) as T);
  };

  return {
    adapter: new PocketBaseAdapter(config, http, () => serverNow),
    http,
    requests,
    db,
    seed,
  };
}

runAdapterContract('pocketbase', () => makeFake().adapter);

describe('PocketBase REST adapter', () => {
  it('rejects a malformed favorite row and keeps guarded favorites intact', async () => {
    const fake = makeFake();
    const profile = 'lwsdefault00001';
    fake.seed('sync_favorites', { profile, category: 'book', content_key: '42', card: { id: '42', source: 'tmdb', title: 'A' }, device: 'd1' });
    expect(await call<FavoriteData[]>(cb => fake.adapter.listFavorites(profile, 200, cb))).toHaveLength(1);
    const broken = makeFake();
    broken.seed('sync_favorites', { profile, category: 'book', content_key: '42', card: { id: '42', title: 'A' }, device: 'd1' });
    await expect(call<FavoriteData[]>(cb => broken.adapter.listFavorites(profile, 200, cb))).rejects.toMatchObject({ status: 0 });
    const badCategory = makeFake();
    badCategory.seed('sync_favorites', { profile, category: 'history', content_key: '42', card: { id: '42', source: 'tmdb', title: 'A' }, device: 'd1' });
    await expect(call<FavoriteData[]>(cb => badCategory.adapter.listFavorites(profile, 200, cb))).rejects.toMatchObject({ status: 0 });
  });

  it('rejects a truncated profile page even when every returned row is valid', async () => {
    const fake = makeFake();
    fake.seed('sync_profiles', { name: 'Main', avatar: 'a1' });
    const adapter = new PocketBaseAdapter(config, (opts, cb) => fake.http(opts, (err, result: any) => {
      cb(err, result?.items ? { ...result, totalItems: 2 } : result);
    }));
    await expect(call<BackendState>(cb => adapter.getState(cb))).rejects.toMatchObject({ status: 0 });
  });

  it('does not acknowledge DELETE for an empty lookup claiming one result', async () => {
    const adapter = new PocketBaseAdapter(config, (_opts, cb) => cb(null, {
      page: 1, perPage: 1, totalItems: 1, totalPages: 1, items: [],
    } as never));
    await expect(call<void>(cb => adapter.deleteRecord('lwsdefault00001', draft.key, cb))).rejects.toMatchObject({ status: 0 });
  });

  it.each(['id', 'content_key'])('rejects duplicate history %s', async field => {
    const fake = makeFake();
    const profile = 'lwsdefault00001';
    const first = fake.seed('sync_history', historyRow(profile, draft.key));
    fake.seed('sync_history', historyRow(profile, 'tmdb_2', { [field]: first[field] }));
    await expect(call<RecordData[]>(cb => fake.adapter.listHistory(profile, 50, cb))).rejects.toMatchObject({ status: 0 });
  });

  it('reads PocketBase UTC dates with a space without using the host Date.parse', async () => {
    const fake = makeFake();
    const profile = 'lwsdefault00001';
    fake.seed('sync_profiles', { id: profile, name: 'Main', avatar: 'a1', created: '2026-01-02 03:04:05.678Z' });
    fake.seed('sync_history', historyRow(profile, draft.key, { updated: '2026-01-02 03:04:05.678Z' }));
    const parse = vi.spyOn(Date, 'parse').mockReturnValue(NaN);
    try {
      const state = await call<BackendState>(cb => fake.adapter.getState(cb));
      const rows = await call<RecordData[]>(cb => fake.adapter.listHistory(profile, 50, cb));
      const time = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
      expect(state.profiles[0].createdAt).toBe(time);
      expect(rows[0].updatedAt).toBe(time);
    } finally { parse.mockRestore(); }
  });
  it('creates a PocketBase adapter with the main initial profile', () => {
    const adapter = createAdapter('pocketbase', config);
    expect(adapter).toBeInstanceOf(PocketBaseAdapter);
    expect(adapter.initialProfileId).toBe('lwsdefault00001');
  });

  it('sends X-Sync-Key header on every request', async () => {
    const { adapter, requests } = makeFake();
    const profile: Profile = { id: adapter.initialProfileId, name: 'Основной', avatar: 'a1', createdAt: 1000 };
    await call<BackendState>(cb => adapter.getState(cb));
    await call<void>(cb => adapter.putProfile(profile, cb));
    await call<void>(cb => adapter.setDefault(profile.id, cb));
    await call<RecordData>(cb => adapter.putRecord(profile.id, draft.key, draft, cb));
    await call<RecordData[]>(cb => adapter.listHistory(profile.id, 50, cb));
    await call<void>(cb => adapter.deleteRecord(profile.id, draft.key, cb));
    await call<void>(cb => adapter.ping(cb));
    await call<void>(cb => adapter.cleanup([profile.id], cb));
    await call<void>(cb => adapter.deleteProfile(profile.id, cb));

    expect(requests.length).toBeGreaterThan(10);
    for (const request of requests) {
      expect(request.headers).toEqual({ 'X-Sync-Key': config.key });
      expect(request.url).not.toContain(config.key);
    }
  });

  it('maps server updated ISO date to numeric updatedAt ms', async () => {
    const startedAt = Date.parse('2026-01-02T03:04:05.000Z');
    const { adapter } = makeFake({ serverNow: startedAt });
    const card = { id: 1, source: 'tmdb', title: 'A' };
    const saved = await call<RecordData>(cb => adapter.putRecord(adapter.initialProfileId, draft.key, { ...draft, card }, cb));
    expect(saved).toEqual({ ...draft, card, updatedAt: startedAt });
    expect(await call<RecordData[]>(cb => adapter.listHistory(adapter.initialProfileId, 50, cb))).toEqual([saved]);
  });

  it('maps profile created ISO date to numeric createdAt ms', async () => {
    const createdAt = Date.parse('2026-02-03T04:05:06.000Z');
    const { adapter, seed } = makeFake({ serverNow: createdAt });
    seed('sync_profiles', { id: 'lwsdefault00001', name: 'A', avatar: 'a1' });
    expect(await call<BackendState>(cb => adapter.getState(cb))).toEqual({
      profiles: [{ id: 'lwsdefault00001', name: 'A', avatar: 'a1', createdAt }],
      defaultProfileId: null,
    });
  });

  it('paginates all profiles in getState beyond the 200-item page', async () => {
    const { adapter, requests, seed } = makeFake();
    for (let index = 0; index < 201; index += 1) {
      seed('sync_profiles', { name: 'P' + index, avatar: 'a' + index });
    }
    const state = await call<BackendState>(cb => adapter.getState(cb));
    expect(state.profiles).toHaveLength(201);
    expect(state.profiles[0].name).toBe('P0');
    expect(state.profiles[200].name).toBe('P200');
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_profiles/records?perPage=200&sort=created&page=1'),
      expectReq('GET', '/api/collections/sync_profiles/records?perPage=200&sort=created&page=2'),
      expectReq('GET', '/api/collections/sync_settings/records/lwssyncsettings'),
    ]);
  });

  it('lazily creates lwssyncsettings and keeps the initial profile id', async () => {
    const { adapter, requests } = makeFake();
    const profile: Profile = { id: adapter.initialProfileId, name: 'Основной', avatar: 'a1', createdAt: 1000 };
    expect(adapter.initialProfileId).toBe('lwsdefault00001');
    expect(await call<BackendState>(cb => adapter.getState(cb))).toEqual({ profiles: [], defaultProfileId: null });
    await call<void>(cb => adapter.putProfile(profile, cb));
    await call<void>(cb => adapter.setDefault(profile.id, cb));
    const state = await call<BackendState>(cb => adapter.getState(cb));
    expect(state.defaultProfileId).toBe(profile.id);
    expect(state.profiles).toHaveLength(1);
    expect(state.profiles[0]).toMatchObject({ id: profile.id, name: profile.name, avatar: profile.avatar });
    expect(state.profiles[0].createdAt).toBeGreaterThan(0);
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_profiles/records?perPage=200&sort=created&page=1'),
      expectReq('GET', '/api/collections/sync_settings/records/lwssyncsettings'),
      expectReq('PATCH', '/api/collections/sync_profiles/records/lwsdefault00001', { name: profile.name, avatar: profile.avatar }),
      expectReq('POST', '/api/collections/sync_profiles/records', { id: profile.id, name: profile.name, avatar: profile.avatar }),
      expectReq('PATCH', '/api/collections/sync_settings/records/lwssyncsettings', { default_profile: profile.id }),
      expectReq('POST', '/api/collections/sync_settings/records', { id: 'lwssyncsettings', default_profile: profile.id }),
      expectReq('GET', '/api/collections/sync_profiles/records?perPage=200&sort=created&page=1'),
      expectReq('GET', '/api/collections/sync_settings/records/lwssyncsettings'),
    ]);
  });

  it('updates profiles with PATCH and only creates them after a 404', async () => {
    const { adapter, requests } = makeFake();
    const profile: Profile = { id: 'lwsdefault00001', name: 'A', avatar: 'a1', createdAt: 1 };
    await call<void>(cb => adapter.putProfile(profile, cb));
    await call<void>(cb => adapter.putProfile({ ...profile, name: 'B' }, cb));
    expect(requests).toEqual([
      expectReq('PATCH', '/api/collections/sync_profiles/records/lwsdefault00001', { name: 'A', avatar: 'a1' }),
      expectReq('POST', '/api/collections/sync_profiles/records', { id: 'lwsdefault00001', name: 'A', avatar: 'a1' }),
      expectReq('PATCH', '/api/collections/sync_profiles/records/lwsdefault00001', { name: 'B', avatar: 'a1' }),
    ]);
  });

  it('updates existing settings with PATCH and creates them only after a 404', async () => {
    const { adapter, requests } = makeFake();
    await call<void>(cb => adapter.setDefault('lwsdefault00001', cb));
    await call<void>(cb => adapter.setDefault('other', cb));
    expect(requests).toEqual([
      expectReq('PATCH', '/api/collections/sync_settings/records/lwssyncsettings', { default_profile: 'lwsdefault00001' }),
      expectReq('POST', '/api/collections/sync_settings/records', { id: 'lwssyncsettings', default_profile: 'lwsdefault00001' }),
      expectReq('PATCH', '/api/collections/sync_settings/records/lwssyncsettings', { default_profile: 'other' }),
    ]);
  });

  it('recovers from a concurrent profile creation race by re-PATCHing after duplicate POST', async () => {
    const fake = makeFake();
    const profile: Profile = { id: 'raceprofile0001', name: 'A', avatar: 'a1', createdAt: 1 };
    let injected = false;
    const racingHttp: typeof httpJson = (opts, cb) => {
      if (!injected && opts.method === 'POST' && opts.url.indexOf('/sync_profiles/records') !== -1) {
        injected = true;
        fake.seed('sync_profiles', { id: profile.id, name: 'Rival', avatar: 'rival' });
      }
      fake.http(opts, cb);
    };
    const adapter = new PocketBaseAdapter(config, racingHttp);
    await call<void>(cb => adapter.putProfile(profile, cb));
    expect(fake.requests.map(request => request.method)).toEqual(['PATCH', 'POST', 'PATCH']);
    expect(fake.db.sync_profiles).toHaveLength(1);
    expect(fake.db.sync_profiles[0]).toMatchObject({ id: profile.id, name: 'A', avatar: 'a1' });
  });

  it('recovers from a concurrent settings creation race by re-PATCHing after duplicate POST', async () => {
    const fake = makeFake();
    let injected = false;
    const racingHttp: typeof httpJson = (opts, cb) => {
      if (!injected && opts.method === 'POST' && opts.url.indexOf('/sync_settings/records') !== -1) {
        injected = true;
        fake.seed('sync_settings', { id: 'lwssyncsettings', default_profile: 'rival' });
      }
      fake.http(opts, cb);
    };
    const adapter = new PocketBaseAdapter(config, racingHttp);
    await call<void>(cb => adapter.setDefault('lwsdefault00001', cb));
    expect(fake.requests.map(request => request.method)).toEqual(['PATCH', 'POST', 'PATCH']);
    expect(fake.db.sync_settings).toHaveLength(1);
    expect(fake.db.sync_settings[0]).toMatchObject({ id: 'lwssyncsettings', default_profile: 'lwsdefault00001' });
  });

  it('queries history by profile with server sort and maps fields', async () => {
    const { adapter, requests, seed } = makeFake();
    const profileId = adapter.initialProfileId;
    const oldDate = '2026-01-01T00:00:00.000Z';
    const newDate = '2026-01-02T00:00:00.000Z';
    seed('sync_history', { id: 'h00000000000002', ...historyRow(profileId, 'tmdb_2', { content_id: 2, title: 'B', updated: newDate }) });
    seed('sync_history', { id: 'h00000000000001', ...historyRow(profileId, 'tmdb_1', { content_id: 1, title: 'A', updated: oldDate }) });
    seed('sync_history', { id: 'h00000000000003', ...historyRow('other', 'tmdb_3', { content_id: 3, title: 'C', updated: newDate }) });

    const rows = await call<RecordData[]>(cb => adapter.listHistory(profileId, 50, cb));
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_history/records?filter=' + encodeURIComponent("(profile='" + profileId + "')") + '&sort=-updated&perPage=50'),
    ]);
    expect(rows.map(row => row.key)).toEqual(['tmdb_2', 'tmdb_1']);
    expect(rows[0]).toEqual({
      key: 'tmdb_2', id: 2, title: 'B', img: '', source: 'tmdb', season: 0, episode: 0,
      time: 100, duration: 1000, percent: 10, completed: false, hash: 'h1', component: '',
      card: null, device: 'd1', updatedAt: Date.parse(newDate),
    });
    expect(rows[1].updatedAt).toBe(Date.parse(oldDate));
  });

  it('sorts history newest first on the client when server order differs', async () => {
    const { adapter, seed } = makeFake({ ignoreSort: true });
    const profileId = adapter.initialProfileId;
    seed('sync_history', { ...historyRow(profileId, 'tmdb_1', { updated: '2026-01-01T00:00:00.000Z' }) });
    seed('sync_history', { ...historyRow(profileId, 'tmdb_2', { updated: '2026-01-02T00:00:00.000Z' }) });
    expect((await call<RecordData[]>(cb => adapter.listHistory(profileId, 50, cb))).map(row => row.key)).toEqual(['tmdb_2', 'tmdb_1']);
  });

  it('finds records by profile and key, POSTs new ones and PATCHes existing ones', async () => {
    const { adapter, requests, db } = makeFake();
    const profileId = adapter.initialProfileId;
    const filter = encodeURIComponent("(profile='" + profileId + "' && content_key='" + draft.key + "')");
    const findRequest = expectReq('GET', '/api/collections/sync_history/records?filter=' + filter + '&perPage=1');
    const payload = {
      profile: profileId, content_key: draft.key, content_id: 1, title: 'A', img: '', source: 'tmdb',
      season: 0, episode: 0, time: 100, duration: 1000, percent: 10, completed: false, hash: 'h1',
      component: '', card: null, device: 'd1',
    };

    const saved = await call<RecordData>(cb => adapter.putRecord(profileId, draft.key, draft, cb));
    expect(saved).toEqual({ ...draft, updatedAt: 10000 });
    expect(requests).toEqual([
      findRequest,
      expectReq('POST', '/api/collections/sync_history/records', payload),
    ]);
    expect(db.sync_history).toHaveLength(1);
    expect(db.sync_history[0]).toMatchObject({
      ...payload,
      created: new Date(10000).toISOString(),
      updated: new Date(10000).toISOString(),
    });
    expect(db.sync_history[0]).not.toHaveProperty('key');
    expect(db.sync_history[0]).not.toHaveProperty('updatedAt');
    expect(db.sync_history[0]).not.toHaveProperty('id', draft.id);

    const updated = await call<RecordData>(cb => adapter.putRecord(profileId, draft.key, { ...draft, time: 200, percent: 20 }, cb));
    expect(updated).toEqual({ ...draft, time: 200, percent: 20, updatedAt: 10001 });
    expect(requests.slice(2)).toEqual([
      findRequest,
      expectReq('PATCH', '/api/collections/sync_history/records/' + db.sync_history[0].id, { ...payload, time: 200, percent: 20 }),
    ]);
    expect(requests).toHaveLength(4);
    expect(db.sync_history).toHaveLength(1);
    expect(db.sync_history[0]).toMatchObject({ time: 200, percent: 20, updated: new Date(10001).toISOString() });
  });

  it('recovers from a concurrent history creation race by re-reading and PATCHing', async () => {
    const fake = makeFake();
    const profileId = fake.adapter.initialProfileId;
    let rivalId = '';
    const racingHttp: typeof httpJson = (opts, cb) => {
      if (rivalId === '' && opts.method === 'POST' && opts.url.indexOf('/sync_history/records') !== -1) {
        const rival = fake.seed('sync_history', historyRow(profileId, draft.key, { title: 'Rival', time: 1 }));
        rivalId = String(rival.id);
      }
      fake.http(opts, cb);
    };
    const adapter = new PocketBaseAdapter(config, racingHttp);
    const saved = await call<RecordData>(cb => adapter.putRecord(profileId, draft.key, { ...draft, title: 'A', time: 250, percent: 25 }, cb));
    expect(saved).toMatchObject({ key: draft.key, title: 'A', time: 250, percent: 25 });
    expect(saved.updatedAt).toBeGreaterThan(0);
    expect(fake.requests.map(request => request.method)).toEqual(['GET', 'POST', 'GET', 'PATCH']);
    expect(fake.requests[3].url).toBe(config.url + '/api/collections/sync_history/records/' + rivalId);
    expect(fake.db.sync_history).toHaveLength(1);
    expect(fake.db.sync_history[0]).toMatchObject({
      id: rivalId, profile: profileId, content_key: draft.key, title: 'A', time: 250, percent: 25,
    });
  });

  it('escapes quotes and backslashes in history filters to prevent injection', async () => {
    const { adapter, seed, db } = makeFake();
    const profileId = adapter.initialProfileId;
    const own = seed('sync_history', { id: 'ownrecord000001', ...historyRow(profileId, 'tmdb_1') });
    const other = seed('sync_history', { id: 'otherrecord0001', ...historyRow('other', 'secret') });
    const hostile = "tmdb_1') || (profile='other";

    await call<void>(cb => adapter.deleteRecord(profileId, hostile, cb));
    expect(db.sync_history.map(row => row.id)).toEqual([own.id, other.id]);

    const created = await call<RecordData>(cb => adapter.putRecord(profileId, hostile, { ...draft, title: 'Hostile' }, cb));
    expect(created.key).toBe(hostile);
    expect(db.sync_history).toHaveLength(3);
    expect(db.sync_history.find(row => row.id === own.id)).toMatchObject({ content_key: 'tmdb_1', title: 'A' });

    const widened = await call<RecordData[]>(cb => adapter.listHistory("main') || (profile='other", 50, cb));
    expect(widened).toEqual([]);

    const weird = "a'b\\c";
    const saved = await call<RecordData>(cb => adapter.putRecord(profileId, weird, { ...draft, title: 'Weird' }, cb));
    expect(saved.key).toBe(weird);
    await call<void>(cb => adapter.deleteRecord(profileId, weird, cb));
    expect(db.sync_history.some(row => row.content_key === weird)).toBe(false);
    expect(db.sync_history.some(row => row.id === own.id)).toBe(true);
    expect(db.sync_history.some(row => row.id === other.id)).toBe(true);
  });

  it('looks up history by key before deleting', async () => {
    const { adapter, requests, db } = makeFake();
    const profileId = adapter.initialProfileId;
    seedRecord();
    await call<void>(cb => adapter.deleteRecord(profileId, draft.key, cb));
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_history/records?filter=' + encodeURIComponent("(profile='" + profileId + "' && content_key='" + draft.key + "')") + '&perPage=1'),
      expectReq('DELETE', '/api/collections/sync_history/records/h00000000000001'),
    ]);
    expect(db.sync_history).toEqual([]);

    await expect(call<void>(cb => adapter.deleteRecord(profileId, 'missing', cb))).resolves.toBeUndefined();
    expect(requests).toHaveLength(3);
    expect(requests[2].method).toBe('GET');

    function seedRecord(): void {
      db.sync_history.push({
        id: 'h00000000000001',
        created: new Date(10000).toISOString(),
        updated: new Date(10000).toISOString(),
        ...historyRow(profileId, draft.key),
      });
    }
  });

  it('treats a 404 on DELETE as already deleted', async () => {
    const { adapter, http, db } = makeFake();
    const profileId = adapter.initialProfileId;
    db.sync_history.push({
      id: 'h00000000000001',
      created: new Date(10000).toISOString(),
      updated: new Date(10000).toISOString(),
      ...historyRow(profileId, draft.key),
    });
    const raceHttp: typeof httpJson = <T>(opts: HttpRequestOptions, cb: Callback<T>) => {
      if (opts.method === 'DELETE') {
        cb({ status: 404, message: 'HTTP 404' });
        return;
      }
      http(opts, cb);
    };
    const raceAdapter = new PocketBaseAdapter(config, raceHttp, () => 10000);
    await expect(call<void>(cb => raceAdapter.deleteRecord(profileId, draft.key, cb))).resolves.toBeUndefined();
  });

  it('reports malformed list responses as errors instead of an empty history', async () => {
    const http: typeof httpJson = <T>(_opts: HttpRequestOptions, cb: Callback<T>) => {
      cb(null, {} as T);
    };
    const adapter = new PocketBaseAdapter(config, http);
    await expect(call<RecordData[]>(cb => adapter.listHistory('main', 50, cb)))
      .rejects.toMatchObject({ status: 0, message: 'Invalid PocketBase response' });
    await expect(call<void>(cb => adapter.deleteRecord('main', draft.key, cb)))
      .rejects.toMatchObject({ status: 0, message: 'Invalid PocketBase response' });
  });

  it('deletes profiles through the profiles endpoint', async () => {
    const { adapter, requests } = makeFake();
    const profile: Profile = { id: 'lwsdefault00001', name: 'A', avatar: 'a1', createdAt: 1 };
    await call<void>(cb => adapter.putProfile(profile, cb));
    const before = requests.length;
    await call<void>(cb => adapter.deleteProfile(profile.id, cb));
    expect(requests.slice(before)).toEqual([
      expectReq('DELETE', '/api/collections/sync_profiles/records/lwsdefault00001'),
    ]);
  });

  it('cleanup removes orphan history and old completed records across pages', async () => {
    const serverNow = LIMITS.COMPLETED_RETENTION_MS + 100;
    const { adapter, requests, seed, db } = makeFake({ serverNow });
    const mainId = adapter.initialProfileId;
    const otherId = 'otherprofile001';
    const orphanId = 'orphanprofile01';
    const expiredMain = seed('sync_history', {
      id: 'expired00000001', ...historyRow(mainId, 'expired', { completed: true, updated: new Date(99).toISOString() }),
    });
    const edgeMain = seed('sync_history', {
      id: 'edge00000000001', ...historyRow(mainId, 'edge', { completed: true, updated: new Date(100).toISOString() }),
    });
    const freshMain = seed('sync_history', {
      id: 'fresh0000000001', ...historyRow(mainId, 'fresh', { completed: true, updated: new Date(101).toISOString() }),
    });
    const inProgress = seed('sync_history', {
      id: 'progress0000001', ...historyRow(mainId, 'inProgress', { completed: false, updated: new Date(50).toISOString() }),
    });
    const otherExpired = seed('sync_history', {
      id: 'otherexp0000001', ...historyRow(otherId, 'expired', { completed: true, updated: new Date(80).toISOString() }),
    });
    for (let index = 0; index < 495; index += 1) {
      seed('sync_history', historyRow(mainId, 'filler_' + index, { updated: new Date(200).toISOString() }));
    }
    const orphanStray = seed('sync_history', {
      id: 'orphanstray0001', ...historyRow(orphanId, 'stray', { completed: false, updated: new Date(200).toISOString() }),
    });
    const lateExpired = seed('sync_history', {
      id: 'lateexpired0001', ...historyRow(mainId, 'lateExpired', { completed: true, updated: new Date(99).toISOString() }),
    });
    const lateKeep = seed('sync_history', {
      id: 'latekeep0000001', ...historyRow(mainId, 'lateKeep', { completed: false, updated: new Date(99).toISOString() }),
    });
    expect(db.sync_history).toHaveLength(503);

    await call<void>(cb => adapter.cleanup([mainId, otherId], cb));

    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_history/records?perPage=500&page=1'),
      expectReq('GET', '/api/collections/sync_history/records?perPage=500&page=2'),
      expectReq('GET', '/api/collections/sync_history/records/' + expiredMain.id),
      expectReq('DELETE', '/api/collections/sync_history/records/' + expiredMain.id),
      expectReq('GET', '/api/collections/sync_history/records/' + otherExpired.id),
      expectReq('DELETE', '/api/collections/sync_history/records/' + otherExpired.id),
      expectReq('GET', '/api/collections/sync_profiles/records/' + orphanId),
      expectReq('GET', '/api/collections/sync_history/records/' + orphanStray.id),
      expectReq('DELETE', '/api/collections/sync_history/records/' + orphanStray.id),
      expectReq('GET', '/api/collections/sync_history/records/' + lateExpired.id),
      expectReq('DELETE', '/api/collections/sync_history/records/' + lateExpired.id),
      expectReq('GET', '/api/collections/sync_favorites/records?perPage=500&page=1'),
    ]);
    const remaining = db.sync_history.map(row => row.id);
    expect(remaining).toHaveLength(499);
    expect(remaining).toEqual(expect.arrayContaining([edgeMain.id, freshMain.id, inProgress.id, lateKeep.id]));
    for (const removed of [expiredMain, otherExpired, orphanStray, lateExpired]) {
      expect(remaining).not.toContain(removed.id);
    }
  });

  it('cleanup succeeds without deletes when history is empty', async () => {
    const { adapter, requests } = makeFake();
    await expect(call<void>(cb => adapter.cleanup(['main'], cb))).resolves.toBeUndefined();
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_history/records?perPage=500&page=1'),
      expectReq('GET', '/api/collections/sync_favorites/records?perPage=500&page=1'),
    ]);
  });

  it('pings through the profiles endpoint', async () => {
    const { adapter, requests } = makeFake();
    await expect(call<void>(cb => adapter.ping(cb))).resolves.toBeUndefined();
    expect(requests).toEqual([
      expectReq('GET', '/api/collections/sync_profiles/records?perPage=1'),
    ]);
  });

  it('strips trailing slashes from the base URL', () => {
    const sent: HttpRequestOptions[] = [];
    const http: typeof httpJson = (opts, cb) => {
      sent.push(opts);
      cb(null);
    };
    const adapter = new PocketBaseAdapter({ url: 'https://pb.test///', key: 'k' }, http);
    const done = vi.fn();
    adapter.ping(done);
    expect(sent).toEqual([
      { method: 'GET', url: 'https://pb.test/api/collections/sync_profiles/records?perPage=1', headers: { 'X-Sync-Key': 'k' } },
    ]);
    expect(done).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('reports malformed path segments through the callback without sending a request', () => {
    const http = vi.fn<(opts: HttpRequestOptions) => void>();
    const adapter = new PocketBaseAdapter(config, http);
    const calls: unknown[] = [];
    adapter.listHistory('\uD800', 50, err => calls.push(err));
    adapter.deleteProfile('\uD800', err => calls.push(err));
    expect(http).not.toHaveBeenCalled();
    expect(calls).toEqual([
      { status: 0, message: 'Invalid PocketBase path' },
      { status: 0, message: 'Invalid PocketBase path' },
    ]);
  });

  runAdapterErrorContract(() => {
    const fake = makeFake();
    return new PocketBaseAdapter({ ...config, key: 'wrong-key' }, fake.http);
  });

  it('propagates HTTP 401 on every operation without crashing', async () => {
    const http: typeof httpJson = (_opts, cb) => cb({ status: 401, message: 'HTTP 401' });
    const adapter = new PocketBaseAdapter(config, http);
    const denied = { status: 401, message: 'HTTP 401' };
    const profile: Profile = { id: adapter.initialProfileId, name: 'A', avatar: 'a1', createdAt: 1 };

    await expect(call<BackendState>(cb => adapter.getState(cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.ping(cb))).rejects.toMatchObject(denied);
    await expect(call<RecordData[]>(cb => adapter.listHistory(profile.id, 50, cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.putProfile(profile, cb))).rejects.toMatchObject(denied);
    await expect(call<RecordData>(cb => adapter.putRecord(profile.id, draft.key, draft, cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.deleteRecord(profile.id, draft.key, cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.deleteProfile(profile.id, cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.cleanup([profile.id], cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.setDefault(profile.id, cb))).rejects.toMatchObject(denied);
  });

  it('propagates 403 on cleanup and deleteProfile without deleting data', async () => {
    const fake = makeFake();
    const profile: Profile = { id: fake.adapter.initialProfileId, name: 'A', avatar: 'a1', createdAt: 1000 };
    await call<void>(cb => fake.adapter.putProfile(profile, cb));
    const saved = await call<RecordData>(cb => fake.adapter.putRecord(profile.id, draft.key, draft, cb));
    const wrong = new PocketBaseAdapter({ ...config, key: 'wrong-key' }, fake.http);

    const cleanupCb = vi.fn();
    wrong.cleanup([profile.id], cleanupCb);
    expect(cleanupCb).toHaveBeenCalledExactlyOnceWith({ status: 403, message: 'HTTP 403' });

    const deleteCb = vi.fn();
    wrong.deleteProfile(profile.id, deleteCb);
    expect(deleteCb).toHaveBeenCalledExactlyOnceWith({ status: 403, message: 'HTTP 403' });

    expect(fake.db.sync_profiles).toHaveLength(1);
    expect(fake.db.sync_history).toHaveLength(1);
    expect(await call<RecordData[]>(cb => fake.adapter.listHistory(profile.id, 50, cb))).toEqual([saved]);
  });

  it.each([null, {}, { id: '../wrong', profile: 'main', content_key: draft.key },
    { id: 'h00000000000001', profile: 'another', content_key: draft.key },
  ])('rejects a damaged history child both in list and lookup: %j', async child => {
    const methods: string[] = [];
    const http: typeof httpJson = (opts, cb) => {
      methods.push(opts.method);
      cb(null, { items: [child] } as any);
    };
    const adapter = new PocketBaseAdapter(config, http);
    await expect(call<RecordData[]>(cb => adapter.listHistory('main', 50, cb))).rejects.toMatchObject({ status: 0 });
    await expect(call<void>(cb => adapter.deleteRecord('main', draft.key, cb))).rejects.toMatchObject({ status: 0 });
    expect(methods).toEqual(['GET', 'GET']);
  });

  it('rejects a damaged profile page before requesting settings', async () => {
    const http = vi.fn<typeof httpJson>((_opts, cb) => cb(null, { items: [null] } as any));
    const adapter = new PocketBaseAdapter(config, http);
    await expect(call<BackendState>(cb => adapter.getState(cb))).rejects.toMatchObject({ status: 0 });
    expect(http).toHaveBeenCalledTimes(1);
  });

  it('does not PATCH a damaged second lookup after a POST conflict', async () => {
    const calls: string[] = [];
    const http: typeof httpJson = (opts, cb) => {
      calls.push(opts.method);
      if (calls.length === 1) return cb(null, { items: [], page: 1, perPage: 1, totalItems: 0, totalPages: 0 } as any);
      if (calls.length === 2) return cb({ status: 400, message: 'Conflict' });
      return cb(null, { items: [null], page: 1, perPage: 1, totalItems: 1, totalPages: 1 } as any);
    };
    const adapter = new PocketBaseAdapter(config, http);
    await expect(call<RecordData>(cb => adapter.putRecord(adapter.initialProfileId, draft.key, draft, cb))).rejects.toMatchObject({ status: 0 });
    expect(calls).toEqual(['GET', 'POST', 'GET']);
  });

  it('reports lookup HTTP 404 rather than confirming a deletion', async () => {
    const http = vi.fn<typeof httpJson>((_opts, cb) => cb({ status: 404, message: 'lookup failed' }));
    const adapter = new PocketBaseAdapter(config, http);
    await expect(call<void>(cb => adapter.deleteRecord(adapter.initialProfileId, draft.key, cb))).rejects.toMatchObject({ status: 404 });
    expect(http.mock.calls.map(([opts]) => opts.method)).toEqual(['GET']);
  });

  it('does not delete a newer PATCH to the same id after receiving an older cleanup page', async () => {
    const now = LIMITS.COMPLETED_RETENTION_MS + 100;
    const fake = makeFake({ serverNow: now });
    const profile = fake.adapter.initialProfileId;
    const seeded = fake.seed('sync_history', historyRow(profile, draft.key, { completed: true, updated: new Date(99).toISOString() }));
    let finish!: () => void;
    const adapter = new PocketBaseAdapter(config, (opts, cb) => fake.http(opts, (err, data) => {
      if (opts.url.endsWith('/sync_history/records?perPage=500&page=1')) finish = () => cb(err, data as any);
      else cb(err, data as any);
    }), () => now);
    const cleaning = call<void>(cb => adapter.cleanup([profile], cb));
    await call<RecordData>(cb => adapter.putRecord(profile, draft.key, { ...draft, time: 200 }, cb));
    finish();
    await cleaning;
    expect(fake.db.sync_history).toMatchObject([{ id: seeded.id, time: 200 }]);
    expect(await call<RecordData[]>(cb => adapter.listHistory(profile, 50, cb))).toMatchObject([{ time: 200 }]);
  });
});
