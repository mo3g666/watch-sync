import type { PluginConfig } from './types';

export const HEAD_STYLE_ID = 'lws-head-ui-style';

export function headCss(hideCub: boolean): string {
  let css = '.head__action.lws-profile-btn{padding:0.2em;}'
    + '.head__action.lws-profile-btn svg{width:2.4em !important;height:2.4em !important;border-radius:100%;}';
  if (hideCub) {
    css += '.head .head__action.open--profile{display:none !important;}';
  }
  return css;
}

export function applyHeadUi(cfg: Pick<PluginConfig, 'hideCub'>): void {
  if (typeof document === 'undefined' || !document) return;
  if (typeof document.getElementById !== 'function' || typeof document.createElement !== 'function') return;
  const head = document.head || (typeof document.getElementsByTagName === 'function'
    ? document.getElementsByTagName('head')[0] : null);
  if (!head) return;
  let style: any = document.getElementById(HEAD_STYLE_ID);
  try {
    if (!style) {
      style = document.createElement('style');
      style.id = HEAD_STYLE_ID;
      if (typeof head.appendChild === 'function') head.appendChild(style);
    }
    style.textContent = headCss(cfg.hideCub);
  } catch (e) {
    // Styling failures must not break the plugin UI.
  }
}

export function placeProfileButton(button: any): void {
  if (!button || typeof $ === 'undefined' || !$) return;
  try {
    const node = button[0];
    const cub = $('.head__action.open--profile');
    if (cub && cub.length && cub[0] && cub[0] !== node) {
      if (node && node.nextElementSibling === cub[0]) return;
      cub.first().before(button);
      return;
    }
    const full = $('.head__action.full--screen');
    if (full && full.length && full[0] && full[0] !== node) {
      if (node && node.nextElementSibling === full[0]) return;
      full.first().before(button);
    }
  } catch (e) {
    // Ordering is cosmetic; keep the button wherever the host mounted it.
  }
}
