// Port of backend/internal/connectors/artwork.go.
import {
  strVal,
  asMap,
  firstNonEmpty,
  resolveMediaURL,
  backdropString,
} from './types.js';
import {
  xtreamClientFromM3U,
  lastNumericPathPart,
  artworkTitleKey,
} from './xtream.js';

export { xtreamClientFromM3U, lastNumericPathPart, artworkTitleKey };

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Fills missing artwork for a handful of curated items from the Xtream player
 * API behind an Xtream-style M3U URL. On-demand only: it looks up the refs
 * passed in and never fetches a full catalog. Plain playlists return {}.
 *
 * @param {object} cfg
 * @param {Array<{id:number|string, kind:string, title:string, streamUrl:string}>} refs
 * @returns {Promise<Record<string, {logo:string, poster:string, backdrop:string}>>}
 */
export async function fetchM3UArtwork(cfg, refs) {
  const out = {};
  if (!Array.isArray(refs) || refs.length === 0) return out;
  const c = xtreamClientFromM3U(cfg);
  if (!c) return out;

  const liveRefs = [];
  const movieRefs = [];
  const seriesRefs = [];
  for (const ref of refs) {
    if (!ref) continue;
    if (ref.kind === 'live') liveRefs.push(ref);
    else if (ref.kind === 'movie') movieRefs.push(ref);
    else if (ref.kind === 'series') seriesRefs.push(ref);
  }

  if (liveRefs.length > 0) {
    let rows = null;
    try {
      rows = await c.list('get_live_streams');
    } catch {
      rows = null;
    }
    if (rows !== null) {
      const byID = {};
      const byName = {};
      for (const m of rows) {
        const iconRaw = firstNonEmpty(strVal(m, 'stream_icon'), strVal(m, 'icon'));
        if (iconRaw === '') continue;
        const icon = resolveMediaURL(c.base + '/', iconRaw);
        const id = strVal(m, 'stream_id');
        if (id !== '') byID[id] = icon;
        const key = artworkTitleKey(strVal(m, 'name'));
        if (key.length >= 3 && !Object.prototype.hasOwnProperty.call(byName, key)) {
          byName[key] = icon;
        }
      }
      for (const ref of liveRefs) {
        let icon = '';
        const id = lastNumericPathPart(ref.streamUrl ?? '');
        if (id !== '') {
          if (Object.prototype.hasOwnProperty.call(byID, id)) icon = byID[id];
        }
        if (icon === '') {
          const key = artworkTitleKey(ref.title ?? '');
          if (key.length >= 3 && Object.prototype.hasOwnProperty.call(byName, key)) {
            icon = byName[key];
          }
        }
        if (icon !== '') {
          out[ref.id] = { logo: icon, poster: '', backdrop: '' };
        }
      }
    }
  }

  for (const ref of movieRefs) {
    const id = lastNumericPathPart(ref.streamUrl ?? '');
    if (id === '') continue;
    let v;
    try {
      v = await c.get('get_vod_info', { vod_id: id });
    } catch {
      continue;
    }
    if (!isPlainObject(v)) continue;
    const info = asMap(v.info);
    const data = asMap(v.movie_data);
    const posterRaw = firstNonEmpty(
      strVal(info, 'poster'),
      strVal(info, 'cover_big'),
      strVal(info, 'movie_image'),
      strVal(info, 'cover'),
      strVal(data, 'movie_image'),
      strVal(data, 'stream_icon'),
    );
    const backdropRaw = firstNonEmpty(
      backdropString(info.backdrop_path),
      backdropString(info.backdrop),
      backdropString(data.backdrop_path),
    );
    let poster = resolveMediaURL(c.base + '/', posterRaw);
    const backdrop = resolveMediaURL(c.base + '/', backdropRaw);
    if (poster === '') poster = backdrop;
    if (poster === '' && backdrop === '') continue;
    out[ref.id] = { logo: poster, poster, backdrop };
  }

  if (seriesRefs.length > 0) {
    let rows = null;
    try {
      rows = await c.list('get_series');
    } catch {
      rows = null;
    }
    if (rows !== null) {
      const byKey = {};
      for (const m of rows) {
        const coverRaw = firstNonEmpty(strVal(m, 'cover'), strVal(m, 'stream_icon'), strVal(m, 'poster'));
        const bdRaw = backdropString(m.backdrop_path);
        let cover = resolveMediaURL(c.base + '/', coverRaw);
        const bd = resolveMediaURL(c.base + '/', bdRaw);
        if (cover === '') cover = bd;
        if (cover === '') continue;
        const key = artworkTitleKey(firstNonEmpty(strVal(m, 'name'), strVal(m, 'title')));
        if (key.length < 3) continue;
        if (!Object.prototype.hasOwnProperty.call(byKey, key)) {
          byKey[key] = { logo: cover, poster: cover, backdrop: bd };
        }
      }
      for (const ref of seriesRefs) {
        const key = artworkTitleKey(ref.title ?? '');
        if (key.length < 3) continue;
        if (Object.prototype.hasOwnProperty.call(byKey, key)) {
          out[ref.id] = { ...byKey[key] };
        }
      }
    }
  }

  return out;
}
