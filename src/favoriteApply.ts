import { FAVORITE_CATEGORIES, favoriteEntryKey, isValidFavoriteCategory } from './favoriteModel';
import type { FavoriteMirrorRecord } from './favoriteStore';
import { mergeCard, readFavorite, refreshFavorite } from './lampaHistory';
import type { FavoriteCard } from './lampaHistory';
import type { KeyValueStore } from './types';

let applying = false;
export function isApplyingFavorites(): boolean { return applying; }

export function buildFavoriteState(oldFavorite: Record<string, any>, records: FavoriteMirrorRecord[]): Record<string, any> {
  const favorite: Record<string, any> = { history: [], ...oldFavorite };
  FAVORITE_CATEGORIES.forEach(category => { favorite[category] = []; });
  const referenced: Record<string, boolean> = Object.create(null);
  Object.keys(favorite).forEach(key => {
    if (key === 'card' || isValidFavoriteCategory(key) || !Array.isArray(favorite[key])) return;
    favorite[key].forEach((item: any) => {
      const id = item && typeof item === 'object' ? item.id : item;
      if (typeof id === 'string' || typeof id === 'number') referenced[String(id)] = true;
    });
  });
  const oldCards: any[] = Array.isArray(oldFavorite.card) ? oldFavorite.card : [];
  const existing: Record<string, any> = Object.create(null);
  oldCards.forEach(card => {
    if (card && (typeof card.id === 'number' || typeof card.id === 'string') && !existing[String(card.id)]) existing[String(card.id)] = card;
  });
  const incoming: Record<string, FavoriteCard> = Object.create(null);
  const keys: string[] = [];
  const seen: Record<string, boolean> = Object.create(null);
  records.slice().sort((a, b) => b.updatedAt - a.updatedAt || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).forEach(record => {
    const entry = favoriteEntryKey(record.category, record.key);
    if (seen[entry]) return;
    seen[entry] = true;
    if (!incoming[record.key]) {
      const card = { ...record.card } as FavoriteCard;
      if (!card.title && card.name) card.title = card.name;
      const isTv = (typeof card.original_name === 'string' && card.original_name.trim().length > 0)
        || (typeof card.first_air_date === 'string' && card.first_air_date.trim().length > 0)
        || (typeof card.number_of_seasons === 'number' && card.number_of_seasons > 0);
      if (!isTv) {
        // Repair snapshots saved before movies were distinguished from TV.
        delete card.name;
        delete card.original_name;
      }
      // Preserve id type for native arrays we do not manage.
      if (referenced[record.key] && existing[record.key]) card.id = existing[record.key].id;
      incoming[record.key] = existing[record.key] ? mergeCard(existing[record.key], card) : card;
      keys.push(record.key);
    }
    favorite[record.category].push(incoming[record.key].id);
  });
  const cards: any[] = [];
  const placed: Record<string, boolean> = Object.create(null);
  oldCards.forEach(card => {
    if (!card || (typeof card.id !== 'string' && typeof card.id !== 'number')) return;
    const key = String(card.id);
    if (placed[key] || (!referenced[key] && !incoming[key])) return;
    cards.push(incoming[key] || card);
    placed[key] = true;
  });
  keys.forEach(key => { if (!placed[key]) cards.push(incoming[key]); });
  favorite.card = cards;
  return favorite;
}

export function applyProfileFavorites(store: KeyValueStore, records: FavoriteMirrorRecord[]): void {
  try { store.get<unknown>('favorite', null); }
  catch { return; }
  const oldFavorite = readFavorite(store);
  const favorite = buildFavoriteState(oldFavorite || {}, records);
  applying = true;
  try {
    if (oldFavorite && JSON.stringify(oldFavorite) === JSON.stringify(favorite)) return;
    store.set('favorite', favorite);
    refreshFavorite();
  } finally {
    applying = false;
  }
}
