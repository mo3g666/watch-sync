import { beforeEach, describe, expect, it } from 'vitest';
import { KEYS } from '../src/config';
import { generateProfileId, ProfileManager } from '../src/profiles';
import { lampaStore } from '../src/storage';
import type { Callback, Profile } from '../src/types';
import { call } from './helpers/adapterContract';
import { FakeAdapter } from './helpers/fakeAdapter';
import { createHost } from './helpers/host';

let store: ReturnType<typeof lampaStore>;

beforeEach(() => {
  createHost();
  store = lampaStore();
});

function emptyManager(): { adapter: FakeAdapter; manager: ProfileManager } {
  const adapter = new FakeAdapter();
  return { adapter, manager: new ProfileManager(adapter, store) };
}

class DelayedPutAdapter extends FakeAdapter {
  private holdPut = false;
  private pendingPut: (() => void) | null = null;

  holdNextPut(): void {
    this.holdPut = true;
  }

  hasPendingPut(): boolean {
    return this.pendingPut !== null;
  }

  releasePut(): void {
    const run = this.pendingPut;
    this.pendingPut = null;
    if (run) run();
  }

  putProfile(profile: Profile, cb: Callback<void>): void {
    if (this.holdPut) {
      this.holdPut = false;
      this.pendingPut = () => super.putProfile(profile, cb);
      return;
    }
    super.putProfile(profile, cb);
  }
}

describe('ProfileManager', () => {
  it('creates the Основной profile on an empty adapter and makes it active', async () => {
    const { adapter, manager } = emptyManager();
    const result = await call(cb => manager.load(cb));

    expect(result).toMatchObject({ activeChanged: true, deletedActiveId: null, defaultRepaired: false });
    expect(manager.getDefaultId()).toBe('main');
    expect(manager.getActiveId()).toBe('main');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('main');
    expect(manager.getProfiles()).toHaveLength(1);
    expect(manager.getProfiles()[0]).toMatchObject({ id: 'main', name: 'Основной', avatar: 'a1' });
    expect(manager.getProfiles()[0].createdAt).toBeGreaterThan(0);
    expect(manager.getActiveProfile()).toMatchObject({ id: 'main', name: 'Основной', avatar: 'a1' });

    const state = await call(cb => adapter.getState(cb));
    expect(state.profiles).toHaveLength(1);
    expect(state.profiles[0]).toMatchObject({ id: 'main', name: 'Основной', avatar: 'a1' });
    expect(state.defaultProfileId).toBe('main');
  });

  it('creates a named profile with a 15-char id without making it default, then renames it', async () => {
    const { adapter, manager } = emptyManager();
    await call(cb => manager.load(cb));
    const created = await call(cb => manager.create('Кирилл', cb));

    expect(created.id).toMatch(/^[a-z0-9]{15}$/);
    expect(created.name).toBe('Кирилл');
    expect(created.avatar).toBe('a2');
    expect(created.createdAt).toBeGreaterThan(0);
    expect(manager.getDefaultId()).toBe('main');
    expect((await call(cb => adapter.getState(cb))).defaultProfileId).toBe('main');
    expect(manager.getProfiles().map(p => p.id)).toContain(created.id);

    await call(cb => manager.rename(created.id, '  Николай  ', cb));
    const renamed = manager.getProfiles().find(p => p.id === created.id);
    expect(renamed).toMatchObject({
      id: created.id, name: 'Николай', avatar: created.avatar, createdAt: created.createdAt,
    });
    const state = await call(cb => adapter.getState(cb));
    expect(state.profiles.find(p => p.id === created.id)?.name).toBe('Николай');
  });

  it('updates the right cache slot when another profile is deleted during rename', async () => {
    const adapter = new DelayedPutAdapter();
    const manager = new ProfileManager(adapter, store);
    await call(cb => manager.load(cb));
    const second = await call(cb => manager.create('Второй', cb));
    const third = await call(cb => manager.create('Третий', cb));

    adapter.holdNextPut();
    const renamePromise = call(cb => manager.rename(third.id, 'Третий новый', cb));
    expect(adapter.hasPendingPut()).toBe(true);

    await call(cb => manager.deleteProfile(second.id, cb));
    adapter.releasePut();
    await renamePromise;

    const profiles = manager.getProfiles();
    expect(profiles).toHaveLength(2);
    expect(profiles.map(p => p.id)).toEqual(['main', third.id]);
    expect(profiles.filter(p => p.id === third.id)).toHaveLength(1);
    expect(profiles.find(p => p.id === third.id)?.name).toBe('Третий новый');
    expect(profiles[0].id).toBe('main');
    const state = await call(cb => adapter.getState(cb));
    expect(state.profiles.map(p => p.id).filter(id => id === third.id)).toHaveLength(1);
    expect(state.profiles.find(p => p.id === third.id)?.name).toBe('Третий новый');
    expect(state.profiles.find(p => p.id === second.id)).toBeUndefined();
  });

  it('does not resurrect a profile deleted while its rename is in flight', async () => {
    const adapter = new DelayedPutAdapter();
    const manager = new ProfileManager(adapter, store);
    await call(cb => manager.load(cb));
    const second = await call(cb => manager.create('Второй', cb));
    const third = await call(cb => manager.create('Третий', cb));

    adapter.holdNextPut();
    const renamePromise = call(cb => manager.rename(second.id, 'Второй новый', cb));
    expect(adapter.hasPendingPut()).toBe(true);

    await call(cb => manager.deleteProfile(second.id, cb));
    adapter.releasePut();
    await renamePromise;

    const profiles = manager.getProfiles();
    expect(profiles).toHaveLength(2);
    expect(profiles.map(p => p.id)).toEqual(['main', third.id]);
    expect(profiles.find(p => p.id === second.id)).toBeUndefined();
    const state = await call(cb => adapter.getState(cb));
    expect(state.profiles.map(p => p.id)).toEqual(['main', third.id]);
    expect(adapter.profiles[second.id]).toBeUndefined();
  });

  it('assigns avatars cycling through a1..a6', async () => {
    const { manager } = emptyManager();
    await call(cb => manager.load(cb));
    const avatars = [manager.getProfiles()[0].avatar];
    for (let index = 0; index < 6; index += 1) {
      const profile = await call(cb => manager.create('P' + index, cb));
      avatars.push(profile.avatar);
    }
    expect(avatars).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a1']);
  });

  it('switches the default profile with setDefault', async () => {
    const { adapter, manager } = emptyManager();
    await call(cb => manager.load(cb));
    const second = await call(cb => manager.create('Второй', cb));

    await call(cb => manager.setDefault(second.id, cb));
    expect(manager.getDefaultId()).toBe(second.id);
    expect((await call(cb => adapter.getState(cb))).defaultProfileId).toBe(second.id);

    await expect(call(cb => manager.setDefault('missing', cb))).rejects.toMatchObject({ status: 404 });
    expect(manager.getDefaultId()).toBe(second.id);
  });

  it('rejects deleting the default profile and the only remaining profile', async () => {
    const { adapter, manager } = emptyManager();
    await call(cb => manager.load(cb));

    await expect(call(cb => manager.deleteProfile('main', cb)))
      .rejects.toMatchObject({ status: 400, message: 'Нельзя удалить основной профиль' });
    expect(manager.getProfiles()).toHaveLength(1);
    expect(adapter.profiles.main).toBeDefined();

    const second = await call(cb => manager.create('Второй', cb));
    await expect(call(cb => manager.deleteProfile('main', cb)))
      .rejects.toMatchObject({ status: 400, message: 'Нельзя удалить основной профиль' });
    expect(adapter.profiles.main).toBeDefined();

    await expect(call(cb => manager.deleteProfile(second.id, cb))).resolves.toEqual({ activeSwitched: false });
    expect(manager.getProfiles().map(p => p.id)).toEqual(['main']);
    expect(adapter.profiles[second.id]).toBeUndefined();

    // The sole remaining profile is also rejected.
    await expect(call(cb => manager.deleteProfile('main', cb))).rejects.toMatchObject({ status: 400 });
  });

  it('rejects unknown ids locally', async () => {
    const { manager } = emptyManager();
    await call(cb => manager.load(cb));

    await expect(call(cb => manager.create('   ', cb))).rejects.toMatchObject({ status: 400 });
    await expect(call(cb => manager.rename('missing', 'Имя', cb))).rejects.toMatchObject({ status: 404 });
    const created = await call(cb => manager.create('Второй', cb));
    await expect(call(cb => manager.rename(created.id, '  ', cb))).rejects.toMatchObject({ status: 400 });
    await expect(call(cb => manager.setDefault('missing', cb))).rejects.toMatchObject({ status: 404 });
    await expect(call(cb => manager.deleteProfile('missing', cb))).rejects.toMatchObject({ status: 404 });
  });

  it('propagates adapter errors from create, rename, setDefault and deleteProfile', async () => {
    const { adapter, manager } = emptyManager();
    const denied = { status: 403, message: 'HTTP 403' };
    await call(cb => manager.load(cb));
    const second = await call(cb => manager.create('B', cb));

    adapter.nextError = denied;
    await expect(call(cb => manager.create('C', cb))).rejects.toMatchObject(denied);
    expect(manager.getProfiles()).toHaveLength(2);

    adapter.nextError = denied;
    await expect(call(cb => manager.rename(second.id, 'Renamed', cb))).rejects.toMatchObject(denied);
    expect(manager.getProfiles().find(p => p.id === second.id)?.name).toBe('B');

    adapter.nextError = denied;
    await expect(call(cb => manager.setDefault(second.id, cb))).rejects.toMatchObject(denied);
    expect(manager.getDefaultId()).toBe('main');

    adapter.nextError = denied;
    await expect(call(cb => manager.deleteProfile(second.id, cb))).rejects.toMatchObject(denied);
    expect(manager.getProfiles()).toHaveLength(2);
    expect(adapter.defaultProfileId).toBe('main');
  });

  it('switches active only to known profiles and persists it', async () => {
    const { manager, adapter } = emptyManager();
    await call(cb => manager.load(cb));
    const second = await call(cb => manager.create('Второй', cb));

    expect(manager.switchActive('missing')).toBe(false);
    expect(manager.getActiveId()).toBe('main');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('main');

    expect(manager.switchActive(second.id)).toBe(true);
    expect(manager.getActiveId()).toBe(second.id);
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe(second.id);
    expect(manager.getActiveProfile()).toEqual(second);

    expect(manager.switchActive('missing')).toBe(false);
    expect(manager.getActiveId()).toBe(second.id);

    const result = await call(cb => manager.deleteProfile(second.id, cb));
    expect(result).toEqual({ activeSwitched: true });
    expect(manager.getActiveId()).toBe('main');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('main');
    expect(adapter.profiles[second.id]).toBeUndefined();
  });

  it('resets a deleted active profile to the default on the next load from another manager', async () => {
    const adapter = new FakeAdapter();
    const a = new ProfileManager(adapter, store);
    const b = new ProfileManager(adapter, store);
    await call(cb => a.load(cb));
    const p2 = await call(cb => a.create('Второй', cb));
    const defaultId = a.getDefaultId();
    expect(defaultId).toBe('main');

    await call(cb => b.load(cb));
    expect(b.switchActive(p2.id)).toBe(true);
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe(p2.id);

    const deleted = await call(cb => a.deleteProfile(p2.id, cb));
    expect(deleted).toEqual({ activeSwitched: false });

    const result = await call(cb => b.load(cb));
    expect(result).toEqual({ activeChanged: true, deletedActiveId: p2.id, defaultRepaired: false, removedIds: [p2.id] });
    expect(b.getActiveId()).toBe(defaultId);
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe(defaultId);
  });

  it('reports all removed inactive profiles only on the load that drops them', async () => {
    const { adapter, manager } = emptyManager();
    await call(cb => manager.load(cb));
    const p2 = await call(cb => manager.create('Второй', cb));
    const p3 = await call(cb => manager.create('Третий', cb));
    await call(cb => adapter.deleteProfile(p2.id, cb));
    await call(cb => adapter.deleteProfile(p3.id, cb));

    expect(await call(cb => manager.load(cb))).toMatchObject({
      removedIds: [p2.id, p3.id], activeChanged: false, deletedActiveId: null,
    });
    expect(await call(cb => manager.load(cb))).toMatchObject({ removedIds: [] });
  });

  it('repairs a dangling default to the oldest profile by createdAt then id', async () => {
    const adapter = new FakeAdapter();
    adapter.seedProfile({ id: 'p-late', name: 'Late', avatar: 'a1', createdAt: 300 });
    adapter.seedProfile({ id: 'p-b', name: 'B', avatar: 'a2', createdAt: 100 });
    adapter.seedProfile({ id: 'p-a', name: 'A', avatar: 'a3', createdAt: 100 });
    adapter.setDefaultRaw('missing');
    const manager = new ProfileManager(adapter, store);

    const result = await call(cb => manager.load(cb));
    expect(result).toEqual({ activeChanged: true, deletedActiveId: null, defaultRepaired: true, removedIds: [] });
    expect(manager.getDefaultId()).toBe('p-a');
    expect(adapter.defaultProfileId).toBe('p-a');
    expect(manager.getActiveId()).toBe('p-a');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('p-a');
  });

  it('keeps a valid default and a valid active profile on load', async () => {
    const adapter = new FakeAdapter();
    adapter.seedProfile({ id: 'p1', name: 'A', avatar: 'a1', createdAt: 100 });
    adapter.seedProfile({ id: 'p2', name: 'B', avatar: 'a2', createdAt: 200 });
    adapter.setDefaultRaw('p1');
    store.set(KEYS.ACTIVE_PROFILE, 'p2');
    const manager = new ProfileManager(adapter, store);

    const result = await call(cb => manager.load(cb));
    expect(result).toEqual({ activeChanged: false, deletedActiveId: null, defaultRepaired: false, removedIds: [] });
    expect(manager.getActiveId()).toBe('p2');
    expect(manager.getDefaultId()).toBe('p1');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('p2');
  });

  it('initializes the active id from storage before load and keeps it on a load error', async () => {
    const adapter = new FakeAdapter();
    store.set(KEYS.ACTIVE_PROFILE, 'p9');
    const manager = new ProfileManager(adapter, store);
    expect(manager.getActiveId()).toBe('p9');

    adapter.nextError = { status: 500, message: 'HTTP 500' };
    await expect(call(cb => manager.load(cb))).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
    expect(manager.getActiveId()).toBe('p9');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('p9');
  });

  it('falls back to the loaded default when the stored active profile is absent', async () => {
    const adapter = new FakeAdapter();
    adapter.seedProfile({ id: 'p1', name: 'A', avatar: 'a1', createdAt: 100 });
    adapter.setDefaultRaw('p1');
    store.set(KEYS.ACTIVE_PROFILE, 'p9');
    const manager = new ProfileManager(adapter, store);

    const result = await call(cb => manager.load(cb));
    expect(result).toEqual({ activeChanged: true, deletedActiveId: 'p9', defaultRepaired: false, removedIds: [] });
    expect(manager.getActiveId()).toBe('p1');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('p1');
  });

  it('does not corrupt cache or storage when load hits an adapter error', async () => {
    const adapter = new FakeAdapter();
    adapter.seedProfile({ id: 'p1', name: 'A', avatar: 'a1', createdAt: 10 });
    adapter.setDefaultRaw('p1');
    store.set(KEYS.ACTIVE_PROFILE, 'p1');
    const manager = new ProfileManager(adapter, store);
    await call(cb => manager.load(cb));
    const before = manager.getProfiles();

    adapter.nextError = { status: 500, message: 'HTTP 500' };
    await expect(call(cb => manager.load(cb))).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
    expect(manager.getProfiles()).toEqual(before);
    expect(manager.getDefaultId()).toBe('p1');
    expect(manager.getActiveId()).toBe('p1');
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('p1');
  });

  it('does not leave a half-cached profile when empty-adapter setup fails', async () => {
    const first = emptyManager();
    first.adapter.injectError('putProfile', { status: 500, message: 'HTTP 500' });
    await expect(call(cb => first.manager.load(cb))).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
    expect(first.manager.getProfiles()).toEqual([]);
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('');

    const second = emptyManager();
    second.adapter.injectError('setDefault', { status: 500, message: 'HTTP 500' });
    await expect(call(cb => second.manager.load(cb))).rejects.toMatchObject({ status: 500, message: 'HTTP 500' });
    expect(second.manager.getProfiles()).toEqual([]);
    expect(second.manager.getDefaultId()).toBeNull();
    expect(store.get(KEYS.ACTIVE_PROFILE, '')).toBe('');
  });

  it('returns copies from getProfiles and getActiveProfile', async () => {
    const { manager } = emptyManager();
    await call(cb => manager.load(cb));

    const profiles = manager.getProfiles();
    profiles[0].name = 'Hacked';
    profiles.push({ id: 'x', name: 'X', avatar: 'a1', createdAt: 0 });
    expect(manager.getProfiles()).toHaveLength(1);
    expect(manager.getProfiles()[0].name).toBe('Основной');

    const active = manager.getActiveProfile() as Profile;
    active.name = 'Hacked too';
    expect(manager.getActiveProfile()?.name).toBe('Основной');
  });
});

describe('generateProfileId', () => {
  it('returns 15 lowercase alphanumeric chars and differs across calls', () => {
    const first = generateProfileId();
    const second = generateProfileId();
    expect(first).toMatch(/^[a-z0-9]{15}$/);
    expect(second).toMatch(/^[a-z0-9]{15}$/);
    expect(first).not.toBe(second);
  });
});
