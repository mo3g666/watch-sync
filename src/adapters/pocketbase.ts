import { LIMITS } from '../config';
import { httpJson } from '../http';
import type { HttpRequestOptions } from '../http';
import { isValidRecord } from '../metadata';
import type { AdapterConfig, BackendState, Callback, CleanupGate, CompactCard, Profile, RecordData, RecordDraft, StorageAdapter } from '../types';

interface PocketBaseList<T> {
  items: T[];
  totalPages?: number;
}

interface PocketBaseProfile {
  id: string;
  name: string;
  avatar: string;
  created: string;
}

interface PocketBaseSettings {
  id: string;
  default_profile?: string | null;
}

interface PocketBaseHistory {
  id: string;
  profile: string;
  content_key: string;
  content_id: string | number;
  title: string;
  img: string;
  source: string;
  season: number;
  episode: number;
  time: number;
  duration: number;
  percent: number;
  completed: boolean;
  hash: string;
  component: string;
  card: CompactCard | null;
  device: string;
  updated: string;
}

interface PocketBaseHistoryPayload {
  profile: string;
  content_key: string;
  content_id: string | number;
  title: string;
  img: string;
  source: string;
  season: number;
  episode: number;
  time: number;
  duration: number;
  percent: number;
  completed: boolean;
  hash: string;
  component: string;
  card: CompactCard | null;
  device: string;
}

const SETTINGS_ID = 'lwssyncsettings';
const PROFILE_PAGE_SIZE = 200;
const HISTORY_PAGE_SIZE = 500;
const invalidResponse = { status: 0, message: 'Invalid PocketBase response' };

function encodeSegment(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

function hasItems<T>(list: PocketBaseList<T> | null | undefined): list is PocketBaseList<T> {
  return !!list && typeof list === 'object' && !Array.isArray(list) && Array.isArray(list.items)
    && (list.totalPages === undefined || (typeof list.totalPages === 'number'
      && isFinite(list.totalPages) && list.totalPages >= 0 && list.totalPages % 1 === 0));
}

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9]{15}$/.test(id);
}

function validHistory(item: PocketBaseHistory | null | undefined, profileId?: string, key?: string): item is PocketBaseHistory {
  return !!item && typeof item === 'object' && !Array.isArray(item) && validId(item.id)
    && validId(item.profile)
    && (profileId === undefined || item.profile === profileId)
    && typeof item.content_key === 'string' && !!item.content_key.trim() && (key === undefined || item.content_key === key);
}

function inOrder<T>(items: T[], visit: (item: T, next: Callback<void>) => void, cb: Callback<void>): void {
  let index = 0;
  const next: Callback<void> = err => {
    if (err || index === items.length) cb(err);
    else visit(items[index++], next);
  };
  next(null);
}

function profileFromRecord(record: PocketBaseProfile): Profile {
  return {
    id: record.id,
    name: record.name,
    avatar: record.avatar,
    createdAt: Date.parse(record.created) || 0,
  };
}

function historyFromRecord(record: PocketBaseHistory): RecordData {
  return {
    key: record.content_key,
    id: record.content_id,
    title: record.title,
    img: record.img,
    source: record.source,
    season: record.season,
    episode: record.episode,
    time: record.time,
    duration: record.duration,
    percent: record.percent,
    completed: record.completed,
    hash: record.hash,
    component: record.component,
    card: record.card,
    updatedAt: typeof record.updated === 'string' ? Date.parse(record.updated) : 0,
    device: record.device,
  };
}

function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function historyFilter(profileId: string, key?: string): string {
  const profile = escapeFilterValue(profileId);
  if (key === undefined) return "(profile='" + profile + "')";
  return "(profile='" + profile + "' && content_key='" + escapeFilterValue(key) + "')";
}

function historyPayload(profileId: string, key: string, record: RecordDraft): PocketBaseHistoryPayload {
  return {
    profile: profileId,
    content_key: key,
    content_id: record.id,
    title: record.title,
    img: record.img,
    source: record.source,
    season: record.season,
    episode: record.episode,
    time: record.time,
    duration: record.duration,
    percent: record.percent,
    completed: record.completed,
    hash: record.hash,
    component: record.component,
    card: record.card,
    device: record.device,
  };
}

export class PocketBaseAdapter implements StorageAdapter {
  readonly initialProfileId = 'lwsdefault00001';
  private readonly base: string;
  private readonly key: string;

  constructor(config: AdapterConfig, private readonly http: typeof httpJson = httpJson, private readonly now: () => number = () => Date.now()) {
    this.base = config.url.replace(/\/+$/, '');
    this.key = config.key;
  }

  private request<T>(method: HttpRequestOptions['method'], path: string, cb: Callback<T>, data?: unknown): void {
    const opts: HttpRequestOptions = {
      method,
      url: this.base + '/api/collections/' + path,
      headers: { 'X-Sync-Key': this.key },
    };
    if (data !== undefined) opts.data = data;
    this.http<T>(opts, cb);
  }

  getState(cb: Callback<BackendState>): void {
    const profiles: Profile[] = [];
    const seen: Record<string, boolean> = Object.create(null);
    const loadPage = (page: number): void => {
      const path = 'sync_profiles/records?perPage=' + PROFILE_PAGE_SIZE + '&sort=created&page=' + page;
      this.request<PocketBaseList<PocketBaseProfile>>('GET', path, (err, list) => {
        if (err) return cb(err);
        if (!hasItems(list) || list.items.length > PROFILE_PAGE_SIZE) return cb(invalidResponse);
        const items = list.items;
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (!item || typeof item !== 'object' || Array.isArray(item) || !validId(item.id) || seen[item.id]
            || typeof item.name !== 'string' || typeof item.avatar !== 'string'
            || typeof item.created !== 'string' || !isFinite(Date.parse(item.created))) return cb(invalidResponse);
          seen[item.id] = true;
          profiles.push(profileFromRecord(item));
        }
        if (list.totalPages !== undefined && list.totalPages > page && items.length !== PROFILE_PAGE_SIZE) return cb(invalidResponse);
        const lastPage = list.totalPages === undefined ? items.length < PROFILE_PAGE_SIZE : page >= list.totalPages;
        if (!lastPage) {
          loadPage(page + 1);
          return;
        }
        this.request<PocketBaseSettings>('GET', 'sync_settings/records/' + SETTINGS_ID, (settingsErr, settings) => {
          if (settingsErr && settingsErr.status === 404) return cb(null, { profiles, defaultProfileId: null });
          if (settingsErr) return cb(settingsErr);
          if (!settings || settings.id !== SETTINGS_ID) return cb(invalidResponse);
          const value = settings.default_profile;
          if (value != null && value !== '' && !validId(value)) return cb(invalidResponse);
          const defaultProfileId = value || null;
          cb(null, { profiles, defaultProfileId });
        });
      });
    };
    loadPage(1);
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    const id = encodeSegment(profile.id);
    if (id === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    const patch = (done: Callback<void>): void => {
      this.request<unknown>('PATCH', 'sync_profiles/records/' + id, err => done(err), {
        name: profile.name,
        avatar: profile.avatar,
      });
    };
    patch(err => {
      if (!err) return cb(null);
      if (err.status !== 404) return cb(err);
      this.request<unknown>('POST', 'sync_profiles/records', postErr => {
        if (!postErr) return cb(null);
        if (postErr.status !== 400) return cb(postErr);
        patch(cb);
      }, {
        id: profile.id,
        name: profile.name,
        avatar: profile.avatar,
      });
    });
  }

  deleteProfile(id: string, cb: Callback<void>): void {
    const segment = encodeSegment(id);
    if (segment === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    this.request<unknown>('DELETE', 'sync_profiles/records/' + segment, err => cb(err));
  }

  setDefault(id: string, cb: Callback<void>): void {
    const patch = (done: Callback<void>): void => {
      this.request<unknown>('PATCH', 'sync_settings/records/' + SETTINGS_ID, err => done(err), {
        default_profile: id,
      });
    };
    patch(err => {
      if (!err) return cb(null);
      if (err.status !== 404) return cb(err);
      this.request<unknown>('POST', 'sync_settings/records', postErr => {
        if (!postErr) return cb(null);
        if (postErr.status !== 400) return cb(postErr);
        patch(cb);
      }, {
        id: SETTINGS_ID,
        default_profile: id,
      });
    });
  }

  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void {
    const filter = encodeSegment(historyFilter(profileId));
    if (filter === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    const path = 'sync_history/records?filter=' + filter + '&sort=-updated&perPage=' + limit;
    this.request<PocketBaseList<PocketBaseHistory>>('GET', path, (err, list) => {
      if (err) return cb(err);
      if (!hasItems(list) || list.items.length > limit || list.items.some(item => !validHistory(item, profileId))) return cb(invalidResponse);
      const records = list.items.map(historyFromRecord).sort((a, b) => b.updatedAt - a.updatedAt);
      if (records.some(record => !isValidRecord(record))) return cb(invalidResponse);
      cb(null, records);
    });
  }

  private patchHistory(recordId: string, payload: PocketBaseHistoryPayload, cb: Callback<RecordData>): void {
    this.request<PocketBaseHistory>('PATCH', 'sync_history/records/' + encodeSegment(recordId), (err, saved) => {
      if (err) return cb(err);
      if (!validHistory(saved, payload.profile, payload.content_key) || saved.id !== recordId) return cb(invalidResponse);
      const record = historyFromRecord(saved);
      if (!isValidRecord(record)) return cb(invalidResponse);
      cb(null, record);
    }, payload);
  }

  private findHistory(profileId: string, key: string, cb: Callback<PocketBaseHistory | null>): void {
    const filter = encodeSegment(historyFilter(profileId, key));
    if (filter === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    const findPath = 'sync_history/records?filter=' + filter + '&perPage=1';
    this.request<PocketBaseList<PocketBaseHistory>>('GET', findPath, (err, list) => {
      if (err) return cb(err);
      if (!hasItems(list) || list.items.length > 1 || (list.totalPages || 0) > 1) return cb(invalidResponse);
      if (list.items.length === 0) return cb(null, null);
      const item = list.items[0];
      if (!validHistory(item, profileId, key)) return cb(invalidResponse);
      cb(null, item);
    });
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void {
    const payload = historyPayload(profileId, key, record);
    this.findHistory(profileId, key, (err, existing) => {
      if (err) return cb(err);
      if (existing) {
        this.patchHistory(existing.id, payload, cb);
        return;
      }
      this.request<PocketBaseHistory>('POST', 'sync_history/records', (postErr, saved) => {
        if (!postErr) {
          if (!validHistory(saved, profileId, key)) return cb(invalidResponse);
          const parsed = historyFromRecord(saved);
          if (!isValidRecord(parsed)) return cb(invalidResponse);
          cb(null, parsed);
          return;
        }
        if (postErr.status !== 400) return cb(postErr);
        this.findHistory(profileId, key, (retryErr, raced) => {
          if (retryErr) return cb(retryErr);
          if (!raced) return cb(postErr);
          this.patchHistory(raced.id, payload, cb);
        });
      }, payload);
    });
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>): void {
    this.findHistory(profileId, key, (err, existing) => {
      if (err) return cb(err);
      if (!existing) return cb(null);
      this.request<unknown>('DELETE', 'sync_history/records/' + encodeSegment(existing.id), deleteErr => {
        if (deleteErr && deleteErr.status === 404) return cb(null);
        cb(deleteErr);
      });
    });
  }

  cleanup(validProfileIds: string[], cb: Callback<void>, gate?: CleanupGate): void {
    const cutoff = this.now() - LIMITS.COMPLETED_RETENTION_MS;
    const toDelete: PocketBaseHistory[] = [];
    const guard: CleanupGate = gate || ((_candidate, run, done) => run(() => true, done));
    const loadPage = (page: number): void => {
      const path = 'sync_history/records?perPage=' + HISTORY_PAGE_SIZE + '&page=' + page;
      this.request<PocketBaseList<PocketBaseHistory>>('GET', path, (err, list) => {
        if (err) return cb(err);
        if (!hasItems(list) || list.items.length > HISTORY_PAGE_SIZE
          || list.items.some(item => !validHistory(item) || !isValidRecord(historyFromRecord(item)))) return cb(invalidResponse);
        const items = list.items;
        items.forEach(item => {
          const orphan = validProfileIds.indexOf(item.profile) === -1;
          const expired = item.completed === true && Date.parse(item.updated) < cutoff;
          if (orphan || expired) toDelete.push(item);
        });
        if (list.totalPages !== undefined && list.totalPages > page && items.length !== HISTORY_PAGE_SIZE) return cb(invalidResponse);
        const lastPage = list.totalPages === undefined ? items.length < HISTORY_PAGE_SIZE : page >= list.totalPages;
        if (!lastPage) {
          loadPage(page + 1);
          return;
        }
        inOrder(toDelete, (item, next) => {
          const { profile: profileId, content_key: key } = item;
          const orphan = validProfileIds.indexOf(profileId) === -1;
          const snapshot = historyFromRecord(item);
          guard({ profileId, key, updatedAt: snapshot.updatedAt, orphan }, (safe, done) => {
            const path = 'sync_history/records/' + encodeSegment(item.id);
            const removeIfUnchanged = (): void => {
              this.request<PocketBaseHistory>('GET', path, (readErr, fresh) => {
                if (readErr) return done(readErr.status === 404 ? null : readErr);
                if (!validHistory(fresh, profileId, key) || fresh.id !== item.id) return done(invalidResponse);
                const current = historyFromRecord(fresh);
                if (!isValidRecord(current)) return done(invalidResponse);
                if (!safe() || fresh.updated !== item.updated || JSON.stringify(current) !== JSON.stringify(snapshot)) return done(null);
                this.request('DELETE', path, deleteErr => done(deleteErr?.status === 404 ? null : deleteErr));
              });
            };
            if (!orphan) return removeIfUnchanged();
            this.request('GET', 'sync_profiles/records/' + encodeSegment(profileId), profileErr => {
              if (!profileErr || profileErr.status !== 404) return done(profileErr);
              removeIfUnchanged();
            });
          }, next);
        }, cb);
      });
    };
    loadPage(1);
  }

  ping(cb: Callback<void>): void {
    this.request<unknown>('GET', 'sync_profiles/records?perPage=1', err => cb(err));
  }
}
