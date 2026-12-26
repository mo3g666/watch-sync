import { lampaStore } from './storage';
import type { PluginConfig } from './types';

export const LIMITS = {
  SAVE_DEBOUNCE_MS: 15000,
  RETRY_DELAY_MS: 5000,
  PULL_INTERVAL_MS: 60000,
  THROTTLE_MS: 2000,
  REQUEST_TIMEOUT_MS: 15000,
  HISTORY_LIMIT: 50,
  FAVORITES_LIMIT: 200,
  MIRROR_LIMIT: 50,
  ROW_LIMIT: 4,
  MIN_TIME: 30,
  MAX_PERCENT: 92,
  COMPLETED_RETENTION_MS: 7 * 24 * 60 * 60 * 1000,
  PENDING_RESUME_TTL_MS: 180000,
} as const;

export const KEYS = {
  ENABLED: 'lws_enabled',
  BACKEND: 'lws_backend',
  URL: 'lws_url',
  KEY: 'lws_key',
  SHOW_ROW: 'lws_row',
  HIDE_CUB: 'lws_hide_cub',
  DEBUG: 'lws_debug',
  ACTIVE_PROFILE: 'lws_active_profile',
  DEVICE: 'lws_device',
  OUTBOX: 'lws_outbox',
  DELETES: 'lws_deletes',
  MIRROR_PREFIX: 'lws_mirror_',
  SNAPSHOT_PREFIX: 'lws_snap_',
  FAVORITE_INIT_PREFIX: 'lws_fav_initialized_',
} as const;

function flag(value: unknown): boolean {
  return value === true || value === 'true';
}

function trimmed(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function getConfig(): PluginConfig {
  const store = lampaStore();
  const backend = store.get<unknown>(KEYS.BACKEND, 'firebase');
  return {
    enabled: flag(store.get<unknown>(KEYS.ENABLED, true)),
    backend: backend === 'firebase' || backend === 'pocketbase' ? backend : '',
    url: trimmed(store.get<unknown>(KEYS.URL, '')).replace(/\/+$/, ''),
    key: trimmed(store.get<unknown>(KEYS.KEY, '')),
    showRow: flag(store.get<unknown>(KEYS.SHOW_ROW, true)),
    hideCub: flag(store.get<unknown>(KEYS.HIDE_CUB, true)),
    debug: flag(store.get<unknown>(KEYS.DEBUG, false)),
  };
}

export function isEnabled(cfg: PluginConfig): boolean {
  return cfg.enabled && (cfg.backend === 'firebase' || cfg.backend === 'pocketbase')
    && cfg.url.indexOf('https://') === 0 && cfg.key.length > 0 && !/[\r\n]/.test(cfg.key);
}
