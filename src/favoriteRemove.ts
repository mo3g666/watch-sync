import type { MirrorRecord } from './types';

export type RemoveHandler = (record: MirrorRecord, profileId: string, card: unknown) => void;

interface CardRemoval {
  record: MirrorRecord;
  profileId: string;
}

function removalFromCard(card: unknown): CardRemoval | null {
  if (!card || typeof card !== 'object') return null;
  const source = card as Record<string, unknown>;
  const own = Object.prototype.hasOwnProperty;
  if (!own.call(source, 'lwsyncProfileId') || !own.call(source, 'lwsync')) return null;
  const profileId = source.lwsyncProfileId;
  if (typeof profileId !== 'string' || profileId.length === 0) return null;
  const lwsync = source.lwsync;
  if (!lwsync || typeof lwsync !== 'object' || !own.call(lwsync, 'key')) return null;
  const key = (lwsync as Record<string, unknown>).key;
  if (typeof key !== 'string' || key.length === 0) return null;
  return { record: lwsync as MirrorRecord, profileId };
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
      const removal = removalFromCard(event.card);
      if (removal) onRemove(removal.record, removal.profileId, event.card);
    });
    return;
  }
  const appListener = Lampa.Listener;
  if (!appListener || typeof appListener.follow !== 'function') return;
  appListener.follow('state:changed', (event: any) => {
    if (!event || typeof event !== 'object') return;
    if (event.target !== 'favorite') return;
    if (event.method !== 'remove' || event.type !== 'history') return;
    const removal = removalFromCard(event.card);
    if (removal) onRemove(removal.record, removal.profileId, event.card);
  });
}
