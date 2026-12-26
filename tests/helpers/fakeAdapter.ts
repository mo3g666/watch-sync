import type { BackendState, Callback, CleanupGate, HttpError, Profile, RecordData, RecordDraft, StorageAdapter } from '../../src/types';

function cloneProfile(profile: Profile): Profile {
  return { ...profile };
}

function cloneRecord(record: RecordData): RecordData {
  return { ...record, card: record.card ? { ...record.card } : null };
}

export class FakeAdapter implements StorageAdapter {
  readonly initialProfileId = 'main';
  profiles: Record<string, Profile> = {};
  history: Record<string, Record<string, RecordData>> = {};
  defaultProfileId: string | null = null;
  serverNow = 10000;
  nextError: HttpError | null = null;
  private injected: Record<string, HttpError> = {};

  injectError(method: string, error: HttpError): void {
    this.injected[method] = error;
  }

  private fail<T>(method: string, cb: Callback<T>): boolean {
    const injected = this.injected[method] || null;
    if (injected) {
      delete this.injected[method];
      cb(injected);
      return true;
    }
    if (this.nextError) {
      const error = this.nextError;
      this.nextError = null;
      cb(error);
      return true;
    }
    return false;
  }

  seedProfile(profile: Profile): void {
    this.profiles[profile.id] = cloneProfile(profile);
  }

  seedRecord(profileId: string, record: RecordData): void {
    if (!this.history[profileId]) this.history[profileId] = {};
    this.history[profileId][record.key] = cloneRecord(record);
  }

  setDefaultRaw(id: string | null): void {
    this.defaultProfileId = id;
  }

  getState(cb: Callback<BackendState>): void {
    if (this.fail('getState', cb)) return;
    const profiles = Object.keys(this.profiles).map(id => cloneProfile(this.profiles[id]));
    cb(null, { profiles, defaultProfileId: this.defaultProfileId });
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    if (this.fail('putProfile', cb)) return;
    this.profiles[profile.id] = cloneProfile(profile);
    cb(null);
  }

  deleteProfile(id: string, cb: Callback<void>): void {
    if (this.fail('deleteProfile', cb)) return;
    delete this.profiles[id];
    delete this.history[id];
    cb(null);
  }

  setDefault(id: string, cb: Callback<void>): void {
    if (this.fail('setDefault', cb)) return;
    this.defaultProfileId = id;
    cb(null);
  }

  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void {
    if (this.fail('listHistory', cb)) return;
    const bucket = this.history[profileId] || {};
    const records = Object.keys(bucket)
      .map(key => cloneRecord(bucket[key]))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
    cb(null, records);
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void {
    if (this.fail('putRecord', cb)) return;
    if (!this.history[profileId]) this.history[profileId] = {};
    const saved: RecordData = { ...record, key, updatedAt: this.serverNow++ };
    this.history[profileId][key] = cloneRecord(saved);
    cb(null, cloneRecord(saved));
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>): void {
    if (this.fail('deleteRecord', cb)) return;
    if (this.history[profileId]) delete this.history[profileId][key];
    cb(null);
  }

  cleanup(validProfileIds: string[], cb: Callback<void>, _gate?: CleanupGate): void {
    if (this.fail('cleanup', cb)) return;
    const historyIds = Object.keys(this.history);
    for (let index = 0; index < historyIds.length; index += 1) {
      if (validProfileIds.indexOf(historyIds[index]) === -1) delete this.history[historyIds[index]];
    }
    cb(null);
  }

  ping(cb: Callback<void>): void {
    if (this.fail('ping', cb)) return;
    cb(null);
  }
}
