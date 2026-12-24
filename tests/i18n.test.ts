import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHost } from './helpers/host';
import { currentLanguage, t } from '../src/i18n';
import { validTitle } from '../src/metadata';
import { ProfilePanel } from '../src/panel';
import { ContinueRow } from '../src/row';
import { registerSettings } from '../src/settings';
import type { MirrorRecord, Profile } from '../src/types';

let host: ReturnType<typeof createHost>;

beforeEach(() => {
  host = createHost();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('i18n', () => {
  it('uses Russian for ru locales and English for all other languages', () => {
    expect(currentLanguage()).toBe('ru');
    expect(t('row.title')).toBe('🍿 ПРОДОЛЖИТЬ ПРОСМОТР');

    host.storage.set('language', 'ru-RU');
    expect(currentLanguage()).toBe('ru');

    host.storage.set('language', 'en');
    expect(currentLanguage()).toBe('en');
    expect(t('row.title')).toBe('🍿 CONTINUE WATCHING');

    host.storage.set('language', 'uk');
    expect(currentLanguage()).toBe('en');
    expect(t('row.title')).toBe('🍿 CONTINUE WATCHING');

    host.storage.set('language', 'de');
    expect(currentLanguage()).toBe('en');
  });

  it('interpolates variables in Russian and English', () => {
    expect(t('sync.profileDeleted', { name: 'Аня' })).toBe('Профиль удалён — переключено на «Аня»');
    host.storage.set('language', 'en');
    expect(t('sync.profileDeleted', { name: 'Ann' })).toBe('Profile deleted — switched to “Ann”');
    expect(t('player.resuming', { time: '2:00' })).toBe('Resuming from 2:00');
  });

  it('localizes settings labels and descriptions', () => {
    host.storage.set('language', 'en');
    registerSettings(() => {});
    const enabled = host.settingsParams.find(item => item.param.name === 'lws_enabled');
    expect(enabled?.field.name).toBe('Enable sync');
    expect(enabled?.field.description).toBe('Share watch progress with other devices.');
    const hideCub = host.settingsParams.find(item => item.param.name === 'lws_hide_cub');
    expect(hideCub?.field.name).toBe('Hide CUB button in header');
    expect(hideCub?.field.description).toContain('standard CUB button');
  });

  it('localizes the continue row title and damaged record message', () => {
    host.storage.set('language', 'en');
    const records: MirrorRecord[] = [{
      key: 'tmdb_1', id: '1', title: 'Film', img: '/film.jpg', source: 'tmdb',
      season: 0, episode: 0, time: 50, duration: 100, percent: 50, completed: false,
      hash: 'h1', component: 'online', card: null, updatedAt: 1, device: 'd1',
    }];
    const errors: string[] = [];
    const row = new ContinueRow({
      getRecords: () => records,
      getShowRow: () => true,
      onLaunch: () => {},
      onSelectError: msg => { errors.push(msg); },
    });
    row.refresh();
    expect(host.interactionLines[0].opts.title).toBe('🍿 CONTINUE WATCHING');
    host.interactionLines[0].onSelect?.({}, { lwsync: { id: '' } });
    expect(errors).toEqual(['record is damaged']);
  });

  it('localizes the profile panel in English', () => {
    host.storage.set('language', 'en');
    const profiles: Profile[] = [{ id: 'main', name: 'Main', avatar: 'a1', createdAt: 1 }];
    const noop = (): void => {};
    const panel = new ProfilePanel({
      getProfiles: () => profiles,
      getDefaultId: () => 'main',
      getActiveId: () => 'main',
      switchActive: () => true,
      create: (_name, cb) => cb(null, profiles[0]),
      rename: (_id, _name, cb) => cb(null),
      setDefault: (_id, cb) => cb(null),
      remove: (_id, cb) => cb(null, { activeSwitched: false }),
    }, noop);
    panel.mount();
    host.$('.lws-profile-btn').trigger('hover:enter');
    const opts = host.selectCalls[0];
    expect(opts.title).toBe('Profiles');
    expect(opts.items.map((item: any) => item.title)).toEqual([
      'Main', 'Add profile', 'Manage profiles',
    ]);
    expect(opts.items[0].subtitle).toBe('Main');
    expect(opts.items[1].subtitle).toBe('New profile in the database');
    expect(opts.items[2].subtitle).toBe('Rename, delete');
  });

  it('rejects untranslated placeholder titles from both languages', () => {
    expect(validTitle('Без названия')).toBe(false);
    expect(validTitle('No title')).toBe(false);
    expect(validTitle('Untitled')).toBe(false);
    expect(validTitle('Normal title')).toBe(true);
  });
});
