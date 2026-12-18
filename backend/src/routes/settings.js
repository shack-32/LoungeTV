// Simple admin settings stored in the meta table. Currently the Granny
// auto-start channel: a live media item the TV app opens by default for the
// Granny profile, with that channel's shelf as the zap queue.
import { writeJSON, fail } from '../util.js';

export const DEFAULT_START_KEY = 'default_start_media_id';

export function getDefaultStart(srv) {
  const mediaID = parseInt(srv.st.getMeta(DEFAULT_START_KEY) || '0', 10) || 0;
  if (!mediaID) return { mediaId: 0, collectionId: 0 };
  const row = srv.st.queryOne(`
    SELECT e.collection_id
    FROM collection_entries e JOIN collections c ON c.id=e.collection_id
    WHERE e.media_id=? AND c.kind='live'
    ORDER BY c.position, c.id, e.position LIMIT 1`, mediaID);
  return { mediaId: mediaID, collectionId: row ? Number(row.collection_id) : 0 };
}

export function registerSettingsRoutes(srv) {
  srv.add('GET', '/api/admin/settings', 'admin', async (ctx) => {
    const channels = srv.st.query(`
      SELECT e.media_id, m.title, e.collection_id, c.name AS collection_name, e.position
      FROM collection_entries e
      JOIN collections c ON c.id=e.collection_id AND c.kind='live'
      JOIN media_items m ON m.id=e.media_id AND m.kind='live'
      ORDER BY c.position, c.id, e.position, e.created_at, m.id`);
    writeJSON(ctx.res, 200, {
      default_start_media_id: getDefaultStart(srv).mediaId,
      live_channels: channels.map((c) => ({
        media_id: c.media_id, title: c.title, collection_id: c.collection_id,
        collection_name: c.collection_name, position: c.position,
      })),
    });
  });

  srv.add('PUT', '/api/admin/settings', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const mediaID = parseInt(req.default_start_media_id, 10) || 0;
    if (mediaID > 0) {
      const row = srv.st.queryOne(`SELECT kind FROM media_items WHERE id=?`, mediaID);
      if (!row) fail(404, 'channel not found');
      if (row.kind !== 'live') fail(400, 'the start channel must be a live channel');
      const inShelf = srv.st.queryOne(`
        SELECT 1 AS one FROM collection_entries e JOIN collections c ON c.id=e.collection_id
        WHERE e.media_id=? AND c.kind='live' LIMIT 1`, mediaID);
      if (!inShelf) fail(400, 'that channel is not on a live shelf yet');
    }
    srv.st.setMeta(DEFAULT_START_KEY, String(mediaID));
    srv.bumpCatalog();
    writeJSON(ctx.res, 200, { ok: true, default_start_media_id: mediaID });
  });
}
