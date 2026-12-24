import type { PluginConfig } from './types';

export function log(...args: unknown[]): void {
  if (typeof console !== 'undefined') console.log('[Watch Sync]', ...args);
}

export function notify(cfg: Pick<PluginConfig, 'debug'>, msg: string): void {
  if (cfg.debug === true && typeof Lampa !== 'undefined' && Lampa && Lampa.Noty && typeof Lampa.Noty.show === 'function') {
    Lampa.Noty.show('WS: ' + msg);
  }
}
