// Port of backend/internal/connectors/stalker.go.
import { createHash } from 'node:crypto';
import {
  strVal,
  asMap,
  asSlice,
  asInt,
  firstNonEmpty,
  cloneHeaders,
  addIfMissing,
} from './types.js';

export const STALKER_UA =
  'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2116 Mobile Safari/533.3';
export const STALKER_STB_VERSION =
  'ImageDescription: 0.2.16-250; ImageDate: 18 Mar 2013 19:56:53 GMT+0200; PORTAL version: 4.9.9; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566';
export const STALKER_HW_VERSION = '1.7-BD-00';

const STALKER_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const STALKER_CHANNEL_RE = /\/ch\/(\d+)_?/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function errText(e) {
  return e instanceof Error ? e.message : String(e);
}

function sha1Upper(s) {
  return createHash('sha1').update(String(s).toUpperCase(), 'utf8').digest('hex').toUpperCase();
}

function md5Upper(s) {
  return createHash('md5').update(String(s), 'utf8').digest('hex').toUpperCase();
}

function sha256Upper(s) {
  return createHash('sha256').update(String(s), 'utf8').digest('hex').toUpperCase();
}

function loadStalkerConfig(cfg) {
  cfg = cfg || {};
  let portal = firstNonEmpty(strVal(cfg, 'portal'), strVal(cfg, 'url'));
  if (portal === '') throw new Error('Stalker portal URL is required');
  if (!portal.includes('://')) portal = 'http://' + portal;

  let u;
  try {
    u = new URL(portal);
  } catch {
    throw new Error(`invalid Stalker portal URL "${portal}"`);
  }
  if (!u.host) throw new Error(`invalid Stalker portal URL "${portal}"`);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Stalker portal URL must be http or https');
  }

  const path = u.pathname.replace(/\/+$/, '');
  const p = {
    portal,
    origin: u.protocol + '//' + u.host,
    basePath: path,
    pathIsPHP: path.toLowerCase().endsWith('.php'),
    mac: '',
    username: strVal(cfg, 'username'),
    password: strVal(cfg, 'password'),
    serial: '',
    deviceID: '',
    deviceID2: '',
    signature: '',
    model: firstNonEmpty(strVal(cfg, 'model'), 'MAG254'),
    timezone: firstNonEmpty(strVal(cfg, 'timezone'), 'UTC'),
    maxPages: asInt(cfg.max_pages),
    cfg,
  };

  p.mac = strVal(cfg, 'mac').toUpperCase();
  if (p.mac === '') throw new Error('Stalker MAC address is required');
  if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(p.mac)) {
    throw new Error('Stalker MAC must look like 00:1A:79:12:34:56');
  }

  const cleanMAC = p.mac.replace(/[:-]/g, '');
  p.serial = firstNonEmpty(strVal(cfg, 'serial'), '0000000000000');
  p.deviceID = firstNonEmpty(
    strVal(cfg, 'device_id'),
    cleanMAC + p.serial.slice(0, Math.min(9, p.serial.length)),
  );
  p.deviceID2 = firstNonEmpty(strVal(cfg, 'device_id2'), '0123456789ABCDEF0123456789ABCDEF');
  p.signature = firstNonEmpty(strVal(cfg, 'signature'), md5Upper(cleanMAC + p.serial + p.deviceID2));
  if (p.maxPages <= 0) p.maxPages = 2000;
  return p;
}

function prehash(p) {
  return sha1Upper(p.mac);
}

function endpointCandidates(p, state) {
  const out = [];
  const add = (s) => {
    s = '/' + String(s ?? '').trim().replace(/^\/+/, '');
    if (s === '/') return;
    if (!out.includes(s)) out.push(s);
  };
  const ep = strVal(state, 'endpoint');
  if (ep !== '') add(ep);
  if (p.pathIsPHP) {
    add(p.basePath);
    return out;
  }
  if (p.basePath !== '') add(p.basePath + '/portal.php');
  add('/portal.php');
  add('/stalker_portal/server/load.php');
  add('/c/portal.php');
  add('/server/load.php');
  return out;
}

function stalkerPlainRefusal(body) {
  let s = String(body ?? '').trim();
  const low = s.toLowerCase();
  if (low.startsWith('authorization failed') || low.includes('access denied') ||
      low.includes('device_id mismatch') || low.includes('unauthorized') ||
      low === 'login failed') {
    if (s.length > 200) s = s.slice(0, 200);
    throw new Error(`portal refused the session: ${s}`);
  }
}

function appendValues(q, extra) {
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

function captureResponseCookies(resp, jar) {
  try {
    const h = resp.headers;
    let list = [];
    if (h && typeof h.getSetCookie === 'function') {
      list = h.getSetCookie();
    } else if (h && typeof h.get === 'function') {
      const raw = h.get('set-cookie');
      if (raw) list = [raw];
    }
    for (const line of list || []) {
      if (typeof line !== 'string') continue;
      const semi = line.indexOf(';');
      const first = semi >= 0 ? line.slice(0, semi) : line;
      const eq = first.indexOf('=');
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (name !== '') jar.set(name, value);
    }
  } catch {
    // Cookie capture is best-effort; the explicit MAG headers are required.
  }
}

class StalkerSession {
  constructor(p) {
    this.p = p;
    this.endpoint = '';
    this.token = '';
    this.random = '';
    this.cookies = new Map();
  }

  cookieHeader() {
    const parts = [
      `mac=${this.p.mac}`,
      'stb_lang=en',
      `timezone=${this.p.timezone}`,
    ];
    const names = new Set(['mac', 'stb_lang', 'timezone']);
    for (const [name, value] of this.cookies) {
      if (names.has(name)) continue;
      names.add(name);
      parts.push(`${name}=${value}`);
    }
    return parts.join('; ');
  }

  headers(withAuth, form) {
    const h = {
      'User-Agent': STALKER_UA,
      'X-User-Agent': 'Model: ' + this.p.model + '; Link: Ethernet',
      Accept: '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: this.cookieHeader(),
    };
    if (this.random !== '') h['X-Random'] = this.random;
    if (withAuth && this.token !== '') h['Authorization'] = 'Bearer ' + this.token;
    if (form) h['Content-Type'] = 'application/x-www-form-urlencoded';
    return h;
  }

  async doJSON(endpoint, q, withAuth) {
    const u = this.p.origin + endpoint + '?' + q.toString();
    let resp;
    try {
      resp = await fetch(u, {
        method: 'GET',
        headers: this.headers(withAuth, false),
        signal: AbortSignal.timeout(30000),
      });
    } catch (e) {
      throw e;
    }
    captureResponseCookies(resp, this.cookies);
    const body = await resp.text();
    if (resp.status < 200 || resp.status >= 300) {
      let msg = body.trim();
      if (msg.length > 180) msg = msg.slice(0, 180);
      throw new Error(`portal HTTP ${resp.status}: ${msg}`);
    }
    stalkerPlainRefusal(body);

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      let snippet = body.trim();
      if (snippet.length > 140) snippet = snippet.slice(0, 140) + '…';
      throw new Error(`portal returned non-JSON: ${snippet}`);
    }
    if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) {
      let snippet = body.trim();
      if (snippet.length > 140) snippet = snippet.slice(0, 140) + '…';
      throw new Error(`portal returned non-JSON: ${snippet}`);
    }
    const root = parsed === null ? {} : parsed;
    if (!Object.prototype.hasOwnProperty.call(root, 'js') || root.js === null || root.js === undefined) {
      const e = strVal(root, 'error');
      if (e !== '') throw new Error(`portal error: ${e}`);
      throw new Error('portal response has no js payload');
    }
    const js = root.js;
    if (typeof js === 'boolean') {
      if (!js) {
        const e = strVal(root, 'text');
        if (e !== '') throw new Error(`portal refused: ${e}`);
        throw new Error('portal returned js=false');
      }
    } else if (typeof js === 'string') {
      stalkerPlainRefusal(js);
      const low = js.toLowerCase();
      if (low.includes('authorization') || low.includes('access denied')) {
        throw new Error(`portal refused: ${js}`);
      }
    } else if (isPlainObject(js)) {
      const e = strVal(js, 'error');
      if (e !== '' && e.length < 200) throw new Error(`portal error: ${e}`);
    }
    return js;
  }

  baseQuery(apiType, action) {
    const q = new URLSearchParams();
    q.set('type', apiType);
    q.set('action', action);
    q.set('JsHttpRequest', '1-xml');
    return q;
  }

  async api(apiType, action, extra) {
    const q = this.baseQuery(apiType, action);
    appendValues(q, extra);
    if (this.token !== '') {
      q.set('token', this.token);
      q.set('mac', this.p.mac);
    }
    let js;
    try {
      js = await this.doJSON(this.endpoint, q, true);
    } catch (e) {
      throw new Error(`${apiType} ${action}: ${errText(e)}`);
    }
    return js;
  }

  async connect(state) {
    let lastErr = null;
    for (const ep of endpointCandidates(this.p, state)) {
      const q = this.baseQuery('stb', 'handshake');
      q.set('token', '');
      q.set('prehash', prehash(this.p));
      let js;
      try {
        js = await this.doJSON(ep, q, false);
      } catch (e) {
        lastErr = e;
        continue;
      }
      if (!isPlainObject(js)) {
        lastErr = new Error('handshake returned an unexpected shape');
        continue;
      }
      const token = strVal(js, 'token');
      if (token === '') {
        lastErr = new Error('handshake returned no token');
        continue;
      }
      this.endpoint = ep;
      this.token = token;
      this.random = strVal(js, 'random');
      break;
    }
    if (this.endpoint === '') {
      if (lastErr === null) lastErr = new Error('no endpoint candidates');
      throw new Error(`Stalker handshake failed: ${errText(lastErr)}`);
    }

    const sigSource = this.random !== '' ? this.random : this.token;
    const sig = sha256Upper(sigSource); // Kept for parity; not sent by Go either.
    void sig;

    const profile = async (secondStep) => {
      const q = this.baseQuery('stb', 'get_profile');
      q.set('hd', '1');
      q.set('num_banks', '1');
      q.set('image_version', '218');
      q.set('hw_version', STALKER_HW_VERSION);
      q.set('ver', STALKER_STB_VERSION);
      q.set('stb_type', this.p.model);
      q.set('sn', this.p.serial);
      q.set('device_id', this.p.deviceID);
      q.set('device_id2', this.p.deviceID2);
      q.set('signature', this.p.signature);
      q.set('client_type', 'STB');
      q.set('video_out', 'hdmi');
      q.set('prehash', prehash(this.p));
      q.set('not_valid_token', '0');
      q.set('auth_second_step', secondStep ? '1' : '0');
      q.set('token', this.token);
      q.set('mac', this.p.mac);
      const js = await this.doJSON(this.endpoint, q, true);
      return isPlainObject(js) ? js : null;
    };

    let prof;
    try {
      prof = await profile(false);
    } catch (e) {
      throw new Error(`Stalker get_profile failed: ${errText(e)}`);
    }

    // Some panels ask for a second authentication step with portal credentials.
    if (strVal(prof, 'status') === '2' && this.p.username !== '' && this.p.password !== '') {
      const form = new URLSearchParams();
      form.set('type', 'stb');
      form.set('action', 'do_auth');
      form.set('login', this.p.username);
      form.set('password', this.p.password);
      form.set('device_id', this.p.deviceID);
      form.set('device_id2', this.p.deviceID2);
      form.set('JsHttpRequest', '1-xml');

      const q = this.baseQuery('stb', 'do_auth');
      q.set('token', this.token);
      q.set('mac', this.p.mac);
      const u = this.p.origin + this.endpoint + '?' + q.toString();

      let resp = null;
      try {
        resp = await fetch(u, {
          method: 'POST',
          headers: this.headers(true, true),
          body: form.toString(),
          signal: AbortSignal.timeout(30000),
        });
      } catch {
        resp = null;
      }
      if (resp !== null) {
        captureResponseCookies(resp, this.cookies);
        let body = '';
        try {
          body = await resp.text();
        } catch {
          body = '';
        }
        if (resp.status < 200 || resp.status >= 300) {
          throw new Error(`Stalker do_auth failed: HTTP ${resp.status}`);
        }
        try {
          stalkerPlainRefusal(body);
        } catch (e) {
          throw new Error(`Stalker do_auth failed: ${errText(e)}`);
        }
        let root = null;
        try {
          root = JSON.parse(body);
        } catch {
          root = null;
        }
        if (isPlainObject(root) && typeof root.js === 'boolean' && root.js === false) {
          throw new Error('Stalker do_auth failed: portal rejected the username/password');
        }
      }
      let prof2 = null;
      try {
        prof2 = await profile(true);
      } catch {
        prof2 = null;
      }
      if (prof2 !== null) prof = prof2;
    }

    if (strVal(prof, 'blocked') === '1') {
      throw new Error('Stalker portal reports this MAC/account is blocked');
    }
    return undefined;
  }

  absolute(raw) {
    raw = String(raw ?? '').trim();
    if (raw === '') return '';
    const low = raw.toLowerCase();
    if (low.startsWith('http://') || low.startsWith('https://')) return raw;
    const scheme = this.p.origin.slice(0, this.p.origin.indexOf(':'));
    if (raw.startsWith('//')) return scheme + ':' + raw;
    if (raw.startsWith('/')) return this.p.origin + raw;
    return this.p.origin + '/' + raw.replace(/^\/+/, '');
  }

  async orderedList(apiType, base) {
    const all = [];
    for (let page = 1; page <= this.p.maxPages; page++) {
      const q = new URLSearchParams();
      if (base) {
        for (const [k, v] of base) q.append(k, v);
      }
      q.set('p', String(page));
      const js = await this.api(apiType, 'get_ordered_list', q);
      const rows = stalkerRows(js);
      if (rows.length === 0) break;
      all.push(...rows);
      const total = stalkerTotal(js);
      if (total > 0 && all.length >= total) break;
      if (rows.length < 14 && total === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    return all;
  }

  stalkerLogo(m) {
    return this.absolute(firstNonEmpty(strVal(m, 'logo'), strVal(m, 'screenshot_uri'), strVal(m, 'pic')));
  }

  async importLive() {
    let rows = [];
    let genres = {};
    try {
      const js = await this.api('itv', 'get_all_channels', null);
      rows = stalkerRows(js);
    } catch {
      rows = [];
    }
    if (rows.length === 0) {
      try {
        const js = await this.api('itv', 'get_genres', null);
        genres = parseStalkerCategories(js);
      } catch {
        genres = {};
      }
      const base = new URLSearchParams();
      base.set('genre', '*');
      base.set('fav', '0');
      base.set('sortby', 'number');
      base.set('hd', '0');
      base.set('without_epg', '1');
      try {
        rows = await this.orderedList('itv', base);
      } catch {
        rows = [];
      }
    }

    const out = [];
    const seen = new Set();
    for (const m of rows) {
      const id = strVal(m, 'id');
      if (id === '') continue;
      let cmd = strVal(m, 'cmd');
      if (cmd === '') {
        const cmds = asSlice(m.cmds) || [];
        if (cmds.length > 0 && isPlainObject(cmds[0])) {
          const cm = cmds[0];
          const sid = firstNonEmpty(strVal(cm, 'id'), id);
          if (sid !== '') cmd = 'ffmpeg http://localhost/ch/' + sid + '_';
        }
      }
      if (cmd === '' || seen.has(id)) continue;
      seen.add(id);
      const title = firstNonEmpty(strVal(m, 'name'), 'Channel ' + id);
      const genreId = strVal(m, 'tv_genre_id');
      const cat = Object.prototype.hasOwnProperty.call(genres, genreId) ? genres[genreId] : '';
      out.push({
        remoteId: id,
        kind: 'live',
        title,
        category: cat,
        logo: this.stalkerLogo(m),
        poster: '',
        backdrop: '',
        description: '',
        year: '',
        rating: '',
        extra: { channel_id: id, tv_genre_id: genreId, number: strVal(m, 'number') },
        streams: [{
          remoteId: 'itv:' + id,
          label: 'Portal live',
          directUrl: '',
          headers: {},
          extra: { cmd, link_type: 'itv', channel_id: id },
        }],
        episodes: [],
        episodesInline: false,
      });
    }
    return out;
  }

  async importVOD() {
    let cats = {};
    try {
      const js = await this.api('vod', 'get_categories', null);
      cats = parseStalkerCategories(js);
    } catch {
      cats = {};
    }
    const base = new URLSearchParams();
    base.set('genre', '*');
    base.set('sortby', 'added');
    let rows = [];
    try {
      rows = await this.orderedList('vod', base);
    } catch {
      rows = [];
    }

    const out = [];
    const seen = new Set();
    for (const m of rows) {
      const id = firstNonEmpty(strVal(m, 'id'), strVal(m, 'vod_id'));
      const cmd = strVal(m, 'cmd');
      if (id === '' || cmd === '' || seen.has(id)) continue;
      seen.add(id);
      const poster = this.absolute(firstNonEmpty(strVal(m, 'screenshot_uri'), strVal(m, 'pic'), strVal(m, 'cover')));
      let year = strVal(m, 'year');
      if (year.length > 4) year = year.slice(0, 4);
      const catId = strVal(m, 'category_id');
      const catName = Object.prototype.hasOwnProperty.call(cats, catId) ? cats[catId] : '';
      out.push({
        remoteId: id,
        kind: 'movie',
        title: firstNonEmpty(strVal(m, 'name'), 'Movie ' + id),
        category: firstNonEmpty(catName, strVal(m, 'category_name')),
        logo: poster,
        poster,
        backdrop: poster,
        description: strVal(m, 'description'),
        year,
        rating: strVal(m, 'rating_imdb'),
        extra: { vod_id: id, category_id: catId },
        streams: [{
          remoteId: 'vod:' + id,
          label: 'Portal VOD',
          directUrl: '',
          headers: {},
          extra: { cmd, link_type: 'vod', vod_id: id },
        }],
        episodes: [],
        episodesInline: false,
      });
    }
    return out;
  }

  async importSeries() {
    let cats = {};
    try {
      const js = await this.api('series', 'get_categories', null);
      cats = parseStalkerCategories(js);
    } catch {
      cats = {};
    }
    const base = new URLSearchParams();
    base.set('genre', '*');
    base.set('sortby', 'added');
    let rows = [];
    try {
      rows = await this.orderedList('series', base);
    } catch {
      rows = [];
    }

    const out = [];
    const seen = new Set();
    for (const m of rows) {
      const id = firstNonEmpty(strVal(m, 'id'), strVal(m, 'series_id'));
      if (id === '' || seen.has(id)) continue;
      seen.add(id);
      const poster = this.absolute(firstNonEmpty(strVal(m, 'screenshot_uri'), strVal(m, 'pic'), strVal(m, 'cover')));
      let year = strVal(m, 'year');
      if (year.length > 4) year = year.slice(0, 4);
      const catId = strVal(m, 'category_id');
      const catName = Object.prototype.hasOwnProperty.call(cats, catId) ? cats[catId] : '';
      out.push({
        remoteId: id,
        kind: 'series',
        title: firstNonEmpty(strVal(m, 'name'), 'Series ' + id),
        category: firstNonEmpty(catName, strVal(m, 'category_name')),
        logo: poster,
        poster,
        backdrop: poster,
        description: strVal(m, 'description'),
        year,
        rating: strVal(m, 'rating_imdb'),
        extra: { series_id: id, category_id: catId },
        streams: [],
        episodes: [],
        episodesInline: false,
      });
    }
    return out;
  }
}

function parseStalkerCategories(js) {
  const out = {};
  if (!Array.isArray(js)) return out;
  for (const r of js) {
    if (!isPlainObject(r)) continue;
    const id = firstNonEmpty(strVal(r, 'id'), strVal(r, 'category_id'));
    const title = firstNonEmpty(strVal(r, 'title'), strVal(r, 'name'), strVal(r, 'category_name'));
    if (id !== '' && title !== '') out[id] = title;
  }
  return out;
}

function stalkerRows(js) {
  if (!isPlainObject(js)) {
    if (Array.isArray(js)) {
      const out = [];
      for (const el of js) if (isPlainObject(el)) out.push(el);
      return out;
    }
    return [];
  }
  const data = asSlice(js.data) || [];
  const out = [];
  for (const el of data) if (isPlainObject(el)) out.push(el);
  return out;
}

function stalkerTotal(js) {
  if (isPlainObject(js)) return asInt(js.total_items);
  return 0;
}

async function newStalkerSession(cfg, state) {
  const p = loadStalkerConfig(cfg);
  const sess = new StalkerSession(p);
  await sess.connect(state);
  return sess;
}

export function extractStalkerLink(raw, portalOrigin) {
  raw = raw === null || raw === undefined ? '' : String(raw).trim();
  let portal = null;
  try {
    portal = new URL(portalOrigin);
  } catch {
    portal = null;
  }
  const tokens = raw === '' ? [] : raw.split(/\s+/).filter(Boolean);
  const trimQuotes = (s) => s.replace(/^["']+|["']+$/g, '');

  for (const token of tokens) {
    const t = trimQuotes(token);
    if (STALKER_SCHEME_RE.test(t)) {
      let u;
      try {
        u = new URL(t);
      } catch {
        continue;
      }
      let host = u.hostname.toLowerCase();
      if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
      if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') {
        if (portal) u.host = portal.host;
      }
      return u.toString();
    }
  }
  for (const token of tokens) {
    const t = trimQuotes(token);
    if (t.startsWith('/') && t.length > 1) {
      return String(portalOrigin).replace(/\/+$/, '') + t;
    }
  }
  throw new Error(`portal returned an unusable play command: ${clipText(raw, 180)}`);
}

function clipText(s, n) {
  s = String(s ?? '').trim();
  if (s.length > n) return s.slice(0, n) + '…';
  return s;
}

function hostnameOf(raw) {
  try {
    const u = new URL(String(raw));
    let h = u.hostname.toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    return h;
  } catch {
    return null;
  }
}

function sameHost(a, b) {
  const ha = hostnameOf(a);
  const hb = hostnameOf(b);
  return ha !== null && hb !== null && ha === hb;
}

function firstNonZeroAny(...vals) {
  for (const v of vals) {
    if (v === null || v === undefined) continue;
    if (asInt(v) !== 0) return v;
    if (typeof v === 'string' && v.trim() !== '') return v;
  }
  return null;
}

export const stalkerConnector = {
  async importItems(cfg) {
    const sess = await newStalkerSession(cfg, null);
    const out = [];
    out.push(...(await sess.importLive()));
    out.push(...(await sess.importVOD()));
    out.push(...(await sess.importSeries()));
    const state = { endpoint: sess.endpoint };
    if (out.length === 0) {
      throw new Error('portal authenticated but returned no live, VOD or series items');
    }
    return { items: out, state };
  },

  async fetchSeriesEpisodes(cfg, state, item) {
    const sess = await newStalkerSession(cfg, state);
    let movieID = String(item && item.remoteId !== undefined && item.remoteId !== null ? item.remoteId : '');
    const cut = movieID.indexOf(':');
    if (cut >= 0) movieID = movieID.slice(0, cut);
    const categoryID = strVal(item && item.extra, 'category_id');

    const base = new URLSearchParams();
    base.set('movie_id', movieID);
    if (categoryID !== '') base.set('category', categoryID);
    base.set('genre', '*');
    const rows = await sess.orderedList('series', base);

    const seasons = [];
    rows.forEach((m, idx) => {
      const cmd = strVal(m, 'cmd');
      if (cmd === '') return;
      const label = firstNonEmpty(strVal(m, 'name'), `Season ${idx + 1}`);
      let snum = 0;
      const d = /\d+/.exec(label);
      if (d !== null) {
        const n = Number.parseInt(d[0], 10);
        snum = Number.isFinite(n) ? n : 0;
      }
      if (snum === 0) snum = idx + 1;
      const eps = [];
      const arr = asSlice(m.series) || [];
      if (arr.length > 0) {
        for (const v of arr) {
          const n = asInt(v);
          if (n > 0) eps.push(n);
        }
      }
      if (eps.length === 0) {
        const n = asInt(m.number);
        if (n > 0) eps.push(n);
      }
      if (eps.length === 0) return;
      eps.sort((a, b) => a - b);
      seasons.push({ num: snum, label, cmd, eps });
    });
    seasons.sort((a, b) => a.num - b.num);

    const out = [];
    for (const sea of seasons) {
      for (const ep of sea.eps) {
        const rid = `stk:${sea.num}:${ep}`;
        out.push({
          remoteId: rid,
          seasonNum: sea.num,
          episodeNum: ep,
          title: `Episode ${ep}`,
          poster: '',
          description: '',
          extra: { season: sea.num, episode: ep },
          streams: [{
            remoteId: rid,
            label: sea.label,
            directUrl: '',
            headers: {},
            extra: { cmd: sea.cmd, link_type: 'vod', episode: ep, season: sea.num },
          }],
        });
      }
    }
    return out;
  },

  async resolve(cfg, state, ref) {
    const cmd = strVal(ref && ref.extra, 'cmd');
    if (cmd === '') throw new Error('Stalker stream has no portal play command');
    let linkType = firstNonEmpty(strVal(ref && ref.extra, 'link_type'), 'vod');
    if (ref && ref.itemKind === 'live') linkType = 'itv';

    const sess = await newStalkerSession(cfg, state);
    const q = new URLSearchParams();
    q.set('cmd', cmd);
    q.set('series', '');
    q.set('forced_storage', 'undefined');
    q.set('disable_ad', '0');
    q.set('download', '0');
    const ep = asInt(firstNonZeroAny(
      ref && ref.extra ? ref.extra.episode : undefined,
      ref && ref.episodeExtra ? ref.episodeExtra.episode : undefined,
      ref ? ref.episodeNum : undefined,
    ));
    if (ep > 0) q.set('series', String(ep));
    if (linkType === 'itv') {
      const m = STALKER_CHANNEL_RE.exec(cmd);
      if (m !== null) q.set('stream', m[1]);
    }
    const apiType = linkType === 'itv' ? 'itv' : 'vod';
    let js;
    try {
      js = await sess.api(apiType, 'create_link', q);
    } catch (e) {
      throw new Error(`Stalker create_link: ${errText(e)}`);
    }
    if (!isPlainObject(js)) throw new Error('Stalker create_link returned an unexpected response');
    const raw = strVal(js, 'cmd');
    if (raw === '') throw new Error('Stalker create_link returned no playable command');
    const link = extractStalkerLink(raw, sess.p.origin);

    const headers = cloneHeaders(ref && ref.headers);
    addIfMissing(headers, 'User-Agent', STALKER_UA);
    addIfMissing(headers, 'X-User-Agent', 'Model: ' + sess.p.model + '; Link: Ethernet');
    addIfMissing(headers, 'Accept', '*/*');
    addIfMissing(headers, 'Referer', sess.p.origin + '/');
    if (sameHost(link, sess.p.origin)) {
      addIfMissing(headers, 'Cookie', `mac=${sess.p.mac}; stb_lang=en; timezone=${sess.p.timezone}`);
      if (sess.token !== '') addIfMissing(headers, 'Authorization', 'Bearer ' + sess.token);
    }
    return { url: link, headers };
  },
};
