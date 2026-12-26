import { createAdapter } from './adapters';
import { Capture } from './capture';
import { getConfig, isEnabled, KEYS } from './config';
import { Deletions } from './deletions';
import { Environment } from './environment';
import { hookFavoriteRemove } from './favoriteRemove';
import { applyHeadUi } from './headUi';
import { httpJson } from './http';
import { t } from './i18n';
import type { HttpRequestOptions } from './http';
import { log, notify } from './log';
import { MirrorStore } from './mirror';
import { Outbox } from './outbox';
import { ProfilePanel } from './panel';
import { PlayerController } from './player';
import { ProfileManager } from './profiles';
import { ContinueRow } from './row';
import { registerSettings } from './settings';
import { switchTimelineProfile } from './snapshots';
import { connectionFingerprint } from './space';
import { lampaStore } from './storage';
import { SyncEngine } from './sync';
import type { ProfileActions } from './sync';
import type { Callback, PluginConfig, StorageAdapter } from './types';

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

  const store = lampaStore();
  const environment = new Environment();
  let currentCfg = getConfig();
  let connectionEpoch = 0;
  // Check each response before the adapter can continue a multi-request operation.
  function connectionHttp<T>(opts: HttpRequestOptions, cb: Callback<T>): void {
    const epoch = connectionEpoch;
    httpJson<T>(opts, (err, result) => {
      if (epoch !== connectionEpoch) return cb({ status: 0, message: connectionChangedMessage() });
      cb(err, result);
    });
  }
  let currentAdapter = connect(currentCfg, connectionHttp);

  function withConnection<T>(cb: Callback<T>, run: (connection: StorageAdapter, done: Callback<T>) => void): void {
    const connection = currentAdapter;
    const epoch = connectionEpoch;
    if (!connection || !isEnabled(currentCfg)) {
      cb({ status: 0, message: unavailableMessage() });
      return;
    }
    run(connection, (err, result) => {
      if (connection !== currentAdapter || epoch !== connectionEpoch) {
        cb({ status: 0, message: connectionChangedMessage() });
        return;
      }
      cb(err, result);
    });
  }

  const adapter: StorageAdapter = {
    get initialProfileId() { return currentAdapter ? currentAdapter.initialProfileId : 'main'; },
    getState(cb) { withConnection(cb, (connection, done) => connection.getState(done)); },
    putProfile(profile, cb) { withConnection(cb, (connection, done) => connection.putProfile(profile, done)); },
    deleteProfile(id, cb) { withConnection(cb, (connection, done) => connection.deleteProfile(id, done)); },
    setDefault(id, cb) { withConnection(cb, (connection, done) => connection.setDefault(id, done)); },
    listHistory(id, limit, cb) { withConnection(cb, (connection, done) => connection.listHistory(id, limit, done)); },
    putRecord(id, key, record, cb) { withConnection(cb, (connection, done) => connection.putRecord(id, key, record, done)); },
    deleteRecord(id, key, cb) { withConnection(cb, (connection, done) => connection.deleteRecord(id, key, done)); },
    cleanup(ids, cb) { withConnection(cb, (connection, done) => connection.cleanup(ids, done)); },
    ping(cb) { withConnection(cb, (connection, done) => connection.ping(done)); },
  };

  const outbox = new Outbox(store);
  const deletions = new Deletions(store);
  const profiles = new ProfileManager(adapter, store);
  const mirrorFor = (id: string): MirrorStore => new MirrorStore(store, id);
  const isPlayerOpen = (): boolean => !!(Lampa.Player && typeof Lampa.Player.opened === 'function' && Lampa.Player.opened());

  function getDeviceId(): string {
    const saved = store.get<unknown>(KEYS.DEVICE, '');
    if (typeof saved === 'string' && saved) return saved;
    const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    store.set(KEYS.DEVICE, id);
    return id;
  }

  const sync = new SyncEngine({
    adapter, profiles, outbox, deletions, store, mirrorFor, getConfig, isPlayerOpen,
    notify: syncNotify,
    onProfileFallback: (deletedId, activeId) => {
      if (getConfig().debug) log(t('log.profileFallback'), deletedId, activeId);
    },
    onChange: () => { row.refresh(); panel.refresh(); },
    onProfileSwitched: () => { row.forceUpdate(); panel.refresh(); },
    onPlayerDestroyedRefresh: () => sync.refresh(true),
  });
  const player = new PlayerController({ notify: userNotify, now: () => Date.now() });
  const capture = new Capture({
    outbox, deletions, mirrorFor, getDeviceId, getConfig,
    getActiveProfileId: () => profiles.getActiveId(),
    onQueued: (profileId, key) => {
      if (currentAdapter && isEnabled(currentCfg)) sync.queueFlush(profileId, key);
    },
    onChanged: () => { row.forceUpdate(); },
    onPlayerDestroyed: () => sync.refresh(true),
  });
  const row = new ContinueRow({
    getRecords: () => {
      const activeId = profiles.getActiveId();
      if (!activeId) return [];
      const records = mirrorFor(activeId).all();
      const space = connectionFingerprint(getConfig());
      return Object.keys(records)
        .map(key => records[key])
        .filter(record => !deletions.has(activeId, record.key, space));
    },
    getProfileId: () => profiles.getActiveId(),
    getShowRow: () => getConfig().showRow,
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
        if (result && result.activeSwitched) switchTimelineProfile(store, null, profiles.getActiveId());
        sync.refresh(true);
        panel.refresh();
      }
      cb(err, result);
    }),
  };
  const panel = new ProfilePanel(panelActions, syncNotify);

  function applyConfig(): void {
    const next = getConfig();
    const changed = next.backend !== currentCfg.backend || next.url !== currentCfg.url || next.key !== currentCfg.key;
    const enabledChanged = next.enabled !== currentCfg.enabled;
    currentCfg = next;
    environment.setActive(isEnabled(next));
    const reconnect = changed || (hasConnectionSettings(next) && !currentAdapter);
    if (reconnect || enabledChanged) connectionEpoch += 1;
    if (reconnect) {
      profiles.resetProfileCache();
      currentAdapter = connect(next, connectionHttp);
    }
    if (reconnect || !isEnabled(next)) sync.stop();
    if (next.enabled && !isEnabled(next) && (changed || enabledChanged)) {
      userNotify(t('sync.configurePrompt'));
    }
    sync.applyConfig();
    applyHeadUi(next);
    panel.refresh();
    row.refresh();
  }

  environment.setActive(isEnabled(currentCfg));
  sync.start();
  capture.start();
  player.hookPlayer();
  hookFavoriteRemove((record, profileId) => sync.removeActiveRecord(record.key, profileId));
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
