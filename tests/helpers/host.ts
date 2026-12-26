import { isTimelineSuppressed } from '../../src/timelineGuard';

interface AjaxOptions {
  url: string;
  type: string;
  dataType: string;
  timeout: number;
  headers?: Record<string, string>;
  contentType?: string;
  data?: string;
  success(data: unknown): void;
  error(xhr?: { status?: number; responseText?: string } | null, textStatus?: string): void;
}

// Lampa event payloads depend on the subscription name.
type Handler = (event: any) => void;

function listener() {
  const handlers = new Map<string, Handler[]>();
  return {
    follow(name: string, handler: Handler): void {
      const existing = handlers.get(name) ?? [];
      existing.push(handler);
      handlers.set(name, existing);
    },
    unfollow(name: string, handler: Handler): void {
      handlers.set(name, (handlers.get(name) ?? []).filter((entry) => entry !== handler));
    },
    clear(): void { handlers.clear(); },
    send(name: string, event?: unknown): void {
      handlers.get(name)?.slice().forEach((handler) => handler(event));
    },
  };
}

class MockNode {
  readonly classes = new Set<string>();
  readonly children: MockNode[] = [];
  readonly events = listener();
  readonly styles: Record<string, unknown> = {};
  readonly attrs: Record<string, string> = {};
  parent?: MockNode;
  text = '';
  html = '';
  card_data?: unknown;

  constructor(readonly tag: string, readonly id = '') {}

  clearEvents(): void {
    this.events.clear();
    this.children.forEach((child) => child.clearEvents());
  }

  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }

  insert(node: MockNode, before?: MockNode) {
    if (node === before) return;
    node.remove();
    node.parent = this;
    const index = before ? this.children.indexOf(before) : this.children.length;
    this.children.splice(index, 0, node);
  }
}

function matches(node: MockNode, selector: string): boolean {
  const tag = /^[\w-]+/.exec(selector)?.[0];
  const id = /#([\w-]+)/.exec(selector)?.[1];
  const classes = Array.from(selector.matchAll(/\.([\w-]+)/g), (match) => match[1]);
  return !!(tag || id || classes.length) && (!tag || node.tag === tag)
    && (!id || node.id === id) && classes.every((name) => node.classes.has(name));
}

function findNodes(nodes: MockNode[], selector: string): MockNode[] {
  return selector.trim().split(/\s+/).reduce((parents, part) => {
    const found: MockNode[] = [];
    function visit(parent: MockNode) {
      for (const child of parent.children) {
        if (matches(child, part) && !found.includes(child)) found.push(child);
        visit(child);
      }
    }
    parents.forEach(visit);
    return found;
  }, nodes);
}

function fromMarkup(markup: string): MockNode {
  const opening = /^<([\w-]+)\b([^>]*)>/.exec(markup);
  const attrs = opening?.[2] ?? '';
  const node = new MockNode(opening?.[1] ?? 'div', /\bid=["']([^"']*)["']/.exec(attrs)?.[1]);
  const classes = /\bclass=["']([^"']*)["']/.exec(attrs)?.[1];
  classes?.split(/\s+/).filter(Boolean).forEach((name) => node.classes.add(name));
  const inner = markup.slice(opening?.[0].length ?? 0).replace(/<\/[\w-]+>\s*$/, '');
  node.html = inner;
  node.text = inner.replace(/<[^>]*>/g, '');
  return node;
}

type ElementInput = string | MockNode | MockElement;

function asNodes(input: ElementInput): MockNode[] {
  if (typeof input === 'string') return [fromMarkup(input)];
  return input instanceof MockElement ? input.nodes : [input];
}

class MockElement {
  readonly length: number;
  readonly [index: number]: MockNode;

  constructor(readonly nodes: MockNode[]) {
    this.length = nodes.length;
    Object.assign(this, nodes);
  }

  find(selector: string) { return new MockElement(findNodes(this.nodes, selector)); }
  first() { return new MockElement(this.nodes.slice(0, 1)); }

  parents() {
    const found: MockNode[] = [];
    this.nodes.forEach((node) => {
      let current = node.parent;
      while (current) {
        if (!found.includes(current)) found.push(current);
        current = current.parent;
      }
    });
    return new MockElement(found);
  }

  before(input: ElementInput) {
    this.nodes.forEach((node) => asNodes(input).forEach((sibling) => node.parent?.insert(sibling, node)));
    return this;
  }

  prepend(input: ElementInput) {
    this.nodes.forEach((node) => {
      const first = node.children[0];
      asNodes(input).forEach((child) => node.insert(child, first));
    });
    return this;
  }

  append(input: ElementInput) {
    this.nodes.forEach((node) => asNodes(input).forEach((child) => node.insert(child)));
    return this;
  }

  remove() {
    this.nodes.forEach((node) => {
      node.clearEvents();
      node.remove();
    });
    return this;
  }

  addClass(names: string) {
    this.nodes.forEach((node) => names.split(/\s+/).filter(Boolean).forEach((name) => node.classes.add(name)));
    return this;
  }

  css(style: Record<string, unknown> | string, value?: unknown) {
    this.nodes.forEach((node) => Object.assign(node.styles, typeof style === 'string' ? { [style]: value } : style));
    return this;
  }

  text(): string;
  text(value: string): this;
  text(value?: string) {
    if (value === undefined) return this.nodes.map((node) => node.text).join('');
    this.nodes.forEach((node) => { node.text = value; });
    return this;
  }

  html(): string;
  html(value: string): this;
  html(value?: string) {
    if (value === undefined) return this.nodes.map((node) => node.html).join('');
    this.nodes.forEach((node) => {
      node.children.slice().forEach((child) => child.remove());
      node.html = value;
      node.text = value.replace(/<[^>]*>/g, '');
    });
    return this;
  }

  empty() {
    this.nodes.forEach((node) => {
      node.children.slice().forEach((child) => {
        child.clearEvents();
        child.remove();
      });
      node.html = '';
      node.text = '';
    });
    return this;
  }

  attr(name: string): string | undefined;
  attr(name: string, value: string): this;
  attr(name: string, value?: string) {
    if (value === undefined) return this.nodes[0] ? this.nodes[0].attrs[name] : undefined;
    this.nodes.forEach((node) => { node.attrs[name] = value; });
    return this;
  }

  on(name: string, handler: Handler) {
    this.nodes.forEach((node) => node.events.follow(name, handler));
    return this;
  }

  off(name: string, handler: Handler) {
    this.nodes.forEach((node) => node.events.unfollow(name, handler));
    return this;
  }

  trigger(name: string, event: unknown = { type: name }) {
    this.nodes.forEach((node) => node.events.send(name, event));
    return this;
  }

  each(fn: (this: MockNode, index: number, element: MockNode) => void) {
    this.nodes.forEach((node, index) => fn.call(node, index, node));
    return this;
  }
}

type Road = Record<string, unknown>;
interface EventData { type: string; [key: string]: unknown }
interface SelectOptions {
  title?: string;
  items: Array<Record<string, any>>;
  onSelect?: (item: Record<string, any>) => void;
  onBack?: () => void;
}
interface InputCall {
  opts: Record<string, any>;
  callback: (value: any) => void;
}

export function createHost({ appReady = true }: { appReady?: boolean } = {}) {
  const storage = new Map<string, unknown>();
  const storageGet = <T = unknown>(key: string, def?: T): T => {
    if (!storage.has(key)) return def as T;
    const stored = storage.get(key);
    // Lampa.Storage.get compares stored values like `value == 'true'`, which
    // throws on null-prototype objects; mirror that coercion here.
    if (stored !== null && typeof stored === 'object') void (stored == 'true');
    return stored as T;
  };
  const storageSet = (key: string, value: unknown): void => { storage.set(key, value); };
  const ajaxCalls: AjaxOptions[] = [];
  const noty: string[] = [];
  const pushed: Array<Record<string, any>> = [];
  const playerPlayCalls: Array<Record<string, any>> = [];
  const timelineUpdateCalls: Array<{ data: Road & { hash: string }; suppressed: boolean }> = [];
  const favoriteReads: number[] = [];
  const favoriteReadCalls: unknown[][] = [];
  const selectCalls: SelectOptions[] = [];
  const inputCalls: InputCall[] = [];
  const settingsComponents: Array<Record<string, any>> = [];
  const settingsParams: Array<Record<string, any>> = [];
  const root = new MockElement([new MockNode('root')]);
  const head = new MockElement([new MockNode('header')]).append('<div class="head__actions"></div>');
  const main = new MockElement([new MockNode('main')]).append('<div class="items-line"></div>');
  root.append(new MockElement([new MockNode('div', 'app')]).append(head).append(main));

  const $ = Object.assign(
    (input?: ElementInput): MockElement => input === undefined ? root
      : typeof input === 'string' && !input.trim().startsWith('<') ? root.find(input)
        : new MockElement(asNodes(typeof input === 'string' ? input.trim() : input)),
    {
      ajax(opts: AjaxOptions): void {
        ajaxCalls.push(opts);
        host.onAjax(opts);
      },
    },
  );

  const appListener = listener();
  const activityListener = listener();
  const playerListener = listener();
  const timelineListener = listener();
  const favoriteListener = listener();
  const selectListener = listener();
  // Lampa 4.56 (lampa.mx/app.min.js), filename$1(): 'file_view', with '_' + profile.id only when CUB sync is enabled.
  const filename = 'file_view';
  const components: Record<string, unknown> = {};
  let playdata: unknown;
  let playerOpen = false;
  let activeActivity: Record<string, any> = {
    component: 'main', activity: { render: () => main, component: { items: [], active: 0 } },
  };

  // Lampa 4.56 (app.min.js), update$g(): Timeline.listener 'update' gets { data: { hash, road } };
  // Lampa.Listener 'state:changed' gets { target: 'timeline', reason: 'update', data: { hash, road } }.
  function emitTimelineUpdate(hash: string, road: Road): void {
    const data = { hash, road };
    timelineListener.send('update', { data });
    appListener.send('state:changed', { target: 'timeline', reason: 'update', data });
  }

  const timeline = {
    listener: timelineListener,
    views: {} as Record<string, Road>,
    view(hash: string) {
      return {
        ...timeline.views[hash],
        handler(percent: number, time: number, duration: number) {
          updateTimeline({ hash, percent, time, duration });
        },
      };
    },
    update: updateTimeline,
    read(): void {
      timeline.views = { ...storageGet<Record<string, Road>>(filename, {}) };
    },
    filename: () => filename,
  };

  function updateTimeline(input: Road & { hash: string }): void {
    timelineUpdateCalls.push({ data: { ...input }, suppressed: isTimelineSuppressed() });
    const { hash, ...road } = input;
    const saved = { ...timeline.views[hash], ...road, updated: road.updated ?? Date.now() };
    timeline.views[hash] = saved;
    storageSet(filename, { ...timeline.views });
    emitTimelineUpdate(hash, saved);
  }

  const interactionLines: InteractionLine[] = [];
  const layerVisibleCalls: Array<{ html: MockElement; attached: boolean }> = [];
  const controllerToggles: string[] = [];

  class InteractionLine {
    private element = $('<div class="items-line"></div>');
    renderCalls = 0;
    onSelect?: (target: unknown, card: unknown) => void;
    onDown?: () => void;
    onUp?: () => void;
    onToggle?: () => void;
    constructor(
      readonly opts: { title?: string; results?: unknown[]; noimage?: boolean; more?: boolean; cardClass?: (element: unknown, params: unknown) => any },
      readonly options?: unknown,
    ) {
      interactionLines.push(this);
    }
    create(): void {
      this.opts.results?.forEach((data) => {
        const card = $('<div class="card"></div>').append('<div class="card__view"></div>');
        card.nodes.forEach((node) => { node.card_data = data; });
        this.element.append(card);
      });
    }
    render(_focus?: unknown) {
      this.renderCalls++;
      return this.element;
    }
    toggle(): void {}
    destroy(): void { this.element.remove(); }
  }

  const Lampa = {
    Storage: { get: storageGet, set: storageSet, remove: (key: string) => { storage.delete(key); } },
    Listener: appListener,
    Timeline: timeline,
    Favorite: {
      listener: favoriteListener,
      read: (...args: unknown[]): void => {
        favoriteReads.push(1);
        favoriteReadCalls.push(args);
      },
    },
    Layer: {
      visible(html: MockElement): void {
        layerVisibleCalls.push({ html, attached: !!html.nodes[0]?.parent });
      },
    },
    Player: {
      listener: playerListener,
      play(data: Record<string, any>): void {
        playerPlayCalls.push(data);
        playdata = data;
      },
      playdata: () => playdata,
      opened: () => playerOpen,
    },
    Activity: {
      listener: activityListener,
      active: () => activeActivity,
      push(data: Record<string, any>): void {
        pushed.push(data);
        activeActivity = data;
      },
    },
    Noty: { show: (msg: string) => { noty.push(msg); } },
    ContentRows: {
      call(_screen?: string, _params?: unknown, _calls?: unknown): void {},
    },
    Select: { listener: selectListener, show: (opts: SelectOptions) => { selectCalls.push(opts); } },
    Input: {
      edit(opts: Record<string, any>, callback: (value: any) => void): void {
        inputCalls.push({ opts, callback });
        host.inputHandler = callback;
      },
    },
    SettingsApi: {
      addComponent: (component: Record<string, any>) => { settingsComponents.push(component); },
      addParam: (param: Record<string, any>) => { settingsParams.push(param); },
    },
    Component: {
      add: (name: string, component: unknown) => { components[name] = component; },
      get: (name: string) => components[name],
    },
    InteractionLine,
    TMDB: { image: (path: string) => 'https://image.tmdb.org/' + path.replace(/^\/+/, '') },
    Head: { render: () => head },
    Controller: { toggle(name: string): void { controllerToggles.push(name); } },
  };

  const sandboxGlobals = { Lampa, $, console, setTimeout, clearTimeout, setInterval, clearInterval, appready: appReady, window: {}, lampa_settings: { account_sync: true } };
  sandboxGlobals.window = sandboxGlobals;
  const host = {
    Lampa, $, storage, storageGet, storageSet, ajaxCalls, noty, pushed, playerPlayCalls, selectCalls,
    inputCalls, timelineUpdateCalls, interactionLines, layerVisibleCalls, controllerToggles, selectListener,
    favoriteReads, favoriteReadCalls,
    settingsComponents, settingsParams, sandboxGlobals, emitTimelineUpdate,
    onAjax: (opts: AjaxOptions): void => opts.success(null),
    inputHandler: undefined as ((name: string) => void) | undefined,
    domHas: (selector: string) => $(selector).length > 0,
    // Lampa 4.56: Player.listener uses the event type; Lampa.Listener 'player' gets { type, data }.
    emitPlayer(type: string, data?: unknown): void {
      if (type === 'start' || type === 'ready') {
        playerOpen = true;
        if (data !== undefined) playdata = data;
      } else if (type === 'destroy') {
        playerOpen = false;
      }
      playerListener.send(type, data);
      appListener.send('player', { type, data });
    },
    // Lampa 4.56: Activity.listener uses the event type; Lampa.Listener uses 'activity'.
    emitActivity(event: EventData): void {
      activityListener.send(event.type, event);
      appListener.send('activity', event);
    },
    // Lampa 4.56: app readiness is Lampa.Listener 'app' with { type: 'ready' }.
    emitApp(event: EventData): void {
      if (event.type === 'ready') sandboxGlobals.appready = true;
      appListener.send('app', event);
    },
  };
  Object.assign(globalThis, { Lampa, $ });
  return host;
}
