import { describe, expect, it } from 'vitest';
import type { BackendState, Callback, Profile, RecordData, RecordDraft, StorageAdapter } from '../../src/types';

export function call<T>(fn: (cb: Callback<T>) => void): Promise<T> {
  return new Promise((resolve, reject) => fn((err, result) => {
    if (err) reject(Object.assign(new Error(err.message), { status: err.status }));
    else resolve(result as T);
  }));
}

const draft: RecordDraft = {
  key: 'tmdb_1', id: 1, title: 'A', img: '', source: 'tmdb', season: 0, episode: 0,
  time: 100, duration: 1000, percent: 10, completed: false, hash: 'h1', component: '',
  card: null, device: 'd1',
};

export function runAdapterContract(label: string, makeAdapter: () => StorageAdapter): void {
  describe(label + ' adapter contract', () => {
    it('manages profiles and single default', async () => {
      const a = makeAdapter();
      expect(await call<BackendState>(cb => a.getState(cb))).toEqual({ profiles: [], defaultProfileId: null });
      const p: Profile = { id: a.initialProfileId, name: 'Основной', avatar: 'a1', createdAt: 1000 };
      await call<void>(cb => a.putProfile(p, cb));
      await call<void>(cb => a.setDefault(p.id, cb));
      const state = await call<BackendState>(cb => a.getState(cb));
      expect(state.profiles.find(x => x.id === p.id)?.name).toBe('Основной');
      expect(state.defaultProfileId).toBe(p.id);

      const other = { ...p, id: 'otherprofile001', name: 'Второй' };
      await call<void>(cb => a.putProfile(other, cb));
      await call<void>(cb => a.setDefault(other.id, cb));
      await call<void>(cb => a.putProfile({ ...p, name: 'Новое' }, cb));
      const updated = await call<BackendState>(cb => a.getState(cb));
      expect(updated.profiles.find(x => x.id === p.id)?.name).toBe('Новое');
      expect(updated.defaultProfileId).toBe(other.id);
    });

    it('stores records with server updatedAt, sorts and overwrites by key', async () => {
      const a = makeAdapter();
      const p: Profile = { id: a.initialProfileId, name: 'Основной', avatar: 'a1', createdAt: 1000 };
      await call<void>(cb => a.putProfile(p, cb));
      const saved1 = await call<RecordData>(cb => a.putRecord(p.id, draft.key, draft, cb));
      expect(saved1.updatedAt).toBeGreaterThan(0);
      const saved2 = await call<RecordData>(cb => a.putRecord(p.id, 'tmdb_2', { ...draft, key: 'tmdb_2', id: 2, title: 'B' }, cb));
      expect(saved2.updatedAt).toBeGreaterThanOrEqual(saved1.updatedAt);
      const latest = await call<RecordData[]>(cb => a.listHistory(p.id, 1, cb));
      expect(latest.map(r => r.key)).toEqual(['tmdb_2']);

      const updated = await call<RecordData>(cb => a.putRecord(p.id, draft.key, { ...draft, time: 200, percent: 20 }, cb));
      expect(updated.time).toBe(200);
      const all = await call<RecordData[]>(cb => a.listHistory(p.id, 50, cb));
      expect(all).toHaveLength(2);
      expect(all.find(r => r.key === draft.key)?.time).toBe(200);
      await call<void>(cb => a.deleteRecord(p.id, draft.key, cb));
      expect((await call<RecordData[]>(cb => a.listHistory(p.id, 50, cb))).map(r => r.key)).toEqual(['tmdb_2']);
    });

    it('deletes profile together with history', async () => {
      const a = makeAdapter();
      const p: Profile = { id: a.initialProfileId, name: 'A', avatar: 'a1', createdAt: 1000 };
      await call<void>(cb => a.putProfile(p, cb));
      await call<RecordData>(cb => a.putRecord(p.id, draft.key, draft, cb));
      await call<void>(cb => a.deleteProfile(p.id, cb));
      expect((await call<BackendState>(cb => a.getState(cb))).profiles).toEqual([]);
      expect(await call<RecordData[]>(cb => a.listHistory(p.id, 50, cb))).toEqual([]);
    });
  });
}

export function runAdapterErrorContract(makeDeniedAdapter: () => StorageAdapter): void {
  it('propagates HTTP errors as HttpError', async () => {
    const adapter = makeDeniedAdapter();
    const denied = { status: 403, message: 'HTTP 403' };
    await expect(call<BackendState>(cb => adapter.getState(cb))).rejects.toMatchObject(denied);
    await expect(call<void>(cb => adapter.ping(cb))).rejects.toMatchObject(denied);
    await expect(call<RecordData[]>(cb => adapter.listHistory(adapter.initialProfileId, 50, cb))).rejects.toMatchObject(denied);
  });
}
