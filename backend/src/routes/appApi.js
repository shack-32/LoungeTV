// TV/phone app API (Bearer device token). Mirrors app_api.go.
import { writeJSON, fail, pathInt } from '../util.js';
import { nowISO } from '../store.js';
import { resolveProviderStream } from './resolve.js';
import { getDefaultStart } from './settings.js';

const APP_ARTWORK_SQL = `COALESCE(NULLIF(m.artwork,''), (SELECT CASE m.kind WHEN 'live' THEN COALESCE(NULLIF(pi.logo,''), NULLIF(pi.poster,''), NULLIF(pi.backdrop,'')) ELSE COALESCE(NULLIF(pi.poster,''), NULLIF(pi.logo,''), NULLIF(pi.backdrop,'')) END FROM media_sources ms JOIN provider_items pi ON pi.id=ms.provider_item_id WHERE ms.media_id=m.id AND pi.active=1 ORDER BY ms.priority, ms.id LIMIT 1), m.backdrop, '')`;

function cardFromRow(r) {
  return {
    id: r.id, kind: r.kind, title: r.title, artwork: r.artwork || '', backdrop: r.backdrop || '',
    description: r.description || '', year: r.year || '', rating: r.rating || '',
  };
}

function appCollectionCards(srv, collectionID, limit) {
  let q = `SELECT m.id, m.kind, m.title, ${APP_ARTWORK_SQL} AS artwork, m.backdrop, m.description, m.year, m.rating
    FROM collection_entries e JOIN media_items m ON m.id=e.media_id
    WHERE e.collection_id=? ORDER BY e.position, e.created_at, m.id`;
  const args = [collectionID];
  if (limit > 0) { q += ` LIMIT ?`; args.push(limit); }
  return srv.st.query(q, ...args).map(cardFromRow);
}

function lastLiveKey(profileId) {
  return `last_live_media_${profileId}`;
}

function recordLastLive(srv, profileId, mediaID) {
  if (profileId && mediaID) srv.st.setMeta(lastLiveKey(profileId), String(mediaID));
}

function getLastLive(srv, profileId) {
  const mediaID = parseInt(srv.st.getMeta(lastLiveKey(profileId)) || '0', 10) || 0;
  if (!mediaID) return { mediaId: 0, collectionId: 0 };
  const row = srv.st.queryOne(`
    SELECT e.collection_id
    FROM collection_entries e JOIN collections c ON c.id=e.collection_id
    WHERE e.media_id=? AND c.kind='live'
    ORDER BY c.position, c.id, e.position LIMIT 1`, mediaID);
  return { mediaId: mediaID, collectionId: row ? Number(row.collection_id) : 0 };
}

function episodeLabel(key) {
  if (!key) return '';
  const parts = String(key).split(':');
  if (parts.length !== 2) return '';
  const sn = parseInt(parts[0], 10);
  const en = parseInt(parts[1], 10);
  if (!Number.isFinite(sn) || !Number.isFinite(en)) return '';
  return `S${String(sn).padStart(2, '0')} E${String(en).padStart(2, '0')}`;
}

export function registerAppRoutes(srv) {
  srv.add('GET', '/api/app/manifest', 'app', async (ctx) => {
    const d = ctx.device;
    const cols = srv.st.query(`
      SELECT c.id, c.name, c.kind, c.position,
             (SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id) AS count
      FROM collections c ORDER BY c.position, c.id`);
    const collections = cols.map((c) => ({
      id: c.id, name: c.name, kind: c.kind, position: c.position,
      count: Number(c.count) || 0,
      preview: appCollectionCards(srv, c.id, 12),
    }));
    const prof = srv.st.queryOne(`SELECT name FROM profiles WHERE id=?`, d.profileId);
    const defStart = getDefaultStart(srv);
    const lastLive = getLastLive(srv, d.profileId);
    writeJSON(ctx.res, 200, {
      version: srv.st.catalogVersion(),
      server_time: nowISO(),
      profile: { id: d.profileId, name: prof?.name || '' },
      device: { id: d.id, name: d.name, kind: d.kind },
      collections,
      default_start_media_id: defStart.mediaId,
      default_start_collection_id: defStart.collectionId,
      last_live_media_id: lastLive.mediaId,
      last_live_collection_id: lastLive.collectionId,
    });
  });

  srv.add('GET', '/api/app/collections/:id', 'app', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    const row = srv.st.queryOne(`SELECT id, name, kind, position FROM collections WHERE id=?`, id);
    if (!row) fail(404, 'collection not found');
    const items = appCollectionCards(srv, id, 0);
    writeJSON(ctx.res, 200, {
      version: srv.st.catalogVersion(),
      collection: { id: row.id, name: row.name, kind: row.kind, position: row.position, count: items.length, preview: items },
      items,
    });
  });

  srv.add('GET', '/api/app/media/:id', 'app', async (ctx) => {
    const d = ctx.device;
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid media id'); }
    const row = srv.st.queryOne(
      `SELECT m.id, m.kind, m.title, ${APP_ARTWORK_SQL} AS artwork, m.backdrop, m.description, m.year, m.rating FROM media_items m WHERE m.id=?`, id);
    if (!row) fail(404, 'title not found');
    const media = cardFromRow(row);
    const seasons = [];
    if (media.kind === 'series') {
      const progress = {};
      for (const pr of srv.st.query(`SELECT episode_key, position_ms, duration_ms FROM watch_progress WHERE profile_id=? AND media_id=? AND episode_key<>''`, d.profileId, id)) {
        progress[pr.episode_key] = [pr.position_ms, pr.duration_ms];
      }
      const epsRows = srv.st.query(`
        SELECT e.season_num, e.episode_num, e.title, e.poster, e.description
        FROM media_sources ms
        JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
        JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
        JOIN provider_episodes e ON e.provider_item_id=ms.provider_item_id AND e.active=1
        WHERE ms.media_id=? AND ms.provider_stream_id=0
          AND EXISTS (SELECT 1 FROM provider_streams ps WHERE ps.provider_episode_id=e.id AND ps.active=1)
        ORDER BY ms.priority, ms.id, e.season_num, e.episode_num, e.id`, id);
      const seen = new Set();
      const eps = [];
      for (const e of epsRows) {
        const key = `${e.season_num}:${e.episode_num}`;
        if (!seen.has(key)) { seen.add(key); eps.push(e); }
      }
      eps.sort((a, b) => a.season_num - b.season_num || a.episode_num - b.episode_num);
      const bySeason = new Map();
      for (const e of eps) {
        const key = `${e.season_num}:${e.episode_num}`;
        const ep = {
          key, season: e.season_num, episode: e.episode_num, title: e.title || '',
          poster: e.poster || '', description: e.description || '',
          progress_ms: progress[key]?.[0] || 0, duration_ms: progress[key]?.[1] || 0,
        };
        if (!bySeason.has(e.season_num)) bySeason.set(e.season_num, []);
        bySeason.get(e.season_num).push(ep);
      }
      for (const sn of [...bySeason.keys()].sort((a, b) => a - b)) {
        seasons.push({ season: sn, episodes: bySeason.get(sn) });
      }
    }
    writeJSON(ctx.res, 200, { media, seasons });
  });

  srv.add('GET', '/api/app/me', 'app', async (ctx) => {
    const d = ctx.device;
    const favorites = srv.st.query(`
      SELECT m.id, m.kind, m.title, ${APP_ARTWORK_SQL} AS artwork, m.backdrop, m.description, m.year, m.rating
      FROM favorites f JOIN media_items m ON m.id=f.media_id
      WHERE f.profile_id=? AND EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.media_id=m.id)
      ORDER BY f.created_at DESC, m.id DESC`, d.profileId).map(cardFromRow);
    const continueWatching = srv.st.query(`
      SELECT m.id, m.kind, m.title, ${APP_ARTWORK_SQL} AS artwork, m.backdrop, m.description, m.year, m.rating,
             wp.episode_key, wp.position_ms, wp.duration_ms, wp.updated_at
      FROM watch_progress wp JOIN media_items m ON m.id=wp.media_id
      WHERE wp.profile_id=? AND m.kind IN ('movie','series') AND wp.position_ms > 0
        AND (wp.duration_ms = 0 OR wp.position_ms * 100 < wp.duration_ms * 92)
        AND EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.media_id=m.id)
      ORDER BY wp.updated_at DESC LIMIT 20`, d.profileId).map((r) => ({
        media: cardFromRow(r),
        episode_key: r.episode_key || '',
        episode_label: episodeLabel(r.episode_key || ''),
        position_ms: r.position_ms, duration_ms: r.duration_ms, updated_at: r.updated_at,
      }));
    writeJSON(ctx.res, 200, { favorites, continue_watching: continueWatching });
  });

  srv.add('POST', '/api/app/media/:id/favorite', 'app', async (ctx) => {
    const d = ctx.device;
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid media id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    if (!srv.st.queryOne(`SELECT 1 AS one FROM media_items WHERE id=?`, id)) fail(404, 'title not found');
    if (req.favorite) {
      srv.st.exec(`INSERT OR IGNORE INTO favorites(profile_id, media_id, created_at) VALUES(?,?,?)`, d.profileId, id, nowISO());
    } else {
      srv.st.exec(`DELETE FROM favorites WHERE profile_id=? AND media_id=?`, d.profileId, id);
    }
    writeJSON(ctx.res, 200, { favorite: !!req.favorite });
  });

  srv.add('POST', '/api/app/progress', 'app', async (ctx) => {
    const d = ctx.device;
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid progress payload'); }
    const mediaID = parseInt(req.media_id, 10);
    if (!Number.isFinite(mediaID) || mediaID <= 0) fail(400, 'invalid progress payload');
    let episodeKey = String(req.episode_key || '');
    if (episodeKey.length > 32) fail(400, 'episode key is too long');
    const positionMs = Math.max(0, parseInt(req.position_ms, 10) || 0);
    const durationMs = Math.max(0, parseInt(req.duration_ms, 10) || 0);
    const row = srv.st.queryOne(`SELECT kind FROM media_items WHERE id=?`, mediaID);
    if (!row) fail(404, 'title not found');
    if (row.kind === 'live') return writeJSON(ctx.res, 200, { ok: true });
    if (row.kind === 'movie') episodeKey = '';
    srv.st.exec(`
      INSERT INTO watch_progress(profile_id, media_id, episode_key, position_ms, duration_ms, updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(profile_id, media_id, episode_key) DO UPDATE SET position_ms=excluded.position_ms, duration_ms=excluded.duration_ms, updated_at=excluded.updated_at`,
      d.profileId, mediaID, episodeKey, positionMs, durationMs, nowISO());
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/app/heartbeat', 'app', async (ctx) => {
    const d = ctx.device;
    const req = await ctx.bodyOrEmpty();
    const now = nowISO();
    const mediaID = parseInt(req.media_id, 10);
    if (!req.playing || !Number.isFinite(mediaID) || mediaID <= 0) {
      srv.st.exec(`UPDATE devices SET last_seen_at=?, playing_media_id=NULL, playing_title='', playing_kind='', playing_episode='', playing_at=NULL WHERE id=?`, now, d.id);
      return writeJSON(ctx.res, 200, { ok: true });
    }
    const row = srv.st.queryOne(`SELECT title, kind FROM media_items WHERE id=?`, mediaID);
    if (!row) fail(404, 'title not found');
    let display = row.title;
    const label = episodeLabel(String(req.episode_key || ''));
    if (label) display += ` · ${label}`;
    srv.st.exec(`UPDATE devices SET last_seen_at=?, playing_media_id=?, playing_title=?, playing_kind=?, playing_episode=?, playing_at=? WHERE id=?`,
      now, mediaID, display, row.kind, String(req.episode_key || ''), now, d.id);
    if (row.kind === 'live') recordLastLive(srv, d.profileId, mediaID);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/app/events', 'app', async (ctx) => {
    const d = ctx.device;
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    let kind = String(req.kind || '').trim() || 'info';
    if (kind.length > 20) kind = kind.slice(0, 20);
    let msg = String(req.message || '').trim();
    if (msg.length > 500) msg = msg.slice(0, 500);
    const mediaID = parseInt(req.media_id, 10);
    srv.st.exec(`INSERT INTO playback_events(device_id, profile_id, media_id, kind, message, created_at) VALUES(?,?,?,?,?,?)`,
      d.id, d.profileId, Number.isFinite(mediaID) && mediaID > 0 ? mediaID : null, kind, msg, nowISO());
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/app/play', 'app', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid play request'); }
    const mediaID = parseInt(req.media_id, 10);
    if (!Number.isFinite(mediaID) || mediaID <= 0) fail(400, 'invalid play request');
    let attempt = parseInt(req.attempt, 10) || 0;
    if (attempt < 0) attempt = 0;
    let episodeKey = String(req.episode_key || '');
    if (episodeKey.length > 32) fail(400, 'episode key is too long');
    const row = srv.st.queryOne(`SELECT kind, title FROM media_items WHERE id=?`, mediaID);
    if (!row) fail(404, 'title not found');
    if (row.kind !== 'series') episodeKey = '';
    let cands;
    try {
      cands = playCandidates(srv, mediaID, row.kind, episodeKey);
    } catch (e) {
      fail(400, e.message);
    }
    if (!cands.length) fail(503, 'This title has no working source configured right now.');
    if (attempt >= cands.length) fail(502, 'No more sources are available for this title.');
    const signal = AbortSignal.timeout(20_000);
    let lastErr = null;
    for (let i = attempt; i < cands.length; i++) {
      try {
        const info = await resolveProviderStream(srv, cands[i], signal);
        if (row.kind === 'live' && ctx.device) recordLastLive(srv, ctx.device.profileId, mediaID);
        return writeJSON(ctx.res, 200, {
          url: info.stream.url,
          headers: info.stream.headers || {},
          attempt: i,
          has_more: i + 1 < cands.length,
          provider_name: info.providerName,
          title: row.title,
          kind: row.kind,
          episode_key: episodeKey,
        });
      } catch (e) {
        lastErr = e;
        srv.log.warn('app play resolve failed', { media: row.title, attempt: i, error: e });
      }
    }
    if (lastErr) srv.log.warn('app play exhausted sources', { media: row.title, error: lastErr });
    fail(502, "This title isn't available right now. Please try again later.");
  });
}

function playCandidates(srv, mediaID, kind, episodeKey) {
  if (kind === 'series') {
    const parts = String(episodeKey).split(':');
    if (parts.length !== 2) throw new Error('episode_key is required for a series');
    const season = parseInt(parts[0], 10);
    const episode = parseInt(parts[1], 10);
    if (!Number.isFinite(season) || !Number.isFinite(episode) || season < 0 || episode < 0) {
      throw new Error('invalid episode_key');
    }
    return srv.st.query(`
      SELECT ps.id AS id
      FROM media_sources ms
      JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
      JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
      JOIN provider_episodes e ON e.provider_item_id=ms.provider_item_id AND e.active=1 AND e.season_num=? AND e.episode_num=?
      JOIN provider_streams ps ON ps.provider_episode_id=e.id AND ps.active=1
      WHERE ms.media_id=? AND ms.provider_stream_id=0
      ORDER BY ms.priority, ms.id, e.id, ps.id`, season, episode, mediaID).map((r) => r.id);
  }
  return srv.st.query(`
    SELECT ps.id AS id
    FROM media_sources ms
    JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
    JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
    JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ps.active=1
    WHERE ms.media_id=? AND ms.provider_stream_id>0
    ORDER BY ms.priority, ms.id`, mediaID).map((r) => r.id);
}
