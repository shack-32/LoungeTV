// Provider imports: background run, single-transaction store, lazy series
// episodes, and the periodic refresh scheduler. Mirrors imports.go.
import { forKind } from '../connectors/index.js';
import { decodeJSONMap, jsonString, parseTimeMs } from '../util.js';
import { nowISO } from '../store.js';
import { loadProvider } from './providers.js';

export function createImports(srv) {
  function beginImport(id) {
    if (srv.imports.has(Number(id))) return false;
    const row = srv.st.queryOne(`SELECT 1 AS one FROM providers WHERE id=?`, id);
    if (!row) throw new Error('provider not found');
    srv.imports.add(Number(id));
    const now = nowISO();
    srv.st.exec(`UPDATE providers SET last_import_status='running', last_import_message='', import_started_at=?, updated_at=? WHERE id=?`, now, now, id);
    runImport(Number(id)).catch((e) => srv.log.error('import crashed', { error: e }));
    return true;
  }

  function finishImportError(id, err) {
    let msg = err?.message || String(err);
    if (msg.length > 600) msg = msg.slice(0, 600);
    const now = nowISO();
    srv.st.exec(`UPDATE providers SET last_import_status='error', last_import_message=?, last_import_at=?, import_started_at=NULL, updated_at=? WHERE id=?`, msg, now, now, id);
    srv.log.warn('provider import failed', { id, error: msg });
  }

  async function runImport(id) {
    try {
      const signal = AbortSignal.timeout(45 * 60 * 1000);
      let p;
      try { p = loadProvider(srv, id); } catch { return; }
      let conn;
      try { conn = forKind(p.kind); } catch (e) { finishImportError(id, e); return; }
      const cfg = decodeJSONMap(p.configJson);
      let result;
      try {
        result = await conn.importItems(cfg, { signal });
      } catch (e) { finishImportError(id, e); return; }
      const items = result.items || [];
      if (!items.length) {
        finishImportError(id, new Error('provider returned no live, movie or series items'));
        return;
      }
      let summary;
      try {
        summary = storeImport(srv, id, items);
      } catch (e) { finishImportError(id, e); return; }
      srv.refreshCuratedArtwork?.();
      srv.queueArtworkBackfill?.();
      const now = nowISO();
      srv.st.exec(
        `UPDATE providers SET state_json=?, last_import_status='ok', last_import_message='', last_import_counts=?, last_import_at=?, import_started_at=NULL, updated_at=? WHERE id=?`,
        jsonString(result.state || {}), jsonString(summary), now, now, id,
      );
      srv.log.info('provider import complete', { id, name: p.name, kind: p.kind, live: summary.live, movies: summary.movies, series: summary.series, episodes: summary.episodes });
    } finally {
      srv.imports.delete(Number(id));
    }
  }

  return { beginImport, runImport, ensureSeriesEpisodes };
}

export function storeImport(srv, providerID, items) {
  const sum = { live: 0, movies: 0, series: 0, episodes: 0, streams: 0 };
  srv.st.transaction((st) => {
    const now = nowISO();
    st.exec(`UPDATE provider_items SET active=0 WHERE provider_id=?`, providerID);
    st.exec(`UPDATE provider_streams SET active=0 WHERE provider_id=? AND provider_episode_id=0`, providerID);
    for (const it of items) {
      if (it.kind !== 'live' && it.kind !== 'movie' && it.kind !== 'series') continue;
      if (!it.remoteId || !it.title) continue;
      const itemID = upsertProviderItem(st, providerID, it, now);
      if (it.kind === 'live' || it.kind === 'movie') {
        if (it.kind === 'live') sum.live++; else sum.movies++;
        for (const stream of it.streams || []) {
          upsertProviderStream(st, providerID, itemID, 0, stream, now);
          sum.streams++;
        }
      } else if (it.kind === 'series') {
        sum.series++;
        if (it.episodesInline) {
          const [n, sn] = replaceEpisodes(st, providerID, itemID, it.episodes || [], now);
          sum.episodes += n;
          sum.streams += sn;
        }
      }
    }
  });
  return sum;
}

function upsertProviderItem(st, providerID, it, now) {
  const row = st.queryOne(`
    INSERT INTO provider_items(provider_id, remote_id, kind, title, category, logo, poster, backdrop, description, year, rating, extra_json, active, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(provider_id, kind, remote_id) DO UPDATE SET
      title=excluded.title, category=excluded.category, logo=excluded.logo, poster=excluded.poster,
      backdrop=excluded.backdrop, description=excluded.description, year=excluded.year, rating=excluded.rating,
      extra_json=excluded.extra_json, active=1, updated_at=excluded.updated_at
    RETURNING id`,
    providerID, it.remoteId, it.kind, it.title, it.category || '', it.logo || '', it.poster || '',
    it.backdrop || '', it.description || '', it.year || '', it.rating || '', jsonString(it.extra || {}), now, now);
  return Number(row.id);
}

function upsertProviderStream(st, providerID, itemID, episodeID, stream, now) {
  if (!stream.remoteId) throw new Error('stream is missing its remote id');
  const label = stream.label || 'Default';
  st.exec(`
    INSERT INTO provider_streams(provider_id, provider_item_id, provider_episode_id, remote_id, label, direct_url, headers_json, extra_json, active, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(provider_item_id, provider_episode_id, remote_id) DO UPDATE SET
      provider_id=excluded.provider_id, label=excluded.label, direct_url=excluded.direct_url,
      headers_json=excluded.headers_json, extra_json=excluded.extra_json, active=1, updated_at=excluded.updated_at`,
    providerID, itemID, episodeID, stream.remoteId, label, stream.directUrl || '',
    jsonString(stream.headers || {}), jsonString(stream.extra || {}), now, now);
}

function upsertProviderEpisode(st, itemID, ep, now) {
  if (!ep.remoteId) throw new Error('episode is missing its remote id');
  const row = st.queryOne(`
    INSERT INTO provider_episodes(provider_item_id, remote_id, season_num, episode_num, title, poster, description, extra_json, active, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,1,?,?)
    ON CONFLICT(provider_item_id, remote_id) DO UPDATE SET
      season_num=excluded.season_num, episode_num=excluded.episode_num, title=excluded.title,
      poster=excluded.poster, description=excluded.description, extra_json=excluded.extra_json,
      active=1, updated_at=excluded.updated_at
    RETURNING id`,
    itemID, ep.remoteId, ep.seasonNum || 0, ep.episodeNum || 0, ep.title || '', ep.poster || '',
    ep.description || '', jsonString(ep.extra || {}), now, now);
  return Number(row.id);
}

function replaceEpisodes(st, providerID, itemID, episodes, now) {
  st.exec(`UPDATE provider_episodes SET active=0 WHERE provider_item_id=?`, itemID);
  st.exec(`UPDATE provider_streams SET active=0 WHERE provider_item_id=? AND provider_episode_id<>0`, itemID);
  let epCount = 0;
  let streamCount = 0;
  for (const ep of episodes) {
    const epID = upsertProviderEpisode(st, itemID, ep, now);
    epCount++;
    for (const stream of ep.streams || []) {
      upsertProviderStream(st, providerID, itemID, epID, stream, now);
      streamCount++;
    }
  }
  st.exec(`UPDATE provider_items SET episodes_fetched_at=? WHERE id=?`, now, itemID);
  return [epCount, streamCount];
}

// Lazily (or forcibly) fetch the episode list for one series.
async function ensureSeriesEpisodes(srv, itemID, force) {
  const row = srv.st.queryOne(`
    SELECT provider_id, kind, remote_id, title, poster, backdrop, description, year, rating, extra_json,
      COALESCE(episodes_fetched_at,'') AS fetched_at
    FROM provider_items WHERE id=?`, itemID);
  if (!row) throw new Error('provider item not found');
  if (row.kind !== 'series') throw new Error('provider item is not a series');
  if (!force && row.fetched_at) return;
  const p = loadProvider(srv, row.provider_id);
  const conn = forKind(p.kind);
  const ref = {
    remoteId: row.remote_id, title: row.title, poster: row.poster, backdrop: row.backdrop,
    description: row.description, year: row.year, rating: row.rating, extra: decodeJSONMap(row.extra_json),
  };
  const episodes = await conn.fetchSeriesEpisodes(decodeJSONMap(p.configJson), decodeJSONMap(p.stateJson), ref);
  srv.st.transaction((st) => {
    replaceEpisodes(st, row.provider_id, itemID, episodes || [], nowISO());
  });
}

// Periodic refresh: wake every minute, import providers whose interval passed.
export function startScheduler(srv, imports) {
  const tick = () => {
    try {
      const rows = srv.st.query(`SELECT id, COALESCE(last_import_at,'') AS last_import_at, refresh_minutes FROM providers WHERE enabled=1 AND refresh_minutes>0`);
      for (const d of rows) {
        const id = Number(d.id);
        if (srv.imports.has(id)) continue;
        if (!d.last_import_at) {
          try { imports.beginImport(id); } catch (e) { srv.log.warn('scheduled import could not start', { id, error: e }); }
          continue;
        }
        if (Date.now() - parseTimeMs(d.last_import_at) >= Number(d.refresh_minutes) * 60 * 1000) {
          try { imports.beginImport(id); } catch (e) { srv.log.warn('scheduled import could not start', { id, error: e }); }
        }
      }
    } catch { /* scheduler tick failures are non-fatal */ }
  };
  setTimeout(tick, 20_000);
  return setInterval(tick, 60_000);
}
