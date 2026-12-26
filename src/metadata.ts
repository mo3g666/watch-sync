import { LIMITS } from './config';
import type { CompactCard, RecordData, RecordDraft } from './types';

export interface PlayMeta {
  component: string;
  hash: string;
  id: string;
  title: string;
  img: string;
  source: string;
  season: number;
  episode: number;
  card: CompactCard | null;
}

const PLACEHOLDER_TITLES = ['Без названия', 'No title', 'Untitled', 'Unknown title'];

const EPISODE_PATTERNS: RegExp[] = [
  /[sS](\d{1,2})[\s._-]*[eE](\d{1,3})/,
  /(\d{1,2})\s*сезон[\s\S]{0,16}?(\d{1,3})\s*сери/i,
  /сезон\s*(\d{1,2})[\s\S]{0,16}?сери[a-zа-яё]*\s*(\d{1,3})/i,
];

function isPlainObject(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, any> {
  return isPlainObject(value) ? value as Record<string, any> : {};
}

function pickText(values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function pickString(values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function pickId(values: unknown[]): string {
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (typeof value === 'number' && isFinite(value) && value !== 0) return String(value);
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

function toNumber(value: unknown): number {
  if (typeof value === 'number' && isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (isFinite(parsed)) return parsed;
  }
  return 0;
}

function positiveNumber(value: unknown): number {
  const value2 = toNumber(value);
  return value2 > 0 && value2 % 1 === 0 ? value2 : 0;
}

function tmdbImage(path: string): string | null {
  try {
    if (typeof Lampa !== 'undefined' && Lampa && Lampa.TMDB && typeof Lampa.TMDB.image === 'function') {
      const result = Lampa.TMDB.image(path);
      if (typeof result === 'string' && result.length > 0) return result;
    }
  } catch (error) {
    // Keep the raw image path when the Lampa image helper is missing or fails.
  }
  return null;
}

export function validTitle(title: unknown): boolean {
  if (typeof title !== 'string') return false;
  const trimmed = title.trim();
  if (trimmed.length === 0) return false;
  for (let i = 0; i < PLACEHOLDER_TITLES.length; i += 1) {
    if (trimmed === PLACEHOLDER_TITLES[i]) return false;
  }
  return true;
}

export function sanitizeKey(str: unknown): string {
  const value = str === null || str === undefined ? '' : String(str);
  return value.replace(/[.$#\[\]\/\s]/g, '_').substr(0, 120);
}

export function compactCard(
  card: any,
  fallback: { id: string; source: string; title: string },
): CompactCard | null {
  const c = asRecord(card);
  const f = asRecord(fallback);
  const rawId: unknown = c.id;
  const cardId = typeof rawId === 'string' && rawId.trim().length > 0
    ? rawId.trim()
    : (typeof rawId === 'number' && isFinite(rawId) && rawId !== 0 ? rawId : '');
  const id = cardId || pickId([f.id]);
  if (!id) return null;
  return {
    id,
    source: pickString([c.source]) || pickString([f.source]) || 'tmdb',
    title: pickText([c.title, c.name, f.title]),
    name: pickText([c.name, c.title, f.title]),
    original_title: pickString([c.original_title]),
    original_name: pickString([c.original_name]),
    poster_path: pickString([c.poster_path]),
    backdrop_path: pickString([c.backdrop_path]),
    release_date: pickString([c.release_date]),
    first_air_date: pickString([c.first_air_date]),
    number_of_seasons: toNumber(c.number_of_seasons),
    vote_average: toNumber(c.vote_average),
  };
}

export function detectEpisode(
  data: any,
  card: any,
  act: any,
): { season: number; episode: number } {
  const d = asRecord(data);
  const c = asRecord(card);
  const a = asRecord(act);

  const origins = [d, a, c];
  let baseSeason = 0;
  let baseEpisode = 0;
  let episodeOrigin: Record<string, any> | null = null;
  for (let i = 0; i < origins.length; i += 1) {
    const origin = origins[i];
    const season = positiveNumber(origin.season) || positiveNumber(origin.season_number);
    const episode = positiveNumber(origin.episode) || positiveNumber(origin.episode_number);
    if (season > 0 || episode > 0) {
      baseSeason = season;
      baseEpisode = episode;
      episodeOrigin = origin;
      break;
    }
  }
  if (baseSeason > 0 && baseEpisode > 0) {
    return { season: baseSeason, episode: baseEpisode };
  }

  const titles = episodeOrigin ? [episodeOrigin.title, episodeOrigin.name] : [d.title, c.title, c.name, a.title, a.name];
  for (let i = 0; i < titles.length; i += 1) {
    const title = typeof titles[i] === 'string' ? titles[i] as string : '';
    if (!title) continue;
    for (let j = 0; j < EPISODE_PATTERNS.length; j += 1) {
      const match = EPISODE_PATTERNS[j].exec(title);
      if (match) {
        const season = parseInt(match[1], 10);
        const episode = parseInt(match[2], 10);
        if (season > 0 && episode > 0 && (!baseSeason || season === baseSeason)
          && (!baseEpisode || episode === baseEpisode)) return { season, episode };
      }
    }
  }
  return { season: baseSeason, episode: baseEpisode };
}

function pickCard(data: Record<string, any>, act: Record<string, any>, params: Record<string, any>): Record<string, any> {
  const candidates = [data.card, data.movie, params.card, params.movie, act.card, act.movie];
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (isPlainObject(item) && pickId([(item as Record<string, any>).id])) return item as Record<string, any>;
  }
  for (let i = 0; i < candidates.length; i += 1) {
    const item = candidates[i];
    if (!isPlainObject(item)) continue;
    const record = item as Record<string, any>;
    if (pickText([record.title, record.name])) return record;
  }
  return {};
}

export function describePlay(data: any, act: any): PlayMeta | null {
  const d = asRecord(data);
  const a = asRecord(act);
  const params = asRecord(a.params);
  const c = pickCard(d, a, params);

  const title = pickText([
    c.title, c.name, c.original_title, c.original_name,
    d.title, a.title, params.title,
  ]);
  const rawImg = pickString([c.img, c.poster_path, c.poster, d.img]);
  const img = rawImg && !/^https?:\/\//i.test(rawImg)
    ? (tmdbImage('t/p/w300' + rawImg) || rawImg)
    : rawImg;

  const ids = asRecord(c.ids);
  let id = pickId([c.id, d.id, ids.tmdb]);
  if (!id && validTitle(title)) id = sanitizeKey(title);

  const source = (pickString([c.source, d.source, a.source, params.source]) || 'tmdb').toLowerCase();
  const detected = detectEpisode(d, c, a);

  const actComponent = typeof a.component === 'string' ? a.component.trim() : '';
  const dataComponent = typeof d.component === 'string' ? d.component : '';
  const component = actComponent && actComponent !== 'main' && actComponent !== 'player'
    ? actComponent
    : dataComponent;

  const timeline = asRecord(d.timeline);
  const hash = pickString([timeline.hash, d.hash]);

  if (!id || !validTitle(title)) return null;

  return {
    component,
    hash,
    id,
    title,
    img,
    source,
    season: detected.season,
    episode: detected.episode,
    card: compactCard(c, { id, source, title }),
  };
}

export function itemKey(item: { source: string; id: string | number }): string {
  if (!item || !item.id) return '';
  const source = typeof item.source === 'string' && item.source.trim().length > 0
    ? item.source.trim()
    : 'tmdb';
  return sanitizeKey(source + '_' + String(item.id));
}

export function buildRecordDraft(input: {
  meta: PlayMeta;
  hash: string;
  time: number;
  duration: number;
  device: string;
}): RecordDraft | null {
  if (!isPlainObject(input)) return null;
  const meta = asRecord(input.meta);
  const id = pickId([meta.id]);
  if (!id) return null;
  const title = typeof meta.title === 'string' ? meta.title.trim() : '';
  if (!validTitle(title)) return null;

  if (typeof input.duration !== 'number' || !isFinite(input.duration) || input.duration < 1) return null;
  const duration = input.duration;
  if (typeof input.time !== 'number' || !isFinite(input.time) || input.time < 0) return null;
  const time = input.time;

  const percent = time / duration * 100;
  const completed = percent > LIMITS.MAX_PERCENT;
  if (!completed && time < LIMITS.MIN_TIME) return null;

  const source = typeof meta.source === 'string' && meta.source.trim().length > 0
    ? meta.source.trim()
    : 'tmdb';
  const metaHash = typeof meta.hash === 'string' ? meta.hash : '';
  const hash = (typeof input.hash === 'string' ? input.hash : '') || metaHash;

  return {
    key: itemKey({ source, id }),
    id,
    title,
    img: typeof meta.img === 'string' ? meta.img : '',
    source,
    season: toNumber(meta.season),
    episode: toNumber(meta.episode),
    time: completed ? Math.round(duration) : Math.round(time),
    duration,
    percent: completed ? 100 : Math.round(percent),
    completed,
    hash,
    component: typeof meta.component === 'string' ? meta.component : '',
    card: meta.card ? meta.card as CompactCard : null,
    device: typeof input.device === 'string' ? input.device : '',
  };
}

export function isValidRecord(r: unknown): r is RecordData {
  if (!isPlainObject(r)) return false;
  const rec = r as Record<string, unknown>;
  if (typeof rec.key !== 'string' || rec.key.length === 0) return false;
  const id = rec.id;
  const idOk = (typeof id === 'string' && id.trim().length > 0)
    || (typeof id === 'number' && isFinite(id) && id !== 0);
  if (!idOk) return false;
  if (!validTitle(rec.title)) return false;
  if (typeof rec.percent !== 'number' || !isFinite(rec.percent)) return false;
  if (typeof rec.completed !== 'boolean') return false;
  if (typeof rec.duration !== 'number' || !isFinite(rec.duration) || rec.duration <= 0) return false;
  if (typeof rec.time !== 'number' || !isFinite(rec.time) || rec.time < 0) return false;
  if (typeof rec.updatedAt !== 'number' || !isFinite(rec.updatedAt) || rec.updatedAt <= 0) return false;
  return true;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    Object.keys(source).sort().forEach((name) => {
      if (name === 'updatedAt' || name === 'pending' || name === 'started' || name === 'replacedEpisode') return;
      result[name] = stableValue(source[name]);
    });
    return result;
  }
  return value;
}

/** Compares the record payload without the server timestamp or local flags. */
export function recordFingerprint(record: unknown): string {
  try { return JSON.stringify(stableValue(record)); } catch { return ''; }
}

/** Local mirror flags and arbitrary server/card fields never cross this boundary. */
export function normalizeCloudRecord(raw: unknown): RecordData | null {
  if (!isValidRecord(raw)) return null;
  const { key, id, title, time, duration, percent, completed, updatedAt } = raw;
  const img = raw.img ?? '', source = raw.source ?? 'tmdb', season = raw.season ?? 0, episode = raw.episode ?? 0;
  const hash = raw.hash ?? '', component = raw.component ?? '', device = raw.device ?? '';
  if ([img, source, hash, component, device].some(value => typeof value !== 'string')
    || !source.trim() || [season, episode].some(value => typeof value !== 'number' || value < 0 || value % 1 !== 0)) return null;
  const input = asRecord(raw.card);
  let card: CompactCard | null = null;
  if (pickId([input.id]) === String(id) && input.source === source && validTitle(input.title)) {
    const clean: CompactCard = { id: input.id, source, title: input.title };
    const text = ['name', 'original_title', 'original_name', 'poster_path', 'backdrop_path', 'release_date', 'first_air_date'] as const;
    text.forEach(field => { if (typeof input[field] === 'string') clean[field] = input[field]; });
    const numeric = ['number_of_seasons', 'vote_average'] as const;
    numeric.forEach(field => { if (typeof input[field] === 'number' && isFinite(input[field])) clean[field] = input[field]; });
    card = clean;
  }
  return { key, id, title, img, source, season, episode, time, duration, percent, completed, hash, component, card, updatedAt, device };
}
