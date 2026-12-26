import { LIMITS } from '../config';
import { httpJson } from '../http';
import type { HttpRequestOptions } from '../http';
import type { AdapterConfig, BackendState, Callback, CompactCard, Profile, RecordData, RecordDraft, StorageAdapter } from '../types';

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

function encodeSegment(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

function hasItems<T>(list: PocketBaseList<T> | null | undefined): list is PocketBaseList<T> {
  return !!list && typeof list === 'object' && !Array.isArray(list) && Array.isArray(list.items);
}

function itemsOf<T>(list: PocketBaseList<T> | null | undefined): T[] {
  return list && Array.isArray(list.items) ? list.items : [];
}

function inOrder(items: string[], visit: (item: string, next: Callback<void>) => void, cb: Callback<void>): void {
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
    updatedAt: Date.parse(record.updated) || 0,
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
    const loadPage = (page: number): void => {
      const path = 'sync_profiles/records?perPage=' + PROFILE_PAGE_SIZE + '&sort=created&page=' + page;
      this.request<PocketBaseList<PocketBaseProfile>>('GET', path, (err, list) => {
        if (err) return cb(err);
        const items = itemsOf(list);
        items.forEach(item => profiles.push(profileFromRecord(item)));
        const totalPages = list && typeof list.totalPages === 'number' ? list.totalPages : 0;
        const lastPage = items.length < PROFILE_PAGE_SIZE || (totalPages > 0 && page >= totalPages);
        if (!lastPage) {
          loadPage(page + 1);
          return;
        }
        this.request<PocketBaseSettings>('GET', 'sync_settings/records/' + SETTINGS_ID, (settingsErr, settings) => {
          if (settingsErr && settingsErr.status === 404) return cb(null, { profiles, defaultProfileId: null });
          if (settingsErr) return cb(settingsErr);
          const value = settings ? settings.default_profile : null;
          const defaultProfileId = typeof value === 'string' && value.length > 0 ? value : null;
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
      if (!hasItems(list)) return cb({ status: 0, message: 'Invalid PocketBase response' });
      const records = itemsOf(list).map(historyFromRecord).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
      cb(null, records);
    });
  }

  private patchHistory(recordId: string, payload: PocketBaseHistoryPayload, cb: Callback<RecordData>): void {
    this.request<PocketBaseHistory>('PATCH', 'sync_history/records/' + recordId, (err, saved) => {
      if (err) return cb(err);
      if (!saved) return cb({ status: 0, message: 'Invalid PocketBase response' });
      cb(null, historyFromRecord(saved));
    }, payload);
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void {
    const filter = encodeSegment(historyFilter(profileId, key));
    if (filter === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    const payload = historyPayload(profileId, key, record);
    const findPath = 'sync_history/records?filter=' + filter + '&perPage=1';
    this.request<PocketBaseList<PocketBaseHistory>>('GET', findPath, (err, list) => {
      if (err) return cb(err);
      if (!hasItems(list)) return cb({ status: 0, message: 'Invalid PocketBase response' });
      const existing = itemsOf(list)[0];
      if (existing) {
        this.patchHistory(existing.id, payload, cb);
        return;
      }
      this.request<PocketBaseHistory>('POST', 'sync_history/records', (postErr, saved) => {
        if (!postErr) {
          if (!saved) return cb({ status: 0, message: 'Invalid PocketBase response' });
          cb(null, historyFromRecord(saved));
          return;
        }
        if (postErr.status !== 400) return cb(postErr);
        this.request<PocketBaseList<PocketBaseHistory>>('GET', findPath, (retryErr, retryList) => {
          if (retryErr) return cb(retryErr);
          const raced = itemsOf(retryList)[0];
          if (!raced) return cb(postErr);
          this.patchHistory(raced.id, payload, cb);
        });
      }, payload);
    });
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>): void {
    const filter = encodeSegment(historyFilter(profileId, key));
    if (filter === null) {
      cb({ status: 0, message: 'Invalid PocketBase path' });
      return;
    }
    const findPath = 'sync_history/records?filter=' + filter + '&perPage=1';
    this.request<PocketBaseList<PocketBaseHistory>>('GET', findPath, (err, list) => {
      if (err) return cb(err);
      if (!hasItems(list)) return cb({ status: 0, message: 'Invalid PocketBase response' });
      const existing = itemsOf(list)[0];
      if (!existing) return cb(null);
      this.request<unknown>('DELETE', 'sync_history/records/' + existing.id, deleteErr => {
        if (deleteErr && deleteErr.status === 404) return cb(null);
        cb(deleteErr);
      });
    });
  }

  cleanup(validProfileIds: string[], cb: Callback<void>): void {
    const cutoff = this.now() - LIMITS.COMPLETED_RETENTION_MS;
    const toDelete: string[] = [];
    const loadPage = (page: number): void => {
      const path = 'sync_history/records?perPage=' + HISTORY_PAGE_SIZE + '&page=' + page;
      this.request<PocketBaseList<PocketBaseHistory>>('GET', path, (err, list) => {
        if (err) return cb(err);
        const items = itemsOf(list);
        items.forEach(item => {
          const orphan = validProfileIds.indexOf(item.profile) === -1;
          const expired = item.completed === true && Date.parse(item.updated) < cutoff;
          if (orphan || expired) toDelete.push(item.id);
        });
        const totalPages = list && typeof list.totalPages === 'number' ? list.totalPages : 0;
        const lastPage = items.length < HISTORY_PAGE_SIZE || (totalPages > 0 && page >= totalPages);
        if (!lastPage) {
          loadPage(page + 1);
          return;
        }
        inOrder(toDelete, (id, next) => {
          this.request<unknown>('DELETE', 'sync_history/records/' + id, deleteErr => next(deleteErr));
        }, cb);
      });
    };
    loadPage(1);
  }

  ping(cb: Callback<void>): void {
    this.request<unknown>('GET', 'sync_profiles/records?perPage=1', err => cb(err));
  }
}
