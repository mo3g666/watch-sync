import { FAVORITE_CATEGORIES, isValidFavoriteCategory } from './favoriteModel';
import { isApplyingFavorites } from './favoriteApply';
import type { FavoriteCategory } from './types';

export type FavoriteChangeAction = 'add' | 'remove';

type CategoryChangeHandler = (category: FavoriteCategory, card: unknown, action: FavoriteChangeAction) => void;

interface PendingCategory {
  initial: boolean;
  action: FavoriteChangeAction;
  card: unknown;
}

const pending: Record<string, PendingCategory | undefined> = Object.create(null);
let hideTimer: number | null = null;
let categoryHandler: CategoryChangeHandler | null = null;

function selectOpen(): boolean {
  try {
    return !!(typeof Lampa !== 'undefined' && Lampa && Lampa.Select
      && typeof Lampa.Select.opened === 'function' && Lampa.Select.opened());
  } catch {
    return false;
  }
}

function hasPending(): boolean {
  return FAVORITE_CATEGORIES.some(category => !!pending[category]);
}

function clearPending(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  FAVORITE_CATEGORIES.forEach(category => { delete pending[category]; });
}

function settle(active: any, onClose?: () => void): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  const items = active && Array.isArray(active.items) ? active.items : [];
  const changes: Array<{ category: FavoriteCategory; card: unknown; action: FavoriteChangeAction }> = [];
  FAVORITE_CATEGORIES.forEach(category => {
    const entry = pending[category];
    if (!entry) return;
    let final = entry.action === 'add';
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!item || item.where !== category) continue;
      final = item.checked === true;
      break;
    }
    if (final !== entry.initial) {
      changes.push({ category, card: entry.card, action: final ? 'add' : 'remove' });
    }
  });
  clearPending();
  if (categoryHandler) {
    const handler = categoryHandler;
    changes.forEach(change => {
      try { handler(change.category, change.card, change.action); }
      catch { /* A failing listener must not break Lampa event dispatch. */ }
    });
  }
  if (typeof onClose === 'function') {
    try { onClose(); } catch { /* Menu close listener failure must not break Lampa. */ }
  }
}

function deliver(handler: CategoryChangeHandler, category: FavoriteCategory, card: unknown, action: FavoriteChangeAction): void {
  const entry = pending[category];
  if (!entry && selectOpen()) {
    pending[category] = { initial: action === 'remove', action, card };
    return;
  }
  if (entry) {
    entry.action = action;
    entry.card = card;
    return;
  }
  handler(category, card, action);
}

export function hookFavoriteCategories(onChange: CategoryChangeHandler): void {
  categoryHandler = onChange;
  const handle = (method: string, event: any): void => {
    if (!event || typeof event !== 'object') return;
    if (isApplyingFavorites()) return;
    if (method === 'remove' && event.method && event.method !== 'id') return;
    if (!isValidFavoriteCategory(event.where)) return;
    deliver(onChange, event.where, event.card, method === 'remove' ? 'remove' : 'add');
  };
  const favorite = typeof Lampa !== 'undefined' && Lampa ? Lampa.Favorite : null;
  const listener = favorite && favorite.listener;
  if (listener && typeof listener.follow === 'function') {
    listener.follow('add', (event: any) => handle('add', event));
    listener.follow('added', (event: any) => handle('add', event));
    listener.follow('remove', (event: any) => handle('remove', event));
    return;
  }
  const appListener = typeof Lampa !== 'undefined' && Lampa ? Lampa.Listener : null;
  if (!appListener || typeof appListener.follow !== 'function') return;
  appListener.follow('state:changed', (event: any) => {
    if (!event || typeof event !== 'object' || event.target !== 'favorite') return;
    if (event.method !== 'add' && event.method !== 'added' && event.method !== 'remove') return;
    const method = event.method === 'remove' ? 'remove' : 'add';
    const removeMethod = event.method === 'remove' && event.data && event.data.method ? event.data.method : undefined;
    handle(method, { where: event.type, card: event.card, method: removeMethod });
  });
}

export function hookFavoriteMenu(onClose?: () => void): void {
  const select = typeof Lampa !== 'undefined' && Lampa ? Lampa.Select : null;
  const listener = select && select.listener;
  if (!listener || typeof listener.follow !== 'function') return;
  listener.follow('close', (event: any) => {
    settle(event && event.active, onClose);
  });
  listener.follow('hide', (event: any) => {
    if (!hasPending()) return;
    const active = event && event.active;
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      settle(active, onClose);
    }, 0);
  });
  listener.follow('preshow', () => {
    clearPending();
  });
}
