import { createAdapter } from './adapters';
import { Capture } from './capture';
import { getConfig, isEnabled, KEYS } from './config';
import { Deletions } from './deletions';
import { Environment } from './environment';
import { hookFavoriteCategories, hookFavoriteMenu } from './favoriteEvents';
import { favoriteCardFromEvent } from './favoriteModel';
import { hookFavoriteRemove } from './favoriteRemove';
import { scopedFavoriteStore } from './favoriteStore';
import { FavoritesSync } from './favoriteSync';
import { applyHeadUi } from './headUi';
import { httpJson } from './http';
import { t } from './i18n';
import type { HttpRequestOptions } from './http';
import { log, notify } from './log';
import { MirrorStore } from './mirror';
import { Outbox, PUT_ACK_PREFIX, PUT_ATTEMPT_PREFIX } from './outbox';
import { ProfilePanel } from './panel';
import { PlayerController } from './player';
import { ProfileManager } from './profiles';
import { ContinueRow } from './row';
import type { RowCardAction } from './row';
import { registerSettings } from './settings';
import { connectionFingerprint, connectionStorageKey } from './space';
import { lampaStore, readMap } from './storage';
import { SyncEngine } from './sync';
import type { ProfileActions } from './sync';
import type { Callback, KeyValueStore, PluginConfig, Profile, StorageAdapter } from './types';

const win: { appready?: boolean; lwsync_ready?: boolean } = typeof window !== 'undefined'
  ? window as Window & { appready?: boolean; lwsync_ready?: boolean }
  : {};
function unavailableMessage(): string {
  return t('sync.unavailable');
}

function connectionChangedMessage(): string {
  return t('sync.connectionChanged');
}

function userNotify(msg: string): void {
  if (Lampa.Noty && typeof Lampa.Noty.show === 'function') Lampa.Noty.show(msg);
}

function syncNotify(msg: string): void {
  if (msg.indexOf(t('sync.readErrorPrefix')) === 0
    || msg === unavailableMessage() || msg === connectionChangedMessage()) {
    notify(getConfig(), msg);
  } else {
    userNotify(msg);
  }
}

function hasConnectionSettings(cfg: PluginConfig): boolean {
  return (cfg.backend === 'firebase' || cfg.backend === 'pocketbase') && !!cfg.url && !!cfg.key;
}

function connect(cfg: PluginConfig, http: typeof httpJson): StorageAdapter | null {
  if (!hasConnectionSettings(cfg)) return null;
  try {
    return createAdapter(cfg.backend || 'firebase', { url: cfg.url, key: cfg.key }, http);
  } catch {
    userNotify(t('settings.connectionError'));
    return null;
  }
}

function boot(): void {
  if (win.lwsync_ready) return;
  win.lwsync_ready = true;

  const nativeStore = lampaStore();
  const environment = new Environment();
  let currentCfg = getConfig();
  let space = connectionFingerprint(currentCfg);
  let connectionEpoch = 0;
  const profileIndex = 'lws_profile_incarnations';
  const historyReadyPrefix = 'lws_history_ready_';
  function localKey(key: string, scope: string): string {
    return key === KEYS.ACTIVE_PROFILE || key === KEYS.OUTBOX || key === profileIndex
      || key.indexOf(KEYS.MIRROR_PREFIX) === 0 || key.indexOf(KEYS.SNAPSHOT_PREFIX) === 0 || key.indexOf(historyReadyPrefix) === 0
      || key.indexOf('lws_fav_') === 0
      || key.indexOf(PUT_ACK_PREFIX) === 0 || key.indexOf(PUT_ATTEMPT_PREFIX) === 0 ? connectionStorageKey(scope, key) : key;
  }
  function scopedStore(scope: () => string): KeyValueStore {
    return {
      get: (key, def) => nativeStore.get(localKey(key, scope()), def),
      set: (key, value) => nativeStore.set(localKey(key, scope()), value),
      remove: key => nativeStore.remove(localKey(key, scope())),
    };
  }
  const store = scopedStore(() => space);
  // Check each response before the adapter can continue a multi-request operation.
  function connectionHttp<T>(opts: HttpRequestOptions, cb: Callback<T>): void {
    const epoch = connectionEpoch;
    httpJson<T>(opts, (err, result) => {
      if (epoch !== connectionEpoch && !opts.finalHistoryMutation) return cb({ status: 0, message: connectionChangedMessage() });
      cb(err, result);
    });
  }
  let binding: { space: string; adapter: StorageAdapter | null } | null = null;

  function withConnection<T>(cb: Callback<T>, run: (connection: StorageAdapter, done: Callback<T>) => void, acceptLate = false): void {
    const origin = binding;
    const connection = origin?.adapter;
    const epoch = connectionEpoch;
    if (!origin || !connection || origin.space !== space || !isEnabled(currentCfg)) {
      cb({ status: 0, message: unavailableMessage() });
      return;
    }
    run(connection, (err, result) => {
      if (!acceptLate && (origin !== binding || epoch !== connectionEpoch)) {
        cb({ status: 0, message: connectionChangedMessage() });
        return;
      }
      cb(err, result);
    });
  }

  const adapter: StorageAdapter = {
    get initialProfileId() { return binding?.adapter?.initialProfileId || 'main'; },
    get guardedHistory() { return binding?.adapter?.guardedHistory; },
    get guardedFavorites() { return binding?.adapter?.guardedFavorites; },
    get emptyHistoryAuthoritative() { return binding?.adapter?.emptyHistoryAuthoritative; },
    getState(cb) { withConnection(cb, (connection, done) => connection.getState(done)); },
    createInitialProfile(profile, cb) {
      withConnection(cb, (connection, done) => connection.createInitialProfile!(profile, done));
    },
    putProfile(profile, cb) { withConnection(cb, (connection, done) => connection.putProfile(profile, done)); },
    renameProfile(profile, cb) { withConnection(cb, (connection, done) => connection.renameProfile!(profile, done)); },
    deleteProfile(id, cb) { withConnection(cb, (connection, done) => connection.deleteProfile(id, done)); },
    setDefault(id, cb) { withConnection(cb, (connection, done) => connection.setDefault(id, done)); },
    listHistory(id, limit, cb) { withConnection(cb, (connection, done) => connection.listHistory(id, limit, done)); },
    putRecord(id, key, record, cb, guard) {
      withConnection(cb, (connection, done) => connection.putRecord(id, key, record, done, guard), !!guard);
    },
    deleteRecord(id, key, cb, guard) {
      withConnection(cb, (connection, done) => connection.deleteRecord(id, key, done, guard), !!guard);
    },
    listFavorites(id, limit, cb) { withConnection(cb, (connection, done) => connection.listFavorites(id, limit, done)); },
    putFavorite(id, category, key, draft, cb, guard) {
      withConnection(cb, (connection, done) => connection.putFavorite(id, category, key, draft, done, guard), !!guard);
    },
    deleteFavorite(id, category, key, cb, guard) {
      withConnection(cb, (connection, done) => connection.deleteFavorite(id, category, key, done, guard), !!guard);
    },
    cleanup(ids, cb, gate) { withConnection(cb, (connection, done) => connection.cleanup(ids, done, gate)); },
    ping(cb) { withConnection(cb, (connection, done) => connection.ping(done)); },
  };

  const outbox = new Outbox(store);
  const deletions = new Deletions(store);
  const profiles = new ProfileManager(adapter, store, reconcileIncarnations, false);
  const mirrorFor = (id: string): MirrorStore => new MirrorStore(store, id);
  const isPlayerOpen = (): boolean => !!(Lampa.Player && typeof Lampa.Player.opened === 'function' && Lampa.Player.opened());

  function reconcileIncarnations(loaded: Profile[]): void {
    const previous = readMap<number>(store, profileIndex);
    if (loaded.length === 0 && adapter.emptyHistoryAuthoritative === false) {
      if (Object.keys(previous).length || profiles.getActiveId()) throw new Error('Empty PocketBase profile list is not authoritative');
      return;
    }
    const next: Record<string, number> = {};
    loaded.forEach(profile => {
      Object.defineProperty(next, profile.id, {
        value: profile.createdAt, enumerable: true, writable: true, configurable: true,
      });
    });
    Object.keys(previous).forEach(id => {
      if (previous[id] === next[id]) return;
      if (id === profiles.getActiveId()) {
        capture.invalidate();
        row.remove();
      }
      sync.cleanupLocalProfile(id);
    });
    store.set(profileIndex, next);
  }

  function getDeviceId(): string {
    const saved = store.get<unknown>(KEYS.DEVICE, '');
    if (typeof saved === 'string' && saved) return saved;
    const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    store.set(KEYS.DEVICE, id);
    return id;
  }

  let favorites: FavoritesSync | null = null;
  const sync = new SyncEngine({
    adapter, profiles, outbox, deletions, store, mirrorFor, getConfig: () => currentCfg, isPlayerOpen,
    canReplay: id => typeof readMap<number>(store, profileIndex)[id] === 'number',
    canPublish: id => {
      const incarnation = readMap<number>(store, profileIndex)[id];
      return typeof incarnation === 'number' && store.get<unknown>(historyReadyPrefix + id, null) === incarnation;
    },
    onHistoryLoaded: id => {
      const incarnation = readMap<number>(store, profileIndex)[id];
      if (typeof incarnation === 'number') store.set(historyReadyPrefix + id, incarnation);
      if (favorites) favorites.refresh(true);
    },
    revokePublish: id => { store.remove(historyReadyPrefix + id); },
    onProfileCleaned: id => {
      store.remove(historyReadyPrefix + id);
      if (favorites) favorites.cleanupLocalProfile(id);
    },
    getSpace: () => space,
    getIncarnation: (scope, id) => readMap<number>(nativeStore, localKey(profileIndex, scope))[id],
    outboxForSpace: scope => new Outbox(scopedStore(() => scope)),
    notify: syncNotify,
    onProfileFallback: (deletedId, activeId) => {
      if (getConfig().debug) log(t('log.profileFallback'), deletedId, activeId);
    },
    onChange: () => { row.refresh(); panel.refresh(); if (favorites) favorites.refresh(); },
    onProfileSwitched: () => { capture.invalidate(); row.forceUpdate(); panel.refresh(); if (favorites) favorites.refresh(true); },
    onRecordRemoved: key => capture.invalidateRecord(key),
    onPlayerDestroyedRefresh: () => sync.refresh(true),
  });
  favorites = new FavoritesSync({
    adapter, profiles, store,
    getConfig: () => currentCfg,
    getSpace: () => space,
    favoriteOutboxForSpace: scope => new Outbox(scopedFavoriteStore(scopedStore(() => scope))),
    favoriteDeletionsForSpace: scope => new Deletions(scopedFavoriteStore(scopedStore(() => scope))),
    getDeviceId,
    isSelectOpen: menuOpen,
    notify: syncNotify,
    onChange: () => { row.refresh(); panel.refresh(); },
  });
  const player = new PlayerController({ notify: userNotify, now: () => Date.now() });
  const capture = new Capture({
    outbox, deletions, mirrorFor, getDeviceId, getConfig: () => currentCfg,
    getActiveProfileId: () => binding && isEnabled(currentCfg) ? profiles.getActiveId() : '',
    onQueued: (profileId, key) => {
      if (binding?.adapter && isEnabled(currentCfg)) sync.queueFlush(profileId, key);
    },
    onChanged: () => { row.forceUpdate(); },
    onPlayerDestroyed: () => sync.refresh(true),
  });
  const row = new ContinueRow({
    getRecords: () => {
      const activeId = profiles.getActiveId();
      if (!activeId) return [];
      const records = mirrorFor(activeId).all();
      const hidden: Record<string, boolean> = Object.create(null);
      deletions.entries(space).forEach(entry => { if (entry.profileId === activeId) hidden[entry.key] = true; });
      return Object.keys(records)
        .map(key => records[key])
        .filter(record => !hidden[record.key]);
    },
    getProfileId: () => profiles.getActiveId(),
    getSpace: () => space,
    getShowRow: () => !!binding && isEnabled(currentCfg) && currentCfg.showRow,
    onLaunch: record => player.launch(record),
    onSelectError: userNotify,
  });
  const panelActions: ProfileActions = {
    getProfiles: () => profiles.getProfiles(),
    getDefaultId: () => profiles.getDefaultId(),
    getActiveId: () => profiles.getActiveId(),
    switchActive: id => !isPlayerOpen() && sync.switchProfile(id),
    create: (name, cb) => profiles.create(name, (err, profile) => {
      if (!err) sync.refresh(true);
      cb(err, profile);
    }),
    rename: (id, name, cb) => profiles.rename(id, name, err => {
      if (!err) sync.refresh(true);
      cb(err);
    }),
    setDefault: (id, cb) => profiles.setDefault(id, err => {
      if (!err) sync.refresh(true);
      cb(err);
    }),
    remove: (id, cb) => profiles.deleteProfile(id, (err, result) => {
      if (!err) {
        sync.cleanupLocalProfile(id);
        if (result && result.activeSwitched) { capture.invalidate(); row.remove(); }
        sync.refresh(true);
        panel.refresh();
      }
      cb(err, result);
    }),
  };
  const panel = new ProfilePanel(panelActions, syncNotify);
  let pendingFavoriteRemoval: RowCardAction | null = null;

  function menuOpen(): boolean {
    try {
      return !!(typeof Lampa !== 'undefined' && Lampa && Lampa.Select
        && typeof Lampa.Select.opened === 'function' && Lampa.Select.opened());
    } catch {
      return false;
    }
  }

  function settlePendingFavoriteRemoval(active: any): void {
    const action = pendingFavoriteRemoval;
    pendingFavoriteRemoval = null;
    if (!action) return;
    const items = active && Array.isArray(active.items) ? active.items : null;
    let historyItem: any = null;
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        if (item && item.where === 'history' && item.checkbox) {
          historyItem = item;
          break;
        }
      }
    }
    if (historyItem && historyItem.checked === false) {
      sync.removeActiveRecord(action.key, action.profileId, action.space);
    }
  }

  function bindMenuClose(): void {
    const select = typeof Lampa !== 'undefined' && Lampa ? Lampa.Select : null;
    const listener = select && select.listener;
    if (!listener || typeof listener.follow !== 'function') return;
    listener.follow('close', (event: any) => {
      settlePendingFavoriteRemoval(event && event.active);
    });
    listener.follow('hide', (event: any) => {
      if (!pendingFavoriteRemoval) return;
      const active = event && event.active;
      setTimeout(() => {
        if (pendingFavoriteRemoval) settlePendingFavoriteRemoval(active);
      }, 0);
    });
    listener.follow('preshow', () => { pendingFavoriteRemoval = null; });
  }

  function initializeConnection(): boolean {
    binding = null;
    space = connectionFingerprint(currentCfg);
    try { profiles.resetProfileCache(); }
    catch { return false; }
    binding = { space, adapter: connect(currentCfg, connectionHttp) };
    return true;
  }

  function stopConnection(): void {
    connectionEpoch += 1;
    sync.stop();
    if (favorites) favorites.stop();
    capture.invalidate();
    row.remove();
  }

  function applyConfig(): void {
    let next: PluginConfig;
    try { next = getConfig(); }
    catch {
      binding = null;
      stopConnection();
      return;
    }
    const changed = next.backend !== currentCfg.backend || next.url !== currentCfg.url || next.key !== currentCfg.key;
    const enabledChanged = next.enabled !== currentCfg.enabled;
    const reconnect = changed || !binding || (hasConnectionSettings(next) && !binding.adapter);
    if (reconnect || enabledChanged) stopConnection();
    currentCfg = next;
    environment.setActive(isEnabled(next));
    if (reconnect && !initializeConnection()) return;
    if (next.enabled && !isEnabled(next) && (changed || enabledChanged)) {
      userNotify(t('sync.configurePrompt'));
    }
    sync.applyConfig();
    if (favorites) favorites.applyConfig();
    applyHeadUi(next);
    panel.refresh();
    row.refresh();
  }

  environment.setActive(isEnabled(currentCfg));
  if (initializeConnection()) {
    sync.start();
    if (favorites) favorites.start();
  } else {
    sync.stop();
    if (favorites) favorites.stop();
  }
  capture.start();
  player.hookPlayer();
  hookFavoriteRemove((record, profileId, card) => {
    const action = row.actionFor(card);
    if (!action || action.key !== record.key || action.profileId !== profileId) return;
    if (menuOpen()) {
      pendingFavoriteRemoval = action;
      return;
    }
    sync.removeActiveRecord(action.key, action.profileId, action.space);
  });
  hookFavoriteCategories((category, card, action) => {
    if (!favorites) return;
    const activeId = profiles.getActiveId();
    if (!activeId || !isEnabled(currentCfg) || !binding || !binding.adapter) return;
    if (space !== connectionFingerprint(currentCfg)) return;
    const snapshot = favoriteCardFromEvent(card);
    if (!snapshot) return;
    if (action === 'add') favorites.addFavorite(activeId, category, snapshot, space);
    else favorites.removeFavorite(activeId, category, snapshot, space);
  });
  hookFavoriteMenu(() => { if (favorites) favorites.flushProjection(); });
  bindMenuClose();
  applyHeadUi(getConfig());
  if (Lampa.Listener && typeof Lampa.Listener.follow === 'function') {
    Lampa.Listener.follow('activity', (event: { type?: string; component?: string } | null) => {
      if (event && event.type === 'start' && event.component === 'main') row.refresh();
    });
  }
  row.refresh();
  panel.mount();
  panel.refresh();
  registerSettings(applyConfig);
}

if (typeof Lampa !== 'undefined' && Lampa && !win.lwsync_ready) {
  if (Lampa.Listener && typeof Lampa.Listener.follow === 'function') {
    Lampa.Listener.follow('app', (event: { type?: string } | null) => {
      if (event && event.type === 'ready') boot();
    });
  }
  if (win.appready === true) boot();
}
