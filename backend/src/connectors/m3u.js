// Port of backend/internal/connectors/m3u.go.
import {
  strVal,
  firstNonEmpty,
  cloneHeaders,
  addIfMissing,
  hashID,
  resolveMediaURL,
} from './types.js';

const M3U_VOD_HINTS = ['/movie/', '/movies/', '/vod/', '/film/', '/films/', 'vod_', 'movie_'];
const M3U_VOD_GROUPS = ['movie', 'movies', 'vod', 'film', 'films', 'cinema', 'series'];
const MOVIE_EXTS = new Set(['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'wmv', 'flv']);

// Equivalent to Go's regexp `(?i)` patterns; Go's \s is ASCII whitespace.
const M3U_YEAR_RE = /\((\d{4})\)|[\t\n\f\r ](\d{4})$/;
const M3U_SXXEYY_RE = /^(.*?)[\t\n\f\r ._-]+S(\d{1,2})[\t\n\f\r ._-]*E(\d{1,3})(?:[\t\n\f\r ._-]+(.*))?$/i;
const M3U_NXN_RE = /^(.*?)[\t\n\f\r ._-]+(\d{1,2})x(\d{1,3})(?:[\t\n\f\r ._-]+(.*))?$/i;
const M3U_EXT_RE = /\.(mp4|mkv|avi|mov|webm|m4v|wmv|flv|mpg|mpeg)$/i;

function cleanLine(s) {
  const noBom = s.startsWith('\ufeff') ? s.slice(1) : s;
  return noBom.trim();
}

function newEntry() {
  return {
    attrs: {},
    title: '',
    group: '',
    url: '',
    headers: null,
    groupTitle: '',
  };
}

/** Go strings.TrimRight(s, cutset) for the small ASCII cutsets used here. */
function trimRightChars(s, chars) {
  let end = s.length;
  while (end > 0 && chars.includes(s[end - 1])) end--;
  return s.slice(0, end);
}

function pathExt(p) {
  const slash = p.lastIndexOf('/');
  const base = slash >= 0 ? p.slice(slash + 1) : p;
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot) : '';
}

/**
 * Accepts a string, Buffer/Uint8Array, or (async) iterable of chunks/strings.
 * Yields lines like bufio.Scanner's ScanLines: split on \n, drop a trailing \r,
 * and no spurious trailing empty line when the source ends with a newline.
 */
async function* sourceLines(source) {
  if (typeof source === 'string') {
    yield* splitTextLines(source);
    return;
  }
  if (source instanceof ArrayBuffer || ArrayBuffer.isView(source)) {
    const text = new TextDecoder('utf-8').decode(source);
    yield* splitTextLines(text);
    return;
  }
  if (source !== null && source !== undefined && typeof source !== 'string' &&
      (typeof source[Symbol.asyncIterator] === 'function' || typeof source[Symbol.iterator] === 'function')) {
    const decoder = new TextDecoder('utf-8');
    let pending = '';
    for await (const chunk of source) {
      let text;
      if (typeof chunk === 'string') {
        text = pending + decoder.decode() + chunk;
        pending = '';
      } else {
        text = pending + decoder.decode(chunk, { stream: true });
        pending = '';
      }
      let idx;
      while ((idx = text.indexOf('\n')) >= 0) {
        let line = text.slice(0, idx);
        text = text.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        yield line;
      }
      pending = text;
    }
    const tail = pending + decoder.decode();
    if (tail !== '') {
      yield tail.endsWith('\r') ? tail.slice(0, -1) : tail;
    }
    return;
  }
  throw new TypeError('parseM3U: expected a string, Buffer/Uint8Array, or readable stream');
}

function* splitTextLines(text) {
  let start = 0;
  while (start <= text.length) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) {
      if (start < text.length) {
        let line = text.slice(start);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        yield line;
      }
      break;
    }
    let line = text.slice(start, idx);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    yield line;
    start = idx + 1;
  }
}

function parseExtInf(raw, e) {
  // Attributes live before the first comma outside double quotes.
  let inQuote = false;
  let comma = -1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (ch === ',' && !inQuote) {
      comma = i;
      break;
    }
  }
  let head = raw;
  if (comma >= 0) {
    head = raw.slice(0, comma);
    e.title = raw.slice(comma + 1).replace(/^ +/, '').trim();
  }
  if (e.title === '') e.title = 'Unknown title';
  const attrRe = /([A-Za-z0-9_-]+)="([^"]*)"/g;
  let m;
  while ((m = attrRe.exec(head)) !== null) {
    e.attrs[m[1].toLowerCase()] = m[2].trim();
  }
  e.groupTitle = firstNonEmpty(e.attrs['group-title'], e.attrs['group'], e.attrs['group_title']);
}

function matchSeriesTitle(title) {
  for (const re of [M3U_SXXEYY_RE, M3U_NXN_RE]) {
    const m = re.exec(title);
    if (m !== null) {
      const season = Number.parseInt(m[2], 10);
      const episode = Number.parseInt(m[3], 10);
      const series = trimRightChars(m[1], ' ._-').trim();
      if (series === '') continue;
      const epTitle = (m[4] ?? '').trim();
      return { series, season, episode, epTitle };
    }
  }
  return null;
}

function splitYear(title) {
  const m = M3U_YEAR_RE.exec(title);
  if (m !== null) {
    const year = firstNonEmpty(m[1] ?? '', m[2] ?? '');
    const cut = m[0];
    const base = title.endsWith(cut) ? title.slice(0, title.length - cut.length) : title;
    return { title: base.trim(), year };
  }
  return { title: title.replace(M3U_EXT_RE, '').trim(), year: '' };
}

function lowerUrlPath(rawUrl) {
  let pathname = '';
  try {
    pathname = new URL(rawUrl, 'http://placeholder.invalid').pathname;
  } catch {
    pathname = rawUrl.split(/[?#]/, 1)[0];
  }
  return pathname.toLowerCase();
}

function addM3UEntry(items, order, e) {
  const title = firstNonEmpty(e.attrs['tvg-name'], e.title);
  const logo = firstNonEmpty(e.attrs['tvg-logo'], e.attrs['logo']);
  const group = firstNonEmpty(e.groupTitle, e.group, e.attrs['category']);

  const lowerURL = e.url.toLowerCase();
  const lowerTitle = title.toLowerCase();
  const lowerGroup = group.toLowerCase();
  const uPath = lowerUrlPath(e.url);
  let ext = pathExt(uPath).toLowerCase();
  if (ext.startsWith('.')) ext = ext.slice(1);
  const isMovieExt = MOVIE_EXTS.has(ext);

  let vhint = false;
  for (const h of M3U_VOD_HINTS) {
    if (lowerURL.includes(h) || uPath.includes(h) || lowerTitle.includes(h)) {
      vhint = true;
      break;
    }
  }
  let groupVod = false;
  for (const h of M3U_VOD_GROUPS) {
    if (lowerGroup.includes(h)) {
      groupVod = true;
      break;
    }
  }
  // MPEG-TS live channels are usually .ts; never treat .ts/.m3u8 as movies.
  const isVOD = isMovieExt || (vhint && ext !== 'm3u8' && ext !== 'ts') || (groupVod && ext !== 'm3u8' && ext !== 'ts');

  const headers = cloneHeaders(e.headers);
  const stream = {
    remoteId: 'm3u:' + hashID(e.url).slice(0, 16),
    label: 'Playlist',
    directUrl: e.url,
    headers,
    extra: {},
  };

  if (isVOD) {
    const series = matchSeriesTitle(title);
    if (series !== null) {
      const baseKey = series.series.trim().toLowerCase();
      const seriesKey = 'series|' + baseKey + '|' + lowerGroup;
      const remoteID = 'm3u-series:' + hashID(baseKey, lowerGroup).slice(0, 16);
      let parent = items.get(remoteID);
      if (!parent) {
        parent = {
          remoteId: remoteID,
          kind: 'series',
          title: series.series,
          category: group,
          logo,
          poster: logo,
          backdrop: '',
          description: '',
          year: '',
          rating: '',
          extra: { series_key: seriesKey, source: 'm3u' },
          streams: [],
          episodes: [],
          episodesInline: true,
        };
        items.set(remoteID, parent);
        order.push(remoteID);
      }
      if (parent.poster === '') parent.poster = logo;
      let epName = series.epTitle.trim();
      if (epName === '') epName = `Episode ${series.episode}`;
      parent.episodes.push({
        remoteId: 'ep:' + hashID(e.url).slice(0, 16),
        seasonNum: series.season,
        episodeNum: series.episode,
        title: epName,
        poster: logo,
        description: '',
        extra: { source: 'm3u' },
        streams: [stream],
      });
      return;
    }

    const mv = splitYear(title);
    const movieID = 'm3u:' + hashID(e.url).slice(0, 16);
    if (items.has(movieID)) return;
    items.set(movieID, {
      remoteId: movieID,
      kind: 'movie',
      title: mv.title,
      category: group,
      logo,
      poster: logo,
      backdrop: '',
      description: '',
      year: mv.year,
      rating: '',
      extra: { source: 'm3u' },
      streams: [stream],
      episodes: [],
      episodesInline: false,
    });
    order.push(movieID);
    return;
  }

  const remoteID = 'm3u:' + hashID(e.url).slice(0, 16);
  if (items.has(remoteID)) return;
  items.set(remoteID, {
    remoteId: remoteID,
    kind: 'live',
    title,
    category: group,
    logo,
    poster: '',
    backdrop: '',
    description: '',
    year: '',
    rating: '',
    extra: { source: 'm3u', stream_key: 'live|' + title.toLowerCase() },
    streams: [stream],
    episodes: [],
    episodesInline: false,
  });
  order.push(remoteID);
}

/**
 * Parses M3U text or a readable stream. Exported for tests/diagnostics.
 * Returns ImportedItem[] in playlist order.
 */
export async function parseM3U(source) {
  if (source === null || source === undefined) source = '';
  const order = [];
  const items = new Map();
  let pending = newEntry();

  for await (const rawLine of sourceLines(source)) {
    const line = cleanLine(rawLine);
    if (line === '') continue;
    if (line.startsWith('#EXTINF:')) {
      pending = newEntry();
      parseExtInf(line.slice('#EXTINF:'.length), pending);
    } else if (line.startsWith('#EXTGRP:')) {
      pending.group = cleanLine(line.slice('#EXTGRP:'.length));
    } else if (line.startsWith('#EXTVLCOPT:')) {
      if (pending.headers === null) pending.headers = {};
      const opt = line.slice('#EXTVLCOPT:'.length).trim();
      const eq = opt.indexOf('=');
      if (eq >= 0) {
        const k = opt.slice(0, eq).trim().toLowerCase();
        const v = opt.slice(eq + 1);
        if (k === 'http-user-agent') pending.headers['User-Agent'] = v.trim();
        else if (k === 'http-referrer') pending.headers['Referer'] = v.trim();
      }
    } else if (line.startsWith('#')) {
      continue;
    } else if (!line.startsWith('#') && (line.includes('://') || line.startsWith('/'))) {
      pending.url = line;
      addM3UEntry(items, order, pending);
      pending = newEntry();
    }
  }

  return order.map((key) => items.get(key));
}

export const m3uConnector = {
  async importItems(cfg) {
    const playlistURL = strVal(cfg, 'url');
    if (playlistURL === '') throw new Error('M3U playlist URL is required');
    try {
      // Go url.ParseRequestURI requires an absolute URI or absolute path.
      new URL(playlistURL);
    } catch (e) {
      throw new Error(`invalid M3U playlist URL: ${e instanceof Error ? e.message : String(e)}`);
    }

    const ua = firstNonEmpty(strVal(cfg, 'user_agent'), 'VLC/3.0.20 LibVLC/3.0.20');
    const headers = { 'User-Agent': ua };
    const referer = strVal(cfg, 'referer');
    if (referer !== '') headers['Referer'] = referer;

    let resp;
    try {
      resp = await fetch(playlistURL, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(90000),
      });
    } catch (e) {
      throw new Error(`download M3U: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`download M3U: HTTP ${resp.status}`);
    }

    const items = await parseM3U(resp.body);
    for (const item of items) {
      item.logo = resolveMediaURL(playlistURL, item.logo);
      item.poster = resolveMediaURL(playlistURL, item.poster);
      item.backdrop = resolveMediaURL(playlistURL, item.backdrop);
      for (const ep of item.episodes) {
        ep.poster = resolveMediaURL(playlistURL, ep.poster);
      }
    }
    return { items, state: {} };
  },

  async fetchSeriesEpisodes() {
    throw new Error('M3U episodes are imported with the playlist');
  },

  async resolve(cfg, _state, ref) {
    if (!ref || !ref.directUrl) throw new Error('M3U stream has no URL');
    const headers = cloneHeaders(ref.headers);
    addIfMissing(headers, 'User-Agent', firstNonEmpty(strVal(cfg, 'user_agent'), 'VLC/3.0.20 LibVLC/3.0.20'));
    addIfMissing(headers, 'Referer', strVal(cfg, 'referer'));
    return { url: ref.directUrl, headers };
  },
};
