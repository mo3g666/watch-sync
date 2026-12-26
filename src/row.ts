import { buildContinueItems, toCardData } from './rowModel';
import { t } from './i18n';
import { newIntentId } from './storage';
import type { MirrorRecord } from './types';

export function rowTitle(): string {
  return t('row.title');
}

export interface RowDeps {
  getRecords: () => MirrorRecord[];
  getProfileId?: () => string;
  getSpace?: () => string;
  getShowRow: () => boolean;
  onLaunch: (record: MirrorRecord) => void;
  onSelectError?: (msg: string) => void;
}

export interface RowCardAction {
  key: string;
  profileId: string;
  space: string;
}

interface MainContext {
  comp: any;
  render: any;
}

interface LineLike {
  create?: () => void;
  render: (focus?: unknown) => any;
  destroy?: () => void;
  onSelect?: (target: any, cardData: any) => void;
  onDown?: () => void;
  onUp?: () => void;
  onToggle?: () => void;
  [key: string]: any;
}

export class ContinueRow {
  readonly markerClass = 'lwsync-row';
  private currentLine: LineLike | null = null;
  private currentItems = '';
  private currentKeys: string[] = [];
  private cards: Record<string, { id: unknown; source: unknown; action: RowCardAction }> = Object.create(null);
  private node: unknown = null;
  private currentContext = '';
  private mount = 0;
  private comp: any = null;
  private deferred = false;
  private forceRefresh = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempts = 0;
  private pendingRefresh: { force: boolean } | null = null;
  private menuTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: RowDeps) {}

  refresh(force?: boolean): void {
    if (this.menuOpen()) {
      this.pendingRefresh = { force: !!force || !!(this.pendingRefresh && this.pendingRefresh.force) };
      this.scheduleMenuFlush();
      return;
    }
    if (!this.hasApi() || !this.deps.getShowRow()) {
      this.remove();
      return;
    }
    const items = buildContinueItems(this.deps.getRecords() || []);
    if (items.length === 0) {
      this.remove();
      return;
    }

    const context = this.mainContext();
    if (!context) {
      this.detach();
      this.scheduleRetry();
      return;
    }
    this.clearRetry();
    const comp = context.comp;
    const profileId = this.deps.getProfileId ? this.deps.getProfileId() : '';
    const space = this.deps.getSpace ? this.deps.getSpace() : '';
    const contextKey = JSON.stringify([space, profileId]);
    const itemsKey = JSON.stringify(items);
    const mounted = this.currentLine && comp === this.comp && comp.items.indexOf(this.currentLine) !== -1
      && context.render.find('.' + this.markerClass).length > 0;
    const forceRebuild = !!force || this.forceRefresh || contextKey !== this.currentContext;
    if (mounted && !forceRebuild && this.currentItems === itemsKey) {
      this.deferred = false;
      return;
    }
    const itemKeys = items.map(item => String(item.key));
    const wasFocused = !!mounted && comp.items[comp.active] === this.currentLine;
    const lostKey = this.currentKeys.some(key => itemKeys.indexOf(key) === -1);
    if (mounted && !forceRebuild && wasFocused && !lostKey) {
      this.deferred = true;
      return;
    }
    const initialFocus = !mounted && comp.active === 0;

    this.detach();

    const generation = ++this.mount;
    const registry = this.cards;
    const cards = items.map(record => {
      const data = toCardData(record);
      data.lwsyncProfileId = profileId;
      data.lwsyncSpace = space;
      data.lwsyncMount = generation;
      const token = newIntentId();
      data.lwsyncCardToken = token;
      registry[token] = { id: data.id, source: data.source, action: { key: record.key, profileId, space } };
      return data;
    });
    const line = new Lampa.InteractionLine({
      title: rowTitle(),
      results: cards,
      noimage: true,
      more: false,
      cardClass: (element: unknown, params: unknown) => {
        const card = new (Lampa as any).Card(element, params);
        // Our row already shows the synced season/episode badge; Lampa's own
        // card_episodes mark reads the native Timeline and can show a stale
        // episode that conflicts with the synced record.
        card.watched = function () {};
        return card;
      },
    }, {
      nomore: true,
      object: { source: 'tmdb' },
    }) as LineLike;

    if (typeof line.create === 'function') line.create();
    this.wire(line, comp);
    const html = line.render();
    html.addClass(this.markerClass);
    html.each((index: number, node: unknown) => { if (index === 0) this.node = node; });
    this.decorate(html);
    this.insert(html, context.render);

    comp.items.unshift(line);
    if (wasFocused || initialFocus) {
      comp.active = 0;
      try {
        const controller = typeof Lampa !== 'undefined' && Lampa.Controller
          && typeof Lampa.Controller.enabled === 'function'
          ? Lampa.Controller.enabled() : null;
        if (wasFocused && typeof line.toggle === 'function') line.toggle();
        else if (controller && controller.name === 'content' && typeof line.toggle === 'function') line.toggle();
        else if (comp.scroll && typeof comp.scroll.update === 'function') comp.scroll.update(html);
      } catch (e) {
        // Focus restoration must not prevent the refreshed row from rendering.
      }
    } else if (typeof comp.active === 'number') {
      comp.active++;
    }
    this.comp = comp;
    this.currentLine = line;
    this.currentItems = itemsKey;
    this.currentContext = contextKey;
    this.currentKeys = itemKeys;
    this.deferred = false;
    try {
      if (typeof Lampa !== 'undefined' && Lampa.Layer && typeof Lampa.Layer.visible === 'function') {
        Lampa.Layer.visible(html);
      }
    } catch (e) {
      // The row remains usable even if the host cannot scan for visible posters.
    }
  }

  forceUpdate(): void {
    this.refresh(true);
  }

  actionFor(card: unknown): RowCardAction | null {
    const mounted = this.mainContext();
    if (!mounted || !card || typeof card !== 'object' || !this.currentLine || !this.node || mounted.comp !== this.comp
      || this.comp.items.indexOf(this.currentLine) === -1) return null;
    let present = false;
    mounted.render.find('.' + this.markerClass).each((_index: number, node: unknown) => { if (node === this.node) present = true; });
    if (!present || !this.deps.getShowRow()) return null;
    const data = card as Record<string, unknown>;
    const own = Object.prototype.hasOwnProperty;
    if (!own.call(data, 'lwsyncCardToken') || typeof data.lwsyncCardToken !== 'string') return null;
    const owned = this.cards[data.lwsyncCardToken];
    if (!owned || owned.id !== data.id) return null;
    const action = owned.action;
    if (this.deps.getProfileId && action.profileId !== this.deps.getProfileId()) return null;
    if (this.deps.getSpace && action.space !== this.deps.getSpace()) return null;
    if (!own.call(data, 'lwsyncProfileId') || data.lwsyncProfileId !== action.profileId
      || !own.call(data, 'lwsyncSpace') || data.lwsyncSpace !== action.space
      || !own.call(data, 'lwsyncMount') || data.lwsyncMount !== this.mount) return null;
    return action;
  }

  remove(): void {
    const line = this.currentLine;
    const comp = this.comp;
    const focused = !!line && !!comp && comp.items[comp.active] === line;
    this.clearRetry();
    this.clearMenuFlush();
    this.detach();
    if (focused) this.restoreContentController(line);
  }

  private menuOpen(): boolean {
    try {
      return !!(typeof Lampa !== 'undefined' && Lampa && Lampa.Select
        && typeof Lampa.Select.opened === 'function' && Lampa.Select.opened());
    } catch (e) {
      return false;
    }
  }

  private scheduleMenuFlush(): void {
    if (this.menuTimer !== null || typeof setTimeout !== 'function') return;
    const timer = setTimeout(() => {
      if (this.menuTimer !== timer) return;
      this.menuTimer = null;
      if (this.menuOpen()) {
        this.scheduleMenuFlush();
        return;
      }
      const pending = this.pendingRefresh;
      this.pendingRefresh = null;
      if (pending) this.refresh(pending.force);
    }, 50);
    this.menuTimer = timer;
  }

  private clearMenuFlush(): void {
    if (this.menuTimer !== null && typeof clearTimeout === 'function') clearTimeout(this.menuTimer);
    this.menuTimer = null;
    this.pendingRefresh = null;
  }

  private restoreContentController(line: LineLike): void {
    try {
      if (typeof Lampa === 'undefined' || !Lampa || !Lampa.Controller) return;
      const current = typeof Lampa.Controller.enabled === 'function' ? Lampa.Controller.enabled() : null;
      if (current && current.controller && current.controller.link === line
        && typeof Lampa.Controller.toggle === 'function') {
        Lampa.Controller.toggle('content');
      }
    } catch (e) {
      // Restoring the main controller must not break row cleanup.
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null || this.retryAttempts >= 40 || typeof setTimeout !== 'function') return;
    this.retryAttempts++;
    const timer = setTimeout(() => {
      if (this.retryTimer !== timer) return;
      this.retryTimer = null;
      this.refresh();
    }, 500);
    this.retryTimer = timer;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null && typeof clearTimeout === 'function') clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAttempts = 0;
  }

  private detach(): void {
    const line = this.currentLine;
    const comp = this.comp;
    this.currentLine = null;
    this.currentItems = '';
    this.currentContext = '';
    this.cards = Object.create(null);
    this.node = null;
    this.currentKeys = [];
    this.comp = null;
    this.deferred = false;
    if (!line) return;
    try {
      if (comp && Array.isArray(comp.items)) {
        const index = comp.items.indexOf(line);
        if (index !== -1) {
          comp.items.splice(index, 1);
          if (typeof comp.active === 'number' && comp.active > index) comp.active--;
        }
      }
      if (typeof line.destroy === 'function') line.destroy();
    } catch (e) {
      // Host cleanup failures must not break the main screen.
    }
  }

  private hasApi(): boolean {
    if (typeof Lampa === 'undefined' || !Lampa) return false;
    if (!Lampa.Activity || typeof Lampa.Activity.active !== 'function') return false;
    if (!Lampa.InteractionLine) return false;
    return typeof $ !== 'undefined';
  }

  private mainContext(): MainContext | null {
    try {
      const act = Lampa.Activity.active();
      if (!act || act.component !== 'main' || !act.activity) return null;
      if (typeof act.activity.render !== 'function') return null;
      const comp = act.activity.component;
      if (!comp || !Array.isArray(comp.items)) return null;
      const render = act.activity.render();
      if (!render || render.length === 0) return null;
      return { comp, render };
    } catch (e) {
      return null;
    }
  }

  private wire(line: LineLike, comp: any): void {
    const row = this;

    line.onSelect = function (target: any, cardData: any) {
      if (line !== row.currentLine) return;
      row.select(target, cardData);
    };

    line.onDown = function () {
      const next = comp.items[1];
      if (next) {
        comp.active = 1;
        if (typeof next.toggle === 'function') next.toggle();
      }
      row.runDeferred(false);
    };

    line.onUp = function () {
      if (typeof Lampa.Controller !== 'undefined' && Lampa.Controller
        && typeof Lampa.Controller.toggle === 'function') {
        Lampa.Controller.toggle('head');
      }
      row.runDeferred(true);
      if (typeof comp.active === 'number') comp.active = 0;
    };

    line.onToggle = function () {
      comp.active = 0;
      if (comp.scroll && typeof comp.scroll.update === 'function') {
        comp.scroll.update(line.render(true));
      }
    };
  }

  private select(target: any, cardData: any): void {
    const data = (cardData && cardData.lwsync) || (target && target.lwsync);
    if (!data || !data.id) {
      if (this.deps.onSelectError) this.deps.onSelectError(t('row.damaged'));
      return;
    }
    this.deps.onLaunch(data as MirrorRecord);
  }

  private runDeferred(force: boolean): void {
    if (!this.deferred) return;
    this.deferred = false;
    this.forceRefresh = force;
    try {
      this.refresh();
    } catch (e) {
      // Navigation away from the row must keep working even if rebuilding fails.
    }
    this.forceRefresh = false;
  }

  private insert(html: any, render: any): void {
    const first = render.find('.items-line').first();
    if (first.length) {
      first.before(html);
      return;
    }
    const wrap = render.find('.scroll__body').first();
    if (wrap.length) wrap.prepend(html);
    else render.prepend(html);
  }

  private decorate(html: any): void {
    html.find('.card').each(function (this: any) {
      const cardData = this ? this.card_data : null;
      const record = cardData && cardData.lwsync;
      if (!record) return;

      const view = $(this).find('.card__view');
      if (!view.length) return;

      const season = Number(record.season) || 0;
      const episode = Number(record.episode) || 0;
      if (season > 0 || episode > 0) {
        view.append($('<span class="lwsync-ep"></span>').text('S' + season + '·E' + episode).css({
          position: 'absolute', left: '0.4em', top: '0.4em',
          background: '#e50914', color: '#fff',
          padding: '0.2em 0.5em', 'border-radius': '0.3em',
          'font-size': '0.9em', 'z-index': 10, 'pointer-events': 'none',
        }));
      }

      let percent: number;
      if (typeof record.percent === 'number' && isFinite(record.percent)) {
        percent = record.percent;
      } else {
        const time = Number(record.time) || 0;
        const duration = Number(record.duration) || 0;
        percent = duration > 0 ? time / duration * 100 : 0;
      }
      percent = Math.max(0, Math.min(100, percent));

      view.append($('<div class="lwsync-bar"></div>').css({
        position: 'absolute', left: 0, right: 0, bottom: 0,
        height: '0.3em', background: 'rgba(0,0,0,.5)', 'z-index': 10,
        'pointer-events': 'none',
      }).append($('<div class="lwsync-bar-fill"></div>').css({
        height: '100%', width: percent + '%', background: '#e50914',
      })));
    });
  }
}
