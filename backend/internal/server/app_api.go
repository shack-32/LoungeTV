package server

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"loungetv/internal/store"
)

type appMediaCard struct {
	ID          int64  `json:"id"`
	Kind        string `json:"kind"`
	Title       string `json:"title"`
	Artwork     string `json:"artwork"`
	Backdrop    string `json:"backdrop"`
	Description string `json:"description"`
	Year        string `json:"year"`
	Rating      string `json:"rating"`
}

type appCollectionSummary struct {
	ID       int64          `json:"id"`
	Name     string         `json:"name"`
	Kind     string         `json:"kind"`
	Position int            `json:"position"`
	Count    int            `json:"count"`
	Preview  []appMediaCard `json:"preview"`
}

type appEpisode struct {
	Key         string `json:"key"`
	Season      int    `json:"season"`
	Episode     int    `json:"episode"`
	Title       string `json:"title"`
	Poster      string `json:"poster"`
	Description string `json:"description"`
	ProgressMs  int64  `json:"progress_ms"`
	DurationMs  int64  `json:"duration_ms"`
}

type appSeason struct {
	Season   int          `json:"season"`
	Episodes []appEpisode `json:"episodes"`
}

func (s *Server) appCollections() ([]appCollectionSummary, error) {
	rows, err := s.St.DB.Query(`
		SELECT c.id, c.name, c.kind, c.position,
		       (SELECT COUNT(*) FROM collection_entries e WHERE e.collection_id=c.id)
		FROM collections c ORDER BY c.position, c.id`)
	if err != nil {
		return nil, err
	}
	var out []appCollectionSummary
	for rows.Next() {
		var c appCollectionSummary
		if rows.Scan(&c.ID, &c.Name, &c.Kind, &c.Position, &c.Count) == nil {
			c.Preview = []appMediaCard{}
			out = append(out, c)
		}
	}
	rows.Close()
	for i := range out {
		cards, err := s.appCollectionCards(out[i].ID, 12)
		if err == nil {
			out[i].Preview = cards
		}
	}
	if out == nil {
		out = []appCollectionSummary{}
	}
	return out, nil
}

// appArtworkSQL falls back to the best current active provider image when a
// curated title has no saved artwork, so thumbnails still arrive on Home after
// a provider refresh (or when artwork was missing at curation time).
const appArtworkSQL = `COALESCE(NULLIF(m.artwork,''), (SELECT CASE m.kind WHEN 'live' THEN COALESCE(NULLIF(pi.logo,''), NULLIF(pi.poster,''), NULLIF(pi.backdrop,'')) ELSE COALESCE(NULLIF(pi.poster,''), NULLIF(pi.logo,''), NULLIF(pi.backdrop,'')) END FROM media_sources ms JOIN provider_items pi ON pi.id=ms.provider_item_id WHERE ms.media_id=m.id AND pi.active=1 ORDER BY ms.priority, ms.id LIMIT 1), m.backdrop, '')`

func (s *Server) appCollectionCards(collectionID int64, limit int) ([]appMediaCard, error) {
	q := `SELECT m.id, m.kind, m.title, ` + appArtworkSQL + `, m.backdrop, m.description, m.year, m.rating
		FROM collection_entries e JOIN media_items m ON m.id=e.media_id
		WHERE e.collection_id=? ORDER BY e.position, e.created_at, m.id`
	args := []any{collectionID}
	if limit > 0 {
		q += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := s.St.DB.Query(q, args...)
	if err != nil {
		return nil, err
	}
	cards := []appMediaCard{}
	for rows.Next() {
		var c appMediaCard
		if rows.Scan(&c.ID, &c.Kind, &c.Title, &c.Artwork, &c.Backdrop, &c.Description, &c.Year, &c.Rating) == nil {
			cards = append(cards, c)
		}
	}
	rows.Close()
	return cards, nil
}

func (s *Server) handleAppManifest(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	cols, err := s.appCollections()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load catalog")
		return
	}
	ver, _ := s.St.CatalogVersion()
	profileName := ""
	_ = s.St.DB.QueryRow(`SELECT name FROM profiles WHERE id=?`, d.ProfileID).Scan(&profileName)
	writeJSON(w, http.StatusOK, map[string]any{
		"version":     ver,
		"server_time": store.Now(),
		"profile":     map[string]any{"id": d.ProfileID, "name": profileName},
		"device":      map[string]any{"id": d.ID, "name": d.Name, "kind": d.Kind},
		"collections": cols,
	})
}

func (s *Server) handleAppCollection(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid collection id")
		return
	}
	var c appCollectionSummary
	err = s.St.DB.QueryRow(`SELECT id, name, kind, position FROM collections WHERE id=?`, id).Scan(&c.ID, &c.Name, &c.Kind, &c.Position)
	if err != nil {
		apiErr(w, http.StatusNotFound, "collection not found")
		return
	}
	items, err := s.appCollectionCards(id, 0)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load collection")
		return
	}
	c.Count = len(items)
	c.Preview = items
	ver, _ := s.St.CatalogVersion()
	writeJSON(w, http.StatusOK, map[string]any{"version": ver, "collection": c, "items": items})
}

func (s *Server) handleAppMedia(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid media id")
		return
	}
	var media appMediaCard
	err = s.St.DB.QueryRow(`SELECT m.id, m.kind, m.title, `+appArtworkSQL+`, m.backdrop, m.description, m.year, m.rating FROM media_items m WHERE m.id=?`, id).
		Scan(&media.ID, &media.Kind, &media.Title, &media.Artwork, &media.Backdrop, &media.Description, &media.Year, &media.Rating)
	if err != nil {
		apiErr(w, http.StatusNotFound, "title not found")
		return
	}
	seasons := []appSeason{}
	if media.Kind == "series" {
		progress := map[string][2]int64{}
		pRows, err := s.St.DB.Query(`SELECT episode_key, position_ms, duration_ms FROM watch_progress WHERE profile_id=? AND media_id=? AND episode_key<>''`, d.ProfileID, id)
		if err == nil {
			for pRows.Next() {
				var key string
				var pos, dur int64
				if pRows.Scan(&key, &pos, &dur) == nil {
					progress[key] = [2]int64{pos, dur}
				}
			}
			pRows.Close()
		}
		rows, err := s.St.DB.Query(`
			SELECT e.season_num, e.episode_num, e.title, e.poster, e.description
			FROM media_sources ms
			JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
			JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
			JOIN provider_episodes e ON e.provider_item_id=ms.provider_item_id AND e.active=1
			WHERE ms.media_id=? AND ms.provider_stream_id=0
			  AND EXISTS (SELECT 1 FROM provider_streams ps WHERE ps.provider_episode_id=e.id AND ps.active=1)
			ORDER BY ms.priority, ms.id, e.season_num, e.episode_num, e.id`, id)
		if err == nil {
			type epMeta struct {
				season, episode int
				title, poster   string
				desc            string
			}
			seen := map[string]bool{}
			var eps []epMeta
			for rows.Next() {
				var e epMeta
				if rows.Scan(&e.season, &e.episode, &e.title, &e.poster, &e.desc) == nil {
					key := fmt.Sprintf("%d:%d", e.season, e.episode)
					if !seen[key] {
						seen[key] = true
						eps = append(eps, e)
					}
				}
			}
			rows.Close()
			sort.SliceStable(eps, func(i, j int) bool {
				if eps[i].season != eps[j].season {
					return eps[i].season < eps[j].season
				}
				return eps[i].episode < eps[j].episode
			})
			bySeason := map[int][]appEpisode{}
			var seasonNums []int
			for _, e := range eps {
				key := fmt.Sprintf("%d:%d", e.season, e.episode)
				ep := appEpisode{Key: key, Season: e.season, Episode: e.episode, Title: e.title, Poster: e.poster, Description: e.desc}
				if pr, ok := progress[key]; ok {
					ep.ProgressMs, ep.DurationMs = pr[0], pr[1]
				}
				if _, exists := bySeason[e.season]; !exists {
					seasonNums = append(seasonNums, e.season)
				}
				bySeason[e.season] = append(bySeason[e.season], ep)
			}
			sort.Ints(seasonNums)
			for _, sn := range seasonNums {
				seasons = append(seasons, appSeason{Season: sn, Episodes: bySeason[sn]})
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"media": media, "seasons": seasons})
}

func episodeLabel(key string) string {
	if key == "" {
		return ""
	}
	parts := strings.Split(key, ":")
	if len(parts) != 2 {
		return ""
	}
	sn, _ := strconv.Atoi(parts[0])
	en, _ := strconv.Atoi(parts[1])
	return fmt.Sprintf("S%02d E%02d", sn, en)
}

func (s *Server) handleAppMe(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	favorites := []appMediaCard{}
	fRows, err := s.St.DB.Query(`
		SELECT m.id, m.kind, m.title, `+appArtworkSQL+`, m.backdrop, m.description, m.year, m.rating
		FROM favorites f JOIN media_items m ON m.id=f.media_id
		WHERE f.profile_id=? AND EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.media_id=m.id)
		ORDER BY f.created_at DESC, m.id DESC`, d.ProfileID)
	if err == nil {
		for fRows.Next() {
			var c appMediaCard
			if fRows.Scan(&c.ID, &c.Kind, &c.Title, &c.Artwork, &c.Backdrop, &c.Description, &c.Year, &c.Rating) == nil {
				favorites = append(favorites, c)
			}
		}
		fRows.Close()
	}

	type continueRow struct {
		Media        appMediaCard `json:"media"`
		EpisodeKey   string       `json:"episode_key"`
		EpisodeLabel string       `json:"episode_label"`
		PositionMs   int64        `json:"position_ms"`
		DurationMs   int64        `json:"duration_ms"`
		UpdatedAt    string       `json:"updated_at"`
	}
	continueWatching := []continueRow{}
	cRows, err := s.St.DB.Query(`
		SELECT m.id, m.kind, m.title, `+appArtworkSQL+`, m.backdrop, m.description, m.year, m.rating,
		       wp.episode_key, wp.position_ms, wp.duration_ms, wp.updated_at
		FROM watch_progress wp JOIN media_items m ON m.id=wp.media_id
		WHERE wp.profile_id=? AND m.kind IN ('movie','series') AND wp.position_ms > 0
		  AND (wp.duration_ms = 0 OR wp.position_ms * 100 < wp.duration_ms * 92)
		  AND EXISTS (SELECT 1 FROM collection_entries ce WHERE ce.media_id=m.id)
		ORDER BY wp.updated_at DESC LIMIT 20`, d.ProfileID)
	if err == nil {
		for cRows.Next() {
			var c continueRow
			if cRows.Scan(&c.Media.ID, &c.Media.Kind, &c.Media.Title, &c.Media.Artwork, &c.Media.Backdrop, &c.Media.Description, &c.Media.Year, &c.Media.Rating,
				&c.EpisodeKey, &c.PositionMs, &c.DurationMs, &c.UpdatedAt) == nil {
				c.EpisodeLabel = episodeLabel(c.EpisodeKey)
				continueWatching = append(continueWatching, c)
			}
		}
		cRows.Close()
	}
	writeJSON(w, http.StatusOK, map[string]any{"favorites": favorites, "continue_watching": continueWatching})
}

func (s *Server) handleAppFavorite(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid media id")
		return
	}
	var req struct {
		Favorite bool `json:"favorite"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	var exists int
	if err := s.St.DB.QueryRow(`SELECT 1 FROM media_items WHERE id=?`, id).Scan(&exists); err != nil {
		apiErr(w, http.StatusNotFound, "title not found")
		return
	}
	if req.Favorite {
		_, _ = s.St.DB.Exec(`INSERT OR IGNORE INTO favorites(profile_id, media_id, created_at) VALUES(?,?,?)`, d.ProfileID, id, store.Now())
	} else {
		_, _ = s.St.DB.Exec(`DELETE FROM favorites WHERE profile_id=? AND media_id=?`, d.ProfileID, id)
	}
	writeJSON(w, http.StatusOK, map[string]any{"favorite": req.Favorite})
}

func (s *Server) handleAppProgress(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	var req struct {
		MediaID    int64  `json:"media_id"`
		EpisodeKey string `json:"episode_key"`
		PositionMs int64  `json:"position_ms"`
		DurationMs int64  `json:"duration_ms"`
	}
	if err := readJSON(r, &req); err != nil || req.MediaID <= 0 {
		apiErr(w, http.StatusBadRequest, "invalid progress payload")
		return
	}
	if len(req.EpisodeKey) > 32 {
		apiErr(w, http.StatusBadRequest, "episode key is too long")
		return
	}
	if req.PositionMs < 0 {
		req.PositionMs = 0
	}
	if req.DurationMs < 0 {
		req.DurationMs = 0
	}
	var kind string
	if err := s.St.DB.QueryRow(`SELECT kind FROM media_items WHERE id=?`, req.MediaID).Scan(&kind); err != nil {
		apiErr(w, http.StatusNotFound, "title not found")
		return
	}
	if kind == "live" {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	if kind == "movie" {
		req.EpisodeKey = ""
	}
	_, err := s.St.DB.Exec(`INSERT INTO watch_progress(profile_id, media_id, episode_key, position_ms, duration_ms, updated_at) VALUES(?,?,?,?,?,?)
		ON CONFLICT(profile_id, media_id, episode_key) DO UPDATE SET position_ms=excluded.position_ms, duration_ms=excluded.duration_ms, updated_at=excluded.updated_at`,
		d.ProfileID, req.MediaID, req.EpisodeKey, req.PositionMs, req.DurationMs, store.Now())
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not save progress")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAppHeartbeat(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	var req struct {
		Playing    bool   `json:"playing"`
		MediaID    int64  `json:"media_id"`
		EpisodeKey string `json:"episode_key"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	now := store.Now()
	if !req.Playing || req.MediaID <= 0 {
		_, _ = s.St.DB.Exec(`UPDATE devices SET last_seen_at=?, playing_media_id=NULL, playing_title='', playing_kind='', playing_episode='', playing_at=NULL WHERE id=?`, now, d.ID)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	var title, kind string
	if err := s.St.DB.QueryRow(`SELECT title, kind FROM media_items WHERE id=?`, req.MediaID).Scan(&title, &kind); err != nil {
		apiErr(w, http.StatusNotFound, "title not found")
		return
	}
	display := title
	if label := episodeLabel(req.EpisodeKey); label != "" {
		display += " · " + label
	}
	_, _ = s.St.DB.Exec(`UPDATE devices SET last_seen_at=?, playing_media_id=?, playing_title=?, playing_kind=?, playing_episode=?, playing_at=? WHERE id=?`,
		now, req.MediaID, display, kind, req.EpisodeKey, now, d.ID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAppEvent(w http.ResponseWriter, r *http.Request) {
	d := deviceFrom(r)
	var req struct {
		MediaID int64  `json:"media_id"`
		Kind    string `json:"kind"`
		Message string `json:"message"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Kind = strings.TrimSpace(req.Kind)
	if req.Kind == "" {
		req.Kind = "info"
	}
	if len(req.Kind) > 20 {
		req.Kind = req.Kind[:20]
	}
	msg := strings.TrimSpace(req.Message)
	if len(msg) > 500 {
		msg = msg[:500]
	}
	var mediaID any = nil
	if req.MediaID > 0 {
		mediaID = req.MediaID
	}
	_, err := s.St.DB.Exec(`INSERT INTO playback_events(device_id, profile_id, media_id, kind, message, created_at) VALUES(?,?,?,?,?,?)`,
		d.ID, d.ProfileID, mediaID, req.Kind, msg, store.Now())
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not record event")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// playCandidates returns the ordered provider_stream ids that can serve the
// requested title/episode, best source first.
func (s *Server) playCandidates(mediaID int64, kind, episodeKey string) ([]int64, error) {
	if kind == "series" {
		parts := strings.Split(episodeKey, ":")
		if len(parts) != 2 {
			return nil, fmt.Errorf("episode_key is required for a series")
		}
		season, err1 := strconv.Atoi(parts[0])
		episode, err2 := strconv.Atoi(parts[1])
		if err1 != nil || err2 != nil || season < 0 || episode < 0 {
			return nil, fmt.Errorf("invalid episode_key")
		}
		rows, err := s.St.DB.Query(`
			SELECT ps.id
			FROM media_sources ms
			JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
			JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
			JOIN provider_episodes e ON e.provider_item_id=ms.provider_item_id AND e.active=1 AND e.season_num=? AND e.episode_num=?
			JOIN provider_streams ps ON ps.provider_episode_id=e.id AND ps.active=1
			WHERE ms.media_id=? AND ms.provider_stream_id=0
			ORDER BY ms.priority, ms.id, e.id, ps.id`, season, episode, mediaID)
		if err != nil {
			return nil, err
		}
		var ids []int64
		for rows.Next() {
			var id int64
			if rows.Scan(&id) == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		return ids, nil
	}
	rows, err := s.St.DB.Query(`
		SELECT ps.id
		FROM media_sources ms
		JOIN providers p ON p.id=ms.provider_id AND p.enabled=1
		JOIN provider_items i ON i.id=ms.provider_item_id AND i.active=1
		JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ps.active=1
		WHERE ms.media_id=? AND ms.provider_stream_id>0
		ORDER BY ms.priority, ms.id`, mediaID)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if rows.Scan(&id) == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	return ids, nil
}

func (s *Server) handleAppPlay(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MediaID    int64  `json:"media_id"`
		EpisodeKey string `json:"episode_key"`
		Attempt    int    `json:"attempt"`
	}
	if err := readJSON(r, &req); err != nil || req.MediaID <= 0 {
		apiErr(w, http.StatusBadRequest, "invalid play request")
		return
	}
	if req.Attempt < 0 {
		req.Attempt = 0
	}
	if len(req.EpisodeKey) > 32 {
		apiErr(w, http.StatusBadRequest, "episode key is too long")
		return
	}
	var kind, title string
	if err := s.St.DB.QueryRow(`SELECT kind, title FROM media_items WHERE id=?`, req.MediaID).Scan(&kind, &title); err != nil {
		apiErr(w, http.StatusNotFound, "title not found")
		return
	}
	if kind != "series" {
		req.EpisodeKey = ""
	}
	cands, err := s.playCandidates(req.MediaID, kind, req.EpisodeKey)
	if err != nil {
		apiErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(cands) == 0 {
		apiErr(w, http.StatusServiceUnavailable, "This title has no working source configured right now.")
		return
	}
	if req.Attempt >= len(cands) {
		apiErr(w, http.StatusBadGateway, "No more sources are available for this title.")
		return
	}
	// Link resolution must stay snappy: the TV is sitting on a black/loading
	// player during this call. Provider-specific HTTP clients have their own
	// timeouts; this bounds the whole multi-source attempt.
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	var lastErr error
	for i := req.Attempt; i < len(cands); i++ {
		info, err := s.resolveProviderStream(ctx, cands[i])
		if err != nil {
			lastErr = err
			s.Log.Warn("app play resolve failed", "media", title, "attempt", i, "error", err)
			continue
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"url":           info.Stream.URL,
			"headers":       info.Stream.Headers,
			"attempt":       i,
			"has_more":      i+1 < len(cands),
			"provider_name": info.ProviderName,
			"title":         title,
			"kind":          kind,
			"episode_key":   req.EpisodeKey,
		})
		return
	}
	if lastErr != nil {
		s.Log.Warn("app play exhausted sources", "media", title, "error", lastErr)
	}
	apiErr(w, http.StatusBadGateway, "This title isn't available right now. Please try again later.")
}
