import { LIMITS } from './config';
import { log } from './log';
import { describePlay, buildRecordDraft, itemKey, validTitle } from './metadata';
import type { PlayMeta } from './metadata';
import { MirrorStore } from './mirror';
import { Outbox } from './outbox';
import { isTimelineSuppressed } from './timelineGuard';
import { connectionFingerprint } from './space';
import type { Deletions } from './deletions';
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

const SEEN_LIMIT = 20;

function isValidMeta(meta: PlayMeta | null | undefined): meta is PlayMeta {
  return !!meta && validTitle(meta.title) && !!meta.id;
}

function hasPlayData(value: any): boolean {
  if (!value || typeof value !== 'object') return false;
  return !!(value.card || value.movie || value.title || value.id);
}

function playerPayload(event: any): any {
  if (event && typeof event === 'object' && !Array.isArray(event)
    && event.data && typeof event.data === 'object'
    && !event.card && !event.movie && !event.title && !event.id) {
    return event.data;
  }
  return event;
}

export class Capture {
  private deps: CaptureDeps;
  private hashMeta: Record<string, PlayMeta> = {};
  private currentMeta: PlayMeta | null = null;
  private seen: string[] = [];
  private playing = false;
  private started = false;

  constructor(deps: CaptureDeps) {
    this.deps = deps;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.subscribeTimeline();
    this.subscribePlayer();
  }

  handlePlayerStart(data: any): void {
    let source = data;
    if (source && typeof source === 'object' && source.playdata && typeof source.playdata === 'object') {
      source = source.playdata;
    }
    if (!hasPlayData(source)) {
      const fallback = this.playerData();
      if (hasPlayData(fallback)) source = fallback;
    }
    const meta = describePlay(source, this.activeAct());
    if (!isValidMeta(meta)) return;
    this.playing = true;
    this.currentMeta = meta;
    if (meta.hash) this.hashMeta[meta.hash] = meta;
    this.markCompletedSeriesStarted(meta);
  }

  private markCompletedSeriesStarted(meta: PlayMeta): void {
    const profileId = this.deps.getActiveProfileId();
    if (typeof profileId !== 'string' || profileId.length === 0) return;
    const key = itemKey({ source: meta.source, id: meta.id });
    if (!key) return;
    try {
      const mirror = this.deps.mirrorFor(profileId);
      const existing = mirror.get(key);
      if (!existing || !existing.completed) return;
      const season = meta.season > 0 ? meta.season : 0;
      const episode = meta.episode > 0 ? meta.episode : 0;
      if (!(season > 0 || episode > 0)) return;
      if (season === existing.season && episode === existing.episode) return;
      this.deps.deletions.remove(profileId, key, connectionFingerprint(this.deps.getConfig()));
      const placeholder: MirrorRecord = {
        key,
        id: meta.id,
        title: meta.title,
        img: meta.img || existing.img,
        source: meta.source || existing.source,
        season,
        episode,
        time: 0,
        duration: 0,
        percent: 0,
        completed: false,
        started: true,
        hash: meta.hash || existing.hash,
        component: meta.component || existing.component,
        card: meta.card || existing.card,
        updatedAt: Date.now(),
        device: this.deps.getDeviceId(),
        pending: true,
      };
      mirror.put(placeholder);
      mirror.prune(LIMITS.MIRROR_LIMIT);
      if (this.deps.onChanged) this.deps.onChanged();
    } catch (error) {
      log('Warning: failed to reset completed record on next episode start');
    }
  }

  handlePlayerDestroy(): void {
    this.playing = false;
    this.currentMeta = null;
    if (this.deps.onPlayerDestroyed) this.deps.onPlayerDestroyed();
  }

  handleTimelineUpdate(hash: string, road: any): void {
    if (isTimelineSuppressed()) return;
    if (typeof hash !== 'string' || hash.length === 0) return;
    if (!road || typeof road !== 'object') return;

    const time = Number(road.time);
    const duration = Number(road.duration);
    if (!isFinite(time) || !(duration > 0)) return;

    const updated = Number(road.updated) || 0;
    const eventKey = hash + '|' + Math.round(time) + '|' + updated;
    if (this.hasSeen(eventKey)) return;

    const existing = this.hashMeta[hash] || null;
    const usableExisting = isValidMeta(existing) && (existing.hash === '' || existing.hash === hash)
      ? existing
      : null;
    let meta: PlayMeta | null = usableExisting;
    if (!meta) {
      const discovered = describePlay(this.playerData(), this.activeAct());
      if (isValidMeta(discovered) && (discovered.hash === '' || discovered.hash === hash)) {
        meta = discovered;
        this.hashMeta[hash] = discovered;
        this.currentMeta = discovered;
      } else {
        return;
      }
    }

    const draft = buildRecordDraft({
      meta: meta,
      hash: hash,
      time: time,
      duration: duration,
      device: this.deps.getDeviceId(),
    });
    if (!draft) return;

    const profileId = this.deps.getActiveProfileId();
    if (typeof profileId !== 'string' || profileId.length === 0) return;

    const space = connectionFingerprint(this.deps.getConfig());
    if (this.deps.deletions.has(profileId, draft.key, space)) {
      if (!this.playing) return;
      this.deps.deletions.remove(profileId, draft.key, space);
    }
    this.deps.outbox.put(profileId, draft.key, draft);
    const mirrorRecord: MirrorRecord = {
      ...draft,
      updatedAt: Date.now(),
      pending: true,
    };
    try {
      const mirror = this.deps.mirrorFor(profileId);
      mirror.put(mirrorRecord);
      mirror.prune(LIMITS.MIRROR_LIMIT);
    } catch {
      log('Warning: mirror write failed during progress capture');
    }
    this.remember(eventKey);
    if (this.deps.onQueued) this.deps.onQueued(profileId, draft.key);
  }

  private remember(eventKey: string): void {
    this.seen.push(eventKey);
    if (this.seen.length > SEEN_LIMIT) this.seen.shift();
  }

  private hasSeen(eventKey: string): boolean {
    return this.seen.indexOf(eventKey) >= 0;
  }

  private playerData(): any {
    try {
      if (typeof Lampa !== 'undefined' && Lampa && Lampa.Player
        && typeof Lampa.Player.playdata === 'function') {
        return Lampa.Player.playdata() || {};
      }
    } catch (error) {
      return {};
    }
    return {};
  }

  private activeAct(): any {
    try {
      if (typeof Lampa !== 'undefined' && Lampa && Lampa.Activity
        && typeof Lampa.Activity.active === 'function') {
        return Lampa.Activity.active() || {};
      }
    } catch (error) {
      return {};
    }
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
        if (!data) return;
        self.handleTimelineUpdate(data.hash, data.road);
      });
      return;
    }

    const appListener = Lampa.Listener;
    if (appListener && typeof appListener.follow === 'function') {
      appListener.follow('state:changed', (event: any) => {
        if (!event || typeof event !== 'object') return;
        if (event.target !== 'timeline' || event.reason !== 'update') return;
        const data = event.data;
        if (!data) return;
        self.handleTimelineUpdate(data.hash, data.road);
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
          if (second && typeof second === 'object') {
            self.handleTimelineUpdate(first, second);
          } else {
            self.handleTimelineUpdate(first, {
              time: args[1],
              duration: args[2],
              updated: args[3],
            });
          }
        }
        return result;
      };
    }
  }

  private subscribePlayer(): void {
    if (typeof Lampa === 'undefined' || !Lampa) return;
    const player = Lampa.Player;
    const listener = player && player.listener;
    const self = this;

    // Subscribe to a single player event channel so the same event is never handled twice.
    if (listener && typeof listener.follow === 'function') {
      listener.follow('start', (event: any) => {
        self.handlePlayerStart(playerPayload(event));
      });
      listener.follow('ready', (event: any) => {
        self.handlePlayerStart(playerPayload(event));
      });
      listener.follow('destroy', () => {
        self.handlePlayerDestroy();
      });
      return;
    }

    const appListener = Lampa.Listener;
    if (appListener && typeof appListener.follow === 'function') {
      appListener.follow('player', (event: any) => {
        if (!event || typeof event !== 'object') return;
        if (event.type === 'start' || event.type === 'ready') {
          self.handlePlayerStart(event.data);
        } else if (event.type === 'destroy') {
          self.handlePlayerDestroy();
        }
      });
    }
  }
}
