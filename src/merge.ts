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
}

export function mergeCloudRecords(records: RecordData[], deps: MergeDeps): { appliedKeys: string[] } {
  const appliedKeys: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (!isValidRecord(record)) continue;
    if (deps.outbox.get(deps.profileId, record.key)) continue;
    const existing = deps.mirror.get(record.key);
    if (existing && existing.started === true && record.completed) continue;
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
