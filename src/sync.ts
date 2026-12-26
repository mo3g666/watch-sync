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
import { connectionFingerprint } from './space';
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
  private readonly inFlight: Record<string, number | undefined> = {};
  private readonly inFlightDeletes: Record<string, number | undefined> = {};
  private deleteErrorNotified = false;
  private mutationSeq = 0;
  private tombstones: Record<string, number> = {};
  private localWrites: Record<string, number> = {};
  private lastPullAt: number | null = null;
  private pulling = false;
  private readonly pendingRemovals: string[] = [];
  private pendingTimelineLoad: { activeId: string; deletedId: string | null } | null = null;
  private saveErrorNotified = false;
  private pullErrorNotified = false;
  private opSeq = 0;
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
    this.deleteErrorNotified = false;
    this.mutationSeq = 0;
    this.tombstones = {};
    this.localWrites = {};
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
    const space = connectionFingerprint(deps.getConfig());
    const hasProfile = (id: string): boolean => deps.profiles.getProfiles().some(profile => profile.id === id);
    const entries = deps.deletions.entries(space)
      .filter(entry => !this.inFlightDeletes[entryKey(entry.profileId, entry.key)])
      .filter(entry => !this.inFlight[entryKey(entry.profileId, entry.key)]);
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      while (index < entries.length) {
        const entry = entries[index++];
        if (!hasProfile(entry.profileId)) continue;
        const token = entryKey(entry.profileId, entry.key);
        if (this.inFlightDeletes[token]) continue;
        if (this.inFlight[token]) continue;
        if (!deps.deletions.has(entry.profileId, entry.key, space)) continue;
        const opId = ++this.opSeq;
        this.inFlightDeletes[token] = opId;
        deps.adapter.deleteRecord(entry.profileId, entry.key, err => {
          if (this.inFlightDeletes[token] === opId) delete this.inFlightDeletes[token];
          if (version !== this.stopVersion) return;
          if (!hasProfile(entry.profileId)) {
            next();
            return;
          }
          const stillDeleting = deps.deletions.has(entry.profileId, entry.key, space);
          let flushNewDraft = false;
          if (err) {
            if (stillDeleting) {
              this.scheduleRetry();
              if (!this.deleteErrorNotified) {
                this.deleteErrorNotified = true;
                deps.notify(t('sync.deleteError'));
              }
            } else if (deps.outbox.get(entry.profileId, entry.key)) {
              flushNewDraft = true;
            }
          } else {
            this.deleteErrorNotified = false;
            if (stillDeleting) {
              try {
                deps.outbox.remove(entry.profileId, entry.key);
              } catch {
                log('Warning: outbox cleanup failed after deletion');
              }
              try {
                deps.mirrorFor(entry.profileId).remove(entry.key);
              } catch {
                log('Warning: mirror cleanup failed after deletion');
              }
              try {
                deps.deletions.remove(entry.profileId, entry.key, space);
              } catch {
                log('Warning: pending deletion ack write failed');
              }
            } else if (deps.outbox.get(entry.profileId, entry.key)) {
              // The user started watching again while DELETE was in flight.
              flushNewDraft = true;
            }
          }
          next();
          if (flushNewDraft && version === this.stopVersion) this.flushOutbox();
        });
        return;
      }
      if (cb) cb();
    };
    next();
  }

  removeActiveRecord(key: string, profileId?: string): void {
    if (typeof key !== 'string' || key.length === 0) return;
    const deps = this.deps;
    const activeId = deps.profiles.getActiveId();
    if (typeof activeId !== 'string' || activeId.length === 0) return;
    if (typeof profileId === 'string' && profileId !== activeId) return;
    const mirror = deps.mirrorFor(activeId);
    if (!mirror.get(key)) return;
    const space = connectionFingerprint(deps.getConfig());
    try {
      deps.deletions.add(activeId, key, space);
    } catch (error) {
      log('Warning: pending deletion write failed', error);
      return;
    }
    this.mutationSeq += 1;
    this.tombstones[entryKey(activeId, key)] = this.mutationSeq;
    try {
      deps.outbox.remove(activeId, key);
    } catch (error) {
      log('Warning: outbox cleanup failed on removal', error);
    }
    try {
      mirror.remove(key);
    } catch (error) {
      log('Warning: mirror cleanup failed on removal', error);
    }
    const enabled = isEnabled(deps.getConfig());
    if (enabled) {
      try {
        this.applyActiveProfileState(activeId);
      } catch (error) {
        log('Warning: active profile update failed on removal', error);
      }
    }
    deps.onChange();
    deps.notify(t('row.removed'));
    if (enabled) this.flushDeletions();
  }

  flushOutbox(cb?: () => void, force?: boolean): void {
    const deps = this.deps;
    const hasProfile = (id: string): boolean => deps.profiles.getProfiles().some(profile => profile.id === id);
    const entries = deps.outbox.entries()
      .filter(entry => !this.inFlight[entryKey(entry.profileId, entry.key)])
      .filter(entry => !this.inFlightDeletes[entryKey(entry.profileId, entry.key)]);
    const version = this.stopVersion;
    let index = 0;
    const next = (): void => {
      while (index < entries.length) {
        const entry = entries[index++];
        if (!hasProfile(entry.profileId)) continue;
        const token = entryKey(entry.profileId, entry.key);
        if (this.inFlight[token]) continue;
        if (this.inFlightDeletes[token]) continue;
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
        const opId = ++this.opSeq;
        this.inFlight[token] = opId;
        deps.adapter.putRecord(entry.profileId, entry.key, sent, (err, saved) => {
          if (this.inFlight[token] === opId) delete this.inFlight[token];
          if (version !== this.stopVersion) return;
          if (!hasProfile(entry.profileId)) {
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
            try {
              const space = connectionFingerprint(deps.getConfig());
              const current = deps.outbox.get(entry.profileId, entry.key);
              const deleting = deps.deletions.has(entry.profileId, entry.key, space);
              if (deleting) {
                try {
                  deps.outbox.remove(entry.profileId, entry.key);
                } catch {
                  log('Warning: outbox cleanup failed after upload during deletion');
                }
              } else if (!current || JSON.stringify(sent) === JSON.stringify(current)) {
                try {
                  deps.outbox.remove(entry.profileId, entry.key);
                } catch {
                  log('Warning: outbox cleanup failed after save');
                }
                try {
                  const mirror = deps.mirrorFor(entry.profileId);
                  if (!mirror.get(entry.key) || mirror.get(entry.key)?.started !== true) {
                    mirror.put({ ...saved, pending: false });
                    mirror.prune(LIMITS.MIRROR_LIMIT);
                    this.mutationSeq += 1;
                    this.localWrites[token] = this.mutationSeq;
                  }
                } catch {
                  log('Warning: mirror write failed after saving progress');
                }
              } else {
                needsFollowUp = true;
              }
              deps.onChange();
            } catch (error) {
              log('Warning: outbox confirmation failed', error);
            }
          }
          if (needsFollowUp && version === this.stopVersion) this.queueFlush(entry.profileId, entry.key);
          if (version === this.stopVersion) {
            const space = connectionFingerprint(deps.getConfig());
            if (deps.deletions.has(entry.profileId, entry.key, space)) this.flushDeletions();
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
    const space = connectionFingerprint(this.deps.getConfig());
    this.deps.outbox.removeProfile(id);
    this.deps.deletions.removeProfile(id, space);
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

  private applyPendingDeletions(profileId: string, space: string): void {
    const deps = this.deps;
    deps.deletions.entries(space).forEach(entry => {
      if (entry.profileId !== profileId) return;
      try {
        deps.outbox.remove(profileId, entry.key);
      } catch {
        log('Warning: outbox cleanup failed while replaying deletion');
      }
      try {
        deps.mirrorFor(profileId).remove(entry.key);
      } catch {
        log('Warning: mirror cleanup failed while replaying deletion');
      }
    });
  }

  private pendingDeletionKeys(profileId: string, space: string): string[] {
    return this.deps.deletions.entries(space)
      .filter(entry => entry.profileId === profileId)
      .map(entry => entry.key);
  }

  private applyActiveProfileState(profileId: string): void {
    const space = connectionFingerprint(this.deps.getConfig());
    this.applyPendingDeletions(profileId, space);
    const pendingKeys = this.pendingDeletionKeys(profileId, space);
    const records = this.mirrorRecords(profileId).filter(record => pendingKeys.indexOf(record.key) === -1);
    applyProfileTimeline(this.deps.store, profileId, records);
    applyProfileHistory(this.deps.store, records);
  }

  private pullHistory(version: number): void {
    const deps = this.deps;
    const activeId = deps.profiles.getActiveId();
    const space = connectionFingerprint(deps.getConfig());
    const deletingAtStart: Record<string, boolean> = {};
    deps.deletions.entries(space).forEach(entry => {
      if (entry.profileId === activeId) deletingAtStart[entryKey(entry.profileId, entry.key)] = true;
    });
    const pullSeq = this.mutationSeq;
    deps.adapter.listHistory(activeId, LIMITS.HISTORY_LIMIT, (err, records) => this.runPullStep(version, () => {
      try {
        if (err) deps.notify(t('sync.historyReadError'));
        else if (!Array.isArray(records)) deps.notify(t('sync.historyReadError'));
        else if (deps.profiles.getProfiles().some(profile => profile.id === activeId)) {
          const mirror = deps.mirrorFor(activeId);
          const isDeleting = (profileId: string, key: string): boolean => {
            const token = entryKey(profileId, key);
            if (deletingAtStart[token]) return true;
            if (deps.deletions.has(profileId, key, space)) return true;
            const seq = this.tombstones[token];
            return typeof seq === 'number' && seq > pullSeq;
          };
          const isProtected = (profileId: string, key: string): boolean => {
            const seq = this.localWrites[entryKey(profileId, key)];
            return typeof seq === 'number' && seq > pullSeq;
          };
          mergeCloudRecords(records, {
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
          reconcileCloudRecords(records, { profileId: activeId, mirror, outbox: deps.outbox, isProtected });
          mirror.prune(LIMITS.MIRROR_LIMIT);
          this.clearMutations(pullSeq);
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

  private clearMutations(upTo: number): void {
    const nameSets = [this.tombstones, this.localWrites];
    for (let setIndex = 0; setIndex < nameSets.length; setIndex += 1) {
      const map = nameSets[setIndex];
      const tokens = Object.keys(map);
      for (let i = 0; i < tokens.length; i += 1) {
        if (map[tokens[i]] <= upTo) delete map[tokens[i]];
      }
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
