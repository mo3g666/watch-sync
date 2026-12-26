import { validTitle } from './metadata';
import type { KeyValueStore, MirrorRecord, RecordData } from './types';

const FAVORITE_KEY = 'favorite';
const HISTORY_LIMIT = 100;

const CARD_FIELDS: string[] = [
  'id',
  'source',
  'title',
  'name',
  'original_name',
  'original_title',
  'poster_path',
  'backdrop_path',
  'release_date',
  'first_air_date',
  'number_of_seasons',
  'vote_average',
];

const MANAGED_FIELDS: string[] = CARD_FIELDS.concat(['img']);

export interface FavoriteCard {
  [key: string]: unknown;
  id: string | number;
  source: string;
  title: string;
  name?: string;
}

export interface FavoriteHistory {
  cards: FavoriteCard[];
  history: Array<string | number>;
}

interface RecordEntry {
  record: RecordData | MirrorRecord;
  index: number;
  updatedAt: number;
}

function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function isPlainObject(value: unknown): value is Record<string, any> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (isPlainObject(value)) {
    const copy: Record<string, unknown> = {};
    Object.keys(value).forEach((key) => {
      copy[key] = cloneValue(value[key]);
    });
    return copy;
  }
  return value;
}

function isValidId(value: unknown): value is string | number {
  if (typeof value === 'number') return isFinite(value) && value !== 0;
  return typeof value === 'string' && value.trim().length > 0;
}

function pickText(values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function isValidPoster(value: unknown): value is string {
  return typeof value === 'string' && value.indexOf('/') === 0 && value.indexOf('//') !== 0;
}

function isAbsoluteImage(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function recordId(record: Record<string, any>): string | number | null {
  const card = isPlainObject(record.card) ? record.card : {};
  const cardId: unknown = card.id;
  if (typeof cardId === 'number' && isFinite(cardId) && cardId !== 0) return cardId;
  if (isValidId(record.id)) return record.id;
  if (isValidId(cardId)) return cardId;
  return null;
}

function buildHistoryCard(record: Record<string, any>, id: string | number): FavoriteCard {
  const sourceCard = isPlainObject(record.card) ? record.card : {};
  const card: Record<string, any> = {};
  CARD_FIELDS.forEach((field) => {
    if (!hasOwn(sourceCard, field)) return;
    const value = sourceCard[field];
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      card[field] = value;
    }
  });

  const title = typeof record.title === 'string' ? record.title : '';
  card.id = id;
  card.source = pickText([sourceCard.source, record.source]) || 'tmdb';
  card.title = title;

  const season = Number(record.season);
  const episode = Number(record.episode);
  const isTv = !!sourceCard.original_name || season > 0 || episode > 0;
  if (isTv) {
    card.name = pickText([sourceCard.name]) || title;
    card.original_name = pickText([sourceCard.original_name]) || title;
  } else {
    // Lampa's "Favorites" folders classify cards with `name` as TV shows.
    delete card.name;
    delete card.original_name;
  }

  const poster: unknown = card.poster_path;
  if (!isValidPoster(poster)) {
    delete card.poster_path;
    if (isAbsoluteImage(poster)) card.img = poster;
  }

  const recordImg = typeof record.img === 'string' && record.img.length > 0 ? record.img : '';
  if (recordImg) card.img = recordImg;
  else if (!card.poster_path && !card.img) {
    const sourceCardImg = typeof sourceCard.img === 'string' && sourceCard.img.length > 0
      ? sourceCard.img
      : '';
    if (sourceCardImg) card.img = sourceCardImg;
  }

  return card as FavoriteCard;
}

export function buildFavoriteHistory(records: Array<RecordData | MirrorRecord>): FavoriteHistory {
  const entries: RecordEntry[] = [];
  const list = Array.isArray(records) ? records : [];
  for (let i = 0; i < list.length; i += 1) {
    const record = list[i] as unknown;
    if (!isPlainObject(record)) continue;
    if (!validTitle(record.title)) continue;
    if (!isValidId(record.id) && !(isPlainObject(record.card) && isValidId(record.card.id))) continue;
    const updated = Number(record.updatedAt);
    entries.push({
      record: record as unknown as RecordData | MirrorRecord,
      index: i,
      updatedAt: isFinite(updated) ? updated : 0,
    });
  }
  entries.sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt;
    return left.index - right.index;
  });

  const cards: FavoriteCard[] = [];
  const history: Array<string | number> = [];
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < entries.length && cards.length < HISTORY_LIMIT; i += 1) {
    const record = entries[i].record as unknown as Record<string, any>;
    const id = recordId(record);
    if (id === null) continue;
    const key = String(id);
    if (hasOwn(seen, key)) continue;
    seen[key] = true;
    const card = buildHistoryCard(record, id);
    cards.push(card);
    history.push(card.id);
  }
  return { cards, history };
}

export function readFavorite(store: KeyValueStore): Record<string, any> | null {
  try {
    const raw = store.get<unknown>(FAVORITE_KEY, {});
    if (!isPlainObject(raw)) return null;
    return cloneValue(raw) as Record<string, any>;
  } catch (error) {
    return null;
  }
}

export function mergeCard(existing: Record<string, any>, incoming: FavoriteCard): FavoriteCard {
  const merged = cloneValue(existing) as Record<string, any>;
  MANAGED_FIELDS.forEach((field) => {
    if (hasOwn(incoming as Record<string, unknown>, field)) merged[field] = incoming[field];
    else delete merged[field];
  });
  Object.keys(incoming).forEach((field) => {
    if (MANAGED_FIELDS.indexOf(field) !== -1) return;
    merged[field] = incoming[field];
  });
  return merged as FavoriteCard;
}

export function refreshFavorite(): void {
  try {
    if (typeof Lampa === 'undefined' || !Lampa) return;
    const favoriteApi = Lampa.Favorite;
    if (favoriteApi && typeof favoriteApi.read === 'function') {
      // Lampa 4.56: read(true) reloads favorite data from storage without emitting
      // state:changed; a loud read makes the Activity stack reload the whole UI.
      favoriteApi.read(true);
    }
    const activity = Lampa.Activity;
    if (activity && typeof activity.active === 'function') {
      const active = activity.active();
      const component = active && active.component;
      if (component === 'bookmarks' || component === 'favorite') {
        const slide = active.activity;
        if (slide && typeof slide.refresh === 'function') slide.refresh();
      }
    }
  } catch (error) {
    // A failing Lampa refresh must not break profile sync.
  }
}

export function applyProfileHistory(
  store: KeyValueStore,
  records: Array<RecordData | MirrorRecord>,
): void {
  const oldFavorite = readFavorite(store);
  if (!oldFavorite) return;
  const favorite = cloneValue(oldFavorite) as Record<string, any>;
  const built = buildFavoriteHistory(records);
  const oldCards = Array.isArray(favorite.card) ? favorite.card : [];

  const existingById: Record<string, Record<string, any>> = {};
  oldCards.forEach((card: unknown) => {
    if (!isPlainObject(card) || !isValidId(card.id)) return;
    const key = String(card.id);
    if (!hasOwn(existingById, key)) existingById[key] = cloneValue(card) as Record<string, any>;
  });

  const referenced: Record<string, boolean> = {};
  Object.keys(favorite).forEach((key) => {
    if (key === 'history' || key === 'card') return;
    const value = favorite[key];
    if (!Array.isArray(value)) return;
    value.forEach((item: unknown) => {
      let idValue: unknown = item;
      if (isPlainObject(item) && isValidId(item.id)) idValue = item.id;
      if (isValidId(idValue)) referenced[String(idValue)] = true;
    });
  });

  const result: FavoriteCard[] = [];
  const positions: Record<string, number> = {};
  oldCards.forEach((card: unknown) => {
    if (!isPlainObject(card) || !isValidId(card.id)) return;
    const key = String(card.id);
    if (!hasOwn(referenced, key) || hasOwn(positions, key)) return;
    positions[key] = result.length;
    result.push(cloneValue(card) as FavoriteCard);
  });

  built.cards.forEach((nextCard) => {
    const key = String(nextCard.id);
    if (hasOwn(positions, key)) {
      const index = positions[key];
      const existing = existingById[key] || result[index];
      result[index] = mergeCard(existing, nextCard);
      return;
    }
    positions[key] = result.length;
    const existing = existingById[key];
    result.push(existing ? mergeCard(existing, nextCard) : cloneValue(nextCard) as FavoriteCard);
  });

  favorite.card = result;
  favorite.history = built.history;

  try {
    if (JSON.stringify(favorite) === JSON.stringify(oldFavorite)) return;
  } catch (error) {
    // Unserializable existing data: fall through and overwrite it.
  }

  try {
    store.set(FAVORITE_KEY, favorite);
  } catch (error) {
    return;
  }
  refreshFavorite();
}
