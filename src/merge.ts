import { log } from './log';
import { isValidRecord } from './metadata';
import type { MirrorStore } from './mirror';
import type { Outbox } from './outbox';
import { withTimelineSuppressed } from './timelineGuard';
import type { RecordData } from './types';

export interface TimelineUpdateParams {
  hash: string;
  time: number;
  duration: number;
  percent: number;
  received?: boolean;
  updated?: number;
}

export interface TimelineSink {
  update(params: TimelineUpdateParams): void;
}

export interface MergeDeps {
  profileId: string;
  mirror: MirrorStore;
  outbox: Outbox;
  timeline: TimelineSink;
  isDeleting?: (profileId: string, key: string) => boolean;
}

export interface ReconcileDeps {
  profileId: string;
  mirror: MirrorStore;
  outbox: Outbox;
  isProtected?: (profileId: string, key: string) => boolean;
}

function hasOwn(target: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(target, key);
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function mergeCloudRecords(records: RecordData[], deps: MergeDeps): { appliedKeys: string[] } {
  const appliedKeys: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!isValidRecord(record)) continue;
    if (deps.isDeleting && deps.isDeleting(deps.profileId, record.key)) continue;
    if (deps.outbox.get(deps.profileId, record.key)) continue;
    const existing = deps.mirror.get(record.key);
    // A next-episode placeholder is a local replacement, not progress to
    // compare against cloud time from a different episode or clock.
    const replaced = existing?.replacedEpisode;
    if (existing?.started === true && (record.completed || (replaced && record.season === replaced.season && record.episode === replaced.episode))) continue;
    if (existing && Number(existing.updatedAt) >= Number(record.updatedAt)) continue;

    const duration = record.duration;
    const time = record.completed ? duration : record.time;
    deps.mirror.put({ ...record, pending: false, time, percent: record.completed ? 100 : record.percent });
    if (record.hash && duration > 0) {
      try {
        withTimelineSuppressed(() => deps.timeline.update({
          hash: record.hash,
          time,
          duration,
          percent: record.completed ? 100 : Math.min(100, Math.max(0, Math.round(time / duration * 100))),
          received: true,
          updated: Number(record.updatedAt),
        }));
      } catch {
        log('Warning: Timeline update failed during cloud merge');
      }
    }
    appliedKeys.push(record.key);
  }
  return { appliedKeys };
}

export function reconcileCloudRecords(records: RecordData[], deps: ReconcileDeps): { removedKeys: string[] } {
  const cloudKeys: Record<string, boolean> = {};
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i] as unknown;
    if (!record || typeof record !== 'object') continue;
    const key = (record as Record<string, unknown>).key;
    if (typeof key === 'string' && key.length > 0) setOwn(cloudKeys, key, true);
  }

  const mirrorRecords = deps.mirror.all();
  const removedKeys: string[] = [];
  const keys = Object.keys(mirrorRecords);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (hasOwn(cloudKeys, key)) continue;
    const existing = mirrorRecords[key];
    if (existing && existing.started === true) continue;
    if (deps.outbox.get(deps.profileId, key)) continue;
    if (deps.isProtected && deps.isProtected(deps.profileId, key)) continue;
    deps.mirror.remove(key);
    removedKeys.push(key);
  }
  return { removedKeys };
}
