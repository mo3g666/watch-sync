import { KEYS } from './config';
import { readMap } from './storage';
import type { KeyValueStore, MirrorRecord, RecordData } from './types';

const FALLBACK_FILENAME = 'file_view';

interface TimelineRoad {
  duration: number;
  time: number;
  percent: number;
  profile: number;
  updated: number;
  card: string;
  season?: number;
  episode?: number;
}

export function timelineFilename(): string {
  try {
    const timeline = typeof Lampa !== 'undefined' ? Lampa.Timeline : null;
    if (timeline && typeof timeline.filename === 'function') {
      const name = timeline.filename();
      if (typeof name === 'string' && name.length > 0) return name;
    }
  } catch (error) {
    // Fall back to the default Lampa Timeline storage key.
  }
  return FALLBACK_FILENAME;
}

export function snapshotKey(filename: string, profileId: string): string {
  return KEYS.SNAPSHOT_PREFIX + encodeURIComponent(filename) + '_' + profileId;
}

// Copy a Timeline map so in-memory stores never alias the live map and snapshots.
function cloneMap(source: Record<string, unknown>): Record<string, unknown> {
  try {
    const serialized = JSON.stringify(source);
    if (typeof serialized !== 'string') return {};
    const parsed: unknown = JSON.parse(serialized);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch (error) {
    return {};
  }
}

function lampaLinkKey(record: RecordData, type: 'tv' | 'movie'): string {
  const source = ((record.card && record.card.source) || record.source || 'tmdb') + '';
  const key = type + '_' + record.id;
  return (source === 'tmdb' || source === 'cub' ? key : source + '_' + key)
    .toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 64);
}

export function buildTimelineMap(records: Array<RecordData | MirrorRecord>): Record<string, TimelineRoad> {
  const roads: Record<string, TimelineRoad> = {};
  records.forEach(record => {
    if (!record || typeof record.hash !== 'string' || !record.hash.trim()) return;
    const id = record.id;
    if (!(typeof id === 'string' && id.trim()) && !(typeof id === 'number' && isFinite(id))) return;

    const season = Number(record.season);
    const episode = Number(record.episode);
    const type = (record.card && record.card.original_name) || season > 0 || episode > 0 ? 'tv' : 'movie';
    const duration = Number(record.duration) || 0;
    const time = Number(record.time) || 0;
    const storedPercent = Number(record.percent);
    const percent = isFinite(storedPercent) ? storedPercent : (duration > 0 ? time / duration * 100 : 0);
    const road: TimelineRoad = {
      duration, time,
      percent: record.completed ? 100 : Math.max(0, Math.min(100, percent)),
      profile: 0,
      updated: Number(record.updatedAt) || Date.now(),
      card: lampaLinkKey(record, type),
    };
    if (type === 'tv' && season > 0) road.season = season;
    if (type === 'tv' && episode > 0) road.episode = episode;
    Object.defineProperty(roads, record.hash, { value: road, enumerable: true, writable: true, configurable: true });
  });
  return roads;
}

function sameSerialized(left: unknown, right: unknown): boolean {
  try {
    const a = JSON.stringify(left);
    const b = JSON.stringify(right);
    return typeof a === 'string' && a === b;
  } catch (error) {
    return false;
  }
}

export function applyProfileTimeline(
  store: KeyValueStore,
  profileId: string,
  records: Array<RecordData | MirrorRecord>,
): void {
  const filename = timelineFilename();
  const roads = buildTimelineMap(records);
  let current: unknown = undefined;
  try {
    current = store.get(filename, null);
  } catch (error) {
    // Treat an unreadable live map as changed and overwrite it below.
  }
  if (sameSerialized(current, roads)) {
    // Refresh only a missing/stale snapshot without rewriting live history or emitting read events.
    try {
      if (!sameSerialized(store.get(snapshotKey(filename, profileId), null), roads)) {
        store.set(snapshotKey(filename, profileId), cloneMap(roads));
      }
    } catch (error) {
      // A snapshot write failure must not affect the unchanged live history.
    }
    return;
  }
  try {
    store.set(filename, roads);
  } catch (error) {
    // Keep the pull usable if the host cannot replace live history.
    return;
  }
  try {
    store.set(snapshotKey(filename, profileId), cloneMap(roads));
  } catch (error) {
    // A snapshot write failure should not prevent reloading live history.
  }
  readTimeline();
}

export function saveTimelineSnapshot(store: KeyValueStore, profileId: string): void {
  const filename = timelineFilename();
  const maps = readMap<Record<string, unknown>>(store, filename);
  store.set(snapshotKey(filename, profileId), cloneMap(maps));
}

export function loadTimelineSnapshot(store: KeyValueStore, profileId: string): void {
  const filename = timelineFilename();
  const snapshot = readMap<Record<string, unknown>>(store, snapshotKey(filename, profileId));
  store.set(filename, cloneMap(snapshot));
  readTimeline();
}

function readTimeline(): void {
  try {
    if (typeof Lampa !== 'undefined' && Lampa.Timeline && typeof Lampa.Timeline.read === 'function') {
      Lampa.Timeline.read();
    }
  } catch (error) {
    // A missing or failing Timeline reader must not break profile switching.
  }
}

export function deleteTimelineSnapshot(store: KeyValueStore, profileId: string): void {
  store.remove(snapshotKey(timelineFilename(), profileId));
}

// Save and load keys are both derived from timelineFilename() at call time, so the caller must
// not flip the Lampa CUB profile (changing Timeline.filename()) between the save and the load.
export function switchTimelineProfile(
  store: KeyValueStore,
  fromProfileId: string | null,
  toProfileId: string,
): void {
  if (fromProfileId !== null) saveTimelineSnapshot(store, fromProfileId);
  loadTimelineSnapshot(store, toProfileId);
}
