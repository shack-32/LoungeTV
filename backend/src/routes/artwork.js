// Curated artwork refresh + background backfill for Xtream-style M3U
// providers. Mirrors artwork.go / refreshCuratedArtwork in imports.go.
import { fetchM3UArtwork } from '../connectors/artwork.js';
import { decodeJSONMap } from '../util.js';

export function attachArtwork(srv) {
  srv.refreshCuratedArtwork = () => {
    try {
      srv.st.exec(`
        UPDATE media_items
        SET artwork = COALESCE((
          SELECT CASE media_items.kind
            WHEN 'live' THEN COALESCE(NULLIF(pi.logo,''), NULLIF(pi.poster,''), NULLIF(pi.backdrop,''))
            ELSE COALESCE(NULLIF(pi.poster,''), NULLIF(pi.logo,''), NULLIF(pi.backdrop,''))
          END
          FROM media_sources ms
          JOIN provider_items pi ON pi.id=ms.provider_item_id AND pi.active=1
          WHERE ms.media_id=media_items.id
            AND COALESCE(NULLIF(pi.poster,''), NULLIF(pi.logo,''), NULLIF(pi.backdrop,'')) IS NOT NULL
          ORDER BY ms.priority, ms.id LIMIT 1
        ), artwork)`);
    } catch (e) {
      srv.log.warn('could not refresh curated artwork', { error: e });
    }
  };

  srv.queueArtworkBackfill = () => {
    if (srv.artworkRunning) { srv.artworkDirty = true; return; }
    srv.artworkRunning = true;
    const loop = async () => {
      for (;;) {
        const signal = AbortSignal.timeout(3 * 60 * 1000);
        let updated = 0;
        try {
          updated = await enrichMissingCuratedArtwork(srv, signal);
        } catch (e) {
          srv.log.warn('artwork backfill failed', { error: e });
        }
        if (updated > 0) {
          srv.refreshCuratedArtwork();
          srv.bumpCatalog();
          srv.log.info('curated artwork filled', { items: updated });
        }
        if (!srv.artworkDirty) { srv.artworkRunning = false; return; }
        srv.artworkDirty = false;
      }
    };
    loop().catch((e) => srv.log.error('artwork backfill crashed', { error: e }));
  };

  srv.startArtworkBackfill = () => srv.queueArtworkBackfill();
}

async function enrichMissingCuratedArtwork(srv, signal) {
  let rows;
  try {
    rows = srv.st.query(`
      SELECT p.id AS provider_id, p.config_json, pi.id AS item_id, pi.kind, pi.title,
        COALESCE(
          (SELECT ps.direct_url FROM provider_streams ps WHERE ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0),
          (SELECT ps.direct_url FROM provider_streams ps WHERE ps.provider_item_id=pi.id AND ps.provider_episode_id=0 AND ps.active=1 ORDER BY ps.id LIMIT 1),
          ''
        ) AS stream_url
      FROM media_sources ms
      JOIN media_items m ON m.id=ms.media_id
      JOIN provider_items pi ON pi.id=ms.provider_item_id AND pi.active=1
      JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
      WHERE p.kind='m3u' AND m.kind IN ('live','movie','series')
        AND COALESCE(NULLIF(pi.logo,''),NULLIF(pi.poster,''),NULLIF(pi.backdrop,''),'') = ''
        AND COALESCE(NULLIF(m.artwork,''),NULLIF(m.backdrop,''),'') = ''
      ORDER BY p.id, pi.id`);
  } catch (e) {
    srv.log.warn('could not scan curated artwork', { error: e });
    return 0;
  }
  const groups = new Map();
  for (const r of rows) {
    if (!groups.has(r.provider_id)) groups.set(r.provider_id, { cfgJSON: r.config_json, refs: [], seen: new Set() });
    const g = groups.get(r.provider_id);
    if (!g.seen.has(r.item_id)) {
      g.seen.add(r.item_id);
      g.refs.push({ id: r.item_id, kind: r.kind, title: r.title, streamUrl: r.stream_url || '' });
    }
  }
  let updated = 0;
  for (const g of groups.values()) {
    if (signal.aborted) break;
    const cfg = decodeJSONMap(g.cfgJSON);
    const arts = await fetchM3UArtwork(cfg, g.refs, { signal });
    for (const [itemID, art] of Object.entries(arts)) {
      if (!art.logo && !art.poster && !art.backdrop) continue;
      try {
        const res = srv.st.exec(`
          UPDATE provider_items SET
            logo = CASE WHEN COALESCE(logo,'')='' THEN ? ELSE logo END,
            poster = CASE WHEN COALESCE(poster,'')='' THEN ? ELSE poster END,
            backdrop = CASE WHEN COALESCE(backdrop,'')='' THEN ? ELSE backdrop END
          WHERE id=?`, art.logo || '', art.poster || '', art.backdrop || '', Number(itemID));
        if (Number(res.changes) > 0) updated++;
      } catch { /* keep going */ }
    }
  }
  return updated;
}
