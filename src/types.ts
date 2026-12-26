export type BackendId = 'firebase' | 'pocketbase';

export interface PluginConfig {
  enabled: boolean;
  backend: BackendId | '';
  url: string;
  key: string;
  showRow: boolean;
  hideCub: boolean;
  debug: boolean;
}

export interface CompactCard {
  id: string | number;
  source: string;
  title: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  poster_path?: string;
  backdrop_path?: string;
  release_date?: string;
  first_air_date?: string;
  number_of_seasons?: number;
  vote_average?: number;
  img?: string;
}

export type FavoriteCategory = 'book' | 'like' | 'wath';

export interface FavoriteData {
  key: string;
  category: FavoriteCategory;
  card: CompactCard;
  updatedAt: number;
  device: string;
}

export type FavoriteDraft = Omit<FavoriteData, 'updatedAt'>;

export interface Profile {
  id: string;
  name: string;
  avatar: string;
  createdAt: number;
  updatedAt?: number;
}

export interface RecordData {
  key: string;
  id: string | number;
  title: string;
  img: string;
  source: string;
  season: number;
  episode: number;
  time: number;
  duration: number;
  percent: number;
  completed: boolean;
  hash: string;
  component: string;
  card: CompactCard | null;
  updatedAt: number;
  device: string;
}

export type RecordDraft = Omit<RecordData, 'updatedAt'>;
export type MirrorRecord = RecordData & { pending?: boolean; started?: boolean; replacedEpisode?: { season: number; episode: number } };

export interface BackendState {
  profiles: Profile[];
  defaultProfileId: string | null;
}

export interface AdapterConfig {
  url: string;
  key: string;
}

export interface HttpError {
  status: number;
  message: string;
}

export type Callback<T = void> = (err: HttpError | null, result?: T) => void;

export interface KeyValueStore {
  get<T>(key: string, def: T): T;
  set(key: string, value: unknown): void;
  remove(key: string): void;
}

export interface CleanupCandidate {
  profileId: string;
  key: string;
  updatedAt: number;
  orphan: boolean;
}

export type CleanupGate = (candidate: CleanupCandidate,
  run: (stillSafe: () => boolean, done: Callback<void>) => void, done: Callback<void>) => void;

export interface HistoryMutation {
  createdAt: number;
  current: () => boolean;
  preparePut?: (version: string, content: string) => 'send' | 'applied' | 'superseded' | 'blocked';
  prepareDelete?: (version: string) => 'send' | 'superseded' | 'blocked';
  applied: () => void;
}

export interface StorageAdapter {
  readonly initialProfileId: string;
  readonly guardedHistory?: boolean;
  readonly guardedFavorites?: boolean;
  readonly emptyHistoryAuthoritative?: boolean;
  getState(cb: Callback<BackendState>): void;
  createInitialProfile?(profile: Profile, cb: Callback<void>): void;
  renameProfile?(profile: Profile, cb: Callback<void>): void;
  putProfile(profile: Profile, cb: Callback<void>): void;
  deleteProfile(id: string, cb: Callback<void>): void;
  setDefault(id: string, cb: Callback<void>): void;
  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void;
  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>, guard?: HistoryMutation): void;
  deleteRecord(profileId: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void;
  listFavorites(profileId: string, limit: number, cb: Callback<FavoriteData[]>): void;
  putFavorite(profileId: string, category: string, key: string, draft: FavoriteDraft, cb: Callback<FavoriteData>, guard?: HistoryMutation): void;
  deleteFavorite(profileId: string, category: string, key: string, cb: Callback<void>, guard?: HistoryMutation): void;
  cleanup(validProfileIds: string[], cb: Callback<void>, gate?: CleanupGate): void;
  ping(cb: Callback<void>): void;
}
