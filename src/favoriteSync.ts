import { isEnabled, LIMITS } from './config';
import type { Deletions, DeletionEntry, DeletionIntent } from './deletions';
import { applyProfileFavorites } from './favoriteApply';
import { FAVORITE_CATEGORIES, favoriteCardFromEvent, favoriteEntryKey, favoriteFingerprint, isValidFavoriteCategory, isValidFavoriteData } from './favoriteModel';
import type { FavoriteMirror, FavoriteMirrorRecord } from './favoriteStore';
import { FavoriteMirror as Mirror, favoriteInitializedKey } from './favoriteStore';
import { t } from './i18n';
import { log } from './log';
import type { Outbox, OutboxEntry } from './outbox';
import type { ProfileManager } from './profiles';
import { connectionFingerprint } from './space';
import type { Callback, CompactCard, FavoriteCategory, FavoriteData, FavoriteDraft, HistoryMutation, KeyValueStore, PluginConfig, StorageAdapter } from './types';

export interface FavoritesSyncDeps {
  adapter: StorageAdapter;
  profiles: ProfileManager;
  store: KeyValueStore;
  getConfig: () => PluginConfig;
  getSpace?: () => string;
  favoriteOutboxForSpace: (space: string) => Outbox;
  favoriteDeletionsForSpace: (space: string) => Deletions;
  getDeviceId?: () => string;
  mirrorFor?: (profileId: string) => FavoriteMirror;
  isSelectOpen?: () => boolean;
  notify: (msg: string) => void;
  onChange?: () => void;
  onProfileCleaned?: (profileId: string) => void;
  revokePublish?: (profileId: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

function defaultSetTimer(fn: () => void, ms: number): number {
  if (typeof window !== 'undefined' && typeof window.setInterval === 'function') return window.setInterval(fn, ms);
  return (setInterval as unknown as (fn: () => void, ms: number) => number)(fn, ms);
}

function defaultClearTimer(id: number): void {
  if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') window.clearInterval(id);
  else clearInterval(id);
}

function splitEntryKey(entryKey: string): { category: FavoriteCategory; key: string } | null {
  const index = entryKey.indexOf('|');
  if (index <= 0) return null;
  const category = entryKey.slice(0, index);
  const key = entryKey.slice(index + 1);
  if (!key || !isValidFavoriteCategory(category)) return null;
  return { category, key };
}

export class FavoritesSync {
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => number;
  private readonly clearTimer: (id: number) => void;
  private running = false;
  private timerId: number | null = null;
  private retryTimerId: number | null = null;
  private pulling = false;
  private lastPullAt: number | null = null;
  private stopVersion = 0;
  private readErrorNotified = false;
  private saveErrorNotified = false;
  private deleteErrorNotified = false;
  private pendingProjection = false;
  private loadedFor: Record<string, boolean | undefined> = {};
  private readonly localWrites: Record<string, number | undefined> = {};
  private readonly tombstones: Record<string, number | undefined> = {};
  private mutationSeq = 0;
  private readonly slots: Record<string, number | undefined> = {};
  private readonly uncertainUntil: Record<string, number | undefined> = {};

  constructor(private readonly deps: FavoritesSyncDeps) {
    this.now = deps.now || Date.now;
    this.setTimer = deps.setTimer || defaultSetTimer;
    this.clearTimer = deps.clearTimer || defaultClearTimer;
  }

  start(): void {
    this.applyConfig();
  }

  stop(): void {
    this.running = false;
    this.stopVersion += 1;
    this.pulling = false;
    this.pendingProjection = false;
    this.readErrorNotified = false;
    this.stopTimer();
    if (this.retryTimerId !== null) {
      this.clearTimer(this.retryTimerId);
      this.retryTimerId = null;
    }
  }

  applyConfig(): void {
    this.stopTimer();
    if (!isEnabled(this.deps.getConfig())) {
      this.running = false;
      return;
    }
    this.running = true;
    this.refresh(true);
    const self = this;
    this.timerId = this.setTimer(function () { self.refresh(true); }, LIMITS.PULL_INTERVAL_MS);
  }

  refresh(force?: boolean): void {
    const deps = this.deps;
    if (!this.running || !isEnabled(deps.getConfig()) || this.pulling) return;
    const now = this.now();
    if (!force && this.lastPullAt !== null && now - this.lastPullAt < LIMITS.THROTTLE_MS) return;
    this.lastPullAt = now;
    this.pulling = true;
    const version = this.stopVersion;
    const finish = (): void => {
      if (version === this.stopVersion) this.pulling = false;
    };
    try {
      deps.profiles.load((err, result) => {
        if (version !== this.stopVersion) return;
        if (err || !result) {
          finish();
          return;
        }
        if (!isEnabled(deps.getConfig())) { finish(); return; }
        const activeId = deps.profiles.getActiveId();
        const profileIds = deps.profiles.getProfiles().map(profile => profile.id);
        result.removedIds.forEach(id => this.cleanupLocalProfile(id));
        if (result.deletedActiveId !== null && profileIds.indexOf(result.deletedActiveId) === -1) {
          this.cleanupLocalProfile(result.deletedActiveId);
        }
        this.flushDeletions(() => this.flushOutbox(() => {
          if (version !== this.stopVersion) return;
          this.pullFavorites(activeId, version, finish);
        }));
      });
    } catch (error) {
      log('Warning: favorites refresh failed', error);
      finish();
    }
  }

  addFavorite(profileId: string, category: FavoriteCategory, card: CompactCard, originSpace?: string): void {
    if (typeof profileId !== 'string' || !profileId || !isValidFavoriteCategory(category)) return;
    if (typeof card.id !== 'string' && typeof card.id !== 'number') return;
    const key = String(card.id);
    if (!key) return;
    const space = this.space();
    if (originSpace !== undefined && originSpace !== space) return;
    if (!isEnabled(this.deps.getConfig())) return;
    const draft: FavoriteDraft = { key, category, card: { ...card, id: card.id }, device: this.deviceId() };
    const entryKey = favoriteEntryKey(category, key);
    const updatedAt = this.now();
    try {
      this.deletions(space).remove(profileId, entryKey, space);
      this.outbox(space).put(profileId, entryKey, draft as unknown as OutboxEntry['record']);
      this.mirrorFor(profileId).put({ ...draft, updatedAt, pending: true });
    } catch (error) {
      log('Warning: favorite intent could not be stored', error);
      return;
    }
    this.mutationSeq += 1;
    this.localWrites[this.token(space, profileId, entryKey)] = this.mutationSeq;
    this.loadedFor[profileId] = true;
    if (profileId === this.deps.profiles.getActiveId()) this.project(profileId);
    if (this.deps.onChange) this.deps.onChange();
    this.flushDeletions(() => this.flushOutbox());
  }

  removeFavorite(profileId: string, category: FavoriteCategory, card: CompactCard, originSpace?: string): void {
    if (typeof profileId !== 'string' || !profileId || !isValidFavoriteCategory(category)) return;
    if (typeof card.id !== 'string' && typeof card.id !== 'number') return;
    const key = String(card.id);
    if (!key) return;
    const space = this.space();
    if (originSpace !== undefined && originSpace !== space) return;
    if (!isEnabled(this.deps.getConfig())) return;
    const entryKey = favoriteEntryKey(category, key);
    try {
      this.outbox(space).remove(profileId, entryKey);
      if (!this.deletions(space).has(profileId, entryKey, space)) {
        this.deletions(space).add(profileId, entryKey, space);
      }
      this.mirrorFor(profileId).remove(entryKey);
    } catch (error) {
      log('Warning: favorite deletion intent could not be stored', error);
      return;
    }
    this.mutationSeq += 1;
    this.tombstones[this.token(space, profileId, entryKey)] = this.mutationSeq;
    this.loadedFor[profileId] = true;
    if (profileId === this.deps.profiles.getActiveId()) this.project(profileId);
    if (this.deps.onChange) this.deps.onChange();
    this.flushDeletions();
  }

  cleanupLocalProfile(profileId: string): void {
    if (typeof profileId !== 'string' || !profileId) return;
    const space = this.space();
    if (this.deps.revokePublish) {
      try { this.deps.revokePublish(profileId); }
      catch (error) {
        log('Warning: refusing to clean favorites without revoking publication', error);
        return;
      }
    }
    try {
      this.mirrorFor(profileId).clear();
      this.outbox(space).removeProfile(profileId);
      this.deletions(space).removeProfile(profileId, space);
      this.deps.store.remove(favoriteInitializedKey(space, profileId));
    } catch (error) {
      log('Warning: local favorites could not be cleaned', error);
    }
    delete this.loadedFor[profileId];
    if (this.deps.onProfileCleaned) this.deps.onProfileCleaned(profileId);
  }

  flushProjection(): void {
    this.pendingProjection = false;
    const activeId = this.deps.profiles.getActiveId();
    if (!activeId || !this.running || !isEnabled(this.deps.getConfig())) return;
    this.project(activeId);
  }

  private project(profileId: string): void {
    if (this.deps.isSelectOpen && this.deps.isSelectOpen()) {
      this.pendingProjection = true;
      return;
    }
    if (!this.loadedFor[profileId]) return;
    const space = this.space();
    const mirror = this.mirrorFor(profileId);
    const all = mirror.all();
    const deletions = this.deletions(space);
    const records = Object.keys(all)
      .filter(key => !deletions.has(profileId, key, space))
      .map(key => all[key]);
    try {
      applyProfileFavorites(this.deps.store, records);
    } catch (error) {
      log('Warning: favorite projection failed', error);
    }
  }

  private flushDeletions(cb?: () => void): void {
    const deps = this.deps;
    const space = this.space();
    if (!isEnabled(deps.getConfig())) { if (cb) cb(); return; }
    const deletions = this.deletions(space);
    let entries: DeletionEntry[] = [];
    try { entries = deletions.entries(space); } catch { if (cb) cb(); return; }
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      if (version !== this.stopVersion) return;
      while (index < entries.length) {
        const entry = entries[index++];
        if (entry.profileId && !deps.profiles.getProfiles().some(profile => profile.id === entry.profileId)) continue;
        const parsed = splitEntryKey(entry.key);
        if (!parsed) {
          try { deletions.remove(entry.profileId, entry.key, space); } catch { /* ignore malformed intent */ }
          continue;
        }
        let intent: DeletionIntent | null = null;
        try { intent = deletions.get(entry.profileId, entry.key, space); } catch { continue; }
        if (!intent || intent.cleared) continue;
        const token = this.token(space, entry.profileId, entry.key);
        if (this.slots[token] !== undefined) continue;
        const until = this.uncertainUntil[token];
        if (until !== undefined && this.now() < until) { this.scheduleRetry(); continue; }
        delete this.uncertainUntil[token];
        if (deletions.isAcknowledged(entry, intent)) {
          this.completeDeletion(entry, space);
          continue;
        }
        const current = intent;
        const same = (): boolean => {
          try {
            const latest = deletions.get(entry.profileId, entry.key, space);
            return !!latest && (latest.id ?? latest.stamp) === (current.id ?? current.stamp) && !latest.cleared;
          } catch { return false; }
        };
        const guard: HistoryMutation = {
          createdAt: this.profileCreatedAt(entry.profileId),
          applied: () => {},
          current: () => version === this.stopVersion && this.current(space) && same(),
          prepareDelete: (cloudVersion: string) => {
            try { return guard.current() ? deletions.prepareDelete(entry, current, cloudVersion) : 'blocked'; }
            catch { return 'blocked'; }
          },
        };
        this.slots[token] = this.mutationSeq + 1;
        const done: Callback<void> = err => {
          delete this.slots[token];
          if (version !== this.stopVersion || !this.current(space)) { next(); return; }
          if (err) {
            if (err.status === 0) this.uncertainUntil[token] = this.now() + LIMITS.RETRY_DELAY_MS;
            if (!this.deleteErrorNotified) {
              this.deleteErrorNotified = true;
              deps.notify(t('sync.favoritesDeleteError'));
            }
            this.scheduleRetry();
            next();
            return;
          }
          this.deleteErrorNotified = false;
          if (same()) this.completeDeletion(entry, space);
          next();
        };
        if (deps.adapter.guardedFavorites) {
          deps.adapter.deleteFavorite(entry.profileId, parsed.category, parsed.key, done, guard);
        } else {
          deps.adapter.deleteFavorite(entry.profileId, parsed.category, parsed.key, done);
        }
        return;
      }
      if (cb) cb();
    };
    next();
  }

  private completeDeletion(entry: DeletionEntry, space: string): void {
    try {
      this.outbox(space).remove(entry.profileId, entry.key);
      this.mirrorFor(entry.profileId).remove(entry.key);
      this.deletions(space).remove(entry.profileId, entry.key, space);
    } catch (error) {
      log('Warning: acknowledged favorite deletion could not be cleaned locally', error);
    }
  }

  private flushOutbox(cb?: () => void): void {
    const deps = this.deps;
    const space = this.space();
    if (!isEnabled(deps.getConfig())) { if (cb) cb(); return; }
    const outbox = this.outbox(space);
    const deletions = this.deletions(space);
    let entries: OutboxEntry[] = [];
    try { entries = outbox.entries(); } catch { if (cb) cb(); return; }
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      if (version !== this.stopVersion) return;
      while (index < entries.length) {
        const entry = entries[index++];
        if (!deps.profiles.getProfiles().some(profile => profile.id === entry.profileId)) continue;
        const parsed = splitEntryKey(entry.key);
        if (!parsed) continue;
        let queued = outbox.getEntry(entry.profileId, entry.key);
        if (!queued || deletions.has(entry.profileId, entry.key, space)) continue;
        if (!queued.id) {
          outbox.put(entry.profileId, entry.key, queued.record);
          queued = outbox.getEntry(entry.profileId, entry.key);
          if (!queued?.id) continue;
        }
        const draft = queued.record as unknown as FavoriteDraft;
        if (draft.category !== parsed.category || draft.key !== parsed.key || !draft.card) {
          outbox.remove(entry.profileId, entry.key);
          continue;
        }
        const token = this.token(space, entry.profileId, entry.key);
        if (this.slots[token] !== undefined) continue;
        const until = this.uncertainUntil[token];
        if (until !== undefined && this.now() < until) { this.scheduleRetry(); continue; }
        delete this.uncertainUntil[token];
        const sent = queued;
        const current = (): boolean => version === this.stopVersion && this.current(space)
          && outbox.getEntry(entry.profileId, entry.key)?.id === sent.id
          && !deletions.has(entry.profileId, entry.key, space);
        const guard: HistoryMutation = {
          createdAt: this.profileCreatedAt(entry.profileId),
          applied: () => {},
          current,
          preparePut: (cloudVersion: string, content: string) => {
            try { return current() ? outbox.preparePut(entry.profileId, entry.key, sent.id!, cloudVersion, content) : 'blocked'; }
            catch { return 'blocked'; }
          },
        };
        this.slots[token] = this.mutationSeq + 1;
        const done: Callback<FavoriteData> = (err, saved) => {
          delete this.slots[token];
          if (version !== this.stopVersion || !this.current(space)) { next(); return; }
          if (err || !saved) {
            if (err?.status === 0) this.uncertainUntil[token] = this.now() + LIMITS.RETRY_DELAY_MS;
            if (!this.saveErrorNotified) {
              this.saveErrorNotified = true;
              deps.notify(t('sync.favoritesSaveError'));
            }
            this.scheduleRetry();
            next();
            return;
          }
          this.saveErrorNotified = false;
          if (outbox.getEntry(entry.profileId, entry.key)?.id === sent.id) {
            this.localWrites[token] = ++this.mutationSeq;
            try {
              this.mirrorFor(entry.profileId).put({ ...saved, pending: false });
            } catch { log('Warning: acknowledged favorite could not be mirrored'); }
            outbox.remove(entry.profileId, entry.key);
          }
          if (entry.profileId === deps.profiles.getActiveId()) {
            this.loadedFor[entry.profileId] = true;
            this.project(entry.profileId);
          }
          next();
        };
        if (deps.adapter.guardedFavorites) {
          deps.adapter.putFavorite(entry.profileId, parsed.category, parsed.key, draft, done, guard);
        } else {
          deps.adapter.putFavorite(entry.profileId, parsed.category, parsed.key, draft, done);
        }
        return;
      }
      if (cb) cb();
    };
    next();
  }

  private pullFavorites(profileId: string, version: number, finish: () => void): void {
    const deps = this.deps;
    if (!profileId || !deps.profiles.getProfiles().some(profile => profile.id === profileId)) {
      finish();
      return;
    }
    const space = this.space();
    deps.adapter.listFavorites(profileId, LIMITS.FAVORITES_LIMIT, (err, records) => {
      if (version !== this.stopVersion) return;
      const activeId = deps.profiles.getActiveId();
      if (err || !Array.isArray(records) || records.some(record => !record || typeof record !== 'object')
        || records.some(record => !isValidFavoriteData(record))) {
        if (!this.readErrorNotified) {
          this.readErrorNotified = true;
          deps.notify(t('sync.favoritesReadError'));
        }
        finish();
        return;
      }
      this.readErrorNotified = false;
      try {
        const pullSeq = this.mutationSeq;
        const mirror = this.mirrorFor(profileId);
        const outbox = this.outbox(space);
        const deletions = this.deletions(space);
        const existing = mirror.all();
        const cloudKeys: Record<string, boolean> = Object.create(null);
        records.forEach(record => {
          const entryKey = favoriteEntryKey(record.category, record.key);
          cloudKeys[entryKey] = true;
          if (outbox.getEntry(profileId, entryKey) || deletions.has(profileId, entryKey, space)) return;
          const token = this.token(space, profileId, entryKey);
          if ((this.tombstones[token] || 0) > pullSeq) return;
          const local = existing[entryKey];
          if (local && local.pending) return;
          if (!local || record.updatedAt >= local.updatedAt) {
            mirror.put({ ...record, pending: false });
          }
        });
        if (records.length < LIMITS.FAVORITES_LIMIT) {
          Object.keys(existing).forEach(entryKey => {
            if (cloudKeys[entryKey]) return;
            if (outbox.getEntry(profileId, entryKey) || deletions.has(profileId, entryKey, space)) return;
            const token = this.token(space, profileId, entryKey);
            if ((this.tombstones[token] || 0) > pullSeq) return;
            if (existing[entryKey].pending) return;
            mirror.remove(entryKey);
          });
        }
        this.bootstrap(profileId, space, mirror, cloudKeys);
        this.loadedFor[profileId] = true;
        if (deps.profiles.getActiveId() === profileId) this.project(profileId);
        if (deps.onChange) deps.onChange();
      } catch (error) {
        log('Warning: favorites merge failed', error);
      }
      finish();
      this.flushOutbox();
    });
  }

  private bootstrap(profileId: string, space: string, mirror: FavoriteMirror,
    cloudKeys: Record<string, boolean>): void {
    const initKey = favoriteInitializedKey(space, profileId);
    if (this.deps.store.get<unknown>(initKey, null)) return;
    let favorite: Record<string, any> | null = null;
    try {
      const raw = this.deps.store.get<unknown>('favorite', null);
      favorite = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : null;
    } catch { favorite = null; }
    if (!favorite) return;
    const cards: Record<string, any> = Object.create(null);
    if (Array.isArray(favorite.card)) {
      favorite.card.forEach((card: any) => {
        if (card && (typeof card.id === 'string' || typeof card.id === 'number') && !cards[String(card.id)]) {
          cards[String(card.id)] = card;
        }
      });
    }
    const outbox = this.outbox(space);
    const deletions = this.deletions(space);
    const existing = mirror.all();
    const updatedAt = this.now();
    FAVORITE_CATEGORIES.forEach(category => {
      const list = Array.isArray(favorite![category]) ? favorite![category] : [];
      list.forEach((item: any) => {
        const rawId = item && typeof item === 'object' ? item.id : item;
        if (typeof rawId !== 'string' && typeof rawId !== 'number') return;
        const key = String(rawId);
        if (!key) return;
        const entryKey = favoriteEntryKey(category, key);
        if (cloudKeys[entryKey] || existing[entryKey]) return;
        const source = cards[key] || (item && typeof item === 'object' ? item : null);
        const snapshot = source ? favoriteCardFromEvent(source) : null;
        const card: CompactCard = snapshot || {
          id: /^\d+$/.test(key) ? Number(key) : key,
          source: 'tmdb',
          title: key,
        };
        const draft: FavoriteDraft = { key, category, card: { ...card, id: card.id }, device: this.deviceId() };
        if (deletions.has(profileId, entryKey, space)) return;
        try {
          outbox.put(profileId, entryKey, draft as unknown as OutboxEntry['record']);
          mirror.put({ ...draft, updatedAt, pending: true });
        } catch (error) {
          log('Warning: local favorite could not be queued for upload', error);
        }
      });
    });
    try { this.deps.store.set(initKey, true); }
    catch { /* The next pull retries the merge. */ }
  }

  private token(space: string, profileId: string, entryKey: string): string {
    return space + JSON.stringify([profileId, entryKey]);
  }

  private mirrorFor(profileId: string): FavoriteMirror {
    if (this.deps.mirrorFor) return this.deps.mirrorFor(profileId);
    return new Mirror(this.deps.store, profileId);
  }

  private outbox(space: string): Outbox {
    return this.deps.favoriteOutboxForSpace(space);
  }

  private deletions(space: string): Deletions {
    return this.deps.favoriteDeletionsForSpace(space);
  }

  private deviceId(): string {
    if (this.deps.getDeviceId) return this.deps.getDeviceId();
    return this.deps.store.get<unknown>('lws_device', '') as string || 'device';
  }

  private profileCreatedAt(profileId: string): number {
    const profile = this.deps.profiles.getProfiles().filter(item => item.id === profileId)[0];
    return profile ? profile.createdAt : 0;
  }

  private space(): string {
    return this.deps.getSpace ? this.deps.getSpace() : connectionFingerprint(this.deps.getConfig());
  }

  private current(space: string): boolean {
    return this.running && isEnabled(this.deps.getConfig()) && space === this.space();
  }

  private stopTimer(): void {
    if (this.timerId === null) return;
    this.clearTimer(this.timerId);
    this.timerId = null;
  }

  private scheduleRetry(): void {
    if (!this.running || !isEnabled(this.deps.getConfig()) || this.retryTimerId !== null) return;
    const self = this;
    this.retryTimerId = this.setTimer(function () {
      const id = self.retryTimerId;
      if (id === null) return;
      self.retryTimerId = null;
      self.clearTimer(id);
      if (!self.running || !isEnabled(self.deps.getConfig())) return;
      self.flushDeletions(() => self.flushOutbox());
    }, LIMITS.RETRY_DELAY_MS);
  }
}
