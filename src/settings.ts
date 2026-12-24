import { createAdapter } from './adapters';
import { getConfig, isEnabled, KEYS } from './config';
import { t } from './i18n';
import { notify } from './log';
import type { PluginConfig, StorageAdapter } from './types';

const COMPONENT = 'lwsync';
const ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'
  + '<path d="M4 10a8 8 0 0 1 14-4l2 2m0-5v5h-5M20 14a8 8 0 0 1-14 4l-2-2m0 5v-5h5"/></svg>';

export function selfTest(adapter: StorageAdapter, notifyFn: (msg: string) => void, cfg: PluginConfig): void {
  const connection = { ...cfg, enabled: true, backend: cfg.backend || 'firebase' } as const;
  if (!isEnabled(connection)) {
    notifyFn(t('settings.connectionError'));
    return;
  }
  adapter.ping(err => notifyFn(err ? t('settings.connectionError') : t('settings.connectionOk')));
}

export function registerSettings(onChange: () => void): void {
  const api = typeof Lampa !== 'undefined' && Lampa && Lampa.SettingsApi;
  if (!api || typeof api.addComponent !== 'function' || typeof api.addParam !== 'function') return;

  api.addComponent({ component: COMPONENT, name: 'Watch Sync', icon: ICON });

  function add(param: { name: string; type: string; default: string | boolean;
    values?: string | Record<string, string>; placeholder?: string }, name: string, description: string): void {
    api.addParam({
      component: COMPONENT,
      param,
      field: { name, description },
      onChange(value: unknown): void {
        onChange();
        if (param.name !== KEYS.DEBUG || (value !== true && value !== 'true')) return;
        const cfg = getConfig();
        const report = (msg: string): void => notify(cfg, msg);
        if (!isEnabled({ ...cfg, enabled: true })) {
          report(t('settings.connectionError'));
          return;
        }
        try {
          const adapter = createAdapter(cfg.backend || 'firebase', { url: cfg.url, key: cfg.key });
          selfTest(adapter, report, cfg);
        } catch {
          report(t('settings.connectionError'));
        }
      },
    });
  }

  add({ name: KEYS.ENABLED, type: 'trigger', default: true }, t('settings.enabledTitle'), t('settings.enabledDesc'));
  add({ name: KEYS.BACKEND, type: 'select', values: { firebase: 'Firebase', pocketbase: 'PocketBase' }, default: 'firebase' },
    t('settings.backendTitle'), t('settings.backendDesc'));
  add({ name: KEYS.URL, type: 'input', values: '', default: '', placeholder: 'https://...' },
    t('settings.urlTitle'), t('settings.urlDesc'));
  add({ name: KEYS.KEY, type: 'input', values: '', default: '', placeholder: t('settings.keyPlaceholder') },
    t('settings.keyTitle'), t('settings.keyDesc'));
  add({ name: KEYS.SHOW_ROW, type: 'trigger', default: true }, t('settings.showRowTitle'), t('settings.showRowDesc'));
  add({ name: KEYS.HIDE_CUB, type: 'trigger', default: true }, t('settings.hideCubTitle'), t('settings.hideCubDesc'));
  add({ name: KEYS.DEBUG, type: 'trigger', default: false }, t('settings.debugTitle'), t('settings.debugDesc'));
}
