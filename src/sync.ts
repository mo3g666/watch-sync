import { isEnabled, KEYS, LIMITS } from './config';
import { t } from './i18n';
import { applyProfileHistory } from './lampaHistory';
import { log } from './log';
import { mergeCloudRecords, reconcileCloudRecords } from './merge';
import { isValidRecord } from './metadata';
import type { TimelineUpdateParams } from './merge';
import type { DeletionEntry, DeletionIntent, Deletions } from './deletions';
import type { MirrorStore } from './mirror';
import type { Outbox } from './outbox';
import type { ProfileManager } from './profiles';
import { applyProfileTimeline, deleteTimelineSnapshot, switchTimelineProfile } from './snapshots';
import { connectionFingerprint } from './space';
import type { Callback, CleanupGate, HistoryMutation, HttpError, KeyValueStore, MirrorRecord, PluginConfig, Profile, RecordData, StorageAdapter } from './types';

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
  onRecordRemoved?: (key: string) => void;
  onPlayerDestroyedRefresh?: () => void;
  canReplay?: (profileId: string) => boolean;
  canPublish?: (profileId: string) => boolean;
  onHistoryLoaded?: (profileId: string) => void;
  revokePublish?: (profileId: string) => void;
  onProfileCleaned?: (profileId: string) => void;
  getIncarnation?: (space: string, profileId: string) => number | undefined;
  outboxForSpace?: (space: string) => Outbox;
  getSpace?: () => string;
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
  return JSON.stringify([profileId, key]);
}

export class SyncEngine {
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => number;
  private readonly clearTimer: (id: number) => void;
  private timerId: number | null = null;
  private retryTimerId: number | null = null;
  private queued: Record<string, number | undefined> = {};
  private readonly lastFlushAt: Record<string, number | undefined> = {};
  private readonly slots: Record<string, number | undefined> = {};
  private readonly waiting: Record<string, boolean | undefined> = {};
  private readonly uncertainUntil: Record<string, number | undefined> = {};
  private readonly putAcks: Record<string, string | undefined> = Object.create(null);
  private running = true;
  private deleteErrorNotified = false;
  private mutationSeq = 0;
  private tombstones: Record<string, number> = {};
  private localWrites: Record<string, number> = {};
  private lastPullAt: number | null = null;
  private pulling = false;
  private cleaning = false;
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
    this.running = false;
    this.stopVersion += 1;
    this.pulling = false;
    this.cleaning = false;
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
    this.running = true;
    // Replay the cached profile even if the first request cannot reach the server.
    const activeId = this.deps.profiles.getActiveId();
    this.runPullStep(this.stopVersion, () => this.applyActiveProfileState(activeId));
    const self = this;
    this.refresh(true);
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
    this.runPullStep(version, () => deps.profiles.load((err, result) => this.runPullStep(version, () => {
      if (err || !result) {
        this.pulling = false;
        if (!this.pullErrorNotified) {
          this.pullErrorNotified = true;
          deps.notify(t('sync.profilesReadError'));
        }
        return;
      }
      if (!isEnabled(deps.getConfig())) { this.pulling = false; return; }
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
        if (profileIds.indexOf(id) === -1 && !this.cleanupLocalProfile(id)) break;
        this.pendingRemovals.shift();
      }
      const pending = this.pendingTimelineLoad;
      const fallback = pending && pending.activeId === activeId ? pending : null;
      if (fallback && (!deps.canPublish || deps.canPublish(activeId))) switchTimelineProfile(deps.store, null, activeId);
      this.pendingTimelineLoad = null;
      this.applyActiveProfileState(activeId);
      if (fallback && fallback.deletedId !== null) {
        if (deps.onProfileFallback) deps.onProfileFallback(fallback.deletedId, activeId);
        const profile = deps.profiles.getActiveProfile();
        deps.notify(t('sync.profileDeleted', { name: profile ? profile.name : activeId }));
        if (deps.onProfileSwitched) deps.onProfileSwitched();
      }
      this.cleanup(profileIds, version);
      this.flushDeletions(() => this.flushOutbox(() => this.runPullStep(version, () => this.pullHistory(version)), force));
    })));
  }

  queueFlush(profileId: string, key: string): void {
    this.scheduleQueuedFlush(this.slotKey(this.space(), profileId, key), LIMITS.SAVE_DEBOUNCE_MS);
  }

  flushDeletions(cb?: () => void): void {
    const deps = this.deps;
    const space = this.space();
    this.runQueue(space, () => deps.deletions.entries(space), (entry, next) => {
      const { profileId, key } = entry;
      const profile = this.profile(profileId);
      if (!profile) return false;
      const token = this.slotKey(space, profileId, key);
      if (this.blocked(token)) return false;
      const intent = deps.deletions.get(profileId, key, space);
      if (!intent || intent.cleared) return false;
      const acknowledged = deps.deletions.isAcknowledged(entry, intent);
      const replayed = this.replay(entry, intent);
      if (intent.replacement || acknowledged) {
        if (intent.replacement && replayed && profileId === deps.profiles.getActiveId()) {
          this.applyActiveProfileState(profileId);
          deps.onChange();
        }
        return false;
      }
      const sameIntent = (current: DeletionIntent | null): boolean => !!current
        && (current.id ?? current.stamp) === (intent.id ?? intent.stamp) && !current.replacement && !current.cleared;
      const guard = this.mutationGuard(entry, profile, () => sameIntent(deps.deletions.get(profileId, key, space)), () => {});
      guard.prepareDelete = version => {
        try { return guard.current() ? deps.deletions.prepareDelete(entry, intent, version) : 'blocked'; }
        catch { return 'blocked'; }
      };
      this.runSlot<void>(entry, done => {
        if (deps.adapter.guardedHistory) deps.adapter.deleteRecord(profileId, key, done, guard);
        else deps.adapter.deleteRecord(profileId, key, done);
      }, err => {
        const current = deps.deletions.get(profileId, key, space);
        if (!current || !sameIntent(current)) return true;
        if (err) {
          if (!this.deleteErrorNotified) {
            this.deleteErrorNotified = true;
            deps.notify(t('sync.deleteError'));
          }
        } else {
          this.deleteErrorNotified = false;
          try { deps.deletions.update(profileId, key, space, { ...current, acknowledged: true }); }
          catch { this.scheduleRetry(); }
          this.replay(entry, { ...current, acknowledged: true });
        }
        return false;
      }, next, () => {
        if (this.originMatches(entry, profile)) deps.deletions.acknowledge(entry, intent);
      });
      return true;
    }, cb);
  }

  removeActiveRecord(key: string, profileId?: string, originSpace?: string): void {
    if (typeof key !== 'string' || key.length === 0) return;
    const deps = this.deps;
    const activeId = deps.profiles.getActiveId();
    if (typeof activeId !== 'string' || activeId.length === 0) return;
    if (typeof profileId === 'string' && profileId !== activeId) return;
    const space = connectionFingerprint(deps.getConfig());
    if (originSpace !== undefined && originSpace !== space) return;
    try {
      const previous = deps.mirrorFor(activeId).get(key);
      if (!previous || deps.deletions.has(activeId, key, space)) return;
      deps.deletions.add(activeId, key, space, previous);
    } catch (error) {
      log('Warning: pending deletion write failed', error);
      return;
    }
    this.mutationSeq += 1;
    this.tombstones[entryKey(activeId, key)] = this.mutationSeq;
    if (deps.onRecordRemoved) deps.onRecordRemoved(key);
    const enabled = isEnabled(deps.getConfig());
    try {
      if (enabled) this.applyActiveProfileState(activeId);
      else this.applyPendingDeletions(activeId, space);
    } catch {
      log('Warning: active profile update failed on removal');
    }
    deps.onChange();
    deps.notify(t('row.removed'));
    if (enabled) this.flushDeletions();
  }

  flushOutbox(cb?: () => void, force?: boolean): void {
    const deps = this.deps;
    const space = this.space();
    this.runQueue(space, () => deps.outbox.entries(), (entry, next) => {
      const { profileId, key } = entry;
      const profile = this.profile(profileId);
      if (!profile) return false;
      const token = this.slotKey(space, profileId, key);
      if (this.blocked(token)) return false;
      let queued = deps.outbox.getEntry(profileId, key);
      if (!queued || deps.deletions.has(profileId, key, space)) return false;
      if (!queued.id) {
        deps.outbox.put(profileId, key, queued.record);
        queued = deps.outbox.getEntry(profileId, key);
        if (!queued?.id) return false;
      }
      const sent = queued;
      if (this.putAcks[token] === sent.id || deps.outbox.isAcknowledged(sent)) {
        deps.outbox.remove(profileId, key);
        delete this.putAcks[token];
        return false;
      }
      const previous = this.lastFlushAt[token];
      const now = this.now();
      if (!force && previous !== undefined && now - previous < LIMITS.SAVE_DEBOUNCE_MS) {
        this.scheduleQueuedFlush(token, LIMITS.SAVE_DEBOUNCE_MS - (now - previous));
        return false;
      }
      this.lastFlushAt[token] = now;
      const origin = { profileId, key, space };
      const originOutbox = deps.outboxForSpace ? deps.outboxForSpace(space) : deps.outbox;
      const confirm = (): void => {
        try {
          if (!this.originMatches(origin, profile) || originOutbox.getEntry(profileId, key)?.id !== sent.id
            || deps.deletions.has(profileId, key, space)) return;
          this.putAcks[token] = sent.id;
          originOutbox.acknowledge(sent);
        } catch { if (this.current(space)) this.scheduleRetry(); }
      };
      const guard = this.mutationGuard(origin, profile, () => deps.outbox.getEntry(profileId, key)?.id === sent.id
        && !deps.deletions.has(profileId, key, space), confirm);
      guard.preparePut = (version: string, content: string) => {
        try { return originOutbox.preparePut(profileId, key, sent.id!, version, content); }
        catch { return 'blocked'; }
      };
      this.runSlot<RecordData>(origin, done => {
        if (deps.adapter.guardedHistory) deps.adapter.putRecord(profileId, key, sent.record, done, guard);
        else deps.adapter.putRecord(profileId, key, sent.record, done);
      }, (err, saved) => {
        if (deps.deletions.has(profileId, key, space)) return true;
        if (err || !saved) {
          this.scheduleRetry();
          if (!this.saveErrorNotified) {
            this.saveErrorNotified = true;
            deps.notify(t('sync.saveError'));
          }
          return false;
        }
        this.saveErrorNotified = false;
        const current = deps.outbox.getEntry(profileId, key);
        if (current?.id !== sent.id) {
          this.queueFlush(profileId, key);
          return false;
        }
        const mirror = deps.mirrorFor(profileId);
        this.localWrites[entryKey(profileId, key)] = ++this.mutationSeq;
        try {
          if (mirror.get(key)?.started !== true) {
            mirror.put({ ...saved, pending: false });
            mirror.prune(LIMITS.MIRROR_LIMIT);
          }
        } catch {
          log('Warning: acknowledged progress could not be mirrored');
        }
        deps.outbox.remove(profileId, key);
        delete this.putAcks[token];
        deps.onChange();
        return false;
      }, next, deps.adapter.guardedHistory ? undefined : confirm);
      return true;
    }, cb);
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

  cleanupLocalProfile(id: string): boolean {
    const space = this.space();
    if (this.deps.revokePublish) {
      try { this.deps.revokePublish(id); }
      catch (error) {
        log('Warning: refusing to clean a profile without revoking publication', error);
        return false;
      }
    }
    const prefix = space + JSON.stringify([id]).slice(0, -1) + ',';
    Object.keys(this.putAcks).forEach(token => { if (token.indexOf(prefix) === 0) delete this.putAcks[token]; });
    this.deps.outbox.removeProfile(id);
    this.deps.store.remove(KEYS.MIRROR_PREFIX + id);
    deleteTimelineSnapshot(this.deps.store, id);
    this.deps.deletions.removeProfile(id, space);
    if (this.deps.onProfileCleaned) this.deps.onProfileCleaned(id);
    return true;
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

  private profile(id: string): Profile | undefined {
    return this.deps.profiles.getProfiles().filter(profile => profile.id === id)[0];
  }

  private space(): string {
    return this.deps.getSpace ? this.deps.getSpace() : connectionFingerprint(this.deps.getConfig());
  }

  private originMatches(entry: DeletionEntry, profile: Profile): boolean {
    const read = this.deps.getIncarnation;
    return (read ? read(entry.space, entry.profileId) : this.profile(entry.profileId)?.createdAt) === profile.createdAt;
  }

  private mutationGuard(entry: DeletionEntry, profile: Profile, stillWanted: () => boolean, applied: () => void): HistoryMutation {
    const version = this.stopVersion;
    return { createdAt: profile.createdAt, applied, current: () => {
      try {
        return version === this.stopVersion && this.current(entry.space) && this.profile(entry.profileId)?.createdAt === profile.createdAt
          && this.originMatches(entry, profile) && stillWanted();
      } catch { return false; }
    } };
  }

  private current(space: string): boolean {
    const config = this.deps.getConfig();
    return this.running && isEnabled(config) && space === this.space();
  }

  private slotKey(space: string, profileId: string, key: string): string {
    return space + entryKey(profileId, key);
  }

  private cleanup(profileIds: string[], version: number): void {
    if (this.cleaning) return;
    const deps = this.deps;
    const space = connectionFingerprint(deps.getConfig());
    const scanSeq = this.mutationSeq;
    const incarnations: Record<string, number | undefined> = Object.create(null);
    deps.profiles.getProfiles().forEach(profile => { incarnations[profile.id] = profile.createdAt; });
    const gate: CleanupGate = (candidate, run, done) => {
      const { profileId, key, orphan, updatedAt } = candidate;
      const origin = incarnations[profileId];
      const safe = (): boolean => {
        try {
          if (version !== this.stopVersion || !this.current(space) || this.profile(profileId)?.createdAt !== origin
            || (origin === undefined) !== orphan) return false;
          if (deps.deletions.has(profileId, key, space) || deps.outbox.get(profileId, key)) return false;
          const local = deps.mirrorFor(profileId).get(key);
          const writes = this.localWrites[entryKey(profileId, key)] || 0;
          return writes <= scanSeq && (!local || (!local.pending && !local.started && local.updatedAt <= updatedAt));
        } catch { return false; }
      };
      if (!safe() || this.blocked(this.slotKey(space, profileId, key))) return done(null);
      let outcome: HttpError | null = null;
      this.runSlot<void>({ space, profileId, key }, release => run(safe, err => {
        outcome = err;
        release(err);
      }), () => false, () => done(outcome));
    };
    this.cleaning = true;
    const finish = (): void => { if (version === this.stopVersion) this.cleaning = false; };
    try { deps.adapter.cleanup(profileIds, finish, gate); } catch { finish(); }
  }

  private blocked(token: string): boolean {
    if (this.slots[token] !== undefined) {
      this.waiting[token] = true;
      return true;
    }
    const until = this.uncertainUntil[token];
    if (until !== undefined && this.now() < until) {
      this.scheduleRetry();
      return true;
    }
    delete this.uncertainUntil[token];
    return false;
  }

  private runQueue<T>(space: string, read: () => T[], visit: (entry: T, next: () => void) => boolean, cb?: () => void): void {
    const version = this.stopVersion;
    let entries: T[] | undefined;
    let index = 0;
    const next = (): void => {
      if (version !== this.stopVersion) return;
      try {
        if (this.current(space)) {
          if (!entries) entries = read();
          while (index < entries.length) if (visit(entries[index++], next)) return;
        }
      } catch {
        log('Warning: local sync queue could not be processed');
        this.scheduleRetry();
      }
      if (cb) this.runPullStep(version, cb);
    };
    next();
  }

  private runSlot<T>(entry: DeletionEntry, send: (done: Callback<T>) => void,
    settle: (err: HttpError | null, data?: T) => boolean, next: () => void, confirm?: () => void): void {
    const { space, profileId, key } = entry;
    const token = this.slotKey(space, profileId, key);
    const version = this.stopVersion;
    const origin = this.profile(profileId)?.createdAt;
    const op = ++this.opSeq;
    this.slots[token] = op;
    const done: Callback<T> = (err, data) => {
      if (this.slots[token] !== op) return;
      let wake = version !== this.stopVersion;
      try {
        if (!err && confirm) {
          try { confirm(); } catch { if (this.current(space)) this.scheduleRetry(); }
        }
        // A timeout/disconnect is not proof of ordering. Defer a contrary
        // operation to retry; this is a grace period, not a server fence.
        if (err?.status === 0) this.uncertainUntil[token] = this.now() + LIMITS.RETRY_DELAY_MS;
        if (this.current(space)) {
          if (err) this.scheduleRetry();
          if (version === this.stopVersion && this.profile(profileId)?.createdAt === origin) wake = settle(err, data);
        }
      } catch {
        log('Warning: sync mutation confirmation could not be applied');
        if (this.current(space)) this.scheduleRetry();
      } finally {
        wake = wake || !!this.waiting[token];
        delete this.waiting[token];
        delete this.slots[token];
        try { next(); } finally {
          if (wake && this.current(space)) {
            if (err) this.scheduleRetry();
            else this.flushDeletions(() => {
              if (this.queued[token] === undefined) this.flushOutbox();
            });
          }
        }
      }
    };
    try { send(done); } catch { done({ status: 0, message: 'Sync mutation interrupted' }); }
  }

  private mirrorRecords(profileId: string): MirrorRecord[] {
    const records = this.deps.mirrorFor(profileId).all();
    return Object.keys(records).map(key => records[key]);
  }

  private applyPendingDeletions(profileId: string, space: string): void {
    const deps = this.deps;
    deps.deletions.entries(space).forEach(entry => {
      if (entry.profileId !== profileId) return;
      const intent = deps.deletions.get(profileId, entry.key, space);
      if (intent) this.replay(entry, intent);
    });
  }

  private replay(entry: DeletionEntry, intent: DeletionIntent): boolean {
    const deps = this.deps;
    try {
      const acknowledged = deps.deletions.isAcknowledged(entry, intent);
      deps.deletions.replay(entry, { ...intent, acknowledged }, deps.outbox, deps.mirrorFor(entry.profileId));
      return true;
    } catch {
      log('Warning: sync intent still needs local replay');
      if (this.current(entry.space)) this.scheduleRetry();
      return false;
    }
  }

  private pendingDeletionKeys(profileId: string, space: string): string[] {
    return this.deps.deletions.entries(space)
      .filter(entry => entry.profileId === profileId)
      .map(entry => entry.key);
  }

  private applyActiveProfileState(profileId: string): void {
    if (!profileId || !isEnabled(this.deps.getConfig()) || (this.deps.canReplay && !this.deps.canReplay(profileId))) return;
    const space = connectionFingerprint(this.deps.getConfig());
    this.applyPendingDeletions(profileId, space);
    if (this.deps.canPublish && !this.deps.canPublish(profileId)) return;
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
        else if (!Array.isArray(records) || records.some(record => !isValidRecord(record))
          || (!records.length && deps.adapter.emptyHistoryAuthoritative === false)) deps.notify(t('sync.historyReadError'));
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
              update: (params: TimelineUpdateParams): void => {
                // A response for the old profile must not update the new live Timeline.
                if (!this.current(space) || deps.profiles.getActiveId() !== activeId) return;
                const timeline = typeof Lampa !== 'undefined' && Lampa ? Lampa.Timeline : null;
                if (timeline && typeof timeline.update === 'function') timeline.update(params);
              },
            },
          });
          reconcileCloudRecords(records, { profileId: activeId, mirror, outbox: deps.outbox, isProtected });
          mirror.prune(LIMITS.MIRROR_LIMIT);
          if (deps.onHistoryLoaded) deps.onHistoryLoaded(activeId);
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
      self.flushDeletions(() => self.flushOutbox(undefined, true));
    }, delay);
  }

  private scheduleRetry(): void {
    if (!this.running || !isEnabled(this.deps.getConfig()) || this.retryTimerId !== null) return;
    const self = this;
    this.retryTimerId = this.setTimer(function () {
      const id = self.retryTimerId;
      if (id === null) return;
      self.retryTimerId = null;
      self.clearTimer(id);
      self.flushDeletions(() => self.flushOutbox(() => {
        if (!isEnabled(self.deps.getConfig())) return;
        self.applyActiveProfileState(self.deps.profiles.getActiveId());
        self.deps.onChange();
      }, true));
    }, LIMITS.RETRY_DELAY_MS);
  }
}
