import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { connectionFingerprint } from '../src/space';
import type { PluginConfig } from '../src/types';

const cfg: PluginConfig = { enabled: true, backend: 'firebase', url: 'https://fb.test', key: 'secret', showRow: true, hideCub: true, debug: false };

it('uses the standard digest of an unambiguous tuple, including multiple blocks and Unicode', () => {
  for (const key of [cfg.key, 'ю'.repeat(90) + '😀', 'q'.repeat(55)]) {
    const ascii = JSON.stringify([cfg.backend, cfg.url, key]).replace(/[^\x00-\x7f]/g, ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    expect(connectionFingerprint({ ...cfg, key })).toBe(createHash('sha256').update(ascii).digest('hex'));
  }
});

it('changes namespace for each connection setting, not for UI flags or normalized trailing slash', () => {
  const original = connectionFingerprint(cfg);
  expect(connectionFingerprint({ ...cfg, backend: 'pocketbase' })).not.toBe(original);
  expect(connectionFingerprint({ ...cfg, key: 'different' })).not.toBe(original);
  expect(connectionFingerprint({ ...cfg, url: 'https://other.test' })).not.toBe(original);
  const disabled = { ...cfg, url: cfg.url + '/', enabled: false };
  expect(connectionFingerprint(disabled)).toBe(original);
});
