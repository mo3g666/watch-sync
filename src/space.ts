import type { PluginConfig } from './types';

function hashText(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 131 + text.charCodeAt(i)) % 4294967296;
  }
  let hex = hash.toString(16);
  while (hex.length < 8) hex = '0' + hex;
  return hex;
}

export function connectionFingerprint(cfg: PluginConfig): string {
  const backend = typeof cfg.backend === 'string' ? cfg.backend : '';
  const url = typeof cfg.url === 'string' ? cfg.url.replace(/\/+$/, '') : '';
  const key = typeof cfg.key === 'string' ? cfg.key : '';
  const raw = backend + '\n' + url + '\n' + key;
  return hashText(raw, 2166136261) + hashText(raw, 305419896);
}
