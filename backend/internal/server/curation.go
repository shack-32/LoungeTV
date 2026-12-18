package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"loungetv/internal/store"
)

type adminSourceView struct {
	ID               int64      `json:"id"`
	ProviderID       int64      `json:"provider_id"`
	ProviderName     string     `json:"provider_name"`
	ProviderKind     string     `json:"provider_kind"`
	ProviderItemID   int64      `json:"provider_item_id"`
	ProviderTitle    string     `json:"provider_title"`
	ProviderStreamID int64      `json:"provider_stream_id"`
	StreamLabel      string     `json:"stream_label"`
	Priority         int        `json:"priority"`
	Note             string     `json:"note"`
	Available        bool       `json:"available"`
	Availability     string     `json:"availability"`
	IsSeries         bool       `json:"is_series"`
	LastTest         *testBrief `json:"last_test,omitempty"`
}

type testBrief struct {
	Status   string `json:"status"`
	Mode     string `json:"mode"`
	TestedAt string `json:"tested_at"`
}

type adminCollectionEntry struct {
	MediaID     int64             `json:"media_id"`
	Kind        string            `json:"kind"`
	Title       string            `json:"title"`
	Artwork     string            `json:"artwork"`
	Backdrop    string            `json:"backdrop"`
	Description string            `json:"description"`
	Year        string            `json:"year"`
	Rating      string            `json:"rating"`
	Position    int               `json:"position"`
	Sources     []adminSourceView `json:"sources"`
}

type adminCollection struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Position  int    `json:"position"`
	ItemCount int    `json:"item_count"`
	UpdatedAt string `json:"updated_at"`
}

func (s *Server) bumpCatalog() {
	if _, err := s.St.BumpCatalogVersion(); err != nil {
		s.Log.Error("could not bump catalog version", "error", err)
	}
}

func (s *Server) cleanupOrphanMedia() {
	_, _ = s.St.DB.Exec(`DELETE FROM media_items WHERE NOT EXISTS (SELECT 1 FROM collection_entries e WHERE e.media_id=media_items.id)`)
}

func (s *Server) collectionViewByID(id int64) (*adminCollection, error) {
	var c adminCollection
	err := s.St.DB.QueryRow(`SELECT c.id, c.name, c.kind, c.position,
		(SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id), c.updated_at
		FROM collections c WHERE c.id=?`, id).Scan(&c.ID, &c.Name, &c.Kind, &c.Position, &c.ItemCount, &c.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

func (s *Server) latestTestForSource(sourceID int64) *testBrief {
	var b testBrief
	err := s.St.DB.QueryRow(`
		SELECT ti.status, j.mode, ti.tested_at FROM test_job_items ti JOIN test_jobs j ON j.id=ti.job_id
		WHERE ti.media_source_id=? AND ti.tested_at IS NOT NULL ORDER BY ti.id DESC LIMIT 1`, sourceID).Scan(&b.Status, &b.Mode, &b.TestedAt)
	if err != nil {
		return nil
	}
	return &b
}

func (s *Server) loadMediaSources(mediaID int64) ([]adminSourceView, error) {
	rows, err := s.St.DB.Query(`
		SELECT ms.id, ms.provider_id, p.name, p.kind, p.enabled, ms.provider_item_id, i.title, i.active, i.kind,
		       ms.provider_stream_id, ms.priority, ms.note, COALESCE(ps.active,0), COALESCE(ps.label,''),
		       (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1)
		FROM media_sources ms
		JOIN providers p ON p.id=ms.provider_id
		JOIN provider_items i ON i.id=ms.provider_item_id
		LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id
		WHERE ms.media_id=? ORDER BY ms.priority, ms.id`, mediaID)
	if err != nil {
		return nil, err
	}
	type raw struct {
		v            adminSourceView
		enabled      int
		itemActive   int
		itemKind     string
		streamActive int
		episodeCount int
	}
	var list []raw
	for rows.Next() {
		var r raw
		if err := rows.Scan(&r.v.ID, &r.v.ProviderID, &r.v.ProviderName, &r.v.ProviderKind, &r.enabled, &r.v.ProviderItemID, &r.v.ProviderTitle, &r.itemActive, &r.itemKind,
			&r.v.ProviderStreamID, &r.v.Priority, &r.v.Note, &r.streamActive, &r.v.StreamLabel, &r.episodeCount); err != nil {
			continue
		}
		r.v.IsSeries = r.itemKind == "series"
		switch {
		case r.enabled == 0:
			r.v.Availability = "provider disabled"
		case r.itemActive == 0:
			r.v.Availability = "missing from provider"
		case r.v.ProviderStreamID > 0 && r.streamActive == 0:
			r.v.Availability = "stream missing"
		case r.v.IsSeries && r.episodeCount == 0:
			r.v.Availability = "no episodes loaded"
		default:
			r.v.Available = true
			r.v.Availability = "ok"
		}
		list = append(list, r)
	}
	rows.Close()
	out := make([]adminSourceView, 0, len(list))
	for _, r := range list {
		r.v.LastTest = s.latestTestForSource(r.v.ID)
		out = append(out, r.v)
	}
	return out, nil
}

func (s *Server) collectionDetail(id int64) (map[string]any, error) {
	c, err := s.collectionViewByID(id)
	if err != nil {
		return nil, err
	}
	rows, err := s.St.DB.Query(`
		SELECT m.id, m.kind, m.title, m.artwork, m.backdrop, m.description, m.year, m.rating, e.position
		FROM collection_entries e JOIN media_items m ON m.id=e.media_id
		WHERE e.collection_id=? ORDER BY e.position, e.created_at, m.id`, id)
	if err != nil {
		return nil, err
	}
	entries := []adminCollectionEntry{}
	for rows.Next() {
		var e adminCollectionEntry
		if err := rows.Scan(&e.MediaID, &e.Kind, &e.Title, &e.Artwork, &e.Backdrop, &e.Description, &e.Year, &e.Rating, &e.Position); err == nil {
			entries = append(entries, e)
		}
	}
	rows.Close()
	for i := range entries {
		src, err := s.loadMediaSources(entries[i].MediaID)
		if err == nil {
			entries[i].Sources = src
		}
		if entries[i].Sources == nil {
			entries[i].Sources = []adminSourceView{}
		}
	}
	return map[string]any{"collection": c, "entries": entries}, nil
}

func (s *Server) handleListCollections(w http.ResponseWriter, r *http.Request) {
	rows, err := s.St.DB.Query(`SELECT c.id, c.name, c.kind, c.position, c.updated_at,
		(SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id)
		FROM collections c ORDER BY c.position, c.id`)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load collections")
		return
	}
	type coll struct {
		adminCollection
		Preview []string `json:"preview"`
	}
	var list []coll
	for rows.Next() {
		var c coll
		if err := rows.Scan(&c.ID, &c.Name, &c.Kind, &c.Position, &c.UpdatedAt, &c.ItemCount); err == nil {
			list = append(list, c)
		}
	}
	rows.Close()
	for i := range list {
		pRows, err := s.St.DB.Query(`SELECT COALESCE(NULLIF(m.artwork,''), NULLIF(m.backdrop,'')) FROM collection_entries e JOIN media_items m ON m.id=e.media_id WHERE e.collection_id=? ORDER BY e.position, e.created_at LIMIT 4`, list[i].ID)
		preview := []string{}
		if err == nil {
			for pRows.Next() {
				var img sql.NullString
				if pRows.Scan(&img) == nil && img.Valid && img.String != "" {
					preview = append(preview, img.String)
				}
			}
			pRows.Close()
		}
		list[i].Preview = preview
	}
	if list == nil {
		list = []coll{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"collections": list})
}

func validKind(k kindString) bool { return k == "live" || k == "movie" || k == "series" }

type kindString = string

func (s *Server) handleCreateCollection(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
		Kind string `json:"kind"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		apiErr(w, http.StatusBadRequest, "collection name is required")
		return
	}
	if !validKind(req.Kind) {
		apiErr(w, http.StatusBadRequest, "collection kind must be live, movie or series")
		return
	}
	now := store.Now()
	var pos sql.NullInt64
	_ = s.St.DB.QueryRow(`SELECT MAX(position) FROM collections`).Scan(&pos)
	res, err := s.St.DB.Exec(`INSERT INTO collections(name, kind, position, created_at, updated_at) VALUES(?,?,?,?,?)`, req.Name, req.Kind, int(pos.Int64)+1, now, now)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create collection")
		return
	}
	id, _ := res.LastInsertId()
	s.bumpCatalog()
	c, _ := s.collectionViewByID(id)
	writeJSON(w, http.StatusCreated, c)
}

func (s *Server) handleRenameCollection(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	var req struct {
		Name string `json:"name"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		apiErr(w, http.StatusBadRequest, "collection name is required")
		return
	}
	res, err := s.St.DB.Exec(`UPDATE collections SET name=?, updated_at=? WHERE id=?`, req.Name, store.Now(), id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not rename collection")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "collection not found")
		return
	}
	s.bumpCatalog()
	c, _ := s.collectionViewByID(id)
	writeJSON(w, http.StatusOK, c)
}

func (s *Server) handleOrderCollections(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IDs []int64 `json:"ids"`
	}
	if err := readJSON(r, &req); err != nil || len(req.IDs) == 0 {
		apiErr(w, http.StatusBadRequest, "ids are required")
		return
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not reorder collections")
		return
	}
	defer tx.Rollback()
	for i, id := range req.IDs {
		if _, err := tx.Exec(`UPDATE collections SET position=?, updated_at=? WHERE id=?`, i, store.Now(), id); err != nil {
			apiErr(w, http.StatusInternalServerError, "could not reorder collections")
			return
		}
	}
	_ = tx.Commit()
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteCollection(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	res, err := s.St.DB.Exec(`DELETE FROM collections WHERE id=?`, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not delete collection")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "collection not found")
		return
	}
	s.cleanupOrphanMedia()
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleCollectionDetail(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	detail, err := s.collectionDetail(id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			apiErr(w, http.StatusNotFound, "collection not found")
			return
		}
		apiErr(w, http.StatusInternalServerError, "could not load collection")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func firstActiveItemStream(tx *sql.Tx, itemID int64) (int64, error) {
	var id int64
	err := tx.QueryRow(`SELECT id FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 AND active=1 ORDER BY id LIMIT 1`, itemID).Scan(&id)
	return id, err
}

func verifyItemStream(tx *sql.Tx, itemID, streamID int64) error {
	var exists int
	err := tx.QueryRow(`SELECT 1 FROM provider_streams WHERE id=? AND provider_item_id=? AND provider_episode_id=0 AND active=1`, streamID, itemID).Scan(&exists)
	if err != nil {
		return fmt.Errorf("stream does not belong to this provider item or is inactive")
	}
	return nil
}

// addProviderItemToCollection is shared by the add-to-collection endpoint. It
// reuses an existing curated media item when this exact provider source is
// already curated somewhere, then just adds that media item to the collection.
func (s *Server) addProviderItemToCollection(ctx context.Context, collectionID, itemID, streamID int64) (int64, int, error) {
	var collKind string
	err := s.St.DB.QueryRow(`SELECT kind FROM collections WHERE id=?`, collectionID).Scan(&collKind)
	if err != nil {
		return 0, http.StatusNotFound, fmt.Errorf("collection not found")
	}
	var kind, title, logo, poster, backdrop, desc, year, rating string
	var providerID, active int
	err = s.St.DB.QueryRow(`SELECT provider_id, kind, title, logo, poster, backdrop, description, year, rating, active FROM provider_items WHERE id=?`, itemID).
		Scan(&providerID, &kind, &title, &logo, &poster, &backdrop, &desc, &year, &rating, &active)
	if err != nil {
		return 0, http.StatusNotFound, fmt.Errorf("provider item not found")
	}
	if active != 1 {
		return 0, http.StatusBadRequest, fmt.Errorf("item is not active in its provider")
	}
	if kind != collKind {
		return 0, http.StatusBadRequest, fmt.Errorf("this %s item cannot go into a %s collection", kind, collKind)
	}
	var providerEnabled int
	_ = s.St.DB.QueryRow(`SELECT enabled FROM providers WHERE id=?`, providerID).Scan(&providerEnabled)
	if providerEnabled != 1 {
		return 0, http.StatusBadRequest, fmt.Errorf("provider is disabled")
	}

	if kind == "series" {
		if err := s.ensureSeriesEpisodes(ctx, itemID, false); err != nil {
			return 0, http.StatusBadGateway, fmt.Errorf("could not load episodes: %w", err)
		}
		var epCount int
		_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM provider_episodes WHERE provider_item_id=? AND active=1`, itemID).Scan(&epCount)
		if epCount == 0 {
			return 0, http.StatusBadRequest, fmt.Errorf("this provider series has no episodes to add")
		}
	}

	artwork := firstNonEmptyStr(logo, poster, backdrop)
	if kind != "live" {
		artwork = firstNonEmptyStr(poster, logo, backdrop)
	}

	tx, err := s.St.DB.Begin()
	if err != nil {
		return 0, http.StatusInternalServerError, fmt.Errorf("database unavailable")
	}
	defer tx.Rollback()

	var mediaID int64
	if kind == "series" {
		_ = tx.QueryRow(`SELECT ms.media_id FROM media_sources ms JOIN media_items m ON m.id=ms.media_id
			WHERE ms.provider_item_id=? AND ms.provider_stream_id=0 AND m.kind='series' ORDER BY ms.media_id LIMIT 1`, itemID).Scan(&mediaID)
	} else {
		if streamID == 0 {
			streamID, err = firstActiveItemStream(tx, itemID)
			if err != nil {
				return 0, http.StatusBadRequest, fmt.Errorf("this provider item has no active playable stream")
			}
		}
		if err := verifyItemStream(tx, itemID, streamID); err != nil {
			return 0, http.StatusBadRequest, err
		}
		_ = tx.QueryRow(`SELECT ms.media_id FROM media_sources ms JOIN media_items m ON m.id=ms.media_id
			WHERE ms.provider_stream_id=? AND m.kind=? ORDER BY ms.media_id LIMIT 1`, streamID, kind).Scan(&mediaID)
	}

	now := store.Now()
	if mediaID == 0 {
		res, err := tx.Exec(`INSERT INTO media_items(kind, title, artwork, backdrop, description, year, rating, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
			kind, title, artwork, backdrop, desc, year, rating, now, now)
		if err != nil {
			return 0, http.StatusInternalServerError, fmt.Errorf("could not create curated item")
		}
		mediaID, _ = res.LastInsertId()
		_, err = tx.Exec(`INSERT INTO media_sources(media_id, provider_id, provider_item_id, provider_stream_id, priority, note, created_at) VALUES(?,?,?,?,0,'',?)`,
			mediaID, providerID, itemID, streamID, now)
		if err != nil {
			return 0, http.StatusInternalServerError, fmt.Errorf("could not create curated source")
		}
	}

	var exists int
	_ = tx.QueryRow(`SELECT 1 FROM collection_entries WHERE collection_id=? AND media_id=?`, collectionID, mediaID).Scan(&exists)
	if exists == 1 {
		return mediaID, http.StatusConflict, fmt.Errorf("this item is already in the collection")
	}
	var pos sql.NullInt64
	_ = tx.QueryRow(`SELECT MAX(position) FROM collection_entries WHERE collection_id=?`, collectionID).Scan(&pos)
	if _, err := tx.Exec(`INSERT INTO collection_entries(collection_id, media_id, position, created_at) VALUES(?,?,?,?)`, collectionID, mediaID, int(pos.Int64)+1, now); err != nil {
		return 0, http.StatusInternalServerError, fmt.Errorf("could not add item to collection")
	}
	if err := tx.Commit(); err != nil {
		return 0, http.StatusInternalServerError, fmt.Errorf("could not save collection")
	}
	s.bumpCatalog()
	s.queueArtworkBackfill()
	return mediaID, 0, nil
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (s *Server) handleAddCollectionItem(w http.ResponseWriter, r *http.Request) {
	collID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	var req struct {
		ProviderItemID int64 `json:"provider_item_id"`
		StreamID       int64 `json:"provider_stream_id"`
	}
	if err := readJSON(r, &req); err != nil || req.ProviderItemID <= 0 {
		apiErr(w, http.StatusBadRequest, "provider_item_id is required")
		return
	}
	mediaID, status, err := s.addProviderItemToCollection(r.Context(), collID, req.ProviderItemID, req.StreamID)
	if err != nil {
		apiErr(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"media_id": mediaID, "collection_id": collID})
}

// handleBulkAddCollectionItems adds every active provider item matching the
// given provider/category/search filters. It is what powers "pull all movies
// from this provider into this list" without clicking each title.
func (s *Server) handleBulkAddCollectionItems(w http.ResponseWriter, r *http.Request) {
	collID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	var kind string
	if err := s.St.DB.QueryRow(`SELECT kind FROM collections WHERE id=?`, collID).Scan(&kind); err != nil {
		apiErr(w, http.StatusNotFound, "collection not found")
		return
	}
	var req struct {
		ProviderID int64  `json:"provider_id"`
		Category   string `json:"category"`
		Q          string `json:"q"`
	}
	if err := readJSON(r, &req); err != nil || req.ProviderID <= 0 {
		apiErr(w, http.StatusBadRequest, "provider_id is required for a bulk add")
		return
	}
	var providerName string
	if err := s.St.DB.QueryRow(`SELECT name FROM providers WHERE id=?`, req.ProviderID).Scan(&providerName); err != nil {
		apiErr(w, http.StatusNotFound, "provider not found")
		return
	}
	where := []string{"kind=?", "active=1", "provider_id=?"}
	args := []any{kind, req.ProviderID}
	if cat := strings.TrimSpace(req.Category); cat != "" {
		where = append(where, "category=?")
		args = append(args, cat)
	}
	if q := strings.TrimSpace(req.Q); q != "" {
		where = append(where, "(title LIKE ? OR category LIKE ?)")
		like := "%" + q + "%"
		args = append(args, like, like)
	}
	rows, err := s.St.DB.Query(`SELECT id FROM provider_items WHERE `+strings.Join(where, " AND ")+` ORDER BY title COLLATE NOCASE, id`, args...)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not read provider catalog")
		return
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	if len(ids) == 0 {
		apiErr(w, http.StatusBadRequest, "no matching items were found in this provider")
		return
	}

	added, skipped, failed := 0, 0, 0
	errs := []string{}
	for _, id := range ids {
		if r.Context().Err() != nil {
			failed++
			if len(errs) < 10 {
				errs = append(errs, "request canceled before all items were processed")
			}
			break
		}
		_, status, err := s.addProviderItemToCollection(r.Context(), collID, id, 0)
		switch {
		case err == nil:
			added++
		case status == http.StatusConflict:
			skipped++
		default:
			failed++
			if len(errs) < 10 {
				errs = append(errs, err.Error())
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"matched": len(ids), "added": added, "skipped": skipped, "failed": failed, "errors": errs,
		"provider": providerName, "collection_kind": kind,
	})
}

func (s *Server) handleRemoveCollectionItem(w http.ResponseWriter, r *http.Request) {
	collID, err1 := pathInt(r, "id")
	mediaID, err2 := pathInt(r, "mediaId")
	if err1 != nil || err2 != nil {
		apiErr(w, http.StatusBadRequest, "invalid ids")
		return
	}
	res, err := s.St.DB.Exec(`DELETE FROM collection_entries WHERE collection_id=? AND media_id=?`, collID, mediaID)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not remove item")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "item is not in this collection")
		return
	}
	// Keep the remaining order tidy.
	rows, err := s.St.DB.Query(`SELECT media_id FROM collection_entries WHERE collection_id=? ORDER BY position, created_at, media_id`, collID)
	if err == nil {
		var ids []int64
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		for i, id := range ids {
			_, _ = s.St.DB.Exec(`UPDATE collection_entries SET position=? WHERE collection_id=? AND media_id=?`, i, collID, id)
		}
	}
	s.cleanupOrphanMedia()
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOrderCollectionItems(w http.ResponseWriter, r *http.Request) {
	collID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	var req struct {
		MediaIDs []int64 `json:"media_ids"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	defer tx.Rollback()
	for i, mediaID := range req.MediaIDs {
		if _, err := tx.Exec(`UPDATE collection_entries SET position=? WHERE collection_id=? AND media_id=?`, i, collID, mediaID); err != nil {
			apiErr(w, http.StatusInternalServerError, "could not reorder collection")
			return
		}
	}
	_ = tx.Commit()
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAddMediaSource(w http.ResponseWriter, r *http.Request) {
	mediaID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid media id")
		return
	}
	var req struct {
		ProviderItemID int64  `json:"provider_item_id"`
		StreamID       int64  `json:"provider_stream_id"`
		Note           string `json:"note"`
	}
	if err := readJSON(r, &req); err != nil || req.ProviderItemID <= 0 {
		apiErr(w, http.StatusBadRequest, "provider_item_id is required")
		return
	}
	req.Note = strings.TrimSpace(req.Note)
	if len(req.Note) > 200 {
		req.Note = req.Note[:200]
	}
	var mediaKind string
	if err := s.St.DB.QueryRow(`SELECT kind FROM media_items WHERE id=?`, mediaID).Scan(&mediaKind); err != nil {
		apiErr(w, http.StatusNotFound, "curated item not found")
		return
	}
	var providerID, active int
	var kind, title string
	if err := s.St.DB.QueryRow(`SELECT provider_id, kind, active, title FROM provider_items WHERE id=?`, req.ProviderItemID).Scan(&providerID, &kind, &active, &title); err != nil {
		apiErr(w, http.StatusNotFound, "provider item not found")
		return
	}
	if active != 1 {
		apiErr(w, http.StatusBadRequest, "provider item is not active")
		return
	}
	if kind != mediaKind {
		apiErr(w, http.StatusBadRequest, fmt.Sprintf("a %s provider item cannot be a source for a %s curated item", kind, mediaKind))
		return
	}
	var enabled int
	_ = s.St.DB.QueryRow(`SELECT enabled FROM providers WHERE id=?`, providerID).Scan(&enabled)
	if enabled != 1 {
		apiErr(w, http.StatusBadRequest, "provider is disabled")
		return
	}
	if kind == "series" {
		if req.StreamID != 0 {
			apiErr(w, http.StatusBadRequest, "series sources are linked as a whole series, not a single stream")
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 8*time.Minute)
		defer cancel()
		if err := s.ensureSeriesEpisodes(ctx, req.ProviderItemID, false); err != nil {
			apiErr(w, http.StatusBadGateway, "could not load episodes: "+err.Error())
			return
		}
		var eps int
		_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM provider_episodes WHERE provider_item_id=? AND active=1`, req.ProviderItemID).Scan(&eps)
		if eps == 0 {
			apiErr(w, http.StatusBadRequest, "this provider series has no episodes")
			return
		}
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	defer tx.Rollback()
	streamID := req.StreamID
	if kind != "series" {
		if streamID == 0 {
			streamID, err = firstActiveItemStream(tx, req.ProviderItemID)
			if err != nil {
				apiErr(w, http.StatusBadRequest, "provider item has no active stream")
				return
			}
		}
		if err := verifyItemStream(tx, req.ProviderItemID, streamID); err != nil {
			apiErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	var exists int
	_ = tx.QueryRow(`SELECT 1 FROM media_sources WHERE media_id=? AND provider_item_id=? AND provider_stream_id=?`, mediaID, req.ProviderItemID, streamID).Scan(&exists)
	if exists == 1 {
		apiErr(w, http.StatusConflict, "that source is already attached")
		return
	}
	var pos sql.NullInt64
	_ = tx.QueryRow(`SELECT MAX(priority) FROM media_sources WHERE media_id=?`, mediaID).Scan(&pos)
	if _, err := tx.Exec(`INSERT INTO media_sources(media_id, provider_id, provider_item_id, provider_stream_id, priority, note, created_at) VALUES(?,?,?,?,?,?,?)`,
		mediaID, providerID, req.ProviderItemID, streamID, int(pos.Int64)+1, req.Note, store.Now()); err != nil {
		apiErr(w, http.StatusInternalServerError, "could not add backup source")
		return
	}
	if err := tx.Commit(); err != nil {
		apiErr(w, http.StatusInternalServerError, "could not save source")
		return
	}
	s.bumpCatalog()
	s.queueArtworkBackfill()
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
}

func (s *Server) handleDeleteMediaSource(w http.ResponseWriter, r *http.Request) {
	mediaID, err1 := pathInt(r, "id")
	sourceID, err2 := pathInt(r, "sourceId")
	if err1 != nil || err2 != nil {
		apiErr(w, http.StatusBadRequest, "invalid ids")
		return
	}
	var count int
	_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM media_sources WHERE media_id=?`, mediaID).Scan(&count)
	if count <= 1 {
		apiErr(w, http.StatusBadRequest, "a curated item needs at least one source; delete the item from its collections instead")
		return
	}
	res, err := s.St.DB.Exec(`DELETE FROM media_sources WHERE id=? AND media_id=?`, sourceID, mediaID)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not remove source")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "source not found")
		return
	}
	// Compact priorities.
	rows, err := s.St.DB.Query(`SELECT id FROM media_sources WHERE media_id=? ORDER BY priority, id`, mediaID)
	if err == nil {
		var ids []int64
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		for i, id := range ids {
			_, _ = s.St.DB.Exec(`UPDATE media_sources SET priority=? WHERE id=?`, i, id)
		}
	}
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOrderMediaSources(w http.ResponseWriter, r *http.Request) {
	mediaID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid media id")
		return
	}
	var req struct {
		SourceIDs []int64 `json:"source_ids"`
	}
	if err := readJSON(r, &req); err != nil || len(req.SourceIDs) == 0 {
		apiErr(w, http.StatusBadRequest, "source_ids are required")
		return
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	defer tx.Rollback()
	for i, sid := range req.SourceIDs {
		if _, err := tx.Exec(`UPDATE media_sources SET priority=? WHERE id=? AND media_id=?`, i, sid, mediaID); err != nil {
			apiErr(w, http.StatusInternalServerError, "could not reorder sources")
			return
		}
	}
	_ = tx.Commit()
	s.bumpCatalog()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// keep encoding/json imported for future source note metadata and readable
// compile-time assurance that source rows remain JSON-serializable.
var _ = json.Marshal
