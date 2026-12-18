// Port of backend/internal/connectors/xtream.go (plus the Xtream helpers that
// artwork.go uses).
import {
  strVal,
  asMap,
  asInt,
  firstNonEmpty,
  cloneHeaders,
  addIfMissing,
  resolveMediaURL,
  backdropString,
} from './types.js';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function errText(e) {
  return e instanceof Error ? e.message : String(e);
}

function atoiOrNull(s) {
  const t = String(s ?? '').trim();
  if (!/^[+-]?[0-9]+$/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return Math.trunc(n);
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** Matches Go's url.PathEscape (not encodeURIComponent's exact set). */
function goPathEscape(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%2B/g, '+')
    .replace(/%26/g, '&')
    .replace(/%3D/g, '=')
    .replace(/%3A/g, ':')
    .replace(/%40/g, '@')
    .replace(/%24/g, '$');
}

function appendQuery(q, extra) {
  if (extra === null || extra === undefined) return;
  if (extra instanceof URLSearchParams) {
    for (const [k, v] of extra) q.append(k, v);
    return;
  }
  if (typeof extra === 'object') {
    for (const k of Object.keys(extra)) {
      const val = extra[k];
      if (Array.isArray(val)) {
        for (const v of val) {
          if (v !== null && v !== undefined) q.append(k, String(v));
        }
      } else if (val !== null && val !== undefined) {
        q.append(k, String(val));
      }
    }
  }
}

export function normalizeXtreamBase(raw) {
  raw = raw === null || raw === undefined ? '' : String(raw).trim();
  if (raw === '') return '';
  if (!raw.includes('://')) raw = 'http://' + raw;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return raw.replace(/\/+$/, '');
  }
  u.search = '';
  u.hash = '';
  let p = u.pathname.replace(/\/+$/, '');
  if (p.endsWith('/player_api.php')) p = p.slice(0, -'/player_api.php'.length);
  u.pathname = p.replace(/\/+$/, '');
  return u.toString().replace(/\/+$/, '');
}

export class XtreamClient {
  constructor(cfg) {
    const base = normalizeXtreamBase(firstNonEmpty(strVal(cfg, 'server'), strVal(cfg, 'url')));
    const user = strVal(cfg, 'username');
    const pass = strVal(cfg, 'password');
    if (base === '' || user === '') {
      throw new Error('Xtream server and username are required');
    }
    this.base = base;
    this.user = user;
    this.pass = pass;
    this.cfg = cfg || {};
  }

  async get(action, extra) {
    const actionName = action === null || action === undefined ? '' : String(action);
    const u = new URL(this.base + '/player_api.php');
    const q = u.searchParams;
    q.set('username', this.user);
    q.set('password', this.pass);
    if (actionName !== '') q.set('action', actionName);
    appendQuery(q, extra);

    const headers = {
      Accept: 'application/json,text/plain,*/*',
      'User-Agent': firstNonEmpty(strVal(this.cfg, 'user_agent'), 'LoungeTV/1.0'),
    };
    let resp;
    try {
      resp = await fetch(u.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(45000),
      });
    } catch (e) {
      throw new Error(`Xtream API ${actionName}: ${errText(e)}`);
    }
    let body;
    try {
      body = await resp.text();
    } catch (e) {
      throw e;
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`Xtream API ${actionName}: HTTP ${resp.status}`);
    }
    try {
      return JSON.parse(body);
    } catch {
      let snippet = body.trim();
      if (snippet.length > 160) snippet = snippet.slice(0, 160) + '…';
      throw new Error(`Xtream API ${actionName} returned non-JSON: ${snippet}`);
    }
  }

  async checkAuth() {
    const v = await this.get('', null);
    if (isPlainObject(v)) {
      const ui = v.user_info;
      if (isPlainObject(ui) && Object.prototype.hasOwnProperty.call(ui, 'auth') &&
          strVal(ui, 'auth') !== '1' && strVal(ui, 'auth') !== 'true') {
        throw new Error('Xtream authentication failed: check server, username and password');
      }
    }
    return undefined;
  }

  async list(action) {
    const v = await this.get(action, null);
    if (!Array.isArray(v)) {
      const m = asMap(v);
      if (isPlainObject(m.user_info) && strVal(m.user_info, 'auth') !== '1') {
        throw new Error('Xtream authentication failed');
      }
      const e = strVal(m, 'error');
      if (e !== '') throw new Error(`Xtream API ${action}: ${e}`);
      throw new Error(`Xtream API ${action}: expected a list`);
    }
    const out = [];
    for (const el of v) {
      if (isPlainObject(el)) out.push(el);
    }
    return out;
  }

  async categories(action) {
    const out = {};
    let rows;
    try {
      rows = await this.list(action);
    } catch {
      return out;
    }
    for (const m of rows) {
      let id = strVal(m, 'category_id');
      if (id === '') id = strVal(m, 'id');
      if (id !== '') out[id] = firstNonEmpty(strVal(m, 'category_name'), strVal(m, 'name'));
    }
    return out;
  }

  liveUrl(id) {
    return `${this.base}/live/${goPathEscape(this.user)}/${goPathEscape(this.pass)}/${goPathEscape(id)}.m3u8`;
  }

  movieUrl(id, ext) {
    if (!ext) ext = 'mp4';
    const e = ext.startsWith('.') ? ext.slice(1) : ext;
    return `${this.base}/movie/${goPathEscape(this.user)}/${goPathEscape(this.pass)}/${goPathEscape(id)}.${e}`;
  }

  seriesUrl(id, ext) {
    if (!ext) ext = 'mp4';
    const e = ext.startsWith('.') ? ext.slice(1) : ext;
    return `${this.base}/series/${goPathEscape(this.user)}/${goPathEscape(this.pass)}/${goPathEscape(id)}.${e}`;
  }
}

export function newXtreamClient(cfg) {
  return new XtreamClient(cfg);
}

/**
 * Derives an Xtream API client from an Xtream get.php M3U URL (the common
 * `get.php?username=...&password=...&type=m3u` form). Returns null if cfg
 * is not such a URL. (Go returns (*xtreamClient, bool).)
 */
export function xtreamClientFromM3U(cfg) {
  const raw = strVal(cfg, 'url');
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!u.host || (u.protocol !== 'http:' && u.protocol !== 'https:')) return null;
  const lowerPath = u.pathname.toLowerCase();
  const idx = lowerPath.lastIndexOf('get.php');
  if (idx < 0) return null;
  const username = u.searchParams.get('username') ?? '';
  const password = u.searchParams.get('password') ?? '';
  if (username === '' || password === '') return null;
  const prefix = u.pathname.slice(0, idx).replace(/\/+$/, '');
  const serverBase = u.protocol + '//' + u.host + prefix;
  try {
    return newXtreamClient({
      server: serverBase,
      username,
      password,
      user_agent: strVal(cfg, 'user_agent'),
    });
  } catch {
    return null;
  }
}

/**
 * Returns the trailing numeric stream id from URL paths like
 * /live/user/pass/12345.ts, /movie/user/pass/12345.mkv or /user/pass/12345.
 */
export function lastNumericPathPart(raw) {
  const s = raw === null || raw === undefined ? '' : String(raw).trim();
  if (s === '') return '';
  let u;
  try {
    u = new URL(s, 'http://placeholder.invalid');
  } catch {
    return '';
  }
  if (!u.pathname) return '';
  const stripped = u.pathname.replace(/^\/+|\/+$/g, '');
  if (stripped === '') return '';
  const segs = stripped.split('/');
  let last = segs[segs.length - 1];
  const dot = last.lastIndexOf('.');
  if (dot > 0) last = last.slice(0, dot);
  if (last === '') return '';
  for (const ch of last) {
    if (ch < '0' || ch > '9') return '';
  }
  return last;
}

/**
 * Makes provider/API series titles comparable:
 * "EN - Lockerbie: A Search for Truth" and "Lockerbie: A Search for Truth"
 * both become "lockerbie a search for truth".
 */
export function artworkTitleKey(s) {
  s = String(s ?? '').trim().toLowerCase();
  const prefix = /^[a-z]{2,3}[\t\n\f\r ]*[-|:][\t\n\f\r ]*/.exec(s);
  if (prefix !== null) s = s.slice(prefix[0].length);
  let out = '';
  let space = false;
  for (const ch of s) {
    if (/[\p{L}\p{Nd}]/u.test(ch)) {
      out += ch;
      space = false;
    } else if (!space) {
      out += ' ';
      space = true;
    }
  }
  return out.trim();
}

export const xtreamConnector = {
  async importItems(cfg) {
    const c = newXtreamClient(cfg);
    await c.checkAuth();

    const out = [];

    const liveCats = await c.categories('get_live_categories');
    try {
      const rows = await c.list('get_live_streams');
      for (const m of rows) {
        const id = strVal(m, 'stream_id');
        if (id === '') continue;
        const title = firstNonEmpty(strVal(m, 'name'), 'Channel ' + id);
        const catId = strVal(m, 'category_id');
        const category = Object.prototype.hasOwnProperty.call(liveCats, catId) ? liveCats[catId] : '';
        out.push({
          remoteId: id,
          kind: 'live',
          title,
          category,
          logo: firstNonEmpty(strVal(m, 'stream_icon'), strVal(m, 'icon')),
          poster: '',
          backdrop: '',
          description: '',
          year: '',
          rating: '',
          extra: { stream_id: id, epg_channel_id: strVal(m, 'epg_channel_id') },
          streams: [{
            remoteId: 'live:' + id,
            label: 'Xtream live',
            directUrl: c.liveUrl(id),
            headers: {},
            extra: { stream_id: id },
          }],
          episodes: [],
          episodesInline: false,
        });
      }
    } catch {
      // Go ignores list errors for this section and keeps whatever loaded.
    }

    const vodCats = await c.categories('get_vod_categories');
    try {
      const rows = await c.list('get_vod_streams');
      for (const m of rows) {
        const id = strVal(m, 'stream_id');
        if (id === '') continue;
        const ext = firstNonEmpty(strVal(m, 'container_extension'), 'mp4');
        const catId = strVal(m, 'category_id');
        const category = Object.prototype.hasOwnProperty.call(vodCats, catId) ? vodCats[catId] : '';
        out.push({
          remoteId: id,
          kind: 'movie',
          title: firstNonEmpty(strVal(m, 'name'), 'Movie ' + id),
          category,
          logo: firstNonEmpty(strVal(m, 'stream_icon'), strVal(m, 'movie_image')),
          poster: firstNonEmpty(strVal(m, 'stream_icon'), strVal(m, 'movie_image')),
          backdrop: backdropString(m.backdrop_path),
          description: strVal(m, 'plot'),
          year: strVal(m, 'year'),
          rating: firstNonEmpty(strVal(m, 'rating'), strVal(m, 'rating_5based')),
          extra: { stream_id: id, container_extension: ext },
          streams: [{
            remoteId: 'movie:' + id,
            label: 'Xtream VOD',
            directUrl: c.movieUrl(id, ext),
            headers: {},
            extra: { stream_id: id, container_extension: ext },
          }],
          episodes: [],
          episodesInline: false,
        });
      }
    } catch {
      // ignored like Go
    }

    const seriesCats = await c.categories('get_series_categories');
    try {
      const rows = await c.list('get_series');
      for (const m of rows) {
        const id = strVal(m, 'series_id');
        if (id === '') continue;
        let year = strVal(m, 'year');
        if (year === '') {
          const rd = strVal(m, 'releaseDate');
          if (rd.length >= 4) year = rd.slice(0, 4);
        }
        const poster = firstNonEmpty(strVal(m, 'cover'), strVal(m, 'stream_icon'));
        const catId = strVal(m, 'category_id');
        const catName = Object.prototype.hasOwnProperty.call(seriesCats, catId) ? seriesCats[catId] : '';
        out.push({
          remoteId: id,
          kind: 'series',
          title: firstNonEmpty(strVal(m, 'name'), 'Series ' + id),
          category: firstNonEmpty(catName, strVal(m, 'category_name')),
          logo: poster,
          poster,
          backdrop: backdropString(m.backdrop_path),
          description: strVal(m, 'plot'),
          year,
          rating: strVal(m, 'rating'),
          extra: { series_id: id, category_id: strVal(m, 'category_id') },
          streams: [],
          episodes: [],
          episodesInline: false,
        });
      }
    } catch {
      // ignored like Go
    }

    const imageBase = c.base + '/';
    for (const item of out) {
      item.logo = resolveMediaURL(imageBase, item.logo);
      item.poster = resolveMediaURL(imageBase, item.poster);
      item.backdrop = resolveMediaURL(imageBase, item.backdrop);
    }
    return { items: out, state: {} };
  },

  async fetchSeriesEpisodes(cfg, _state, item) {
    const c = newXtreamClient(cfg);
    await c.checkAuth();
    const remoteId = item && item.remoteId !== undefined && item.remoteId !== null ? item.remoteId : '';
    const v = await c.get('get_series_info', { series_id: remoteId });
    if (!isPlainObject(v)) throw new Error('Xtream get_series_info: unexpected response');
    const eps = v.episodes;
    if (!isPlainObject(eps)) return [];

    const seasonKeys = Object.keys(eps);
    seasonKeys.sort((a, b) => (atoiOrNull(a) ?? 0) - (atoiOrNull(b) ?? 0));

    const out = [];
    let ordinal = 0;
    for (const sk of seasonKeys) {
      const list = Array.isArray(eps[sk]) ? eps[sk] : [];
      let seasonNum = atoiOrNull(sk);
      if (seasonNum === null || seasonNum < 0) {
        ordinal++;
        seasonNum = ordinal;
      }
      let epNo = 0;
      for (const ev of list) {
        if (!isPlainObject(ev)) continue;
        epNo++;
        const streamID = firstNonEmpty(strVal(ev, 'stream_id'), strVal(ev, 'id'));
        if (streamID === '') continue;
        let num = asInt(ev.episode_num);
        if (num === 0) num = epNo;
        const info = asMap(ev.info);
        const ext = firstNonEmpty(strVal(ev, 'container_extension'), strVal(info, 'container_extension'), 'mp4');
        const poster = firstNonEmpty(strVal(info, 'movie_image'), strVal(ev, 'movie_image'), strVal(info, 'cover'));
        const title = firstNonEmpty(strVal(ev, 'title'), strVal(info, 'name'), `Episode ${num}`);
        out.push({
          remoteId: 'xce:' + streamID,
          seasonNum,
          episodeNum: num,
          title,
          poster: resolveMediaURL(c.base + '/', poster),
          description: strVal(info, 'plot'),
          extra: { season: seasonNum, episode: num, stream_id: streamID },
          streams: [{
            remoteId: 'series:' + streamID,
            label: `S${pad2(seasonNum)}E${pad2(num)}`,
            directUrl: c.seriesUrl(streamID, ext),
            headers: {},
            extra: { stream_id: streamID, container_extension: ext },
          }],
        });
      }
    }
    return out;
  },

  async resolve(cfg, _state, ref) {
    if (!ref || !ref.directUrl) throw new Error('Xtream stream has no direct URL');
    const headers = cloneHeaders(ref.headers);
    addIfMissing(headers, 'User-Agent', firstNonEmpty(strVal(cfg, 'user_agent'), 'LoungeTV/1.0'));
    addIfMissing(headers, 'Referer', strVal(cfg, 'referer'));
    return { url: ref.directUrl, headers };
  },
};
