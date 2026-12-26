import { LIMITS } from '../config';
import { httpJson } from '../http';
import type { HttpRequestOptions } from '../http';
import { log } from '../log';
import { favoriteFingerprint, isValidFavoriteCategory, isValidFavoriteData } from '../favoriteModel';
import { normalizeCloudRecord, recordFingerprint } from '../metadata';
import type { AdapterConfig, BackendState, Callback, CleanupGate, FavoriteData, FavoriteDraft, HistoryMutation, Profile, RecordData, RecordDraft, StorageAdapter } from '../types';

type Nodes<T> = Record<string, T | null>;
type StoredRecord = Omit<RecordData, 'key'> & { key?: string | null };
type StoredFavorite = Omit<FavoriteData, 'key' | 'category'> & { key?: string | null; category?: string | null };

const invalidResponse = { status: 0, message: 'Invalid Firebase response' };
const staleMutation = { status: 409, message: 'Stale Firebase mutation' };

function dictionary(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pathId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[.$#\[\]/\x00-\x1f\x7f]/.test(value);
}

function keys(nodes: object | null | undefined): string[] {
  return nodes && typeof nodes === 'object' ? Object.keys(nodes) : [];
}

function encodePath(parts: string[]): string | null {
  try {
    return parts.map(part => encodeURIComponent(part)).join('/');
  } catch {
    return null;
  }
}

function inOrder(items: string[], visit: (item: string, next: Callback<void>) => void, cb: Callback<void>): void {
  let index = 0;
  const next: Callback<void> = err => {
    if (err || index === items.length) cb(err);
    else visit(items[index++], next);
  };
  next(null);
}

function historyRecord(key: string, raw: unknown): RecordData | null {
  if (!pathId(key) || !dictionary(raw) || (raw.key != null && raw.key !== key)) return null;
  return normalizeCloudRecord({ ...raw, key });
}

function historyList(nodes: Nodes<StoredRecord> | null | undefined): RecordData[] | null {
  if (nodes !== null && !dictionary(nodes)) return null;
  const records: RecordData[] = [];
  const ids = keys(nodes);
  for (let i = 0; nodes && i < ids.length; i += 1) {
    const record = historyRecord(ids[i], nodes[ids[i]]);
    if (!record) return null;
    records.push(record);
  }
  return records;
}

function favoriteRecord(category: string, key: string, raw: unknown): FavoriteData | null {
  if (!pathId(key) || !isValidFavoriteCategory(category) || !dictionary(raw)) return null;
  const parsed = { ...raw, key, category };
  if (!isValidFavoriteData(parsed)) return null;
  return { key, category, card: { ...parsed.card }, updatedAt: parsed.updatedAt, device: parsed.device };
}

function favoriteList(nodes: Nodes<Nodes<StoredFavorite>> | null | undefined): FavoriteData[] | null {
  if (nodes === null) return [];
  if (!dictionary(nodes)) return null;
  const records: FavoriteData[] = [];
  const categories = keys(nodes);
  for (let i = 0; i < categories.length; i += 1) {
    const category = categories[i];
    const branch = nodes[category];
    if (!isValidFavoriteCategory(category) || (branch !== null && !dictionary(branch))) return null;
    const ids = keys(branch);
    for (let j = 0; j < ids.length; j += 1) {
      const record = favoriteRecord(category, ids[j], branch && branch[ids[j]]);
      if (!record) return null;
      records.push(record);
    }
  }
  return records;
}

export class FirebaseAdapter implements StorageAdapter {
  readonly initialProfileId = 'main';
  readonly guardedHistory = true;
  readonly guardedFavorites = true;
  private readonly base: string | null;

  constructor(config: AdapterConfig, private readonly http: typeof httpJson = httpJson, private readonly now: () => number = () => Date.now()) {
    const key = encodePath([config.key]);
    this.base = key === null ? null : config.url.replace(/\/+$/, '') + '/lampa_sync/' + key;
  }

  private request<T>(method: HttpRequestOptions['method'], parts: string[], cb: Callback<T>, query = '', data?: unknown,
    headers?: HttpRequestOptions['headers'], onEtag?: HttpRequestOptions['onEtag'], finalHistoryMutation?: boolean): void {
    const path = encodePath(parts);
    if (this.base === null || path === null) {
      cb({ status: 0, message: 'Invalid Firebase path' });
      return;
    }
    const opts: HttpRequestOptions = { method, url: this.base + '/' + path + '.json' + query };
    if (data !== undefined) opts.data = data;
    if (headers) opts.headers = headers;
    if (onEtag) opts.onEtag = onEtag;
    if (finalHistoryMutation) opts.finalHistoryMutation = true;
    this.http<T>(opts, cb);
  }

  getState(cb: Callback<BackendState>): void {
    this.request<Nodes<Profile> | null>('GET', ['profiles'], (err, nodes) => {
      if (err) return cb(err);
      if (nodes !== null && !dictionary(nodes)) return cb(invalidResponse);
      const profiles: Profile[] = [];
      const ids = keys(nodes);
      for (let i = 0; nodes && i < ids.length; i += 1) {
        const key = ids[i];
        const profile = nodes[key];
        if (!pathId(key) || !dictionary(profile) || (profile.id !== undefined && profile.id !== key)
          || typeof profile.name !== 'string' || typeof profile.avatar !== 'string'
          || typeof profile.createdAt !== 'number' || !isFinite(profile.createdAt)) return cb(invalidResponse);
        profiles.push({ ...profile, id: key });
      }
      this.request<string | null>('GET', ['meta', 'default'], (defaultErr, id) => {
        if (defaultErr) return cb(defaultErr);
        if (id !== null && !pathId(id)) return cb(invalidResponse);
        cb(null, { profiles, defaultProfileId: id });
      });
    });
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    this.request('PUT', ['profiles', profile.id], err => cb(err), '', profile);
  }

  createInitialProfile(profile: Profile, cb: Callback<void>): void {
    this.request('PUT', ['profiles', profile.id], err => cb(err?.status === 412 ? null : err), '', profile, { 'If-Match': 'null_etag' });
  }

  renameProfile(profile: Profile, cb: Callback<void>): void {
    const path = ['profiles', profile.id];
    let tag: string | null = null;
    this.request('GET', path, (err, raw) => {
      if (err) return cb(err);
      if (!dictionary(raw) || raw.createdAt !== profile.createdAt || (raw.id != null && raw.id !== profile.id)) return cb(staleMutation);
      if (!tag) return cb({ status: 0, message: 'Firebase profile ETag unavailable' });
      this.request('PUT', path, putErr => cb(putErr), '', { ...raw, name: profile.name }, { 'If-Match': tag });
    }, '', undefined, { 'X-Firebase-ETag': 'true' }, etag => { tag = etag; });
  }

  deleteProfile(id: string, cb: Callback<void>): void {
    this.request('DELETE', ['history', id], err => {
      if (err) return cb(err);
      this.request('DELETE', ['favorites', id], favErr => {
        if (favErr) return cb(favErr);
        this.request('DELETE', ['profiles', id], profileErr => cb(profileErr));
      });
    });
  }

  setDefault(id: string, cb: Callback<void>): void {
    this.request('PUT', ['meta', 'default'], err => cb(err), '', id);
  }

  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void {
    const path = ['history', profileId];
    const finish: Callback<Nodes<StoredRecord> | null> = (err, nodes) => {
      if (err) return cb(err);
      const records = historyList(nodes);
      if (!records) return cb(invalidResponse);
      cb(null, records.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit));
    };
    this.request<Nodes<StoredRecord> | null>('GET', path, (err, nodes) => {
      if (err && err.status === 400) {
        log('Firebase history index query failed (HTTP 400); reading without the updatedAt index.');
        this.request('GET', path, finish);
      } else {
        finish(err, nodes);
      }
    }, '?orderBy=%22updatedAt%22&limitToLast=' + limit);
  }

  private checkProfile(profileId: string, guard: HistoryMutation, cb: Callback<void>): void {
    if (!guard.current()) return cb(staleMutation);
    this.request('GET', ['profiles', profileId], (err, profile) => {
      if (err) return cb(err);
      if (!guard.current() || !dictionary(profile) || (profile.id != null && profile.id !== profileId)
        || profile.createdAt !== guard.createdAt) return cb(staleMutation);
      cb(null);
    });
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>, guard?: HistoryMutation): void {
    const path = ['history', profileId, key];
    const data = { ...record, updatedAt: { '.sv': 'timestamp' } };
    const accept = (saved: unknown): void => {
      const parsed = historyRecord(key, saved);
      if (parsed) return cb(null, parsed);
      if (guard && !guard.current()) return cb(null);
      this.request('GET', path, (readErr, raw) => {
        if (readErr) return cb(readErr);
        const confirmed = historyRecord(key, raw);
        if (!confirmed) return cb(invalidResponse);
        cb(null, confirmed);
      });
    };
    if (!guard) {
      this.request<RecordData | null>('PUT', path, (err, saved) => {
        if (err) return cb(err);
        accept(saved);
      }, '', data);
      return;
    }
    if (!guard.current()) return cb(staleMutation);
    this.checkProfile(profileId, guard, checkErr => {
      if (checkErr) return cb(checkErr);
      if (!guard.current()) return cb(staleMutation);
      let etag: string | null = null;
      this.request<unknown>('GET', path, (readErr, raw) => {
        if (readErr) return cb(readErr);
        const current = raw === null ? null : historyRecord(key, raw);
        if (raw !== null && !current) return cb(invalidResponse);
        const tag = raw === null ? null : etag;
        const version = JSON.stringify([current ? recordFingerprint(current) : null, tag]);
        const decision = guard.preparePut ? guard.preparePut(version, recordFingerprint(record)) : 'send';
        if (decision === 'blocked') return cb(staleMutation);
        if (decision === 'applied' || decision === 'superseded') {
          if (!current) return cb(staleMutation);
          if (decision === 'applied') guard.applied();
          return cb(null, current);
        }
        if (!guard.current()) return cb(staleMutation);
        const headers = tag ? { 'If-Match': tag } : (raw === null ? { 'If-Match': 'null_etag' } : undefined);
        this.request<unknown>('PUT', path, (err, saved) => {
          if (err) {
            if (err.status !== 412) return cb(err);
            // Another version won the conditional write; return it without overwriting.
            return this.request<unknown>('GET', path, (freshErr, fresh) => {
              if (freshErr) return cb(freshErr);
              const confirmed = fresh === null ? null : historyRecord(key, fresh);
              if (!confirmed) return cb(staleMutation);
              cb(null, confirmed);
            });
          }
          guard.applied();
          accept(saved);
        }, '', data, headers, undefined, true);
      }, '', undefined, { 'X-Firebase-ETag': 'true' }, value => { etag = value; });
    });
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void {
    const path = ['history', profileId, key];
    if (!guard) return this.request('DELETE', path, err => cb(err));
    if (!guard.current()) return cb(staleMutation);
    let etag: string | null = null;
    this.request('GET', path, (readErr, raw) => {
      if (readErr) return cb(readErr);
      const current = raw === null ? null : historyRecord(key, raw);
      if (raw !== null && !current) return cb(invalidResponse);
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        if (!guard.current()) return cb(staleMutation);
        if (!current) return cb(null);
        const decision = guard.prepareDelete!(JSON.stringify([current, etag]));
        if (decision === 'superseded') return cb(null);
        if (decision !== 'send' || !guard.current()) return cb(staleMutation);
        this.request('DELETE', path, err => cb(err), '', undefined, etag ? { 'If-Match': etag } : undefined, undefined, true);
      });
    }, '', undefined, { 'X-Firebase-ETag': 'true' }, value => { etag = value; });
  }

  listFavorites(profileId: string, limit: number, cb: Callback<FavoriteData[]>): void {
    this.request<Nodes<Nodes<StoredFavorite>> | null>('GET', ['favorites', profileId], (err, nodes) => {
      if (err) return cb(err);
      const records = favoriteList(nodes);
      if (!records) return cb(invalidResponse);
      cb(null, records.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit));
    });
  }

  putFavorite(profileId: string, category: string, key: string, draft: FavoriteDraft, cb: Callback<FavoriteData>, guard?: HistoryMutation): void {
    if (!isValidFavoriteCategory(category) || String(draft.card.id) !== key) return cb(staleMutation);
    const path = ['favorites', profileId, category, key];
    const data = { ...draft, updatedAt: { '.sv': 'timestamp' } };
    const accept = (saved: unknown): void => {
      const parsed = favoriteRecord(category, key, saved);
      if (parsed) return cb(null, parsed);
      if (guard && !guard.current()) return cb(staleMutation);
      this.request('GET', path, (readErr, raw) => {
        if (readErr) return cb(readErr);
        const confirmed = favoriteRecord(category, key, raw);
        if (!confirmed) return cb(invalidResponse);
        cb(null, confirmed);
      });
    };
    if (!guard) {
      this.request<StoredFavorite | null>('PUT', path, (err, saved) => {
        if (err) return cb(err);
        accept(saved);
      }, '', data);
      return;
    }
    if (!guard.current()) return cb(staleMutation);
    this.checkProfile(profileId, guard, checkErr => {
      if (checkErr) return cb(checkErr);
      if (!guard.current()) return cb(staleMutation);
      let etag: string | null = null;
      this.request<unknown>('GET', path, (readErr, raw) => {
        if (readErr) return cb(readErr);
        const current = raw === null ? null : favoriteRecord(category, key, raw);
        if (raw !== null && !current) return cb(invalidResponse);
        const tag = raw === null ? null : etag;
        const version = JSON.stringify([current ? favoriteFingerprint(current) : null, tag]);
        const decision = guard.preparePut ? guard.preparePut(version, favoriteFingerprint(draft)) : 'send';
        if (decision === 'blocked') return cb(staleMutation);
        if (decision === 'applied' || decision === 'superseded') {
          if (!current) return cb(staleMutation);
          if (decision === 'applied') guard.applied();
          return cb(null, current);
        }
        if (!guard.current()) return cb(staleMutation);
        const headers = tag ? { 'If-Match': tag } : (raw === null ? { 'If-Match': 'null_etag' } : undefined);
        this.request<unknown>('PUT', path, (err, saved) => {
          if (err) {
            if (err.status !== 412) return cb(err);
            return this.request<unknown>('GET', path, (freshErr, fresh) => {
              if (freshErr) return cb(freshErr);
              const confirmed = fresh === null ? null : favoriteRecord(category, key, fresh);
              if (!confirmed) return cb(staleMutation);
              cb(null, confirmed);
            });
          }
          guard.applied();
          accept(saved);
        }, '', data, headers, undefined, true);
      }, '', undefined, { 'X-Firebase-ETag': 'true' }, value => { etag = value; });
    });
  }

  deleteFavorite(profileId: string, category: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void {
    if (!isValidFavoriteCategory(category)) return cb(staleMutation);
    const path = ['favorites', profileId, category, key];
    const done: Callback<void> = err => cb(err?.status === 404 ? null : err);
    if (!guard) {
      this.request('DELETE', path, done);
      return;
    }
    if (!guard.current()) return cb(staleMutation);
    let etag: string | null = null;
    this.request<unknown>('GET', path, (readErr, raw) => {
      if (readErr) return cb(readErr);
      const current = raw === null ? null : favoriteRecord(category, key, raw);
      if (raw !== null && !current) return cb(invalidResponse);
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        if (!guard.current()) return cb(staleMutation);
        if (!current) return cb(null);
        const decision = guard.prepareDelete
          ? guard.prepareDelete(JSON.stringify([current, etag]))
          : 'send';
        if (decision === 'superseded') return cb(null);
        if (decision !== 'send' || !guard.current()) return cb(staleMutation);
        this.request('DELETE', path, done, '', undefined, etag ? { 'If-Match': etag } : undefined, undefined, true);
      });
    }, '', undefined, { 'X-Firebase-ETag': 'true' }, value => { etag = value; });
  }

  cleanup(validProfileIds: string[], cb: Callback<void>, gate?: CleanupGate): void {
    const cutoff = this.now() - LIMITS.COMPLETED_RETENTION_MS;
    const guard: CleanupGate = gate || ((_candidate, run, done) => run(() => true, done));
    this.request<Nodes<true> | null>('GET', ['history'], (err, nodes) => {
      if (err) return cb(err);
      const ids = keys(nodes);
      if ((nodes !== null && !dictionary(nodes)) || ids.some(id => !pathId(id) || nodes?.[id] !== true)) return cb(invalidResponse);
      const orphans = ids.filter(id => validProfileIds.indexOf(id) === -1);
      inOrder(orphans.concat(validProfileIds), (id, nextProfile) => {
        const orphan = orphans.indexOf(id) !== -1;
        this.request<Nodes<StoredRecord> | null>('GET', ['history', id], (readErr, history) => {
          if (readErr) return nextProfile(readErr);
          const records = historyList(history);
          if (!records) return nextProfile(invalidResponse);
          const candidates: Record<string, RecordData> = Object.create(null);
          records.forEach(record => {
            if (orphan || (record.completed && record.updatedAt < cutoff)) candidates[record.key] = record;
          });
          inOrder(Object.keys(candidates), (key, next) => {
            const candidate = candidates[key];
            guard({ profileId: id, key, updatedAt: candidate.updatedAt, orphan }, (safe, done) => {
              const path = ['history', id, key];
              const removeIfUnchanged = (): void => {
                let etag: string | null = null;
                this.request('GET', path, (currentErr, raw) => {
                  if (currentErr) return done(currentErr);
                  if (raw === null) return done(null);
                  const record = historyRecord(key, raw);
                  if (!record) return done(invalidResponse);
                  if (!etag || !safe() || JSON.stringify(record) !== JSON.stringify(candidate)
                    || (!orphan && (!record.completed || record.updatedAt >= cutoff))) return done(null);
                  this.request('DELETE', path, deleteErr => done(deleteErr?.status === 412 ? null : deleteErr), '', undefined, { 'If-Match': etag });
                }, '', undefined, { 'X-Firebase-ETag': 'true' }, value => { etag = value; });
              };
              if (!orphan) return removeIfUnchanged();
              this.request('GET', ['profiles', id], (profileErr, profile) => {
                if (profileErr || profile !== null) return done(profileErr);
                removeIfUnchanged();
              });
            }, next);
          }, nextProfile);
        });
      }, (cleanupErr) => {
        if (cleanupErr) return cb(cleanupErr);
        this.request<Nodes<true> | null>('GET', ['favorites'], (favErr, favNodes) => {
          if (favErr) return cb(null);
          const favIds = keys(favNodes).filter(id => validProfileIds.indexOf(id) === -1);
          inOrder(favIds, (id, next) => this.request('DELETE', ['favorites', id], deleteErr => next(deleteErr?.status === 404 ? null : deleteErr)), cb);
        }, '?shallow=true');
      });
    }, '?shallow=true');
  }

  ping(cb: Callback<void>): void {
    this.request('GET', ['profiles'], err => cb(err));
  }
}
