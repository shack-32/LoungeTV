// Provider catalog library browsing (admin Library page). Mirrors library.go.
import { writeJSON, fail, pathInt, decodeJSONMap } from '../util.js';

export function registerLibraryRoutes(srv, imports) {
  srv.add('GET', '/api/admin/library', 'admin', async (ctx) => {
    const q = ctx.query;
    const providerID = (q.get('provider_id') || '').trim();
    const kind = (q.get('kind') || '').trim();
    const search = (q.get('q') || '').trim();
    const category = (q.get('category') || '').trim();
    const show = (q.get('show') || '').trim();
    let page = parseInt(q.get('page') || '', 10);
    if (!Number.isFinite(page) || page < 1) page = 1;
    let limit = parseInt(q.get('limit') || '', 10);
    if (!Number.isFinite(limit) || limit <= 0) limit = 60;
    if (limit > 200) limit = 200;

    const where = ['1=1'];
    const args = [];
    if (show !== 'all') where.push('i.active=1');
    if (providerID) { where.push('i.provider_id=?'); args.push(providerID); }
    if (kind === 'live' || kind === 'movie' || kind === 'series') { where.push('i.kind=?'); args.push(kind); }
    if (category) { where.push('i.category=?'); args.push(category); }
    if (search) {
      where.push('(i.title LIKE ? OR i.category LIKE ? OR i.remote_id LIKE ?)');
      const like = `%${search}%`;
      args.push(like, like, like);
    }
    const whereSQL = where.join(' AND ');

    const totalRow = srv.st.queryOne(`SELECT COUNT(*) AS n FROM provider_items i WHERE ${whereSQL}`, ...args);
    const total = Number(totalRow?.n) || 0;
    const offset = (page - 1) * limit;
    const rows = srv.st.query(`
      SELECT i.id, i.provider_id, p.name AS provider_name, p.kind AS provider_kind, i.remote_id, i.kind, i.title, i.category,
             i.logo, i.poster, i.backdrop, i.description, i.year, i.rating, i.active,
             (SELECT COUNT(*) FROM provider_streams ps WHERE ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1) AS stream_count,
             (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1) AS episode_count,
             (SELECT COUNT(DISTINCT ms.media_id) FROM media_sources ms WHERE ms.provider_item_id=i.id) AS curated_count,
             COALESCE(i.episodes_fetched_at,'') AS fetched_at
      FROM provider_items i JOIN providers p ON p.id=i.provider_id
      WHERE ${whereSQL} ORDER BY i.title COLLATE NOCASE, i.id LIMIT ? OFFSET ?`, ...args, limit, offset);
    const items = rows.map((r) => ({
      id: r.id, provider_id: r.provider_id, provider_name: r.provider_name, provider_kind: r.provider_kind,
      remote_id: r.remote_id, kind: r.kind, title: r.title, category: r.category,
      logo: r.logo, poster: r.poster, backdrop: r.backdrop, description: r.description,
      year: r.year, rating: r.rating, active: r.active === 1,
      stream_count: Number(r.stream_count) || 0, episode_count: Number(r.episode_count) || 0,
      curated_count: Number(r.curated_count) || 0, episodes_loaded: !!r.fetched_at,
    }));

    const fWhere = ["active=1", "category<>''"];
    const fArgs = [];
    if (providerID) { fWhere.push('provider_id=?'); fArgs.push(providerID); }
    if (kind === 'live' || kind === 'movie' || kind === 'series') { fWhere.push('kind=?'); fArgs.push(kind); }
    let cats = [];
    try {
      cats = srv.st.query(`SELECT DISTINCT category FROM provider_items WHERE ${fWhere.join(' AND ')} ORDER BY category COLLATE NOCASE LIMIT 300`, ...fArgs)
        .map((r) => r.category);
    } catch { cats = []; }

    writeJSON(ctx.res, 200, { items, total, page, limit, categories: cats });
  });

  srv.add('GET', '/api/admin/provider-items/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid item id'); }
    try {
      writeJSON(ctx.res, 200, loadProviderItemDetail(srv, id));
    } catch (e) {
      if (String(e.message).includes('no such') || String(e.message).includes('not found')) fail(404, 'library item not found');
      fail(500, 'could not load item');
    }
  });

  srv.add('POST', '/api/admin/provider-items/:id/episodes', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid item id'); }
    try {
      await imports.ensureSeriesEpisodes(srv, id, true);
    } catch (e) {
      const msg = e.message || String(e);
      let status = 502;
      if (msg.includes('not found')) status = 404;
      if (msg.includes('not a series')) status = 400;
      if (msg.includes('M3U episodes')) status = 400;
      fail(status, msg);
    }
    try {
      writeJSON(ctx.res, 200, loadProviderItemDetail(srv, id));
    } catch { fail(500, 'could not load episodes'); }
  });
}

export function loadProviderItemDetail(srv, itemID) {
  const r = srv.st.queryOne(`
    SELECT i.id, i.provider_id, p.name AS provider_name, p.kind AS provider_kind, i.remote_id, i.kind, i.title, i.category,
           i.logo, i.poster, i.backdrop, i.description, i.year, i.rating, i.active,
           (SELECT COUNT(*) FROM provider_streams ps WHERE ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1) AS stream_count,
           (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1) AS episode_count,
           (SELECT COUNT(DISTINCT ms.media_id) FROM media_sources ms WHERE ms.provider_item_id=i.id) AS curated_count,
           COALESCE(i.episodes_fetched_at,'') AS fetched_at, i.extra_json
    FROM provider_items i JOIN providers p ON p.id=i.provider_id WHERE i.id=?`, itemID);
  if (!r) throw new Error('library item not found');
  const item = {
    id: r.id, provider_id: r.provider_id, provider_name: r.provider_name, provider_kind: r.provider_kind,
    remote_id: r.remote_id, kind: r.kind, title: r.title, category: r.category,
    logo: r.logo, poster: r.poster, backdrop: r.backdrop, description: r.description,
    year: r.year, rating: r.rating, active: r.active === 1,
    stream_count: Number(r.stream_count) || 0, episode_count: Number(r.episode_count) || 0,
    curated_count: Number(r.curated_count) || 0, episodes_loaded: !!r.fetched_at,
  };

  const streams = srv.st.query(
    `SELECT id, remote_id, label, active, direct_url<>'' AS has_direct FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 ORDER BY id`,
    itemID,
  ).map((s) => ({ id: s.id, remote_id: s.remote_id, label: s.label, active: s.active === 1, has_direct_url: !!s.has_direct }));

  const episodes = srv.st.query(
    `SELECT id, remote_id, season_num, episode_num, title, poster, description, active FROM provider_episodes WHERE provider_item_id=? ORDER BY active DESC, season_num, episode_num, id LIMIT 5000`,
    itemID,
  ).map((e) => ({
    id: e.id, remote_id: e.remote_id, season_num: e.season_num, episode_num: e.episode_num,
    title: e.title, poster: e.poster, description: e.description, active: e.active === 1,
    stream_ids: srv.st.query(`SELECT id FROM provider_streams WHERE provider_episode_id=? ORDER BY id`, e.id).map((s) => s.id),
  }));

  const links = srv.st.query(
    `SELECT DISTINCT m.id AS media_id, m.title AS title, m.kind AS kind FROM media_items m JOIN media_sources ms ON ms.media_id=m.id WHERE ms.provider_item_id=? ORDER BY m.id`,
    itemID,
  );

  return { item, extra: decodeJSONMap(r.extra_json), streams, episodes, media_links: links };
}
