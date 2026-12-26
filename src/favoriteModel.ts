import { compactCard } from './metadata';
import type { CompactCard, FavoriteCategory, FavoriteData, FavoriteDraft, RecordData } from './types';

export const FAVORITE_CATEGORIES: FavoriteCategory[] = ['book', 'like', 'wath'];

export function favoriteEntryKey(category: FavoriteCategory, key: string): string {
  return category + '|' + key;
}

export function isValidFavoriteCategory(value: unknown): value is FavoriteCategory {
  return value === 'book' || value === 'like' || value === 'wath';
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validId(id: unknown): id is string | number {
  return typeof id === 'string' ? !!id.trim() : typeof id === 'number' && isFinite(id) && id !== 0;
}

export function isValidFavoriteDraft(value: unknown): value is FavoriteDraft {
  return object(value) && isValidFavoriteCategory(value.category) && typeof value.key === 'string'
    && typeof value.device === 'string' && object(value.card) && validId(value.card.id)
    && String(value.card.id) === value.key && typeof value.card.title === 'string' && typeof value.card.source === 'string'
    && ['name', 'original_title', 'original_name', 'poster_path', 'backdrop_path', 'release_date', 'first_air_date', 'img']
      .every(field => (value.card as Record<string, unknown>)[field] === undefined || typeof (value.card as Record<string, unknown>)[field] === 'string')
    && ['number_of_seasons', 'vote_average'].every(field => {
      const n = (value.card as Record<string, unknown>)[field];
      return n === undefined || (typeof n === 'number' && isFinite(n));
    });
}

export function isValidFavoriteData(value: unknown): value is FavoriteData {
  return object(value) && typeof value.updatedAt === 'number' && isFinite(value.updatedAt)
    && value.updatedAt >= 0 && isValidFavoriteDraft(value);
}

export function favoriteCardFromEvent(card: unknown): CompactCard | null {
  if (!object(card) || !validId(card.id)) return null;
  const snapshot = compactCard(card, { id: String(card.id), source: '', title: '' });
  if (!snapshot) return null;
  snapshot.id = card.id;
  if (typeof card.img === 'string' && card.img) snapshot.img = card.img;
  return snapshot;
}

export function favoriteCardFromRecord(record: RecordData): CompactCard | null {
  return favoriteCardFromEvent({ id: record.id, source: record.source, title: record.title, img: record.img, ...record.card });
}

export function favoriteFingerprint(record: FavoriteDraft | FavoriteData): string {
  const { card, category, device, key } = record;
  return JSON.stringify({ card, category, device, key }, (_field, value) => {
    if (!object(value)) return value;
    const sorted: Record<string, unknown> = Object.create(null);
    Object.keys(value).sort().forEach(k => { sorted[k] = value[k]; });
    return sorted;
  });
}
