import { LIMITS } from './config';
import { validTitle } from './metadata';
import type { MirrorRecord } from './types';

export function buildContinueItems(entries: MirrorRecord[]): MirrorRecord[] {
  return entries.filter((record) => {
    const time = Number(record.time);
    const duration = Number(record.duration);
    const percent = duration > 0 ? time / duration * 100 : Number(record.percent);
    const started = record.started === true;
    return !record.completed && (started || time >= LIMITS.MIN_TIME) && percent <= LIMITS.MAX_PERCENT
      && !!record.id && validTitle(record.title);
  }).sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt)).slice(0, LIMITS.ROW_LIMIT);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function toCardData(record: MirrorRecord): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  const card: unknown = record.card;
  if (isPlainObject(card)) {
    Object.keys(card).forEach((key) => {
      Object.defineProperty(data, key, {
        value: card[key], enumerable: true, writable: true, configurable: true,
      });
    });
  }
  data.id = record.id;
  data.source = record.source;
  data.title = record.title;
  data.name = record.title;
  if (record.img) {
    const path = data.poster_path;
    if (typeof path !== 'string' || path.charAt(0) !== '/' || path.charAt(1) === '/') {
      delete data.poster_path;
    }
    data.img = record.img;
  }
  data.lwsync = record;
  return data;
}
