// Curated collections + media sources (admin). Mirrors curation.go.
import { writeJSON, fail, pathInt, firstNonEmptyStr, jsonString } from '../util.js';
import { nowISO } from '../store.js';

function latestTestForSource(srv, sourceID) {
  const row = srv.st.queryOne(`
    SELECT ti.status AS status, j.mode AS mode, ti.tested_at AS tested_at
    FROM test_job_items ti JOIN test_jobs j ON j.id=ti.job_id
    WHERE ti.media_source_id=? AND ti.tested_at IS NOT NULL ORDER BY ti.id DESC LIMIT 1`, sourceID);
  if (!row) return null;
  return { status: row.status, mode: row.mode, tested_at: row.tested_at };
}

function loadMediaSources(srv, mediaID) {
  const rows = srv.st.query(`
    SELECT ms.id, ms.provider_id, p.name AS provider_name, p.kind AS provider_kind, p.enabled,
           ms.provider_item_id, i.title AS provider_title, i.active AS item_active, i.kind AS item_kind,
           ms.provider_stream_id, ms.priority, ms.note, COALESCE(ps.active,0) AS stream_active,
           COALESCE(ps.label,'') AS stream_label,
           (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1) AS episode_count
    FROM media_sources ms
    JOIN providers p ON p.id=ms.provider_id
    JOIN provider_items i ON i.id=ms.provider_item_id
    LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id
    WHERE ms.media_id=? ORDER BY ms.priority, ms.id`, mediaID);
  return rows.map((r) => {
    const isSeries = r.item_kind === 'series';
    let available = false;
    let availability;
    if (r.enabled !== 1) availability = 'provider disabled';
    else if (r.item_active !== 1) availability = 'missing from provider';
    else if (r.provider_stream_id > 0 && r.stream_active !== 1) availability = 'stream missing';
    else if (isSeries && Number(r.episode_count) === 0) availability = 'no episodes loaded';
    else { available = true; availability = 'ok'; }
    const v = {
      id: r.id, provider_id: r.provider_id, provider_name: r.provider_name, provider_kind: r.provider_kind,
      provider_item_id: r.provider_item_id, provider_title: r.provider_title,
      provider_stream_id: r.provider_stream_id, stream_label: r.stream_label || '',
      priority: r.priority, note: r.note || '', available, availability, is_series: isSeries,
    };
    const lt = latestTestForSource(srv, r.id);
    if (lt) v.last_test = lt;
    return v;
  });
}

function collectionViewByID(srv, id) {
  const c = srv.st.queryOne(`
    SELECT c.id, c.name, c.kind, c.position,
      (SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id) AS item_count,
      c.updated_at
    FROM collections c WHERE c.id=?`, id);
  if (!c) throw new Error('collection not found');
  return { id: c.id, name: c.name, kind: c.kind, position: c.position, item_count: Number(c.item_count) || 0, updated_at: c.updated_at };
}

function collectionDetail(srv, id) {
  const c = collectionViewByID(srv, id);
  const entries = srv.st.query(`
    SELECT m.id AS media_id, m.kind, m.title, m.artwork, m.backdrop, m.description, m.year, m.rating, e.position
    FROM collection_entries e JOIN media_items m ON m.id=e.media_id
    WHERE e.collection_id=? ORDER BY e.position, e.created_at, m.id`, id).map((e) => ({
      media_id: e.media_id, kind: e.kind, title: e.title, artwork: e.artwork, backdrop: e.backdrop,
      description: e.description, year: e.year, rating: e.rating, position: e.position,
      sources: loadMediaSources(srv, e.media_id),
    }));
  return { collection: c, entries };
}

function firstActiveItemStream(st, itemID) {
  const row = st.queryOne(`SELECT id FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 AND active=1 ORDER BY id LIMIT 1`, itemID);
  if (!row) throw new Error('this provider item has no active playable stream');
  return Number(row.id);
}

function verifyItemStream(st, itemID, streamID) {
  const row = st.queryOne(`SELECT 1 AS one FROM provider_streams WHERE id=? AND provider_item_id=? AND provider_episode_id=0 AND active=1`, streamID, itemID);
  if (!row) throw new Error('stream does not belong to this provider item or is inactive');
}

export function registerCurationRoutes(srv, imports) {
  srv.add('GET', '/api/admin/collections', 'admin', async (ctx) => {
    const rows = srv.st.query(`
      SELECT c.id, c.name, c.kind, c.position, c.updated_at,
        (SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id) AS item_count
      FROM collections c ORDER BY c.position, c.id`);
    const list = rows.map((c) => {
      const previewRows = srv.st.query(
        `SELECT COALESCE(NULLIF(m.artwork,''), NULLIF(m.backdrop,'')) AS img FROM collection_entries e JOIN media_items m ON m.id=e.media_id WHERE e.collection_id=? ORDER BY e.position, e.created_at LIMIT 4`,
        c.id,
      );
      return {
        id: c.id, name: c.name, kind: c.kind, position: c.position,
        item_count: Number(c.item_count) || 0, updated_at: c.updated_at,
        preview: previewRows.map((r) => r.img).filter(Boolean),
      };
    });
    writeJSON(ctx.res, 200, { collections: list });
  });

  srv.add('POST', '/api/admin/collections', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const name = String(req.name || '').trim();
    if (!name) fail(400, 'collection name is required');
    if (!['live', 'movie', 'series'].includes(req.kind)) fail(400, 'collection kind must be live, movie or series');
    const posRow = srv.st.queryOne(`SELECT MAX(position) AS pos FROM collections`);
    const now = nowISO();
    const res = srv.st.exec(`INSERT INTO collections(name, kind, position, created_at, updated_at) VALUES(?,?,?,?,?)`, name, req.kind, Number(posRow?.pos ?? 0) + 1, now, now);
    srv.bumpCatalog();
    writeJSON(ctx.res, 201, collectionViewByID(srv, Number(res.lastInsertRowid)));
  });

  srv.add('POST', '/api/admin/collections/order', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'ids are required'); }
    if (!Array.isArray(req.ids) || !req.ids.length) fail(400, 'ids are required');
    srv.st.transaction((st) => {
      req.ids.forEach((id, i) => {
        st.exec(`UPDATE collections SET position=?, updated_at=? WHERE id=?`, i, nowISO(), id);
      });
    });
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('GET', '/api/admin/collections/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    try {
      writeJSON(ctx.res, 200, collectionDetail(srv, id));
    } catch (e) {
      if (String(e.message).includes('not found')) fail(404, 'collection not found');
      fail(500, 'could not load collection');
    }
  });

  srv.add('PUT', '/api/admin/collections/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const name = String(req.name || '').trim();
    if (!name) fail(400, 'collection name is required');
    const res = srv.st.exec(`UPDATE collections SET name=?, updated_at=? WHERE id=?`, name, nowISO(), id);
    if (!Number(res.changes)) fail(404, 'collection not found');
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, collectionViewByID(srv, id));
  });

  srv.add('DELETE', '/api/admin/collections/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    const res = srv.st.exec(`DELETE FROM collections WHERE id=?`, id);
    if (!Number(res.changes)) fail(404, 'collection not found');
    srv.cleanupOrphanMedia();
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/collections/:id/items', 'admin', async (ctx) => {
    let collID;
    try { collID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'provider_item_id is required'); }
    const itemID = parseInt(req.provider_item_id, 10);
    if (!Number.isFinite(itemID) || itemID <= 0) fail(400, 'provider_item_id is required');
    const streamID = parseInt(req.provider_stream_id, 10) || 0;
    const { mediaID } = await addProviderItemToCollection(srv, imports, collID, itemID, streamID);
    writeJSON(ctx.res, 201, { media_id: mediaID, collection_id: collID });
  });

  srv.add('POST', '/api/admin/collections/:id/items/bulk', 'admin', async (ctx) => {
    let collID;
    try { collID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    const coll = srv.st.queryOne(`SELECT kind FROM collections WHERE id=?`, collID);
    if (!coll) fail(404, 'collection not found');
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'provider_id is required for a bulk add'); }
    const providerID = parseInt(req.provider_id, 10);
    if (!Number.isFinite(providerID) || providerID <= 0) fail(400, 'provider_id is required for a bulk add');
    const prov = srv.st.queryOne(`SELECT name FROM providers WHERE id=?`, providerID);
    if (!prov) fail(404, 'provider not found');
    const where = ['kind=?', 'active=1', 'provider_id=?'];
    const args = [coll.kind, providerID];
    const cat = String(req.category || '').trim();
    if (cat) { where.push('category=?'); args.push(cat); }
    const q = String(req.q || '').trim();
    if (q) { where.push('(title LIKE ? OR category LIKE ?)'); const like = `%${q}%`; args.push(like, like); }
    const ids = srv.st.query(`SELECT id FROM provider_items WHERE ${where.join(' AND ')} ORDER BY title COLLATE NOCASE, id`, ...args).map((r) => r.id);
    if (!ids.length) fail(400, 'no matching items were found in this provider');
    let added = 0, skipped = 0, failed = 0;
    const errs = [];
    for (const id of ids) {
      try {
        await addProviderItemToCollection(srv, imports, collID, id, 0);
        added++;
      } catch (e) {
        if (e instanceof Error && e.status === 409) skipped++;
        else {
          failed++;
          if (errs.length < 10) errs.push(e.message || String(e));
        }
      }
    }
    writeJSON(ctx.res, 200, {
      matched: ids.length, added, skipped, failed, errors: errs,
      provider: prov.name, collection_kind: coll.kind,
    });
  });

  srv.add('DELETE', '/api/admin/collections/:id/items/:mediaId', 'admin', async (ctx) => {
    let collID, mediaID;
    try { collID = pathInt(ctx.params, 'id'); mediaID = pathInt(ctx.params, 'mediaId'); } catch { fail(400, 'invalid ids'); }
    const res = srv.st.exec(`DELETE FROM collection_entries WHERE collection_id=? AND media_id=?`, collID, mediaID);
    if (!Number(res.changes)) fail(404, 'item is not in this collection');
    const ids = srv.st.query(`SELECT media_id FROM collection_entries WHERE collection_id=? ORDER BY position, created_at, media_id`, collID).map((r) => r.media_id);
    ids.forEach((mid, i) => srv.st.exec(`UPDATE collection_entries SET position=? WHERE collection_id=? AND media_id=?`, i, collID, mid));
    srv.cleanupOrphanMedia();
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/collections/:id/order', 'admin', async (ctx) => {
    let collID;
    try { collID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid collection id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    if (!Array.isArray(req.media_ids)) fail(400, 'invalid request');
    srv.st.transaction((st) => {
      req.media_ids.forEach((mediaID, i) => {
        st.exec(`UPDATE collection_entries SET position=? WHERE collection_id=? AND media_id=?`, i, collID, mediaID);
      });
    });
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/media/:id/sources', 'admin', async (ctx) => {
    let mediaID;
    try { mediaID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid media id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'provider_item_id is required'); }
    const itemID = parseInt(req.provider_item_id, 10);
    if (!Number.isFinite(itemID) || itemID <= 0) fail(400, 'provider_item_id is required');
    let note = String(req.note || '').trim();
    if (note.length > 200) note = note.slice(0, 200);
    await addMediaSource(srv, imports, mediaID, itemID, parseInt(req.provider_stream_id, 10) || 0, note);
    writeJSON(ctx.res, 201, { ok: true });
  });

  srv.add('DELETE', '/api/admin/media/:id/sources/:sourceId', 'admin', async (ctx) => {
    let mediaID, sourceID;
    try { mediaID = pathInt(ctx.params, 'id'); sourceID = pathInt(ctx.params, 'sourceId'); } catch { fail(400, 'invalid ids'); }
    const cnt = srv.st.queryOne(`SELECT COUNT(*) AS n FROM media_sources WHERE media_id=?`, mediaID);
    if ((Number(cnt?.n) || 0) <= 1) fail(400, 'a curated item needs at least one source; delete the item from its collections instead');
    const res = srv.st.exec(`DELETE FROM media_sources WHERE id=? AND media_id=?`, sourceID, mediaID);
    if (!Number(res.changes)) fail(404, 'source not found');
    const ids = srv.st.query(`SELECT id FROM media_sources WHERE media_id=? ORDER BY priority, id`, mediaID).map((r) => r.id);
    ids.forEach((sid, i) => srv.st.exec(`UPDATE media_sources SET priority=? WHERE id=?`, i, sid));
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/media/:id/sources/order', 'admin', async (ctx) => {
    let mediaID;
    try { mediaID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid media id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'source_ids are required'); }
    if (!Array.isArray(req.source_ids) || !req.source_ids.length) fail(400, 'source_ids are required');
    srv.st.transaction((st) => {
      req.source_ids.forEach((sid, i) => {
        st.exec(`UPDATE media_sources SET priority=? WHERE id=? AND media_id=?`, i, sid, mediaID);
      });
    });
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true });
  });
}

async function addProviderItemToCollection(srv, imports, collectionID, itemID, streamID) {
  const coll = srv.st.queryOne(`SELECT kind FROM collections WHERE id=?`, collectionID);
  if (!coll) { const e = new Error('collection not found'); e.status = 404; throw e; }
  const item = srv.st.queryOne(`SELECT provider_id, kind, title, logo, poster, backdrop, description, year, rating, active FROM provider_items WHERE id=?`, itemID);
  if (!item) { const e = new Error('provider item not found'); e.status = 404; throw e; }
  if (item.active !== 1) { const e = new Error('item is not active in its provider'); e.status = 400; throw e; }
  if (item.kind !== coll.kind) { const e = new Error(`this ${item.kind} item cannot go into a ${coll.kind} collection`); e.status = 400; throw e; }
  const prov = srv.st.queryOne(`SELECT enabled FROM providers WHERE id=?`, item.provider_id);
  if (!prov || prov.enabled !== 1) { const e = new Error('provider is disabled'); e.status = 400; throw e; }

  if (item.kind === 'series') {
    try {
      await imports.ensureSeriesEpisodes(srv, itemID, false);
    } catch (err) {
      const e = new Error(`could not load episodes: ${err.message || err}`); e.status = 502; throw e;
    }
    const ep = srv.st.queryOne(`SELECT COUNT(*) AS n FROM provider_episodes WHERE provider_item_id=? AND active=1`, itemID);
    if (!Number(ep?.n)) { const e = new Error('this provider series has no episodes to add'); e.status = 400; throw e; }
  }

  const artwork = item.kind === 'live'
    ? firstNonEmptyStr(item.logo, item.poster, item.backdrop)
    : firstNonEmptyStr(item.poster, item.logo, item.backdrop);

  let resultMediaID = 0;
  srv.st.transaction((st) => {
    let sid = streamID;
    let mediaID = 0;
    if (item.kind === 'series') {
      const found = st.queryOne(`SELECT ms.media_id AS media_id FROM media_sources ms JOIN media_items m ON m.id=ms.media_id WHERE ms.provider_item_id=? AND ms.provider_stream_id=0 AND m.kind='series' ORDER BY ms.media_id LIMIT 1`, itemID);
      if (found) mediaID = Number(found.media_id);
    } else {
      if (!sid) sid = firstActiveItemStream(st, itemID);
      verifyItemStream(st, itemID, sid);
      const found = st.queryOne(`SELECT ms.media_id AS media_id FROM media_sources ms JOIN media_items m ON m.id=ms.media_id WHERE ms.provider_stream_id=? AND m.kind=? ORDER BY ms.media_id LIMIT 1`, sid, item.kind);
      if (found) mediaID = Number(found.media_id);
    }
    const now = nowISO();
    if (!mediaID) {
      const res = st.exec(`INSERT INTO media_items(kind, title, artwork, backdrop, description, year, rating, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
        item.kind, item.title, artwork, item.backdrop || '', item.description || '', item.year || '', item.rating || '', now, now);
      mediaID = Number(res.lastInsertRowid);
      st.exec(`INSERT INTO media_sources(media_id, provider_id, provider_item_id, provider_stream_id, priority, note, created_at) VALUES(?,?,?,?,0,'',?)`,
        mediaID, item.provider_id, itemID, sid || 0, now);
    }
    const exists = st.queryOne(`SELECT 1 AS one FROM collection_entries WHERE collection_id=? AND media_id=?`, collectionID, mediaID);
    if (exists) { const e = new Error('this item is already in the collection'); e.status = 409; throw e; }
    const posRow = st.queryOne(`SELECT MAX(position) AS pos FROM collection_entries WHERE collection_id=?`, collectionID);
    st.exec(`INSERT INTO collection_entries(collection_id, media_id, position, created_at) VALUES(?,?,?,?)`, collectionID, mediaID, Number(posRow?.pos ?? 0) + 1, now);
    resultMediaID = mediaID;
  });
  srv.bumpCatalog();
  srv.queueArtworkBackfill?.();
  return { mediaID: resultMediaID };
}

async function addMediaSource(srv, imports, mediaID, itemID, streamID, note) {
  const media = srv.st.queryOne(`SELECT kind FROM media_items WHERE id=?`, mediaID);
  if (!media) fail(404, 'curated item not found');
  const item = srv.st.queryOne(`SELECT provider_id, kind, active, title FROM provider_items WHERE id=?`, itemID);
  if (!item) fail(404, 'provider item not found');
  if (item.active !== 1) fail(400, 'provider item is not active');
  if (item.kind !== media.kind) fail(400, `a ${item.kind} provider item cannot be a source for a ${media.kind} curated item`);
  const prov = srv.st.queryOne(`SELECT enabled FROM providers WHERE id=?`, item.provider_id);
  if (!prov || prov.enabled !== 1) fail(400, 'provider is disabled');

  if (item.kind === 'series') {
    if (streamID) fail(400, 'series sources are linked as a whole series, not a single stream');
    try {
      await imports.ensureSeriesEpisodes(srv, itemID, false);
    } catch (err) {
      fail(502, `could not load episodes: ${err.message || err}`);
    }
    const eps = srv.st.queryOne(`SELECT COUNT(*) AS n FROM provider_episodes WHERE provider_item_id=? AND active=1`, itemID);
    if (!Number(eps?.n)) fail(400, 'this provider series has no episodes');
  }

  srv.st.transaction((st) => {
    let sid = streamID;
    if (item.kind !== 'series') {
      if (!sid) sid = firstActiveItemStream(st, itemID);
      verifyItemStream(st, itemID, sid);
    }
    const exists = st.queryOne(`SELECT 1 AS one FROM media_sources WHERE media_id=? AND provider_item_id=? AND provider_stream_id=?`, mediaID, itemID, sid || 0);
    if (exists) fail(409, 'that source is already attached');
    const posRow = st.queryOne(`SELECT MAX(priority) AS pos FROM media_sources WHERE media_id=?`, mediaID);
    st.exec(`INSERT INTO media_sources(media_id, provider_id, provider_item_id, provider_stream_id, priority, note, created_at) VALUES(?,?,?,?,?,?,?)`,
      mediaID, item.provider_id, itemID, sid || 0, Number(posRow?.pos ?? 0) + 1, note, nowISO());
  });
  srv.bumpCatalog();
  srv.queueArtworkBackfill?.();
}
