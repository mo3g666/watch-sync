import { afterEach, describe, expect, it, vi } from 'vitest';
import { Environment } from '../src/environment';
import { createHost } from './helpers/host';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Environment', () => {
  it('disables CUB sync only while active and restores the original value', () => {
    const win = { lampa_settings: { account_sync: true } };
    vi.stubGlobal('window', win);
    createHost();
    const env = new Environment();

    env.setActive(true);
    expect(win.lampa_settings.account_sync).toBe(false);
    env.setActive(true);
    env.setActive(false);
    expect(win.lampa_settings.account_sync).toBe(true);
    env.setActive(false);
    expect(win.lampa_settings.account_sync).toBe(true);

    const winOff = { lampa_settings: { account_sync: false } };
    vi.stubGlobal('window', winOff);
    const envOff = new Environment();
    envOff.setActive(true);
    expect(winOff.lampa_settings.account_sync).toBe(false);
    envOff.setActive(false);
    expect(winOff.lampa_settings.account_sync).toBe(false);
  });

  it('filters the built-in continue row only on main while active', () => {
    const host = createHost();
    vi.stubGlobal('window', { lampa_settings: { account_sync: true } });
    const env = new Environment();
    env.setActive(true);

    const mainCalls: Array<Record<string, unknown>> = [
      { row_name: 'continue_watch' },
      { row_name: 'other' },
      { row_name: 'continue_watch', extra: true },
    ];
    const fn = Object.assign(() => ({}), { row_name: 'continue_watch' });
    const mainWithFn = [fn, { row_name: 'other' }];
    host.Lampa.ContentRows.call('main', {}, mainCalls);
    expect(mainCalls).toEqual([{ row_name: 'other' }]);
    host.Lampa.ContentRows.call('main', {}, mainWithFn);
    expect(mainWithFn).toEqual([{ row_name: 'other' }]);

    const categoryCalls: Array<Record<string, unknown>> = [
      { row_name: 'continue_watch' },
      { row_name: 'other' },
    ];
    host.Lampa.ContentRows.call('category', {}, categoryCalls);
    expect(categoryCalls).toHaveLength(2);

    env.setActive(false);
    const laterCalls: Array<Record<string, unknown>> = [{ row_name: 'continue_watch' }];
    host.Lampa.ContentRows.call('main', {}, laterCalls);
    expect(laterCalls).toHaveLength(1);
  });

  it('preserves the original ContentRows return value and installs the wrapper once', () => {
    const host = createHost();
    vi.stubGlobal('window', { lampa_settings: { account_sync: true } });
    host.Lampa.ContentRows.call = () => 'result';
    const env = new Environment();

    env.setActive(true);
    const wrapped = host.Lampa.ContentRows.call;
    env.setActive(true);
    expect(host.Lampa.ContentRows.call).toBe(wrapped);
    const calls: Array<Record<string, unknown>> = [{ row_name: 'continue_watch' }];
    expect(host.Lampa.ContentRows.call('main', {}, calls)).toBe('result');
    expect(calls).toEqual([]);
  });

  it('tolerates missing lampa_settings and ContentRows', () => {
    vi.stubGlobal('window', {});
    const host = createHost();
    delete host.Lampa.ContentRows;
    const env = new Environment();

    expect(() => env.setActive(true)).not.toThrow();
    expect(() => env.setActive(false)).not.toThrow();
  });
});
