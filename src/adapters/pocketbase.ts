import { LIMITS } from '../config';
import { httpJson } from '../http';
import type { HttpRequestOptions } from '../http';
import { favoriteFingerprint, isValidFavoriteCategory, isValidFavoriteData } from '../favoriteModel';
import { normalizeCloudRecord, recordFingerprint } from '../metadata';
import type { AdapterConfig, BackendState, Callback, CleanupGate, CompactCard, FavoriteData, FavoriteDraft, HistoryMutation, Profile, RecordData, RecordDraft, StorageAdapter } from '../types';

interface PocketBaseList<T> {
  items: T[];
  page: number;
  perPage: number;
  totalItems: number;
  totalPages: number;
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
const FAVORITE_PAGE_SIZE = 500;
interface PocketBaseFavorite {
  id: string;
  profile: string;
  category: string;
  content_key: string;
  card: CompactCard;
  device: string;
  created: string;
  updated: string;
}

interface PocketBaseFavoritePayload {
  profile: string;
  category: string;
  content_key: string;
  card: CompactCard;
  device: string;
}

function favoriteFromRecord(record: PocketBaseFavorite, profileId?: string, category?: string, key?: string): FavoriteData | null {
  if (!validId(record.id) || !validId(record.profile) || (profileId !== undefined && record.profile !== profileId)) return null;
  if (!isValidFavoriteCategory(record.category) || (category !== undefined && record.category !== category)) return null;
  if (typeof record.content_key !== 'string' || !record.content_key.trim() || (key !== undefined && record.content_key !== key)) return null;
  if (typeof record.device !== 'string') return null;
  const updatedAt = pocketDate(record.updated);
  if (!isFinite(updatedAt)) return null;
  const data: FavoriteData = {
    key: record.content_key,
    category: record.category,
    card: record.card && typeof record.card === 'object' && !Array.isArray(record.card) ? { ...record.card } : record.card,
    updatedAt,
    device: record.device,
  };
  return isValidFavoriteData(data) ? data : null;
}

const invalidResponse = { status: 0, message: 'Invalid PocketBase response' };
const staleMutation = { status: 409, message: 'Stale PocketBase mutation' };

function encodeSegment(value: string): string | null {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

function validPage<T>(list: PocketBaseList<T> | null | undefined, page: number, size: number, total?: number): list is PocketBaseList<T> {
  return !!list && typeof list === 'object' && !Array.isArray(list) && Array.isArray(list.items)
    && list.page === page && list.perPage === size && typeof list.totalItems === 'number'
    && isFinite(list.totalItems) && list.totalItems >= 0 && list.totalItems % 1 === 0
    && (total === undefined || total === list.totalItems)
    && list.totalPages === Math.ceil(list.totalItems / size) && page <= Math.max(1, list.totalPages)
    && list.items.length === Math.min(size, list.totalItems - (page - 1) * size);
}

function pocketDate(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return NaN;
  const date = new Date(0);
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  date.setUTCHours(Number(match[4]), Number(match[5]), Number(match[6]), Number(((match[7] || '') + '000').slice(0, 3)));
  return date.toISOString().slice(0, 19) === value.slice(0, 10) + 'T' + value.slice(11, 19) ? date.getTime() : NaN;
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
    createdAt: pocketDate(record.created),
  };
}

function historyFromRecord(record: PocketBaseHistory): RecordData | null {
  return normalizeCloudRecord({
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
    updatedAt: pocketDate(record.updated),
    device: record.device,
  });
}

function uniqueHistory(items: PocketBaseHistory[], ids: Record<string, boolean>, keys: Record<string, boolean>, profileId?: string): boolean {
  return items.every(item => {
    if (!validHistory(item, profileId) || !historyFromRecord(item)) return false;
    const key = JSON.stringify([item.profile, item.content_key]);
    if (ids[item.id] || keys[key]) return false;
    ids[item.id] = keys[key] = true;
    return true;
  });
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

function favoriteFilter(profileId: string, category: string, key?: string): string {
  const profile = escapeFilterValue(profileId);
  const cat = escapeFilterValue(category);
  const base = "(profile='" + profile + "'";
  if (key === undefined) return base + " && category='" + cat + "')";
  return base + " && content_key='" + escapeFilterValue(key) + "' && category='" + cat + "')";
}

function favoritePayload(profileId: string, category: string, key: string, draft: FavoriteDraft): PocketBaseFavoritePayload {
  return {
    profile: profileId,
    category,
    content_key: key,
    card: draft.card,
    device: draft.device,
  };
}

export class PocketBaseAdapter implements StorageAdapter {
  readonly initialProfileId = 'lwsdefault00001';
  readonly guardedHistory = true;
  readonly guardedFavorites = true;
  readonly emptyHistoryAuthoritative = false;
  private readonly base: string;
  private readonly key: string;

  constructor(config: AdapterConfig, private readonly http: typeof httpJson = httpJson, private readonly now: () => number = () => Date.now()) {
    this.base = config.url.replace(/\/+$/, '');
    this.key = config.key;
  }

  private request<T>(method: HttpRequestOptions['method'], path: string, cb: Callback<T>, data?: unknown, finalHistoryMutation?: boolean): void {
    const opts: HttpRequestOptions = {
      method,
      url: this.base + '/api/collections/' + path,
      headers: { 'X-Sync-Key': this.key },
    };
    if (data !== undefined) opts.data = data;
    if (finalHistoryMutation) opts.finalHistoryMutation = true;
    this.http<T>(opts, cb);
  }

  getState(cb: Callback<BackendState>): void {
    const profiles: Profile[] = [];
    const seen: Record<string, boolean> = Object.create(null);
    let total: number | undefined;
    const loadPage = (page: number): void => {
      const path = 'sync_profiles/records?perPage=' + PROFILE_PAGE_SIZE + '&sort=created&page=' + page;
      this.request<PocketBaseList<PocketBaseProfile>>('GET', path, (err, list) => {
        if (err) return cb(err);
        if (!validPage(list, page, PROFILE_PAGE_SIZE, total)) return cb(invalidResponse);
        total = list.totalItems;
        const items = list.items;
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (!item || typeof item !== 'object' || Array.isArray(item) || !validId(item.id) || seen[item.id]
            || typeof item.name !== 'string' || typeof item.avatar !== 'string'
            || !isFinite(pocketDate(item.created))) return cb(invalidResponse);
          seen[item.id] = true;
          profiles.push(profileFromRecord(item));
        }
        if (page < list.totalPages) {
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
          if (defaultProfileId && profiles.length === 0) return cb(invalidResponse);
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

  createInitialProfile(profile: Profile, cb: Callback<void>): void {
    this.request('POST', 'sync_profiles/records', err => cb(err?.status === 400 ? null : err), {
      id: profile.id, name: profile.name, avatar: profile.avatar,
    });
  }

  renameProfile(profile: Profile, cb: Callback<void>): void {
    const guard = { createdAt: profile.createdAt, current: () => true, applied: () => {} };
    this.checkProfile(profile.id, guard, err => {
      if (err) return cb(err);
      this.request('PATCH', 'sync_profiles/records/' + profile.id, patchErr => cb(patchErr), { name: profile.name });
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
      if (!validPage(list, 1, limit) || !uniqueHistory(list.items, Object.create(null), Object.create(null), profileId)) return cb(invalidResponse);
      const records = list.items.map(item => historyFromRecord(item)!).sort((a, b) => b.updatedAt - a.updatedAt);
      cb(null, records);
    });
  }

  private patchHistory(recordId: string, payload: PocketBaseHistoryPayload, cb: Callback<RecordData>, guard?: HistoryMutation): void {
    if (guard && !guard.current()) return cb(staleMutation);
    this.request<PocketBaseHistory>('PATCH', 'sync_history/records/' + encodeSegment(recordId), (err, saved) => {
      if (err) return cb(err);
      if (guard) guard.applied();
      if (!validHistory(saved, payload.profile, payload.content_key) || saved.id !== recordId) return cb(invalidResponse);
      const record = historyFromRecord(saved);
      if (!record) return cb(invalidResponse);
      cb(null, record);
    }, payload, !!guard);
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
      if (!validPage(list, 1, 1) || list.totalItems > 1) return cb(invalidResponse);
      if (list.items.length === 0) return cb(null, null);
      const item = list.items[0];
      if (!validHistory(item, profileId, key) || !historyFromRecord(item)) return cb(invalidResponse);
      cb(null, item);
    });
  }

  private checkProfile(profileId: string, guard: HistoryMutation | undefined, cb: Callback<void>): void {
    if (!guard) return cb(null);
    if (!guard.current() || !validId(profileId)) return cb(staleMutation);
    this.request<PocketBaseProfile>('GET', 'sync_profiles/records/' + profileId, (err, row) => {
      if (err) return cb(err);
      if (!guard.current() || row?.id !== profileId || pocketDate(row.created) !== guard.createdAt) return cb(staleMutation);
      cb(null);
    });
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>, guard?: HistoryMutation): void {
    const payload = historyPayload(profileId, key, record);
    if (guard && !guard.current()) return cb(staleMutation);
    const sent = recordFingerprint(record);
    const finishDecision = (existing: PocketBaseHistory | null, decision: 'send' | 'applied' | 'superseded' | 'blocked',
      done: () => void): void => {
      if (decision === 'blocked') return cb(staleMutation);
      if (decision === 'applied' || decision === 'superseded') {
        const current = existing ? historyFromRecord(existing) : null;
        if (!current) return cb(staleMutation);
        if (decision === 'applied' && guard) guard.applied();
        return cb(null, current);
      }
      done();
    };
    const decide = (existing: PocketBaseHistory | null, decideThen: (decision: 'send' | 'applied' | 'superseded' | 'blocked') => void): void => {
      if (!guard) return decideThen('send');
      const current = existing ? historyFromRecord(existing) : null;
      if (existing && !current) return cb(invalidResponse);
      const version = existing && current ? JSON.stringify([existing.id, existing.updated, recordFingerprint(current)]) : 'absent';
      let decision: 'send' | 'applied' | 'superseded' | 'blocked' = 'send';
      try { decision = guard.preparePut ? guard.preparePut(version, sent) : 'send'; }
      catch { decision = 'blocked'; }
      decideThen(decision);
    };
    this.findHistory(profileId, key, (err, found) => {
      if (err) return cb(err);
      const existing = found || null;
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        decide(existing, decision => finishDecision(existing, decision, () => {
          if (guard && !guard.current()) return cb(staleMutation);
          if (existing) return this.patchHistory(existing.id, payload, cb, guard);
          this.request<PocketBaseHistory>('POST', 'sync_history/records', (postErr, saved) => {
            if (!postErr) {
              if (guard) guard.applied();
              if (!validHistory(saved, profileId, key)) return cb(invalidResponse);
              const parsed = historyFromRecord(saved);
              if (!parsed) return cb(invalidResponse);
              return cb(null, parsed);
            }
            if (postErr.status !== 400) return cb(postErr);
            if (guard && !guard.current()) return cb(staleMutation);
            this.findHistory(profileId, key, (retryErr, raced) => {
              if (retryErr) return cb(retryErr);
              if (!raced) return cb(postErr);
              decide(raced, raceDecision => finishDecision(raced, raceDecision, () => {
                if (guard && !guard.current()) return cb(staleMutation);
                this.patchHistory(raced.id, payload, cb, guard);
              }));
            });
          }, payload, !!guard);
        }));
      });
    });
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void {
    if (guard && !guard.current()) return cb(staleMutation);
    this.findHistory(profileId, key, (err, existing) => {
      if (err) return cb(err);
      // List rules may mask an existing record with an empty 200 page.
      if (!existing) return cb(guard ? invalidResponse : null);
      const path = 'sync_history/records/' + encodeSegment(existing.id);
      const remove = (): void => this.request<unknown>('DELETE', path, deleteErr => {
        cb(!guard && deleteErr?.status === 404 ? null : deleteErr);
      }, undefined, !!guard);
      if (!guard) return remove();
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        if (!guard.current()) return cb(staleMutation);
        this.request<PocketBaseHistory>('GET', path, (readErr, fresh) => {
          if (readErr) return cb(readErr);
          if (!guard.current()) return cb(staleMutation);
          if (!validHistory(fresh, profileId, key) || fresh.id !== existing.id) return cb(invalidResponse);
          const current = historyFromRecord(fresh);
          if (!current) return cb(invalidResponse);
          const decision = guard.prepareDelete!(JSON.stringify([fresh.id, fresh.updated, current]));
          if (decision === 'superseded') return cb(null);
          if (decision !== 'send' || !guard.current()) return cb(staleMutation);
          remove();
        });
      });
    });
  }

  listFavorites(profileId: string, limit: number, cb: Callback<FavoriteData[]>): void {
    // Listing all profile favorites uses a profile-only filter; category filter is added per find.
    const listFilter = encodeSegment("(profile='" + escapeFilterValue(profileId) + "')");
    if (listFilter === null) return cb({ status: 0, message: 'Invalid PocketBase path' });
    const path = 'sync_favorites/records?filter=' + listFilter + '&sort=-updated&perPage=' + limit;
    this.request<PocketBaseList<PocketBaseFavorite>>('GET', path, (err, list) => {
      if (err) return cb(err);
      if (!validPage(list, 1, limit)) return cb(invalidResponse);
      const ids: Record<string, boolean> = Object.create(null);
      const keys: Record<string, boolean> = Object.create(null);
      const records: FavoriteData[] = [];
      for (let i = 0; i < list.items.length; i += 1) {
        const item = list.items[i];
        const record = item ? favoriteFromRecord(item, profileId) : null;
        if (!item || !record) return cb(invalidResponse);
        const token = JSON.stringify([item.profile, item.category, item.content_key]);
        if (ids[item.id] || keys[token]) return cb(invalidResponse);
        ids[item.id] = keys[token] = true;
        records.push(record);
      }
      cb(null, records.sort((a, b) => b.updatedAt - a.updatedAt));
    });
  }

  private findFavorite(profileId: string, category: string, key: string, cb: Callback<PocketBaseFavorite | null>): void {
    const filter = encodeSegment(favoriteFilter(profileId, category, key));
    if (filter === null) return cb({ status: 0, message: 'Invalid PocketBase path' });
    const path = 'sync_favorites/records?filter=' + filter + '&perPage=1';
    this.request<PocketBaseList<PocketBaseFavorite>>('GET', path, (err, list) => {
      if (err) return cb(err);
      if (!validPage(list, 1, 1) || list.totalItems > 1) return cb(invalidResponse);
      if (list.items.length === 0) return cb(null, null);
      const item = list.items[0];
      if (!item || !favoriteFromRecord(item, profileId, category, key)) return cb(invalidResponse);
      cb(null, item);
    });
  }

  private patchFavorite(recordId: string, payload: PocketBaseFavoritePayload, cb: Callback<FavoriteData>, guard?: HistoryMutation): void {
    if (guard && !guard.current()) return cb(staleMutation);
    this.request<PocketBaseFavorite>('PATCH', 'sync_favorites/records/' + encodeSegment(recordId), (err, saved) => {
      if (err) return cb(err);
      if (guard) guard.applied();
      if (!saved || saved.id !== recordId) return cb(invalidResponse);
      const parsed = favoriteFromRecord(saved, payload.profile, payload.category, payload.content_key);
      if (!parsed) return cb(invalidResponse);
      cb(null, parsed);
    }, payload, !!guard);
  }

  putFavorite(profileId: string, category: string, key: string, draft: FavoriteDraft, cb: Callback<FavoriteData>, guard?: HistoryMutation): void {
    if (!isValidFavoriteCategory(category) || String(draft.card.id) !== key) return cb(staleMutation);
    const payload = favoritePayload(profileId, category, key, draft);
    if (guard && !guard.current()) return cb(staleMutation);
    const sent = favoriteFingerprint(draft);
    const decide = (existing: PocketBaseFavorite | null, decideThen: (decision: 'send' | 'applied' | 'superseded' | 'blocked') => void): void => {
      if (!guard) return decideThen('send');
      const current = existing ? favoriteFromRecord(existing, profileId, category, key) : null;
      if (existing && !current) return cb(invalidResponse);
      const version = existing && current ? JSON.stringify([existing.id, existing.updated, favoriteFingerprint(current)]) : 'absent';
      let decision: 'send' | 'applied' | 'superseded' | 'blocked' = 'send';
      try { decision = guard.preparePut ? guard.preparePut(version, sent) : 'send'; }
      catch { decision = 'blocked'; }
      decideThen(decision);
    };
    const finishDecision = (existing: PocketBaseFavorite | null, decision: 'send' | 'applied' | 'superseded' | 'blocked', done: () => void): void => {
      if (decision === 'blocked') return cb(staleMutation);
      if (decision === 'applied' || decision === 'superseded') {
        const current = existing ? favoriteFromRecord(existing, profileId, category, key) : null;
        if (!current) return cb(staleMutation);
        if (decision === 'applied' && guard) guard.applied();
        return cb(null, current);
      }
      done();
    };
    this.findFavorite(profileId, category, key, (err, found) => {
      if (err) return cb(err);
      const existing = found || null;
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        decide(existing, decision => finishDecision(existing, decision, () => {
          if (guard && !guard.current()) return cb(staleMutation);
          if (existing) return this.patchFavorite(existing.id, payload, cb, guard);
          this.request<PocketBaseFavorite>('POST', 'sync_favorites/records', (postErr, saved) => {
            if (!postErr) {
              if (guard) guard.applied();
              const parsed = saved ? favoriteFromRecord(saved, profileId, category, key) : null;
              if (!parsed) return cb(invalidResponse);
              return cb(null, parsed);
            }
            if (postErr.status !== 400) return cb(postErr);
            if (guard && !guard.current()) return cb(staleMutation);
            this.findFavorite(profileId, category, key, (retryErr, raced) => {
              if (retryErr) return cb(retryErr);
              if (!raced) return cb(postErr);
              decide(raced, raceDecision => finishDecision(raced, raceDecision, () => {
                if (guard && !guard.current()) return cb(staleMutation);
                this.patchFavorite(raced.id, payload, cb, guard);
              }));
            });
          }, payload, !!guard);
        }));
      });
    });
  }

  deleteFavorite(profileId: string, category: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void {
    if (!isValidFavoriteCategory(category)) return cb(staleMutation);
    if (guard && !guard.current()) return cb(staleMutation);
    this.findFavorite(profileId, category, key, (err, existing) => {
      if (err) return cb(err);
      if (!existing) {
        if (!guard) return cb(null);
        return this.checkProfile(profileId, guard, profileErr => cb(profileErr));
      }
      const path = 'sync_favorites/records/' + encodeSegment(existing.id);
      const remove = (): void => this.request<unknown>('DELETE', path, deleteErr => {
        cb(deleteErr?.status === 404 ? null : deleteErr);
      }, undefined, !!guard);
      if (!guard) return remove();
      this.checkProfile(profileId, guard, profileErr => {
        if (profileErr) return cb(profileErr);
        if (!guard.current()) return cb(staleMutation);
        this.request<PocketBaseFavorite>('GET', path, (readErr, fresh) => {
          if (readErr) return cb(readErr);
          if (!guard.current()) return cb(staleMutation);
          if (!fresh || fresh.id !== existing.id) return cb(invalidResponse);
          const current = favoriteFromRecord(fresh, profileId, category, key);
          if (!current) return cb(invalidResponse);
          const decision = guard.prepareDelete
            ? guard.prepareDelete(JSON.stringify([fresh.id, fresh.updated, favoriteFingerprint(current)]))
            : 'send';
          if (decision === 'superseded') return cb(null);
          if (decision !== 'send' || !guard.current()) return cb(staleMutation);
          remove();
        });
      });
    });
  }

  cleanup(validProfileIds: string[], cb: Callback<void>, gate?: CleanupGate): void {
    const cutoff = this.now() - LIMITS.COMPLETED_RETENTION_MS;
    const toDelete: PocketBaseHistory[] = [];
    const ids: Record<string, boolean> = Object.create(null);
    const keys: Record<string, boolean> = Object.create(null);
    let total: number | undefined;
    const guard: CleanupGate = gate || ((_candidate, run, done) => run(() => true, done));
    const loadPage = (page: number): void => {
      const path = 'sync_history/records?perPage=' + HISTORY_PAGE_SIZE + '&page=' + page;
      this.request<PocketBaseList<PocketBaseHistory>>('GET', path, (err, list) => {
        if (err) return cb(err);
        if (!validPage(list, page, HISTORY_PAGE_SIZE, total) || !uniqueHistory(list.items, ids, keys)) return cb(invalidResponse);
        total = list.totalItems;
        const items = list.items;
        items.forEach(item => {
          const orphan = validProfileIds.indexOf(item.profile) === -1;
          const expired = item.completed === true && pocketDate(item.updated) < cutoff;
          if (orphan || expired) toDelete.push(item);
        });
        if (page < list.totalPages) {
          loadPage(page + 1);
          return;
        }
        inOrder(toDelete, (item, next) => {
          const { profile: profileId, content_key: key } = item;
          const orphan = validProfileIds.indexOf(profileId) === -1;
          const snapshot = historyFromRecord(item)!;
          guard({ profileId, key, updatedAt: snapshot.updatedAt, orphan }, (safe, done) => {
            const path = 'sync_history/records/' + encodeSegment(item.id);
            const removeIfUnchanged = (): void => {
              this.request<PocketBaseHistory>('GET', path, (readErr, fresh) => {
                if (readErr) return done(readErr.status === 404 ? null : readErr);
                if (!validHistory(fresh, profileId, key) || fresh.id !== item.id) return done(invalidResponse);
                const current = historyFromRecord(fresh);
                if (!current) return done(invalidResponse);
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
        }, (historyErr) => {
          if (historyErr) return cb(historyErr);
          this.cleanupFavorites(validProfileIds, cb);
        });
      });
    };
    loadPage(1);
  }

  private cleanupFavorites(validProfileIds: string[], cb: Callback<void>): void {
    const toDelete: PocketBaseFavorite[] = [];
    let total: number | undefined;
    const loadPage = (page: number): void => {
      const path = 'sync_favorites/records?perPage=' + FAVORITE_PAGE_SIZE + '&page=' + page;
      this.request<PocketBaseList<PocketBaseFavorite>>('GET', path, (err, list) => {
        if (err) return cb(null);
        if (!validPage(list, page, FAVORITE_PAGE_SIZE, total)) return cb(invalidResponse);
        total = list.totalItems;
        list.items.forEach(item => {
          if (item && typeof item.profile === 'string' && validProfileIds.indexOf(item.profile) === -1) toDelete.push(item);
        });
        if (page < list.totalPages) return loadPage(page + 1);
        inOrder(toDelete, (item, next) => {
          const path = 'sync_favorites/records/' + encodeSegment(item.id);
          this.request('DELETE', path, deleteErr => next(deleteErr?.status === 404 ? null : deleteErr));
        }, cb);
      });
    };
    loadPage(1);
  }

  ping(cb: Callback<void>): void {
    this.request<unknown>('GET', 'sync_profiles/records?perPage=1', err => cb(err));
  }
}
