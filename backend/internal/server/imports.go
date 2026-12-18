package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"loungetv/internal/connectors"
	"loungetv/internal/store"
)

type importSummary struct {
	Live     int `json:"live"`
	Movies   int `json:"movies"`
	Series   int `json:"series"`
	Episodes int `json:"episodes"`
	Streams  int `json:"streams"`
}

type providerRec struct {
	ID            int64
	Name          string
	Kind          string
	ConfigJSON    string
	StateJSON     string
	Enabled       bool
	RefreshMin    int
	LastImportAt  string
	LastStatus    string
	LastMessage   string
	ImportStarted string
}

func loadProvider(db *sql.DB, id int64) (*providerRec, error) {
	var p providerRec
	var enabled int
	err := db.QueryRow(`SELECT id, name, kind, config_json, state_json, enabled, refresh_minutes,
		COALESCE(last_import_at,''), last_import_status, last_import_message, COALESCE(import_started_at,'')
		FROM providers WHERE id=?`, id).Scan(&p.ID, &p.Name, &p.Kind, &p.ConfigJSON, &p.StateJSON, &enabled, &p.RefreshMin, &p.LastImportAt, &p.LastStatus, &p.LastMessage, &p.ImportStarted)
	if err != nil {
		return nil, err
	}
	p.Enabled = enabled == 1
	return &p, nil
}

func (s *Server) beginImport(id int64) (bool, error) {
	s.importMu.Lock()
	if s.imports[id] {
		s.importMu.Unlock()
		return false, nil
	}
	var exists int
	if err := s.St.DB.QueryRow(`SELECT 1 FROM providers WHERE id=?`, id).Scan(&exists); err != nil {
		s.importMu.Unlock()
		if errors.Is(err, sql.ErrNoRows) {
			return false, fmt.Errorf("provider not found")
		}
		return false, err
	}
	s.imports[id] = true
	s.importMu.Unlock()

	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE providers SET last_import_status='running', last_import_message='', import_started_at=?, updated_at=? WHERE id=?`, now, now, id)
	go s.runImport(id)
	return true, nil
}

func (s *Server) isImporting(id int64) bool {
	s.importMu.Lock()
	defer s.importMu.Unlock()
	return s.imports[id]
}

func (s *Server) runImport(id int64) {
	defer func() {
		s.importMu.Lock()
		delete(s.imports, id)
		s.importMu.Unlock()
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Minute)
	defer cancel()

	p, err := loadProvider(s.St.DB, id)
	if err != nil {
		return
	}
	conn, err := connectors.ForKind(p.Kind)
	if err != nil {
		s.finishImportError(id, err)
		return
	}
	cfg := decodeJSONMap(p.ConfigJSON)
	items, state, err := conn.Import(ctx, cfg)
	if err != nil {
		s.finishImportError(id, err)
		return
	}
	if len(items) == 0 {
		s.finishImportError(id, errors.New("provider returned no live, movie or series items"))
		return
	}
	summary, err := s.storeImport(id, items)
	if err != nil {
		s.finishImportError(id, err)
		return
	}
	s.refreshCuratedArtwork()
	s.queueArtworkBackfill()
	counts, _ := json.Marshal(summary)
	stateJSON := jsonString(state)
	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE providers SET state_json=?, last_import_status='ok', last_import_message='', last_import_counts=?, last_import_at=?, import_started_at=NULL, updated_at=? WHERE id=?`,
		stateJSON, string(counts), now, now, id)
	s.Log.Info("provider import complete", "id", id, "name", p.Name, "kind", p.Kind, "live", summary.Live, "movies", summary.Movies, "series", summary.Series, "episodes", summary.Episodes)
}

// refreshCuratedArtwork copies the newest active provider image into curated
// titles after an import, so artwork added or fixed at the provider shows up
// on the TV without re-adding the title. Read APIs also fall back dynamically.
func (s *Server) refreshCuratedArtwork() {
	_, err := s.St.DB.Exec(`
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
		), artwork)`)
	if err != nil {
		s.Log.Warn("could not refresh curated artwork", "error", err)
	}
}

func (s *Server) finishImportError(id int64, err error) {
	msg := err.Error()
	if len(msg) > 600 {
		msg = msg[:600]
	}
	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE providers SET last_import_status='error', last_import_message=?, last_import_at=?, import_started_at=NULL, updated_at=? WHERE id=?`, msg, now, now, id)
	s.Log.Warn("provider import failed", "id", id, "error", msg)
}

// storeImport applies a complete connector result in one transaction. Items
// that disappeared from the provider are only deactivated, never deleted, so
// curated mappings keep pointing at something meaningful.
func (s *Server) storeImport(providerID int64, items []connectors.ImportedItem) (importSummary, error) {
	tx, err := s.St.DB.Begin()
	if err != nil {
		return importSummary{}, err
	}
	defer tx.Rollback()
	now := store.Now()

	if _, err := tx.Exec(`UPDATE provider_items SET active=0 WHERE provider_id=?`, providerID); err != nil {
		return importSummary{}, err
	}
	if _, err := tx.Exec(`UPDATE provider_streams SET active=0 WHERE provider_id=? AND provider_episode_id=0`, providerID); err != nil {
		return importSummary{}, err
	}

	var sum importSummary
	for _, it := range items {
		if it.Kind != "live" && it.Kind != "movie" && it.Kind != "series" {
			continue
		}
		if it.RemoteID == "" || it.Title == "" {
			continue
		}
		itemID, err := upsertProviderItemTx(tx, providerID, it, now)
		if err != nil {
			return importSummary{}, fmt.Errorf("upsert provider item %q: %w", it.Title, err)
		}
		switch it.Kind {
		case "live":
			sum.Live++
			for _, st := range it.Streams {
				if err := upsertProviderStreamTx(tx, providerID, itemID, 0, st, now); err != nil {
					return importSummary{}, err
				}
				sum.Streams++
			}
		case "movie":
			sum.Movies++
			for _, st := range it.Streams {
				if err := upsertProviderStreamTx(tx, providerID, itemID, 0, st, now); err != nil {
					return importSummary{}, err
				}
				sum.Streams++
			}
		case "series":
			sum.Series++
			if it.EpisodesInline {
				n, sn, err := replaceEpisodesTx(tx, providerID, itemID, it.Episodes, now)
				if err != nil {
					return importSummary{}, err
				}
				sum.Episodes += n
				sum.Streams += sn
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return importSummary{}, err
	}
	return sum, nil
}

func upsertProviderItemTx(tx *sql.Tx, providerID int64, it connectors.ImportedItem, now string) (int64, error) {
	var id int64
	err := tx.QueryRow(`
		INSERT INTO provider_items(provider_id, remote_id, kind, title, category, logo, poster, backdrop, description, year, rating, extra_json, active, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?,?)
		ON CONFLICT(provider_id, kind, remote_id) DO UPDATE SET
			title=excluded.title, category=excluded.category, logo=excluded.logo, poster=excluded.poster,
			backdrop=excluded.backdrop, description=excluded.description, year=excluded.year, rating=excluded.rating,
			extra_json=excluded.extra_json, active=1, updated_at=excluded.updated_at
		RETURNING id`,
		providerID, it.RemoteID, it.Kind, it.Title, it.Category, it.Logo, it.Poster, it.Backdrop, it.Description, it.Year, it.Rating, jsonString(it.Extra), now, now).Scan(&id)
	return id, err
}

func upsertProviderStreamTx(tx *sql.Tx, providerID, itemID, episodeID int64, st connectors.ImportedStream, now string) error {
	if st.RemoteID == "" {
		return fmt.Errorf("stream is missing its remote id")
	}
	label := st.Label
	if label == "" {
		label = "Default"
	}
	_, err := tx.Exec(`
		INSERT INTO provider_streams(provider_id, provider_item_id, provider_episode_id, remote_id, label, direct_url, headers_json, extra_json, active, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,1,?,?)
		ON CONFLICT(provider_item_id, provider_episode_id, remote_id) DO UPDATE SET
			provider_id=excluded.provider_id, label=excluded.label, direct_url=excluded.direct_url,
			headers_json=excluded.headers_json, extra_json=excluded.extra_json, active=1, updated_at=excluded.updated_at`,
		providerID, itemID, episodeID, st.RemoteID, label, st.DirectURL, jsonString(st.Headers), jsonString(st.Extra), now, now)
	return err
}

func upsertProviderEpisodeTx(tx *sql.Tx, itemID int64, ep connectors.ImportedEpisode, now string) (int64, error) {
	if ep.RemoteID == "" {
		return 0, fmt.Errorf("episode is missing its remote id")
	}
	var id int64
	err := tx.QueryRow(`
		INSERT INTO provider_episodes(provider_item_id, remote_id, season_num, episode_num, title, poster, description, extra_json, active, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,1,?,?)
		ON CONFLICT(provider_item_id, remote_id) DO UPDATE SET
			season_num=excluded.season_num, episode_num=excluded.episode_num, title=excluded.title,
			poster=excluded.poster, description=excluded.description, extra_json=excluded.extra_json,
			active=1, updated_at=excluded.updated_at
		RETURNING id`,
		itemID, ep.RemoteID, ep.SeasonNum, ep.EpisodeNum, ep.Title, ep.Poster, ep.Description, jsonString(ep.Extra), now, now).Scan(&id)
	return id, err
}

// replaceEpisodesTx reconciles one series' episode list. Old rows are
// deactivated, not deleted, so progress/bookmarks can still resolve.
func replaceEpisodesTx(tx *sql.Tx, providerID, itemID int64, episodes []connectors.ImportedEpisode, now string) (int, int, error) {
	if _, err := tx.Exec(`UPDATE provider_episodes SET active=0 WHERE provider_item_id=?`, itemID); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec(`UPDATE provider_streams SET active=0 WHERE provider_item_id=? AND provider_episode_id<>0`, itemID); err != nil {
		return 0, 0, err
	}
	epCount, streamCount := 0, 0
	for _, ep := range episodes {
		epID, err := upsertProviderEpisodeTx(tx, itemID, ep, now)
		if err != nil {
			return 0, 0, err
		}
		epCount++
		for _, st := range ep.Streams {
			if err := upsertProviderStreamTx(tx, providerID, itemID, epID, st, now); err != nil {
				return 0, 0, err
			}
			streamCount++
		}
	}
	if _, err := tx.Exec(`UPDATE provider_items SET episodes_fetched_at=? WHERE id=?`, now, itemID); err != nil {
		return 0, 0, err
	}
	return epCount, streamCount, nil
}

// ensureSeriesEpisodes lazily (or forcibly) fetches the episode list for one
// series. Xtream and Stalker portals make this a separate, paginated call per
// series, so it is deliberately not part of the bulk catalog import.
func (s *Server) ensureSeriesEpisodes(ctx context.Context, itemID int64, force bool) error {
	var providerID int64
	var kind, remoteID, title, poster, backdrop, desc, year, rating, extraJSON, fetchedAt string
	err := s.St.DB.QueryRow(`SELECT provider_id, kind, remote_id, title, poster, backdrop, description, year, rating, extra_json, COALESCE(episodes_fetched_at,'') FROM provider_items WHERE id=?`, itemID).
		Scan(&providerID, &kind, &remoteID, &title, &poster, &backdrop, &desc, &year, &rating, &extraJSON, &fetchedAt)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("provider item not found")
		}
		return err
	}
	if kind != "series" {
		return fmt.Errorf("provider item is not a series")
	}
	if !force && fetchedAt != "" {
		return nil
	}
	p, err := loadProvider(s.St.DB, providerID)
	if err != nil {
		return err
	}
	conn, err := connectors.ForKind(p.Kind)
	if err != nil {
		return err
	}
	ref := connectors.ProviderItemRef{
		RemoteID: remoteID, Title: title, Poster: poster, Backdrop: backdrop,
		Description: desc, Year: year, Rating: rating, Extra: decodeJSONMap(extraJSON),
	}
	episodes, err := conn.FetchSeriesEpisodes(ctx, decodeJSONMap(p.ConfigJSON), decodeJSONMap(p.StateJSON), ref)
	if err != nil {
		return err
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, _, err := replaceEpisodesTx(tx, providerID, itemID, episodes, store.Now()); err != nil {
		return err
	}
	return tx.Commit()
}

// startScheduler wakes once a minute and imports providers whose configured
// refresh interval has elapsed. refresh_minutes=0 means manual only.
func (s *Server) StartScheduler(ctx context.Context) {
	go func() {
		// A short delay after boot keeps the admin responsive on tiny VPSes.
		select {
		case <-ctx.Done():
			return
		case <-time.After(20 * time.Second):
		}
		s.schedulerTick(ctx)
		t := time.NewTicker(time.Minute)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				s.schedulerTick(ctx)
			}
		}
	}()
}

func (s *Server) schedulerTick(ctx context.Context) {
	rows, err := s.St.DB.Query(`SELECT id, COALESCE(last_import_at,''), refresh_minutes FROM providers WHERE enabled=1 AND refresh_minutes>0`)
	if err != nil {
		return
	}
	type due struct {
		id       int64
		last     string
		interval int
	}
	var list []due
	for rows.Next() {
		var d due
		if rows.Scan(&d.id, &d.last, &d.interval) == nil && d.interval > 0 {
			list = append(list, d)
		}
	}
	rows.Close()
	for _, d := range list {
		select {
		case <-ctx.Done():
			return
		default:
		}
		if s.isImporting(d.id) {
			continue
		}
		if d.last == "" {
			if _, err := s.beginImport(d.id); err != nil {
				s.Log.Warn("scheduled import could not start", "id", d.id, "error", err)
			}
			continue
		}
		if time.Since(parseTime(d.last)) >= time.Duration(d.interval)*time.Minute {
			if _, err := s.beginImport(d.id); err != nil {
				s.Log.Warn("scheduled import could not start", "id", d.id, "error", err)
			}
		}
	}
}
