import { LIMITS } from '../config';
import { httpJson } from '../http';
import type { HttpRequestOptions } from '../http';
import { log } from '../log';
import type { AdapterConfig, BackendState, Callback, Profile, RecordData, RecordDraft, StorageAdapter } from '../types';

type Nodes<T> = Record<string, T | null>;
type StoredRecord = Omit<RecordData, 'key'> & { key?: string | null };

function keys(nodes: object | null | undefined): string[] {
  return nodes && typeof nodes === 'object' ? Object.keys(nodes) : [];
}

function encodePath(parts: string[]): string | null {
  try {
    return parts.map(part => encodeURIComponent(part)).join('/');
  } catch {
    return null;
  }
}

function inOrder(items: string[], visit: (item: string, next: Callback<void>) => void, cb: Callback<void>): void {
  let index = 0;
  const next: Callback<void> = err => {
    if (err || index === items.length) cb(err);
    else visit(items[index++], next);
  };
  next(null);
}

function historyList(nodes: Nodes<StoredRecord> | null | undefined, limit: number): RecordData[] {
  const records: RecordData[] = [];
  if (nodes) keys(nodes).forEach(key => {
    const record = nodes[key];
    if (record && typeof record === 'object') records.push({ ...record, key: record.key ?? key });
  });
  return records.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

export class FirebaseAdapter implements StorageAdapter {
  readonly initialProfileId = 'main';
  private readonly base: string | null;

  constructor(config: AdapterConfig, private readonly http: typeof httpJson = httpJson, private readonly now: () => number = () => Date.now()) {
    const key = encodePath([config.key]);
    this.base = key === null ? null : config.url.replace(/\/+$/, '') + '/lampa_sync/' + key;
  }

  private request<T>(method: HttpRequestOptions['method'], parts: string[], cb: Callback<T>, query = '', data?: unknown): void {
    const path = encodePath(parts);
    if (this.base === null || path === null) {
      cb({ status: 0, message: 'Invalid Firebase path' });
      return;
    }
    const opts: HttpRequestOptions = { method, url: this.base + '/' + path + '.json' + query };
    if (data !== undefined) opts.data = data;
    this.http<T>(opts, cb);
  }

  getState(cb: Callback<BackendState>): void {
    this.request<Nodes<Profile> | null>('GET', ['profiles'], (err, nodes) => {
      if (err) return cb(err);
      const profiles: Profile[] = [];
      if (nodes) keys(nodes).forEach(key => {
        const profile = nodes[key];
        if (profile && typeof profile === 'object') profiles.push({ ...profile, id: profile.id || key });
      });
      this.request<string | null>('GET', ['meta', 'default'], (defaultErr, id) => {
        if (defaultErr) return cb(defaultErr);
        cb(null, { profiles, defaultProfileId: id ?? null });
      });
    });
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    this.request('PUT', ['profiles', profile.id], err => cb(err), '', profile);
  }

  deleteProfile(id: string, cb: Callback<void>): void {
    this.request('DELETE', ['history', id], err => {
      if (err) return cb(err);
      this.request('DELETE', ['profiles', id], profileErr => cb(profileErr));
    });
  }

  setDefault(id: string, cb: Callback<void>): void {
    this.request('PUT', ['meta', 'default'], err => cb(err), '', id);
  }

  listHistory(profileId: string, limit: number, cb: Callback<RecordData[]>): void {
    const path = ['history', profileId];
    const finish: Callback<Nodes<StoredRecord> | null> = (err, nodes) => {
      if (err) return cb(err);
      if (nodes !== null && (typeof nodes !== 'object' || Array.isArray(nodes))) {
        return cb({ status: 0, message: 'Invalid Firebase response' });
      }
      cb(null, historyList(nodes, limit));
    };
    this.request<Nodes<StoredRecord> | null>('GET', path, (err, nodes) => {
      if (err && err.status === 400) {
        log('Firebase history index query failed (HTTP 400); reading without the updatedAt index.');
        this.request('GET', path, finish);
      } else {
        finish(err, nodes);
      }
    }, '?orderBy=%22updatedAt%22&limitToLast=' + limit);
  }

  putRecord(profileId: string, key: string, record: RecordDraft, cb: Callback<RecordData>): void {
    const path = ['history', profileId, key];
    const data = { ...record, updatedAt: { '.sv': 'timestamp' } };
    this.request<RecordData | null>('PUT', path, (err, saved) => {
      if (err) return cb(err);
      if (saved && typeof saved.updatedAt === 'number') return cb(null, saved);
      this.request('GET', path, cb);
    }, '', data);
  }

  deleteRecord(profileId: string, key: string, cb: Callback<void>): void {
    this.request('DELETE', ['history', profileId, key], err => cb(err));
  }

  cleanup(validProfileIds: string[], cb: Callback<void>): void {
    const cutoff = this.now() - LIMITS.COMPLETED_RETENTION_MS;
    this.request<Nodes<true> | null>('GET', ['history'], (err, nodes) => {
      if (err) return cb(err);
      const orphans = keys(nodes).filter(id => validProfileIds.indexOf(id) === -1);
      inOrder(orphans, (id, next) => this.request('DELETE', ['history', id], deleteErr => next(deleteErr)), orphanErr => {
        if (orphanErr) return cb(orphanErr);
        inOrder(validProfileIds, (id, nextProfile) => {
          this.request<Nodes<StoredRecord> | null>('GET', ['history', id], (readErr, history) => {
            if (readErr) return nextProfile(readErr);
            if (!history) return nextProfile(null);
            const expired = keys(history).filter(key => {
              const record = history[key];
              return !!record && record.completed === true && typeof record.updatedAt === 'number' && record.updatedAt < cutoff;
            });
            inOrder(expired, (key, nextRecord) => this.deleteRecord(id, key, nextRecord), nextProfile);
          });
        }, cb);
      });
    }, '?shallow=true');
  }

  ping(cb: Callback<void>): void {
    this.request('GET', ['profiles'], err => cb(err));
  }
}
