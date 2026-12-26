import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContinueRow, rowTitle } from '../src/row';
import type { MirrorRecord } from '../src/types';
import { createHost } from './helpers/host';

function rec(key: string, overrides: Partial<MirrorRecord> = {}): MirrorRecord {
  return {
    key, id: key, title: 'Film ' + key, img: '/film.jpg', source: 'tmdb',
    season: 0, episode: 0, time: 50, duration: 100, percent: 50, completed: false,
    hash: 'hash-' + key, component: 'online', card: null, updatedAt: 100, device: 'device1',
    ...overrides,
  };
}

let host: ReturnType<typeof createHost>;
let records: MirrorRecord[];
let showRow: boolean;
let launched: MirrorRecord[];
let errors: string[];
let row: ContinueRow;

function mainComp(): { items: any[]; active: number; scroll?: { update: (value: unknown) => void } } {
  return host.Lampa.Activity.active().activity.component;
}

beforeEach(() => {
  vi.useFakeTimers();
  host = createHost();
  records = [];
  showRow = true;
  launched = [];
  errors = [];
  row = new ContinueRow({
    getRecords: () => records,
    getProfileId: () => 'p1',
    getShowRow: () => showRow,
    onLaunch: (record) => { launched.push(record); },
    onSelectError: (msg) => { errors.push(msg); },
  });
});

afterEach(() => vi.useRealTimers());

describe('ContinueRow', () => {
  it('retries once main is rendered without scheduling duplicate timers', () => {
    records = [rec('first')];
    const active = host.Lampa.Activity.active;
    host.Lampa.Activity.active = () => ({ component: 'main', activity: {} });
    row.refresh();
    row.refresh();
    expect(host.domHas('.lwsync-row')).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    host.Lampa.Activity.active = active;
    vi.advanceTimersByTime(500);
    expect(host.$('.lwsync-row').length).toBe(1);
    expect(host.interactionLines).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops trying after 40 retries but can refresh when main eventually returns', () => {
    records = [rec('first')];
    const active = host.Lampa.Activity.active;
    const getActive = vi.fn(() => ({ component: 'full', activity: {} }));
    host.Lampa.Activity.active = getActive;
    row.refresh();
    vi.advanceTimersByTime(25000);
    expect(getActive).toHaveBeenCalledTimes(41);
    expect(vi.getTimerCount()).toBe(0);

    host.Lampa.Activity.active = active;
    row.refresh();
    expect(host.domHas('.lwsync-row')).toBe(true);
  });

  it.each(['disabled', 'empty', 'removed', 'no API'])('cancels a pending retry when %s', reason => {
    records = [rec('first')];
    host.Lampa.Activity.active = () => ({ component: 'full', activity: {} });
    row.refresh();
    expect(vi.getTimerCount()).toBe(1);

    if (reason === 'disabled') showRow = false;
    if (reason === 'empty') records = [];
    if (reason === 'no API') vi.stubGlobal('Lampa', undefined);
    try {
      if (reason === 'removed') row.remove();
      else row.refresh();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('asks Lampa to scan the newly attached row for visible posters', () => {
    records = [rec('first')];
    row.refresh();
    expect(host.layerVisibleCalls).toHaveLength(1);
    expect(host.layerVisibleCalls[0].attached).toBe(true);
    expect(host.layerVisibleCalls[0].html.nodes[0]).toBe(host.$('.lwsync-row').nodes[0]);
  });

  it('focuses and scrolls to the row on the first insert into a freshly opened main', () => {
    records = [rec('first')];
    const update = vi.fn();
    mainComp().scroll = { update };

    row.refresh();

    expect(mainComp().active).toBe(0);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0].nodes[0]).toBe(host.$('.lwsync-row').nodes[0]);
  });

  it('keeps focus on the active row when the row is inserted while another row is focused', () => {
    records = [rec('first')];
    mainComp().items.push({ toggle: vi.fn() }, { toggle: vi.fn() });
    mainComp().active = 1;
    const update = vi.fn();
    mainComp().scroll = { update };

    row.refresh();

    expect(mainComp().active).toBe(2);
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps the existing line when refreshed with unchanged records', () => {
    records = [rec('first')];
    row.refresh();
    const line = mainComp().items[0];

    records = [rec('first')];
    row.refresh();
    expect(mainComp().items[0]).toBe(line);
    expect(host.$('.lwsync-row').length).toBe(1);
    expect(host.layerVisibleCalls).toHaveLength(1);
  });

  it('inserts one decorated InteractionLine with up to four filtered records', () => {
    const first = rec('first', { updatedAt: 500 });
    const second = rec('second', { updatedAt: 400 });
    const third = rec('third', { updatedAt: 300 });
    records = [
      rec('completed', { completed: true, updatedAt: 600 }),
      rec('short', { time: 10, updatedAt: 550 }),
      first, second, third,
    ];

    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    const line = host.interactionLines[0];
    expect(line.opts.title).toBe(rowTitle());
    expect(line.opts.results).toHaveLength(3);
    expect(line.opts.noimage).toBe(true);
    expect(line.opts.more).toBe(false);
    expect(line.options).toEqual({
      nomore: true,
      object: { source: 'tmdb' },
      cardClass: expect.any(Function),
    });
    expect((line.opts.results as any[]).map((item) => item.lwsync)).toEqual([first, second, third]);
    expect(host.$('.lwsync-row').length).toBe(1);
    expect(mainComp().items[0]).toBe(line);
    expect(mainComp().items).toHaveLength(1);
    expect(mainComp().active).toBe(0);
    expect(host.$('.items-line').length).toBe(2);
    expect(host.$('.items-line').nodes[0].classes.has('lwsync-row')).toBe(true);
    expect(line.renderCalls).toBe(1);
  });

  it('does not create a line for an empty record list', () => {
    row.refresh();

    expect(host.interactionLines).toHaveLength(0);
    expect(mainComp().items).toEqual([]);
    expect(mainComp().active).toBe(0);
    expect(host.$('.lwsync-row').length).toBe(0);
  });

  it('removes the existing line when the record list becomes empty', () => {
    records = [rec('first')];
    row.refresh();
    const comp = mainComp();
    const line = host.interactionLines[0];
    expect(comp.items).toEqual([line]);
    expect(comp.active).toBe(0);
    expect(host.$('.lwsync-row').length).toBe(1);
    expect(host.$('.card').length).toBe(1);

    records = [];
    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    expect(comp.items).toEqual([]);
    expect(comp.active).toBe(0);
    expect(host.$('.lwsync-row').length).toBe(0);
    expect(host.$('.card').length).toBe(0);
  });

  it('removes the existing line when the row setting is disabled', () => {
    records = [rec('first')];
    row.refresh();
    expect(host.interactionLines).toHaveLength(1);
    expect(mainComp().items).toHaveLength(1);

    showRow = false;
    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    expect(mainComp().items).toEqual([]);
    expect(mainComp().active).toBe(0);
    expect(host.$('.lwsync-row').length).toBe(0);
  });

  it('launches the selected record from either card data or the target', () => {
    const record = rec('first', { season: 2, episode: 4 });
    records = [record];
    row.refresh();
    const line = host.interactionLines[0];

    line.onSelect?.(null, { lwsync: record });
    line.onSelect?.({ lwsync: record }, undefined);

    expect(launched).toEqual([record, record]);
    expect(errors).toEqual([]);
  });

  it('ignores selections without a valid record and reports the error', () => {
    records = [rec('first')];
    row.refresh();
    const line = host.interactionLines[0];

    line.onSelect?.(null, { lwsync: { id: '' } });
    line.onSelect?.(null, null);

    expect(launched).toEqual([]);
    expect(errors).toEqual(['запись повреждена', 'запись повреждена']);
  });

  it('excludes records without identity from the rendered results', () => {
    const valid = rec('valid', { updatedAt: 300 });
    records = [
      rec('missing-id', { id: '', updatedAt: 500 }),
      rec('missing-title', { title: 'Без названия', updatedAt: 400 }),
      valid,
    ];

    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    const results = host.interactionLines[0].opts.results as any[];
    expect(results).toHaveLength(1);
    expect(results[0].lwsync).toBe(valid);
  });

  it('decorates cards with the episode label and progress bar', () => {
    records = [
      rec('series', { updatedAt: 500, season: 2, episode: 4, time: 42, duration: 100, percent: 42 }),
      rec('movie', { updatedAt: 400, season: 0, episode: 0, time: 50, duration: 0, percent: 35 }),
    ];

    expect(() => row.refresh()).not.toThrow();

    expect(host.$('.lwsync-ep').length).toBe(1);
    expect(host.$('.lwsync-ep').text()).toBe('S2·E4');
    expect(host.$('.lwsync-bar').length).toBe(2);
    expect(host.$('.lwsync-bar-fill').length).toBe(2);
    const fills = host.$('.lwsync-bar-fill').nodes;
    expect(fills[0].styles.width).toBe('42%');
    expect(fills[1].styles.width).toBe('35%');
  });

  it('forces rebuild while focused for a profile switch and keeps focus on the row', () => {
    const first = rec('first', { updatedAt: 500 });
    records = [first];
    row.refresh();
    const firstLine = host.interactionLines[0];
    const nextRow = { toggle: vi.fn() };
    mainComp().items.push(nextRow);
    mainComp().active = 0;
    expect(mainComp().items[0]).toBe(firstLine);

    records = [rec('second', { updatedAt: 600 })];
    row.forceUpdate();

    expect(host.interactionLines).toHaveLength(2);
    const rebuilt = host.interactionLines[1];
    expect(mainComp().items[0]).toBe(rebuilt);
    expect(mainComp().active).toBe(0);
    expect((rebuilt.opts.results as any[]).map((item) => item.lwsync)).toEqual([
      records[0],
    ]);
  });

  it('defers rebuilding while focused on the row and rebuilds after moving down', () => {
    const first = rec('first', { updatedAt: 500 });
    records = [first];
    row.refresh();
    const firstLine = host.interactionLines[0];
    expect(mainComp().items[0]).toBe(firstLine);

    const nextRow = { toggle: vi.fn() };
    mainComp().items.push(nextRow);
    mainComp().active = 0;

    const second = rec('second', { updatedAt: 600 });
    records = [first, second];
    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    expect(mainComp().items[0]).toBe(firstLine);

    firstLine.onDown?.();

    expect(nextRow.toggle).toHaveBeenCalledTimes(1);
    expect(host.interactionLines).toHaveLength(2);
    const rebuilt = host.interactionLines[1];
    expect(mainComp().items[0]).toBe(rebuilt);
    expect((rebuilt.opts.results as any[]).map((item) => item.lwsync)).toEqual([second, first]);
    expect(mainComp().active).toBe(1);
  });

  it('suppresses Lampa episode marks on our row cards', () => {
    records = [rec('first', { season: 2, episode: 8 })];
    row.refresh();
    const options = host.interactionLines[0].options as { cardClass?: (element: unknown, params: unknown) => any };
    expect(typeof options.cardClass).toBe('function');
    let watchedCalls = 0;
    (host.Lampa as any).Card = function (this: any) {
      this.watched = () => { watchedCalls++; };
    };
    const card = options.cardClass!({}, {});
    card.watched();
    expect(watchedCalls).toBe(0);
  });

  it('defers rebuilding while the Lampa action menu is open and flushes after close', () => {
    records = [rec('first')];
    row.refresh();
    const previous = host.interactionLines[0];
    let opened = true;
    (host.Lampa.Select as any).opened = () => opened;

    records = [rec('second')];
    row.refresh();

    expect(host.interactionLines).toHaveLength(1);
    expect(mainComp().items[0]).toBe(previous);

    opened = false;
    vi.advanceTimersByTime(50);

    expect(host.interactionLines).toHaveLength(2);
    const rebuilt = host.interactionLines[1];
    expect(mainComp().items[0]).toBe(rebuilt);
    expect((rebuilt.opts.results as any[]).map(item => item.lwsync.key)).toEqual(['second']);
  });

  it('hands the active row controller to the rebuilt line while focused', () => {
    records = [rec('first', { updatedAt: 500 })];
    row.refresh();
    const firstLine = host.interactionLines[0];
    const toggled: any[] = [];
    (host.Lampa as any).Controller = {
      enabled: () => ({ name: 'items_line', controller: { link: firstLine } }),
      toggle: vi.fn(),
    };
    mainComp().active = 0;

    const proto = Object.getPrototypeOf(firstLine);
    const originalToggle = proto.toggle;
    proto.toggle = function (this: any) { toggled.push(this); };
    try {
      records = [rec('second', { updatedAt: 600 })];
      row.refresh();
    } finally {
      proto.toggle = originalToggle;
    }

    const rebuilt = host.interactionLines[1];
    expect(toggled).toEqual([rebuilt]);
  });

  it('rebuilds immediately while focused when a displayed card is removed', () => {
    const first = rec('first', { updatedAt: 500 });
    const second = rec('second', { updatedAt: 600 });
    records = [first, second];
    row.refresh();
    const previous = host.interactionLines[0];
    mainComp().active = 0;

    records = [second];
    row.refresh();

    expect(host.interactionLines).toHaveLength(2);
    const rebuilt = host.interactionLines[1];
    expect(mainComp().items[0]).toBe(rebuilt);
    expect(mainComp().active).toBe(0);
    const results = rebuilt.opts.results as any[];
    expect(results.map(item => item.lwsync.key)).toEqual(['second']);
    expect(results[0].lwsyncProfileId).toBe('p1');
    expect(mainComp().items.indexOf(previous)).toBe(-1);
  });

  it('rebuilds a deferred row when moving focus up to the header', () => {
    const first = rec('first', { updatedAt: 500 });
    records = [first];
    row.refresh();
    const firstLine = host.interactionLines[0];
    mainComp().active = 0;

    records = [first, rec('second', { updatedAt: 600 })];
    row.refresh();
    expect(host.interactionLines).toHaveLength(1);

    expect(() => firstLine.onUp?.()).not.toThrow();
    expect(host.controllerToggles).toEqual(['head']);
    expect(host.interactionLines).toHaveLength(2);
    expect(mainComp().items[0]).toBe(host.interactionLines[1]);
    expect(mainComp().active).toBe(0);
  });

  it('wires toggle and up navigation without crashing', () => {
    records = [rec('first')];
    row.refresh();
    const line = host.interactionLines[0];
    const update = vi.fn();
    mainComp().scroll = { update };

    mainComp().active = 7;
    line.onToggle?.();
    expect(mainComp().active).toBe(0);
    expect(update).toHaveBeenCalledWith(line.render(true));
    expect(host.controllerToggles).toEqual([]);

    expect(() => line.onUp?.()).not.toThrow();
    expect(host.controllerToggles).toEqual(['head']);
  });

  it('removes the current line once and tolerates repeated calls', () => {
    records = [rec('first')];
    row.refresh();
    const line = host.interactionLines[0];

    row.remove();
    row.remove();

    expect(mainComp().items).toEqual([]);
    expect(mainComp().active).toBe(0);
    expect(host.$('.lwsync-row').length).toBe(0);
    expect(line.render().length).toBe(1);
  });

  it('removes the line when the main activity is no longer active', () => {
    records = [rec('first')];
    row.refresh();
    expect(host.interactionLines).toHaveLength(1);
    const oldComp = mainComp();
    const line = host.interactionLines[0];
    expect(oldComp.items).toEqual([line]);
    expect(oldComp.active).toBe(0);

    host.Lampa.Activity.active = () => ({ component: 'full', activity: {} });
    row.refresh();

    expect(host.$('.lwsync-row').length).toBe(0);
    expect(host.interactionLines).toHaveLength(1);
    expect(oldComp.items).toEqual([]);
    expect(oldComp.active).toBe(0);
  });
});
