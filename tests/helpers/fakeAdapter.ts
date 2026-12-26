import { favoriteEntryKey, favoriteFingerprint, isValidFavoriteData } from '../../src/favoriteModel';
import type { BackendState, Callback, CleanupGate, FavoriteData, FavoriteDraft, HistoryMutation, HttpError, Profile, RecordData, RecordDraft, StorageAdapter } from '../../src/types';

function cloneProfile(profile: Profile): Profile {
  return { ...profile };
}

function cloneRecord(record: RecordData): RecordData {
  return { ...record, card: record.card ? { ...record.card } : null };
}

function cloneFavorite(record: FavoriteData): FavoriteData {
  return { ...record, card: { ...record.card } };
}

export class FakeAdapter implements StorageAdapter {
  readonly initialProfileId = 'main';
  readonly guardedFavorites = true;
  profiles: Record<string, Profile> = {};
  history: Record<string, Record<string, RecordData>> = {};
  favorites: Record<string, Record<string, FavoriteData>> = {};
  defaultProfileId: string | null = null;
  serverNow = 10000;
  nextError: HttpError | null = null;
  private injected: Record<string, HttpError> = {};

  injectError(method: string, error: HttpError): void {
    this.injected[method] = error;
  }

  private fail<T>(method: string, cb: Callback<T>): boolean {
    const injected = this.injected[method] || null;
    if (injected) {
      delete this.injected[method];
      cb(injected);
      return true;
    }
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      cb(error);
      return true;
    }
    return false;
  }

  seedProfile(profile: Profile): void {
    this.profiles[profile.id] = cloneProfile(profile);
  }

  seedRecord(profileId: string, record: RecordData): void {
    if (!this.history[profileId]) this.history[profileId] = {};
    this.history[profileId][record.key] = cloneRecord(record);
  }

  seedFavorite(profileId: string, favorite: FavoriteData): void {
    if (!this.favorites[profileId]) this.favorites[profileId] = {};
    this.favorites[profileId][favoriteEntryKey(favorite.category, favorite.key)] = cloneFavorite(favorite);
  }

  setDefaultRaw(id: string | null): void {
    this.defaultProfileId = id;
  }

  getState(cb: Callback<BackendState>): void {
    if (this.fail('getState', cb)) return;
    const profiles = Object.keys(this.profiles).map(id => cloneProfile(this.profiles[id]));
    cb(null, { profiles, defaultProfileId: this.defaultProfileId });
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    if (this.fail('putProfile', cb)) return;
    this.profiles[profile.id] = cloneProfile(profile);
    cb(null);
  }

  deleteProfile(id: string, cb: Callback<void>): void {
    if (this.fail('deleteProfile', cb)) return;
    delete this.profiles[id];
    delete this.history[id];
    delete this.favorites[id];
    cb(null);
  }

  setDefault(id: string, cb: Callback<void>): void {
    if (this.fail('setDefault', cb)) return;
    this.defaultProfileId = id;
    cb(null);
  }

  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void {
    if (this.fail('listHistory', cb)) return;
    const bucket = this.history[profileId] || {};
    const records = Object.keys(bucket)
      .map(key => cloneRecord(bucket[key]))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
    cb(null, records);
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void {
    if (this.fail('putRecord', cb)) return;
    if (!this.history[profileId]) this.history[profileId] = {};
    const saved: RecordData = { ...record, key, updatedAt: this.serverNow++ };
    this.history[profileId][key] = cloneRecord(saved);
    cb(null, cloneRecord(saved));
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>): void {
    if (this.fail('deleteRecord', cb)) return;
    if (this.history[profileId]) delete this.history[profileId][key];
    cb(null);
  }

  listFavorites(profileId: string, limit: number, cb: Callback<FavoriteData[]>): void {
    if (this.fail('listFavorites', cb)) return;
    const bucket = this.favorites[profileId] || {};
    const records = Object.keys(bucket)
      .map(key => cloneFavorite(bucket[key]))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
    cb(null, records);
  }

  putFavorite(profileId: string, category: string, key: string, draft: FavoriteDraft, cb: Callback<FavoriteData>,
    guard?: HistoryMutation): void {
    if (this.fail('putFavorite', cb)) return;
    const id = favoriteEntryKey(draft.category, key);
    if (!this.favorites[profileId]) this.favorites[profileId] = {};
    const existing = this.favorites[profileId][id] || null;
    if (guard) {
      if (!guard.current()) return cb({ status: 409, message: 'Stale mutation' });
      const version = existing ? JSON.stringify([favoriteFingerprint(existing), existing.updatedAt]) : 'absent';
      let decision: 'send' | 'applied' | 'superseded' | 'blocked' = 'send';
      try { decision = guard.preparePut ? guard.preparePut(version, favoriteFingerprint(draft)) : 'send'; }
      catch { decision = 'blocked'; }
      if (decision === 'blocked') return cb({ status: 409, message: 'Stale mutation' });
      if (decision === 'applied' || decision === 'superseded') {
        if (!existing) return cb({ status: 409, message: 'Stale mutation' });
        if (decision === 'applied') guard.applied();
        return cb(null, cloneFavorite(existing));
      }
    }
    const saved: FavoriteData = { ...draft, category: draft.category, key, updatedAt: this.serverNow++ };
    if (!isValidFavoriteData(saved)) return cb({ status: 0, message: 'Invalid favorite' });
    this.favorites[profileId][id] = cloneFavorite(saved);
    if (guard) guard.applied();
    cb(null, cloneFavorite(saved));
  }

  deleteFavorite(profileId: string, category: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void {
    if (this.fail('deleteFavorite', cb)) return;
    const id = favoriteEntryKey(category as FavoriteData['category'], key);
    const existing = this.favorites[profileId]?.[id] || null;
    if (!existing) return cb(null);
    if (guard) {
      if (!guard.current()) return cb({ status: 409, message: 'Stale mutation' });
      let decision: 'send' | 'superseded' | 'blocked' = 'send';
      try { decision = guard.prepareDelete ? guard.prepareDelete(JSON.stringify([existing, existing.updatedAt])) : 'send'; }
      catch { decision = 'blocked'; }
      if (decision === 'blocked') return cb({ status: 409, message: 'Stale mutation' });
      if (decision === 'superseded') return cb(null);
    }
    delete this.favorites[profileId][id];
    cb(null);
  }

  cleanup(validProfileIds: string[], cb: Callback<void>, _gate?: CleanupGate): void {
    if (this.fail('cleanup', cb)) return;
    const historyIds = Object.keys(this.history);
    for (let index = 0; index < historyIds.length; index += 1) {
      if (validProfileIds.indexOf(historyIds[index]) === -1) delete this.history[historyIds[index]];
    }
    const favoriteIds = Object.keys(this.favorites);
    for (let index = 0; index < favoriteIds.length; index += 1) {
      if (validProfileIds.indexOf(favoriteIds[index]) === -1) delete this.favorites[favoriteIds[index]];
    }
    cb(null);
  }

  ping(cb: Callback<void>): void {
    if (this.fail('ping', cb)) return;
    cb(null);
  }
}
