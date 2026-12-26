import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hookFavoriteCategories, hookFavoriteMenu } from '../src/favoriteEvents';
import type { FavoriteCategory } from '../src/types';
import { createHost } from './helpers/host';

const card = { id: 42, source: 'tmdb', title: 'A' };

function setup() {
  const host = createHost();
  const changes: Array<[FavoriteCategory, unknown, string]> = [];
  let menuOpen = false;
  host.Lampa.Select.opened = () => menuOpen;
  hookFavoriteCategories((category, eventCard, action) => changes.push([category, eventCard, action]));
  hookFavoriteMenu();
  host.selectListener.send('preshow', {});
  return {
    host, changes,
    setOpen: (value: boolean) => { menuOpen = value; },
    close: (items: unknown[]) => {
      menuOpen = false;
      host.selectListener.send('close', { active: { items } });
    },
    hide: (items: unknown[]) => {
      menuOpen = false;
      host.selectListener.send('hide', { active: { items } });
    },
  };
}

describe('favorite events and menu transaction', () => {
  beforeEach(() => { vi.useFakeTimers(); });

  it('applies category changes outside the menu immediately', () => {
    const { host, changes } = setup();
    host.Lampa.Favorite.listener.send('add', { where: 'book', card });
    host.Lampa.Favorite.listener.send('added', { where: 'like', card });
    host.Lampa.Favorite.listener.send('remove', { where: 'wath', method: 'id', card });
    expect(changes).toEqual([
      ['book', card, 'add'],
      ['like', card, 'add'],
      ['wath', card, 'remove'],
    ]);
  });

  it('ignores card removals, history and unknown categories', () => {
    const { host, changes } = setup();
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'card', card });
    host.Lampa.Favorite.listener.send('add', { where: 'history', card });
    host.Lampa.Favorite.listener.send('add', { where: 'other', card });
    host.Lampa.Favorite.listener.send('remove', { where: 'like', method: 'id', card });
    expect(changes).toEqual([['like', card, 'remove']]);
  });

  it('applies nothing when a category is unchecked and restored before closing', () => {
    const { host, changes, setOpen, close } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card });
    host.Lampa.Favorite.listener.send('add', { where: 'book', card });
    close([{ where: 'book', checked: true }]);
    expect(changes).toEqual([]);
  });

  it('removes a category when the menu is closed with it unchecked', () => {
    const { host, changes, setOpen, close } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card });
    close([{ where: 'book', checked: false }]);
    expect(changes).toEqual([['book', card, 'remove']]);
  });

  it('applies one net change per category after multiple toggles', () => {
    const { host, changes, setOpen, close } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('add', { where: 'like', card });
    host.Lampa.Favorite.listener.send('remove', { where: 'like', method: 'id', card });
    host.Lampa.Favorite.listener.send('add', { where: 'like', card });
    close([{ where: 'like', checked: true }]);
    expect(changes).toEqual([['like', card, 'add']]);
  });

  it('defers hide settlement until the current Lampa stack finishes', () => {
    const { host, changes, setOpen, hide } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card });
    hide([{ where: 'book', checked: false }]);
    expect(changes).toEqual([]);
    vi.advanceTimersByTime(0);
    expect(changes).toEqual([['book', card, 'remove']]);
  });

  it('clears stale pending changes on preshow', () => {
    const { host, changes, setOpen, close } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('remove', { where: 'book', method: 'id', card });
    host.selectListener.send('preshow', {});
    close([{ where: 'book', checked: false }]);
    expect(changes).toEqual([]);
  });

  it('falls back to the last observed action when the menu item is missing', () => {
    const { host, changes, setOpen, close } = setup();
    setOpen(true);
    host.Lampa.Favorite.listener.send('remove', { where: 'wath', method: 'id', card });
    close([]);
    expect(changes).toEqual([['wath', card, 'remove']]);
  });
});
