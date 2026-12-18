package server

import (
	"context"
	"time"

	"loungetv/internal/connectors"
)

// StartArtworkBackfill fills missing thumbnails for already-curated titles in
// the background (e.g. after upgrading an existing database). Only titles the
// admin actually chose are looked up; provider catalogs are not re-imported.
func (s *Server) StartArtworkBackfill() {
	s.queueArtworkBackfill()
}

// queueArtworkBackfill coalesces requests. A bulk curation may enqueue many
// titles at once; one background pass handles whatever is currently missing.
func (s *Server) queueArtworkBackfill() {
	s.artworkMu.Lock()
	if s.artworkRunning {
		s.artworkDirty = true
		s.artworkMu.Unlock()
		return
	}
	s.artworkRunning = true
	s.artworkMu.Unlock()
	go func() {
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
			updated := s.enrichMissingCuratedArtwork(ctx)
			cancel()
			if updated > 0 {
				s.refreshCuratedArtwork()
				s.bumpCatalog()
				s.Log.Info("curated artwork filled", "items", updated)
			}
			s.artworkMu.Lock()
			if !s.artworkDirty {
				s.artworkRunning = false
				s.artworkMu.Unlock()
				return
			}
			s.artworkDirty = false
			s.artworkMu.Unlock()
		}
	}()
}

func (s *Server) enrichMissingCuratedArtwork(ctx context.Context) int {
	rows, err := s.St.DB.Query(`
		SELECT p.id, p.config_json, pi.id, pi.kind, pi.title,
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
		ORDER BY p.id, pi.id`)
	if err != nil {
		s.Log.Warn("could not scan curated artwork", "error", err)
		return 0
	}
	type group struct {
		cfgJSON string
		refs    []connectors.ArtworkRef
		seen    map[int64]bool
	}
	groups := map[int64]*group{}
	for rows.Next() {
		var providerID int64
		var cfgJSON string
		var ref connectors.ArtworkRef
		if err := rows.Scan(&providerID, &cfgJSON, &ref.ID, &ref.Kind, &ref.Title, &ref.StreamURL); err != nil {
			continue
		}
		g := groups[providerID]
		if g == nil {
			g = &group{cfgJSON: cfgJSON, seen: map[int64]bool{}}
			groups[providerID] = g
		}
		if !g.seen[ref.ID] {
			g.seen[ref.ID] = true
			g.refs = append(g.refs, ref)
		}
	}
	rows.Close()

	updated := 0
	for _, g := range groups {
		if ctx.Err() != nil {
			break
		}
		cfg := decodeJSONMap(g.cfgJSON)
		refs := append([]connectors.ArtworkRef(nil), g.refs...)
		arts := connectors.FetchM3UArtwork(ctx, cfg, refs)
		for itemID, art := range arts {
			if art.Logo == "" && art.Poster == "" && art.Backdrop == "" {
				continue
			}
			res, err := s.St.DB.Exec(`
				UPDATE provider_items SET
				  logo = CASE WHEN COALESCE(logo,'')='' THEN ? ELSE logo END,
				  poster = CASE WHEN COALESCE(poster,'')='' THEN ? ELSE poster END,
				  backdrop = CASE WHEN COALESCE(backdrop,'')='' THEN ? ELSE backdrop END
				WHERE id=?`, art.Logo, art.Poster, art.Backdrop, itemID)
			if err != nil {
				continue
			}
			if n, _ := res.RowsAffected(); n > 0 {
				updated++
			}
		}
	}
	return updated
}
