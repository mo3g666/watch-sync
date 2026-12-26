import type { MirrorRecord } from './types';

export type RemoveHandler = (record: MirrorRecord) => void;

function recordFromCard(card: unknown): MirrorRecord | null {
  if (!card || typeof card !== 'object') return null;
  const lwsync = (card as Record<string, unknown>).lwsync;
  if (!lwsync || typeof lwsync !== 'object') return null;
  const key = (lwsync as Record<string, unknown>).key;
  if (typeof key !== 'string' || key.length === 0) return null;
  return lwsync as MirrorRecord;
}

export function hookFavoriteRemove(onRemove: RemoveHandler): void {
  if (typeof Lampa === 'undefined' || !Lampa) return;
  const favorite = Lampa.Favorite;
  const listener = favorite && favorite.listener;
  if (listener && typeof listener.follow === 'function') {
    listener.follow('remove', (event: any) => {
      if (!event || typeof event !== 'object') return;
      if (event.where !== 'history') return;
      if (event.method && event.method !== 'id') return;
      const record = recordFromCard(event.card);
      if (record) onRemove(record);
    });
    return;
  }
  const appListener = Lampa.Listener;
  if (!appListener || typeof appListener.follow !== 'function') return;
  appListener.follow('state:changed', (event: any) => {
    if (!event || typeof event !== 'object') return;
    if (event.target !== 'favorite' || event.reason !== 'update') return;
    if (event.method !== 'remove' || event.type !== 'history') return;
    const record = recordFromCard(event.card);
    if (record) onRemove(record);
  });
}
