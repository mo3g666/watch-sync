import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlayerController } from '../src/player';
import type { MirrorRecord } from '../src/types';
import { createHost } from './helpers/host';

const record: MirrorRecord = {
  key: 'tmdb_123', id: 123, title: 'BB', img: '', source: 'tmdb', season: 1,
  episode: 5, time: 120, duration: 1000, percent: 12, completed: false,
  hash: 'h1', component: 'showy', card: { id: 123, source: 'tmdb', title: 'BB' },
  updatedAt: 1, device: 'dev1',
};

let host: ReturnType<typeof createHost>;
let player: PlayerController;
let now: number;

beforeEach(() => {
  host = createHost();
  host.Lampa.Component.add('showy', {});
  now = 1000;
  player = new PlayerController({ notify: host.Lampa.Noty.show, now: () => now });
});

describe('PlayerController', () => {
  it('seeds a suppressed timeline update and opens the saved online component', () => {
    player.launch({ ...record, percent: 110 });

    expect(host.timelineUpdateCalls).toEqual([
      { data: { hash: 'h1', time: 120, duration: 1000, percent: 100 }, suppressed: true },
    ]);
    expect(host.pushed).toEqual([{
      url: '', title: 'Онлайн — BB', component: 'showy', search: 'BB',
      movie: { id: 123, title: 'BB', source: 'tmdb', name: 'BB' },
      card: { id: 123, title: 'BB', source: 'tmdb', name: 'BB' },
      season: 1, episode: 5, video: { time: 120 },
      timeline: { hash: 'h1', time: 120, duration: 1000 }, page: 1,
    }]);
    expect(host.noty).toEqual([expect.stringMatching(/^Продолжаем с .*2:00$/)]);
    const pending = player.getPending();
    expect(pending).toEqual({ time: 120, season: 1, episode: 5, at: 1000, id: 123, source: 'tmdb', hash: 'h1' });
    pending!.time = 999;
    expect(player.getPending()?.time).toBe(120);
  });

  it('injects resume time and percent into the original play call exactly once', () => {
    player.hookPlayer();
    player.launch(record);
    host.Lampa.Player.play({ episode: 5, timeline: { time: 0, duration: 1000 } });
    expect(host.playerPlayCalls).toEqual([
      { episode: 5, timeline: { time: 120, duration: 1000, percent: 12 } },
    ]);
    expect(player.getPending()).toBeNull();

    host.Lampa.Player.play({ episode: 5, timeline: { time: 0 } });
    expect(host.playerPlayCalls[1]).toEqual({ episode: 5, timeline: { time: 0 } });
  });

  it.each([
    { season: 0, episode: 0, target: { movie: { id: 2 } } },
    { season: 1, episode: 5, target: { card: { id: 2 }, season: 1, episode: 5 } },
    { season: 0, episode: 0, target: { playdata: { id: 1, source: 'cub' } } },
    { season: 0, episode: 0, target: { id: 1, hash: 'unrelated' } },
  ])('does not inject into unrelated playback (%j)', ({ season, episode, target }) => {
    player.hookPlayer();
    player.launch({ ...record, id: 1, card: null, season, episode });
    host.Lampa.Player.play({ ...target, timeline: { duration: 1000 } });

    expect(host.playerPlayCalls).toEqual([{ ...target, timeline: { duration: 1000 } }]);
    expect(player.getPending()).toBeNull();
  });

  it.each([
    { card: { id: '123', source: 'tmdb' }, timeline: { duration: 1000 } },
    { movie: { id: 2 }, timeline: { hash: 'h1', duration: 1000 } },
  ])('injects into matching playback (%j)', (target) => {
    player.hookPlayer();
    player.launch({ ...record, source: '' });
    host.Lampa.Player.play({ ...target, timeline: { ...target.timeline }, season: 1, episode: 5 });

    expect(host.playerPlayCalls[0].timeline).toEqual({ ...target.timeline, time: 120, percent: 12 });
    expect(player.getPending()).toBeNull();
  });

  it('clears pending resume on destroy with one listener per hooked player', () => {
    const follow = vi.spyOn(host.Lampa.Player.listener, 'follow');
    player.hookPlayer();
    player.hookPlayer();
    player.launch(record);
    host.emitPlayer('destroy');
    host.Lampa.Player.play({ id: 123 });

    expect(follow.mock.calls.map(([event]) => event)).toEqual(['destroy']);
    expect(host.playerPlayCalls).toEqual([{ id: 123 }]);
    expect(player.getPending()).toBeNull();
  });

  it('opens the activity and notifies even if seeding Timeline throws', () => {
    vi.spyOn(host.Lampa.Timeline, 'update').mockImplementation(() => { throw new Error('quota'); });
    expect(() => player.launch(record)).not.toThrow();
    expect(host.pushed).toEqual([expect.objectContaining({ component: 'showy' })]);
    expect(host.noty).toEqual(['Продолжаем с 2:00']);
  });

  it('discards the pending resume when another episode plays', () => {
    player.hookPlayer();
    player.launch(record);
    expect(player.getPending()?.episode).toBe(5);
    host.Lampa.Player.play({ episode: 6 });

    expect(host.playerPlayCalls).toEqual([{ episode: 6 }]);
    expect(player.getPending()).toBeNull();
  });

  it.each([180000, 180001])('does not inject a pending resume aged %i ms', (age) => {
    player.hookPlayer();
    player.launch(record);
    expect(player.getPending()?.at).toBe(1000);
    now += age;
    const data = { episode: 5, timeline: { time: 0 } };
    host.Lampa.Player.play(data);

    expect(host.playerPlayCalls).toEqual([{ episode: 5, timeline: { time: 0 } }]);
    expect(player.getPending()).toBeNull();
  });

  it('tries the first available online component and falls back to the full card', () => {
    host.Lampa.Component.add('online_mod', {});
    player.launch({ ...record, component: '' });
    expect(host.pushed[0]).toMatchObject({ component: 'showy', search: 'BB' });

    host.Lampa.Component.get = () => false;
    player.launch({ ...record, component: '', card: null });
    expect(host.pushed[1]).toEqual({
      url: '', title: 'BB', component: 'full', id: 123, method: 'tv', source: 'tmdb',
      card: { id: 123, source: 'tmdb', title: 'BB', name: 'BB' },
    });
    expect(host.noty).toEqual([
      expect.stringMatching(/^Продолжаем с .*2:00$/),
      expect.stringMatching(/^Продолжаем с .*2:00$/),
    ]);
  });

  it.each([{ id: '' }, { title: 'Без названия' }])('rejects a damaged record (%j)', (invalid) => {
    player.launch({ ...record, ...invalid });

    expect(host.noty).toEqual(['запись повреждена']);
    expect(host.pushed).toEqual([]);
    expect(host.timelineUpdateCalls).toEqual([]);
    expect(player.getPending()).toBeNull();
  });

  it('clamps negative time and percent from a corrupted record to zero', () => {
    player.launch({ ...record, time: -10, percent: -20 });

    expect(host.timelineUpdateCalls).toEqual([
      { data: { hash: 'h1', time: 0, duration: 1000, percent: 0 }, suppressed: true },
    ]);
    expect(host.pushed[0].video).toEqual({ time: 0 });
    expect(host.pushed[0].timeline).toEqual({ hash: 'h1', time: 0, duration: 1000 });
    expect(player.getPending()).toEqual({ time: 0, season: 1, episode: 5, at: 1000, id: 123, source: 'tmdb', hash: 'h1' });
    expect(host.noty).toEqual(['Продолжаем с 0:00']);
  });

  it('does not inject a negative timeline time from a corrupted pending resume', () => {
    player.hookPlayer();
    player.launch({ ...record, time: -10 });
    host.Lampa.Player.play({ episode: 5, timeline: { time: 0, duration: 1000 } });

    expect(host.playerPlayCalls).toEqual([
      { episode: 5, timeline: { time: 0, duration: 1000 } },
    ]);
    expect(player.getPending()).toBeNull();
  });

  it('clamps a recalculated percent to 100 when resuming past duration', () => {
    player.hookPlayer();
    player.launch({ ...record, time: 5000, duration: 1000, percent: 0 });
    host.Lampa.Player.play({ episode: 5, timeline: { time: 0, duration: 1000 } });

    expect(host.playerPlayCalls[0].timeline).toEqual({ time: 5000, duration: 1000, percent: 100 });
  });

  it('hooks a late Player only once and forwards its receiver, arguments and return value', () => {
    const lampa: { Player?: { play?: unknown } } = host.Lampa;
    const originalPlayer = host.Lampa.Player;
    delete lampa.Player;
    expect(() => player.hookPlayer()).not.toThrow();
    lampa.Player = {};
    expect(() => player.hookPlayer()).not.toThrow();

    const result = {};
    const play = vi.fn(function (this: unknown, _data: unknown, _extra: string) {
      expect(this).toBe(originalPlayer);
      return result;
    });
    lampa.Player.play = play;
    player.hookPlayer();
    const hooked = lampa.Player.play;
    expect(hooked).not.toBe(play);
    player.hookPlayer();
    expect(lampa.Player.play).toBe(hooked);

    player.launch(record);
    const data = Object.freeze({ episode: 5 });
    expect((hooked as typeof play).call(originalPlayer, data, 'extra')).toBe(result);
    expect(play).toHaveBeenCalledExactlyOnceWith(data, 'extra');
  });

  it('keeps a resume for the matching season without rewinding later progress', () => {
    player.hookPlayer();
    player.launch(record);
    host.Lampa.Player.play({ episode: '5', season: '2' });
    expect(host.playerPlayCalls).toEqual([{ episode: '5', season: '2' }]);
    expect(player.getPending()).not.toBeNull();

    host.Lampa.Player.play({ episode: '5', season: '1', timeline: { time: 300, percent: 30, duration: 1000 } });
    expect(host.playerPlayCalls[1].timeline).toEqual({ time: 300, percent: 30, duration: 1000 });
    expect(player.getPending()).toBeNull();
  });
});
