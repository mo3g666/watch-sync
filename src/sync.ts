import { isEnabled, KEYS, LIMITS } from './config';
import { t } from './i18n';
import { applyProfileHistory } from './lampaHistory';
import { log } from './log';
import { mergeCloudRecords, reconcileCloudRecords } from './merge';
import type { TimelineUpdateParams } from './merge';
import type { Deletions } from './deletions';
import type { MirrorStore } from './mirror';
import type { Outbox } from './outbox';
import type { ProfileManager } from './profiles';
import { applyProfileTimeline, deleteTimelineSnapshot, switchTimelineProfile } from './snapshots';
import type { Callback, KeyValueStore, MirrorRecord, PluginConfig, Profile, StorageAdapter } from './types';

export interface SyncDeps {
  adapter: StorageAdapter;
  profiles: ProfileManager;
  outbox: Outbox;
  deletions: Deletions;
  store: KeyValueStore;
  mirrorFor: (profileId: string) => MirrorStore;
  getConfig: () => PluginConfig;
  isPlayerOpen: () => boolean;
  notify: (msg: string) => void;
  onChange: () => void;
  onProfileSwitched?: () => void;
  onProfileFallback?: (deletedId: string, defaultId: string) => void;
  onPlayerDestroyedRefresh?: () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}

export interface ProfileActions {
  getProfiles(): Profile[];
  getDefaultId(): string | null;
  getActiveId(): string;
  switchActive(id: string): boolean;
  create(name: string, cb: Callback<Profile>): void;
  rename(id: string, name: string, cb: Callback<void>): void;
  setDefault(id: string, cb: Callback<void>): void;
  remove(id: string, cb: Callback<{ activeSwitched: boolean }>): void;
}

function defaultSetTimer(fn: () => void, ms: number): number {
  if (typeof window !== 'undefined' && typeof window.setInterval === 'function') return window.setInterval(fn, ms);
  return (setInterval as unknown as (fn: () => void, ms: number) => number)(fn, ms);
}

function defaultClearTimer(id: number): void {
  if (typeof window !== 'undefined' && typeof window.clearInterval === 'function') window.clearInterval(id);
  else clearInterval(id);
}

function entryKey(profileId: string, key: string): string {
  return profileId + '\0' + key;
}

export class SyncEngine {
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => number;
  private readonly clearTimer: (id: number) => void;
  private timerId: number | null = null;
  private retryTimerId: number | null = null;
  private queued: Record<string, number | undefined> = {};
  private readonly lastFlushAt: Record<string, number | undefined> = {};
  private readonly inFlight: Record<string, boolean | undefined> = {};
  private inFlightDeletes: Record<string, boolean> = {};
  private deleteErrorNotified = false;
  private tombstoneSeq = 0;
  private tombstones: Record<string, number> = {};
  private lastPullAt: number | null = null;
  private pulling = false;
  private readonly pendingRemovals: string[] = [];
  private pendingTimelineLoad: { activeId: string; deletedId: string | null } | null = null;
  private saveErrorNotified = false;
  private pullErrorNotified = false;
  private stopVersion = 0;

  constructor(private readonly deps: SyncDeps) {
    this.now = deps.now || Date.now;
    this.setTimer = deps.setTimer || defaultSetTimer;
    this.clearTimer = deps.clearTimer || defaultClearTimer;
  }

  start(): void {
    this.applyConfig();
  }

  stop(): void {
    this.stopVersion += 1;
    this.pulling = false;
    this.pendingRemovals.length = 0;
    this.pendingTimelineLoad = null;
    this.inFlightDeletes = {};
    this.deleteErrorNotified = false;
    this.tombstoneSeq = 0;
    this.tombstones = {};
    this.stopTimer();
    if (this.retryTimerId !== null) {
      this.clearTimer(this.retryTimerId);
      this.retryTimerId = null;
    }
    Object.keys(this.queued).forEach(key => {
      const id = this.queued[key];
      if (id !== undefined) this.clearTimer(id);
    });
    this.queued = {};
  }

  applyConfig(): void {
    this.stopTimer();
    if (!isEnabled(this.deps.getConfig())) {
      this.deps.onChange();
      return;
    }
    const self = this;
    this.refresh(true);
    this.timerId = this.setTimer(function () { self.refresh(true); }, LIMITS.PULL_INTERVAL_MS);
  }

  refresh(force?: boolean): void {
    const deps = this.deps;
    if (!isEnabled(deps.getConfig()) || this.pulling) return;
    const now = this.now();
    if (!force && this.lastPullAt !== null && now - this.lastPullAt < LIMITS.THROTTLE_MS) return;
    this.lastPullAt = now;
    this.pulling = true;
    const version = this.stopVersion;
    this.runPullStep(version, () => deps.profiles.load((err, result) => this.runPullStep(version, () => {
      if (err || !result) {
        this.pulling = false;
        if (!this.pullErrorNotified) {
          this.pullErrorNotified = true;
          deps.notify(t('sync.profilesReadError'));
        }
        return;
      }
      this.pullErrorNotified = false;
      const activeId = deps.profiles.getActiveId();
      const profileIds = deps.profiles.getProfiles().map(profile => profile.id);
      const removedIds = result.removedIds.slice();
      const deletedId = result.deletedActiveId;
      if (deletedId !== null && profileIds.indexOf(deletedId) === -1 && removedIds.indexOf(deletedId) === -1) {
        removedIds.push(deletedId);
      }
      removedIds.forEach(id => {
        if (this.pendingRemovals.indexOf(id) === -1) this.pendingRemovals.push(id);
      });
      if (result.activeChanged) {
        this.pendingTimelineLoad = { activeId, deletedId };
      }
      // Keep unfinished local work for the next pull if a storage operation throws.
      while (this.pendingRemovals.length > 0) {
        const id = this.pendingRemovals[0];
        if (profileIds.indexOf(id) === -1) this.cleanupLocalProfile(id);
        this.pendingRemovals.shift();
      }
      const pending = this.pendingTimelineLoad;
      const fallback = pending && pending.activeId === activeId ? pending : null;
      if (fallback) switchTimelineProfile(deps.store, null, activeId);
      this.pendingTimelineLoad = null;
      this.applyActiveProfileState(activeId);
      if (fallback && fallback.deletedId !== null) {
        if (deps.onProfileFallback) deps.onProfileFallback(fallback.deletedId, activeId);
        const profile = deps.profiles.getActiveProfile();
        deps.notify(t('sync.profileDeleted', { name: profile ? profile.name : activeId }));
        if (deps.onProfileSwitched) deps.onProfileSwitched();
      }
      deps.adapter.cleanup(profileIds, () => {});
      this.flushDeletions(() => this.flushOutbox(() => this.runPullStep(version, () => this.pullHistory(version)), force));
    })));
  }

  queueFlush(profileId: string, key: string): void {
    this.scheduleQueuedFlush(entryKey(profileId, key), LIMITS.SAVE_DEBOUNCE_MS);
  }

  flushDeletions(cb?: () => void): void {
    const deps = this.deps;
    const hasProfile = (id: string): boolean => deps.profiles.getProfiles().some(profile => profile.id === id);
    const entries = deps.deletions.entries()
      .filter(entry => !this.inFlightDeletes[entryKey(entry.profileId, entry.key)]);
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      while (index < entries.length) {
        const entry = entries[index++];
        if (!hasProfile(entry.profileId)) continue;
        const token = entryKey(entry.profileId, entry.key);
        if (this.inFlightDeletes[token]) continue;
        if (this.inFlight[token]) continue;
        if (!deps.deletions.has(entry.profileId, entry.key)) continue;
        this.inFlightDeletes[token] = true;
        deps.adapter.deleteRecord(entry.profileId, entry.key, err => {
          if (version !== this.stopVersion) {
            delete this.inFlightDeletes[token];
            return;
          }
          if (!hasProfile(entry.profileId)) {
            delete this.inFlightDeletes[token];
            next();
            return;
          }
          if (err) {
            if (version === this.stopVersion) this.scheduleRetry();
            if (!this.deleteErrorNotified) {
              this.deleteErrorNotified = true;
              deps.notify(t('sync.deleteError'));
            }
          } else {
            this.deleteErrorNotified = false;
            if (deps.deletions.has(entry.profileId, entry.key)) {
              deps.deletions.remove(entry.profileId, entry.key);
            }
          }
          delete this.inFlightDeletes[token];
          next();
        });
        return;
      }
      if (cb) cb();
    };
    next();
  }

  removeActiveRecord(key: string): void {
    if (typeof key !== 'string' || key.length === 0) return;
    const deps = this.deps;
    const profileId = deps.profiles.getActiveId();
    if (typeof profileId !== 'string' || profileId.length === 0) return;
    deps.outbox.remove(profileId, key);
    deps.deletions.add(profileId, key);
    this.tombstoneSeq += 1;
    this.tombstones[entryKey(profileId, key)] = this.tombstoneSeq;
    deps.mirrorFor(profileId).remove(key);
    this.applyActiveProfileState(profileId);
    deps.onChange();
    deps.notify(t('row.removed'));
    if (isEnabled(deps.getConfig())) this.flushDeletions();
  }

  flushOutbox(cb?: () => void, force?: boolean): void {
    const deps = this.deps;
    const hasProfile = (id: string): boolean => deps.profiles.getProfiles().some(profile => profile.id === id);
    const entries = deps.outbox.entries().filter(entry => !this.inFlight[entryKey(entry.profileId, entry.key)]);
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      while (index < entries.length) {
        const entry = entries[index++];
        if (!hasProfile(entry.profileId)) continue;
        const token = entryKey(entry.profileId, entry.key);
        if (this.inFlight[token]) continue;
        // Another flush may have saved or replaced this draft while this loop waited.
        const sent = deps.outbox.get(entry.profileId, entry.key);
        if (!sent) continue;
        const previous = this.lastFlushAt[token];
        const now = this.now();
        if (!force && previous !== undefined && now - previous < LIMITS.SAVE_DEBOUNCE_MS) {
          if (version === this.stopVersion) {
            this.scheduleQueuedFlush(token, Math.max(0, LIMITS.SAVE_DEBOUNCE_MS - (now - previous)));
          }
          continue;
        }
        this.lastFlushAt[token] = now;
        this.inFlight[token] = true;
        deps.adapter.putRecord(entry.profileId, entry.key, sent, (err, saved) => {
          if (version !== this.stopVersion) {
            delete this.inFlight[token];
            return;
          }
          if (!hasProfile(entry.profileId)) {
            delete this.inFlight[token];
            next();
            return;
          }
          let needsFollowUp = false;
          if (err || !saved) {
            if (version === this.stopVersion) this.scheduleRetry();
            if (!this.saveErrorNotified) {
              this.saveErrorNotified = true;
              deps.notify(t('sync.saveError'));
            }
          } else {
            this.saveErrorNotified = false;
            const current = deps.outbox.get(entry.profileId, entry.key);
            const deleting = deps.deletions.has(entry.profileId, entry.key);
            if (!deleting && (!current || JSON.stringify(sent) === JSON.stringify(current))) {
              deps.outbox.remove(entry.profileId, entry.key);
              try {
                const mirror = deps.mirrorFor(entry.profileId);
                if (!mirror.get(entry.key) || mirror.get(entry.key)?.started !== true) {
                  mirror.put({ ...saved, pending: false });
                  mirror.prune(LIMITS.MIRROR_LIMIT);
                }
              } catch {
                log('Warning: mirror write failed after saving progress');
              }
            } else if (!deleting) {
              needsFollowUp = true;
            }
            deps.onChange();
          }
          delete this.inFlight[token];
          if (needsFollowUp && version === this.stopVersion) this.queueFlush(entry.profileId, entry.key);
          if (version === this.stopVersion && deps.deletions.has(entry.profileId, entry.key)) {
            this.flushDeletions();
          }
          next();
        });
        return;
      }
      if (cb) cb();
    };
    next();
  }

  switchProfile(id: string): boolean {
    const deps = this.deps;
    if (!deps.profiles.getProfiles().some(profile => profile.id === id)) return false;
    if (deps.isPlayerOpen()) {
      deps.notify(t('sync.playerOpen'));
      return false;
    }
    deps.profiles.switchActive(id);
    this.pendingTimelineLoad = null;
    this.applyActiveProfileState(id);
    deps.onChange();
    if (deps.onProfileSwitched) deps.onProfileSwitched();
    this.refresh(true);
    return true;
  }

  cleanupLocalProfile(id: string): void {
    this.deps.outbox.removeProfile(id);
    this.deps.deletions.removeProfile(id);
    this.deps.store.remove(KEYS.MIRROR_PREFIX + id);
    deleteTimelineSnapshot(this.deps.store, id);
  }

  private runPullStep(version: number, step: () => void): void {
    if (version !== this.stopVersion) return;
    try {
      step();
    } catch (error) {
      if (version === this.stopVersion) this.pulling = false;
      log('Warning: history refresh failed', error);
    }
  }

  private mirrorRecords(profileId: string): MirrorRecord[] {
    const records = this.deps.mirrorFor(profileId).all();
    return Object.keys(records).map(key => records[key]);
  }

  private applyActiveProfileState(profileId: string): void {
    const records = this.mirrorRecords(profileId);
    applyProfileTimeline(this.deps.store, profileId, records);
    applyProfileHistory(this.deps.store, records);
  }

  private pullHistory(version: number): void {
    const deps = this.deps;
    const activeId = deps.profiles.getActiveId();
    const deletingAtStart: Record<string, boolean> = {};
    deps.deletions.entries().forEach(entry => {
      if (entry.profileId === activeId) deletingAtStart[entryKey(entry.profileId, entry.key)] = true;
    });
    const pullSeq = this.tombstoneSeq;
    deps.adapter.listHistory(activeId, LIMITS.HISTORY_LIMIT, (err, records) => this.runPullStep(version, () => {
      try {
        if (err) deps.notify(t('sync.historyReadError'));
        else if (deps.profiles.getProfiles().some(profile => profile.id === activeId)) {
          const mirror = deps.mirrorFor(activeId);
          const isDeleting = (profileId: string, key: string): boolean => {
            const token = entryKey(profileId, key);
            if (deletingAtStart[token]) return true;
            if (deps.deletions.has(profileId, key)) return true;
            const seq = this.tombstones[token];
            return typeof seq === 'number' && seq > pullSeq;
          };
          mergeCloudRecords(records || [], {
            profileId: activeId,
            mirror,
            outbox: deps.outbox,
            isDeleting,
            timeline: {
              update(params: TimelineUpdateParams): void {
                // A response for the old profile must not update the new live Timeline.
                if (deps.profiles.getActiveId() !== activeId) return;
                const timeline = typeof Lampa !== 'undefined' && Lampa ? Lampa.Timeline : null;
                if (timeline && typeof timeline.update === 'function') timeline.update(params);
              },
            },
          });
          reconcileCloudRecords(records || [], { profileId: activeId, mirror, outbox: deps.outbox });
          mirror.prune(LIMITS.MIRROR_LIMIT);
          this.clearTombstones(pullSeq);
        }
      } finally {
        if (version === this.stopVersion) {
          try {
            if (deps.profiles.getActiveId() === activeId) {
              this.applyActiveProfileState(activeId);
            }
          } finally {
            this.pulling = false;
            deps.onChange();
            // A switch during this request could not start its own pull yet.
            if (version === this.stopVersion && deps.profiles.getActiveId() !== activeId) this.refresh(true);
          }
        }
      }
    }));
  }

  private clearTombstones(upTo: number): void {
    const tokens = Object.keys(this.tombstones);
    for (let i = 0; i < tokens.length; i += 1) {
      if (this.tombstones[tokens[i]] <= upTo) delete this.tombstones[tokens[i]];
    }
  }

  private stopTimer(): void {
    if (this.timerId === null) return;
    this.clearTimer(this.timerId);
    this.timerId = null;
  }

  private scheduleQueuedFlush(token: string, delay: number): void {
    if (this.queued[token] !== undefined) return;
    const self = this;
    this.queued[token] = this.setTimer(function () {
      const id = self.queued[token];
      if (id === undefined) return;
      delete self.queued[token];
      self.clearTimer(id);
      self.flushOutbox(undefined, true);
    }, delay);
  }

  private scheduleRetry(): void {
    if (this.retryTimerId !== null) return;
    const self = this;
    this.retryTimerId = this.setTimer(function () {
      const id = self.retryTimerId;
      if (id === null) return;
      self.retryTimerId = null;
      self.clearTimer(id);
      self.flushDeletions(() => self.flushOutbox(undefined, true));
    }, LIMITS.RETRY_DELAY_MS);
  }
}
