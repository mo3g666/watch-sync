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
}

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
export type MirrorRecord = RecordData & { pending?: boolean; started?: boolean };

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

export interface StorageAdapter {
  readonly initialProfileId: string;
  getState(cb: Callback<BackendState>): void;
  putProfile(profile: Profile, cb: Callback<void>): void;
  deleteProfile(id: string, cb: Callback<void>): void;
  setDefault(id: string, cb: Callback<void>): void;
  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void;
  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void;
  deleteRecord(profileId: string, key: string, cb: Callback<void>): void;
  cleanup(validProfileIds: string[], cb: Callback<void>, gate?: CleanupGate): void;
  ping(cb: Callback<void>): void;
}
