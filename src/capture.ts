import { LIMITS } from './config';
import type { Deletions } from './deletions';
import { log } from './log';
import { describePlay, buildRecordDraft, itemKey, validTitle } from './metadata';
import type { PlayMeta } from './metadata';
import type { MirrorStore } from './mirror';
import type { Outbox } from './outbox';
import { isTimelineSuppressed } from './timelineGuard';
import { connectionFingerprint } from './space';
import type { MirrorRecord, PluginConfig } from './types';

export interface CaptureDeps {
  outbox: Outbox;
  deletions: Deletions;
  mirrorFor: (profileId: string) => MirrorStore;
  getActiveProfileId: () => string;
  getDeviceId: () => string;
  getConfig: () => PluginConfig;
  onQueued?: (profileId: string, key: string) => void;
  onChanged?: () => void;
  onPlayerDestroyed?: () => void;
}

interface Playback {
  profileId: string;
  space: string;
  since: number;
  playerData: unknown;
  meta: PlayMeta | null;
}

function hasPlayData(value: any): boolean {
  return !!value && typeof value === 'object' && !!(value.card || value.movie || value.title || value.id);
}

function playerPayload(event: any): any {
  if (event && typeof event === 'object' && !Array.isArray(event)
    && event.data && typeof event.data === 'object' && !hasPlayData(event)) return event.data;
  return event;
}

function describe(source: any, activity: any): PlayMeta | null {
  const meta = describePlay(source, activity);
  return meta && validTitle(meta.title) && meta.id ? meta : null;
}

export class Capture {
  private session: Playback | null = null;
  private seen: string[] = [];
  private rejectReady = false;
  private started = false;

  constructor(private readonly deps: CaptureDeps) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.subscribeTimeline();
    this.subscribePlayer();
  }

  handlePlayerStart(data: any, ready = false): void {
    if (ready && this.rejectReady) return;
    if (!ready) {
      this.rejectReady = false;
      this.session = null;
      this.seen = [];
    }
    const profileId = this.deps.getActiveProfileId();
    const space = connectionFingerprint(this.deps.getConfig());
    if (!profileId || (this.session && (this.session.profileId !== profileId || this.session.space !== space))) return;
    const live = this.playerData();
    const source = data && typeof data.playdata === 'object' && data.playdata ? data.playdata : data;
    const meta = describe(hasPlayData(source) ? source : live, this.activeAct());
    this.session = { profileId, space, since: this.session ? this.session.since : Date.now(), playerData: live, meta };
    if (meta) this.markCompletedSeriesStarted(this.session, meta);
  }

  private markCompletedSeriesStarted(session: Playback, meta: PlayMeta): void {
    const { profileId, space } = session;
    const key = itemKey(meta);
    if (!key) return;
    try {
      const mirror = this.deps.mirrorFor(profileId);
      const intent = this.deps.deletions.get(profileId, key, space);
      const existing = intent?.replacement || intent?.previous || mirror.get(key);
      if (!existing || !(existing.completed || intent?.previous === existing)) return;
      const { season, episode } = meta;
      if (!(season > 0 && episode > 0 && season % 1 === 0 && episode % 1 === 0
        && existing.season > 0 && existing.episode > 0)) return;
      if (season === existing.season && episode === existing.episode) return;
      const placeholder: MirrorRecord = {
        key, id: meta.id, title: meta.title, img: meta.img || existing.img, source: meta.source || existing.source,
        season, episode, time: 0, duration: 0, percent: 0, completed: false, started: true,
        hash: meta.hash || existing.hash, component: meta.component || existing.component, card: meta.card || existing.card,
        updatedAt: Date.now(), device: this.deps.getDeviceId(), pending: true,
      };
      if (intent) {
        const replacement = { stamp: intent.stamp, replacement: placeholder };
        this.deps.deletions.update(profileId, key, space, replacement);
        try { this.deps.deletions.replay({ profileId, key, space }, replacement, this.deps.outbox, mirror); }
        catch (error) {
          if (this.deps.onQueued) this.deps.onQueued(profileId, key);
          throw error;
        }
      } else {
        mirror.put(placeholder);
      }
      mirror.prune(LIMITS.MIRROR_LIMIT);
      if (this.deps.onChanged) this.deps.onChanged();
    } catch {
      log('Warning: failed to reset completed record on next episode start');
    }
  }

  invalidate(): void {
    this.session = null;
    this.rejectReady = true;
  }

  invalidateRecord(key: string): void {
    const meta = this.session?.meta;
    if (meta && itemKey(meta) === key) this.invalidate();
  }

  handlePlayerDestroy(): void {
    this.invalidate();
    if (this.deps.onPlayerDestroyed) this.deps.onPlayerDestroyed();
  }

  handleTimelineUpdate(hash: string, road: any): void {
    if (isTimelineSuppressed() || typeof hash !== 'string' || !hash || !road || typeof road !== 'object') return;
    const session = this.session;
    if (!session || session.profileId !== this.deps.getActiveProfileId()
      || session.space !== connectionFingerprint(this.deps.getConfig())) return;
    const time = Number(road.time);
    const duration = Number(road.duration);
    if (!isFinite(time) || !(duration > 0)) return;
    const updated = Number(road.updated) || 0;
    if (updated >= 1e12 && updated < session.since) return;
    const eventKey = hash + '|' + Math.round(time) + '|' + updated;
    if (this.seen.indexOf(eventKey) !== -1) return;
    const live = this.playerData();
    let meta = session.meta;
    // Some hosts supply the final hash in live playdata, rather than in start.
    if ((live !== session.playerData || !meta || !meta.hash) && hasPlayData(live)) {
      const discovered = describe(live, this.activeAct());
      if (discovered && discovered.hash) meta = discovered;
    }
    if (!meta || meta.hash !== hash || ((meta.season > 0) !== (meta.episode > 0))) return;
    if ((road.season > 0 && Number(road.season) !== meta.season)
      || (road.episode > 0 && Number(road.episode) !== meta.episode)) return;
    const { profileId, space } = session;
    try {
      const draft = buildRecordDraft({ meta, hash, time, duration, device: this.deps.getDeviceId() });
      if (!draft) return;
      session.meta = meta;
      const mirrorRecord: MirrorRecord = { ...draft, updatedAt: Date.now(), pending: true };
      const mirror = this.deps.mirrorFor(profileId);
      const intent = this.deps.deletions.get(profileId, draft.key, space);
      if (intent) {
        const replacement = { stamp: intent.stamp, replacement: mirrorRecord };
        this.deps.deletions.update(profileId, draft.key, space, replacement);
        try { this.deps.deletions.replay({ profileId, key: draft.key, space }, replacement, this.deps.outbox, mirror); }
        catch (error) {
          if (this.deps.onQueued) this.deps.onQueued(profileId, draft.key);
          throw error;
        }
      } else {
        this.deps.outbox.put(profileId, draft.key, draft);
        try { mirror.put(mirrorRecord); } catch { log('Warning: mirror write failed during progress capture'); }
      }
      this.seen.push(eventKey);
      if (this.seen.length > 20) this.seen.shift();
      if (this.deps.onQueued) this.deps.onQueued(profileId, draft.key);
      mirror.prune(LIMITS.MIRROR_LIMIT);
    } catch {
      log('Warning: progress capture could not be fully persisted');
    }
  }

  private playerData(): any {
    try {
      if (typeof Lampa !== 'undefined' && Lampa && Lampa.Player && typeof Lampa.Player.playdata === 'function') {
        return Lampa.Player.playdata() || {};
      }
    } catch { /* Missing host metadata is not evidence for a session. */ }
    return {};
  }

  private activeAct(): any {
    try {
      if (typeof Lampa !== 'undefined' && Lampa && Lampa.Activity && typeof Lampa.Activity.active === 'function') {
        return Lampa.Activity.active() || {};
      }
    } catch { /* The activity is supplementary metadata only. */ }
    return {};
  }

  private subscribeTimeline(): void {
    if (typeof Lampa === 'undefined' || !Lampa) return;
    const timeline = Lampa.Timeline;
    const listener = timeline && timeline.listener;
    const self = this;
    if (listener && typeof listener.follow === 'function') {
      listener.follow('update', (event: any) => {
        const data = event && typeof event === 'object' ? event.data : null;
        if (data) self.handleTimelineUpdate(data.hash, data.road);
      });
      return;
    }
    const appListener = Lampa.Listener;
    if (appListener && typeof appListener.follow === 'function') {
      appListener.follow('state:changed', (event: any) => {
        if (!event || event.target !== 'timeline' || event.reason !== 'update' || !event.data) return;
        self.handleTimelineUpdate(event.data.hash, event.data.road);
      });
      return;
    }
    if (timeline && typeof timeline.update === 'function') {
      const original = timeline.update;
      timeline.update = function (this: any): any {
        const args: any[] = Array.prototype.slice.call(arguments);
        const result = original.apply(this, args);
        const first = args[0];
        if (first && typeof first === 'object') {
          self.handleTimelineUpdate(first.hash, first);
        } else if (typeof first === 'string' && first.length > 0) {
          const second = args[1];
          self.handleTimelineUpdate(first, second && typeof second === 'object' ? second : {
            time: args[1], duration: args[2], updated: args[3],
          });
        }
        return result;
      };
    }
  }

  private subscribePlayer(): void {
    if (typeof Lampa === 'undefined' || !Lampa) return;
    const listener = Lampa.Player && Lampa.Player.listener;
    if (listener && typeof listener.follow === 'function') {
      listener.follow('start', (event: any) => this.handlePlayerStart(playerPayload(event)));
      listener.follow('ready', (event: any) => this.handlePlayerStart(playerPayload(event), true));
      listener.follow('destroy', () => this.handlePlayerDestroy());
      return;
    }
    const appListener = Lampa.Listener;
    if (appListener && typeof appListener.follow === 'function') {
      appListener.follow('player', (event: any) => {
        if (!event || typeof event !== 'object') return;
        if (event.type === 'start' || event.type === 'ready') this.handlePlayerStart(event.data, event.type === 'ready');
        else if (event.type === 'destroy') this.handlePlayerDestroy();
      });
    }
  }
}
