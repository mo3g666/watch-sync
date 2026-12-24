import { LIMITS } from './config';
import { t } from './i18n';
import { validTitle } from './metadata';
import { withTimelineSuppressed } from './timelineGuard';
import type { MirrorRecord } from './types';

export interface PlayerDeps {
  notify: (msg: string) => void;
  now?: () => number;
}

interface PendingResume {
  id: string | number;
  source: string;
  hash: string;
  time: number;
  season: number;
  episode: number;
  at: number;
}

const ONLINE_COMPONENTS = [
  'showy', 'online_mod', 'online', 'online_prestige', 'cdnmovies', 'lampac', 'filmix',
  'videocdn', 'rezka', 'collaps', 'cub', 'kinopub', 'torrent', 'filmixpro',
];

function componentExists(name: string): boolean {
  if (!name) return false;
  if (!Lampa.Component || typeof Lampa.Component.get !== 'function') return true;
  try {
    return !!Lampa.Component.get(name);
  } catch {
    return false;
  }
}

function findOnlineComponent(): string {
  for (let i = 0; i < ONLINE_COMPONENTS.length; i += 1) {
    const name = ONLINE_COMPONENTS[i];
    if (componentExists(name)) return name;
  }
  return '';
}

function formatTime(time: number): string {
  const total = Math.floor(time);
  const seconds = total % 60;
  return Math.floor(total / 60) + ':' + (seconds < 10 ? '0' : '') + seconds;
}

function hasId(id: unknown): id is string | number {
  return typeof id === 'number' || (typeof id === 'string' && id !== '');
}

export class PlayerController {
  private readonly now: () => number;
  private pendingResume: PendingResume | null = null;

  constructor(private readonly deps: PlayerDeps) {
    this.now = deps.now || Date.now;
  }

  hookPlayer(): void {
    if (typeof Lampa === 'undefined' || !Lampa || !Lampa.Player) return;
    const player = Lampa.Player;
    if (typeof player.play !== 'function' || player.__lwsync_hooked) return;
    const original = player.play;
    const controller = this;
    player.play = function (this: unknown, data: any) {
      try {
        controller.injectResume(data);
      } catch {
        // A host payload may not be writable; playback must still proceed.
      }
      return original.apply(this, arguments);
    };
    player.__lwsync_hooked = true;
    try {
      const listener = player.listener;
      if (listener && typeof listener.follow === 'function') {
        listener.follow('destroy', () => { controller.pendingResume = null; });
      }
    } catch {
      // The play hook still works without host lifecycle events.
    }
  }

  launch(record: MirrorRecord): void {
    if (!record || !record.id || !validTitle(record.title)) {
      this.deps.notify(t('player.damaged'));
      return;
    }

    const time = Math.max(0, Number(record.time) || 0);
    const duration = Math.max(0, Number(record.duration) || 0);
    const percent = Math.max(0, Math.min(Number(record.percent) || 0, 100));
    const season = Number(record.season) || 0;
    if (record.hash && duration > 0) {
      try {
        withTimelineSuppressed(() => Lampa.Timeline.update({ hash: record.hash, time, duration, percent }));
      } catch {
        // The player can still resume if the host Timeline cannot be seeded.
      }
    }

    this.pendingResume = {
      id: record.id, source: record.source || 'tmdb', hash: record.hash || '',
      time, season, episode: Number(record.episode) || 0, at: this.now(),
    };
    const savedCard = record.card;
    const card = {
      ...(savedCard || {}),
      id: (savedCard && savedCard.id) || record.id,
      source: (savedCard && savedCard.source) || record.source || 'tmdb',
      title: (savedCard && savedCard.title) || record.title,
      name: (savedCard && savedCard.name) || record.title,
    };

    const online = componentExists(record.component) ? record.component : findOnlineComponent();
    if (online) {
      Lampa.Activity.push({
        url: '', title: t('player.onlineTitle', { title: record.title }), component: online, search: record.title,
        movie: card, card, season: record.season || undefined, episode: record.episode || undefined,
        video: { time }, timeline: { hash: record.hash, time, duration: duration || 0 }, page: 1,
      });
    } else {
      Lampa.Activity.push({
        url: '', title: record.title, component: 'full', id: card.id,
        method: season > 0 ? 'tv' : 'movie', card, source: card.source,
      });
    }
    this.deps.notify(t('player.resuming', { time: formatTime(time) }));
  }

  getPending(): PendingResume | null {
    return this.pendingResume ? { ...this.pendingResume } : null;
  }

  private injectResume(data: any): void {
    const pending = this.pendingResume;
    if (!pending) return;
    const fresh = this.now() - pending.at < LIMITS.PENDING_RESUME_TTL_MS;
    if (!fresh) {
      this.pendingResume = null;
      return;
    }
    if (!data || typeof data !== 'object') return;

    const hash = (data.timeline && data.timeline.hash) || data.hash;
    if (pending.hash && hash) {
      if (pending.hash !== hash) {
        this.pendingResume = null;
        return;
      }
    } else {
      const card = data.card || {};
      const movie = data.movie || {};
      const playdata = data.playdata || {};
      const nested = data.data || {};
      const id = hasId(data.id) ? data.id : hasId(card.id) ? card.id
        : hasId(movie.id) ? movie.id : hasId(playdata.id) ? playdata.id : nested.id;
      const source = card.source || movie.source || data.source || playdata.source || nested.source;
      if (hasId(id) && hasId(pending.id) && (String(id) !== String(pending.id)
        || (source && pending.source && String(source) !== String(pending.source)))) {
        this.pendingResume = null;
        return;
      }
    }

    const ep = parseInt(data.episode, 10) || 0;
    const sn = parseInt(data.season, 10) || 0;
    const sameEpisode = !pending.episode || !ep || ep === pending.episode;
    const sameSeason = !pending.season || !sn || sn === pending.season;
    if (sameEpisode && sameSeason) {
      this.pendingResume = null;
      if (!data.timeline || typeof data.timeline !== 'object') data.timeline = {};
      const timeline = data.timeline;
      if (pending.time > 0 && (!timeline.time || Number(timeline.time) < pending.time)) {
        timeline.time = pending.time;
        const duration = Number(timeline.duration);
        if (duration > 0) {
          timeline.percent = Math.max(0, Math.min(100, Math.round(pending.time / duration * 100)));
        }
      }
    } else if (ep && pending.episode && ep !== pending.episode) {
      this.pendingResume = null;
    }
  }
}
