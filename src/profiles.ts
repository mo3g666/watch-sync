import { KEYS } from './config';
import { t } from './i18n';
import type { Callback, HttpError, KeyValueStore, Profile, StorageAdapter } from './types';

export interface LoadResult {
  activeChanged: boolean;
  deletedActiveId: string | null;
  defaultRepaired: boolean;
  removedIds: string[];
}

function copyProfile(profile: Profile): Profile {
  return { ...profile };
}

function copyProfiles(profiles: Profile[]): Profile[] {
  const result: Profile[] = [];
  for (let index = 0; index < profiles.length; index += 1) result.push(copyProfile(profiles[index]));
  return result;
}

function hasProfile(profiles: Profile[], id: string | null): boolean {
  if (id === null) return false;
  for (let index = 0; index < profiles.length; index += 1) {
    if (profiles[index].id === id) return true;
  }
  return false;
}

function oldestProfile(profiles: Profile[]): Profile {
  let chosen = profiles[0];
  for (let index = 1; index < profiles.length; index += 1) {
    const candidate = profiles[index];
    if (candidate.createdAt < chosen.createdAt
      || (candidate.createdAt === chosen.createdAt && candidate.id < chosen.id)) {
      chosen = candidate;
    }
  }
  return chosen;
}

function localError(status: number, message: string): HttpError {
  return { status, message };
}

export function generateProfileId(): string {
  const raw = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2);
  let id = raw.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 15);
  while (id.length < 15) id += '0';
  return id;
}

export class ProfileManager {
  private profiles: Profile[] = [];
  private defaultId: string | null = null;
  private activeId = '';

  constructor(private readonly adapter: StorageAdapter, private readonly store: KeyValueStore) {
    const stored = store.get<unknown>(KEYS.ACTIVE_PROFILE, '');
    this.activeId = typeof stored === 'string' ? stored : '';
  }

  load(cb: Callback<LoadResult>): void {
    this.adapter.getState((stateErr, state) => {
      if (stateErr) return cb(stateErr);
      const loaded = state && Array.isArray(state.profiles) ? copyProfiles(state.profiles) : [];
      if (loaded.length === 0) {
        const profile: Profile = {
          id: this.adapter.initialProfileId,
          name: t('profiles.defaultName'),
          avatar: 'a1',
          createdAt: Date.now(),
        };
        this.adapter.putProfile(profile, putErr => {
          if (putErr) return cb(putErr);
          this.adapter.setDefault(profile.id, defaultErr => {
            if (defaultErr) return cb(defaultErr);
            this.finishLoad([profile], profile.id, false, cb);
          });
        });
        return;
      }
      const currentDefault = state ? state.defaultProfileId : null;
      if (!hasProfile(loaded, currentDefault)) {
        const chosen = oldestProfile(loaded);
        this.adapter.setDefault(chosen.id, repairErr => {
          if (repairErr) return cb(repairErr);
          this.finishLoad(loaded, chosen.id, true, cb);
        });
        return;
      }
      this.finishLoad(loaded, currentDefault as string, false, cb);
    });
  }

  private finishLoad(loaded: Profile[], defaultId: string, defaultRepaired: boolean, cb: Callback<LoadResult>): void {
    let active: string;
    let activeChanged: boolean;
    let deletedActiveId: string | null = null;
    try {
      const stored = this.store.get<unknown>(KEYS.ACTIVE_PROFILE, '');
      const oldActive = typeof stored === 'string' ? stored : '';
      activeChanged = !hasProfile(loaded, oldActive);
      active = activeChanged ? defaultId : oldActive;
      if (activeChanged) {
        deletedActiveId = oldActive.length > 0 ? oldActive : null;
        this.store.set(KEYS.ACTIVE_PROFILE, active);
      }
    } catch {
      return cb(localError(0, t('profiles.activeSaveError')));
    }
    const removedIds = this.profiles.filter(profile => !hasProfile(loaded, profile.id)).map(profile => profile.id);
    this.profiles = loaded;
    this.defaultId = defaultId;
    this.activeId = active;
    cb(null, { activeChanged, deletedActiveId, defaultRepaired, removedIds });
  }

  getProfiles(): Profile[] {
    return copyProfiles(this.profiles);
  }

  resetProfileCache(): void {
    this.profiles = [];
    this.defaultId = null;
  }

  getDefaultId(): string | null {
    return this.defaultId;
  }

  getActiveId(): string {
    return this.activeId;
  }

  getActiveProfile(): Profile | null {
    for (let index = 0; index < this.profiles.length; index += 1) {
      if (this.profiles[index].id === this.activeId) return copyProfile(this.profiles[index]);
    }
    return null;
  }

  switchActive(id: string): boolean {
    if (!hasProfile(this.profiles, id)) return false;
    this.store.set(KEYS.ACTIVE_PROFILE, id);
    this.activeId = id;
    return true;
  }

  private indexOf(id: string): number {
    for (let index = 0; index < this.profiles.length; index += 1) {
      if (this.profiles[index].id === id) return index;
    }
    return -1;
  }

  create(name: string, cb: Callback<Profile>): void {
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed.length === 0) {
      cb(localError(400, t('profiles.nameRequired')));
      return;
    }
    const profile: Profile = {
      id: generateProfileId(),
      name: trimmed,
      avatar: 'a' + ((this.profiles.length % 6) + 1),
      createdAt: Date.now(),
    };
    this.adapter.putProfile(profile, err => {
      if (err) return cb(err);
      this.profiles.push(profile);
      cb(null, copyProfile(profile));
    });
  }

  rename(id: string, name: string, cb: Callback<void>): void {
    const index = this.indexOf(id);
    if (index === -1) {
      cb(localError(404, t('profiles.notFound')));
      return;
    }
    const trimmed = typeof name === 'string' ? name.trim() : '';
    if (trimmed.length === 0) {
      cb(localError(400, t('profiles.nameRequired')));
      return;
    }
    const existing = this.profiles[index];
    const updated: Profile = {
      id: existing.id,
      name: trimmed,
      avatar: existing.avatar,
      createdAt: existing.createdAt,
    };
    if (existing.updatedAt !== undefined) updated.updatedAt = existing.updatedAt;
    this.adapter.putProfile(updated, err => {
      if (err) return cb(err);
      const currentIndex = this.indexOf(updated.id);
      if (currentIndex === -1) {
        // The profile was removed from the cache while putProfile was in
        // flight. Do not resurrect it in the cache; remove the record that
        // putProfile may have recreated in storage and report completion.
        this.adapter.deleteProfile(updated.id, cleanupErr => {
          if (cleanupErr) return cb(cleanupErr);
          cb(null);
        });
        return;
      }
      this.profiles[currentIndex] = updated;
      cb(null);
    });
  }

  setDefault(id: string, cb: Callback<void>): void {
    if (!hasProfile(this.profiles, id)) {
      cb(localError(404, t('profiles.notFound')));
      return;
    }
    this.adapter.setDefault(id, err => {
      if (err) return cb(err);
      this.defaultId = id;
      cb(null);
    });
  }

  deleteProfile(id: string, cb: Callback<{ activeSwitched: boolean }>): void {
    const index = this.indexOf(id);
    if (index === -1) {
      cb(localError(404, t('profiles.notFound')));
      return;
    }
    if (this.defaultId === id) {
      cb(localError(400, t('profiles.cannotDeleteDefault')));
      return;
    }
    if (this.profiles.length <= 1) {
      cb(localError(400, t('profiles.cannotDeleteLast')));
      return;
    }
    const nextDefault = this.defaultId;
    this.adapter.deleteProfile(id, err => {
      if (err) return cb(err);
      const remaining: Profile[] = [];
      for (let i = 0; i < this.profiles.length; i += 1) {
        if (this.profiles[i].id !== id) remaining.push(this.profiles[i]);
      }
      this.profiles = remaining;
      let activeSwitched = false;
      if (this.activeId === id) {
        activeSwitched = true;
        this.activeId = nextDefault === null ? '' : nextDefault;
        this.store.set(KEYS.ACTIVE_PROFILE, this.activeId);
      }
      cb(null, { activeSwitched });
    });
  }
}
