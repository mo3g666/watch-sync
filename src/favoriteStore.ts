import { KEYS } from './config';
import { favoriteEntryKey, isValidFavoriteData } from './favoriteModel';
import { readMap } from './storage';
import type { FavoriteData, KeyValueStore } from './types';

export type FavoriteMirrorRecord = FavoriteData & { pending?: boolean };

export function scopedFavoriteStore(store: KeyValueStore): KeyValueStore {
  const scope = (key: string) => key.indexOf('lws_') === 0 ? 'lws_fav_' + key.slice(4) : key;
  return {
    get: (key, def) => store.get(scope(key), def),
    set: (key, value) => store.set(scope(key), value),
    remove: key => store.remove(scope(key)),
  };
}

export function favoriteInitializedKey(space: string, profileId: string): string {
  return KEYS.FAVORITE_INIT_PREFIX + space + '_' + profileId;
}

export class FavoriteMirror {
  private readonly storageKey: string;

  constructor(private readonly store: KeyValueStore, profileId: string) {
    this.storageKey = 'lws_fav_mirror_' + profileId;
  }

  all(): Record<string, FavoriteMirrorRecord> {
    const raw = readMap<unknown>(this.store, this.storageKey);
    const result: Record<string, FavoriteMirrorRecord> = {};
    Object.keys(raw).forEach(key => {
      const entry = raw[key] as FavoriteMirrorRecord;
      if (isValidFavoriteData(entry) && favoriteEntryKey(entry.category, entry.key) === key) {
        result[key] = { ...entry, card: { ...entry.card } };
      }
    });
    return result;
  }

  get(key: string): FavoriteMirrorRecord | null {
    const records = this.all();
    return Object.prototype.hasOwnProperty.call(records, key) ? records[key] : null;
  }

  put(record: FavoriteMirrorRecord): void {
    if (!isValidFavoriteData(record)) return;
    const records = this.all();
    records[favoriteEntryKey(record.category, record.key)] = { ...record, card: { ...record.card } };
    this.replace(records);
  }

  remove(key: string): void {
    const records = this.all();
    if (!Object.prototype.hasOwnProperty.call(records, key)) return;
    delete records[key];
    this.replace(records);
  }

  replace(records: Record<string, FavoriteMirrorRecord>): void {
    this.store.set(this.storageKey, records);
  }

  clear(): void {
    this.store.remove(this.storageKey);
  }
}
