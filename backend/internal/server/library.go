package server

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type libraryItem struct {
	ID             int64  `json:"id"`
	ProviderID     int64  `json:"provider_id"`
	ProviderName   string `json:"provider_name"`
	ProviderKind   string `json:"provider_kind"`
	RemoteID       string `json:"remote_id"`
	Kind           string `json:"kind"`
	Title          string `json:"title"`
	Category       string `json:"category"`
	Logo           string `json:"logo"`
	Poster         string `json:"poster"`
	Backdrop       string `json:"backdrop"`
	Description    string `json:"description"`
	Year           string `json:"year"`
	Rating         string `json:"rating"`
	Active         bool   `json:"active"`
	StreamCount    int    `json:"stream_count"`
	EpisodeCount   int    `json:"episode_count"`
	CuratedCount   int    `json:"curated_count"`
	EpisodesLoaded bool   `json:"episodes_loaded"`
}

func (s *Server) handleLibraryList(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	providerID := strings.TrimSpace(q.Get("provider_id"))
	kind := strings.TrimSpace(q.Get("kind"))
	search := strings.TrimSpace(q.Get("q"))
	category := strings.TrimSpace(q.Get("category"))
	show := strings.TrimSpace(q.Get("show"))
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 1 {
		page = 1
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 {
		limit = 60
	}
	if limit > 200 {
		limit = 200
	}

	where := []string{"1=1"}
	args := []any{}
	if show != "all" {
		where = append(where, "i.active=1")
	}
	if providerID != "" {
		where = append(where, "i.provider_id=?")
		args = append(args, providerID)
	}
	if kind == "live" || kind == "movie" || kind == "series" {
		where = append(where, "i.kind=?")
		args = append(args, kind)
	}
	if category != "" {
		where = append(where, "i.category=?")
		args = append(args, category)
	}
	if search != "" {
		where = append(where, "(i.title LIKE ? OR i.category LIKE ? OR i.remote_id LIKE ?)")
		like := "%" + search + "%"
		args = append(args, like, like, like)
	}
	whereSQL := strings.Join(where, " AND ")

	var total int
	if err := s.St.DB.QueryRow(`SELECT COUNT(*) FROM provider_items i WHERE `+whereSQL, args...).Scan(&total); err != nil {
		apiErr(w, http.StatusInternalServerError, "could not count library")
		return
	}
	offset := (page - 1) * limit
	queryArgs := append(append([]any{}, args...), limit, offset)
	rows, err := s.St.DB.Query(`
		SELECT i.id, i.provider_id, p.name, p.kind, i.remote_id, i.kind, i.title, i.category,
		       i.logo, i.poster, i.backdrop, i.description, i.year, i.rating, i.active,
		       (SELECT COUNT(*) FROM provider_streams ps WHERE ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1),
		       (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1),
		       (SELECT COUNT(DISTINCT ms.media_id) FROM media_sources ms WHERE ms.provider_item_id=i.id),
		       COALESCE(i.episodes_fetched_at,'')
		FROM provider_items i JOIN providers p ON p.id=i.provider_id
		WHERE `+whereSQL+` ORDER BY i.title COLLATE NOCASE, i.id LIMIT ? OFFSET ?`, queryArgs...)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load library")
		return
	}
	items := []libraryItem{}
	for rows.Next() {
		var it libraryItem
		var active int
		var fetched string
		if err := rows.Scan(&it.ID, &it.ProviderID, &it.ProviderName, &it.ProviderKind, &it.RemoteID, &it.Kind, &it.Title, &it.Category,
			&it.Logo, &it.Poster, &it.Backdrop, &it.Description, &it.Year, &it.Rating, &active, &it.StreamCount, &it.EpisodeCount, &it.CuratedCount, &fetched); err == nil {
			it.Active = active == 1
			it.EpisodesLoaded = fetched != ""
			items = append(items, it)
		}
	}
	rows.Close()

	// Category suggestions use the provider/kind filter but ignore the current
	// category and search, so the dropdown does not collapse after one choice.
	fWhere := []string{"active=1", "category<>''"}
	fArgs := []any{}
	if providerID != "" {
		fWhere = append(fWhere, "provider_id=?")
		fArgs = append(fArgs, providerID)
	}
	if kind == "live" || kind == "movie" || kind == "series" {
		fWhere = append(fWhere, "kind=?")
		fArgs = append(fArgs, kind)
	}
	fRows, err := s.St.DB.Query(`SELECT DISTINCT category FROM provider_items WHERE `+strings.Join(fWhere, " AND ")+` ORDER BY category COLLATE NOCASE LIMIT 300`, fArgs...)
	cats := []string{}
	if err == nil {
		for fRows.Next() {
			var c string
			if fRows.Scan(&c) == nil {
				cats = append(cats, c)
			}
		}
		fRows.Close()
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total, "page": page, "limit": limit, "categories": cats})
}

func (s *Server) loadProviderItemDetail(itemID int64) (map[string]any, error) {
	var it libraryItem
	var active int
	var fetched string
	var extraJSON string
	err := s.St.DB.QueryRow(`
		SELECT i.id, i.provider_id, p.name, p.kind, i.remote_id, i.kind, i.title, i.category,
		       i.logo, i.poster, i.backdrop, i.description, i.year, i.rating, i.active,
		       (SELECT COUNT(*) FROM provider_streams ps WHERE ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1),
		       (SELECT COUNT(*) FROM provider_episodes e WHERE e.provider_item_id=i.id AND e.active=1),
		       (SELECT COUNT(DISTINCT ms.media_id) FROM media_sources ms WHERE ms.provider_item_id=i.id),
		       COALESCE(i.episodes_fetched_at,''), i.extra_json
		FROM provider_items i JOIN providers p ON p.id=i.provider_id WHERE i.id=?`, itemID).
		Scan(&it.ID, &it.ProviderID, &it.ProviderName, &it.ProviderKind, &it.RemoteID, &it.Kind, &it.Title, &it.Category, &it.Logo, &it.Poster, &it.Backdrop, &it.Description, &it.Year, &it.Rating, &active, &it.StreamCount, &it.EpisodeCount, &it.CuratedCount, &fetched, &extraJSON)
	if err != nil {
		return nil, err
	}
	it.Active = active == 1
	it.EpisodesLoaded = fetched != ""

	type streamRow struct {
		ID        int64  `json:"id"`
		RemoteID  string `json:"remote_id"`
		Label     string `json:"label"`
		Active    bool   `json:"active"`
		DirectURL bool   `json:"has_direct_url"`
	}
	streams := []streamRow{}
	rows, err := s.St.DB.Query(`SELECT id, remote_id, label, active, direct_url<>'' FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 ORDER BY id`, itemID)
	if err == nil {
		for rows.Next() {
			var sr streamRow
			var a, d int
			if rows.Scan(&sr.ID, &sr.RemoteID, &sr.Label, &a, &d) == nil {
				sr.Active = a == 1
				sr.DirectURL = d == 1
				streams = append(streams, sr)
			}
		}
		rows.Close()
	}

	type episodeRow struct {
		ID          int64   `json:"id"`
		RemoteID    string  `json:"remote_id"`
		SeasonNum   int     `json:"season_num"`
		EpisodeNum  int     `json:"episode_num"`
		Title       string  `json:"title"`
		Poster      string  `json:"poster"`
		Description string  `json:"description"`
		Active      bool    `json:"active"`
		Streams     []int64 `json:"stream_ids"`
	}
	episodes := []episodeRow{}
	epRows, err := s.St.DB.Query(`SELECT id, remote_id, season_num, episode_num, title, poster, description, active FROM provider_episodes WHERE provider_item_id=? ORDER BY active DESC, season_num, episode_num, id LIMIT 5000`, itemID)
	if err == nil {
		for epRows.Next() {
			var er episodeRow
			var a int
			if epRows.Scan(&er.ID, &er.RemoteID, &er.SeasonNum, &er.EpisodeNum, &er.Title, &er.Poster, &er.Description, &a) == nil {
				er.Active = a == 1
				episodes = append(episodes, er)
			}
		}
		epRows.Close()
	}
	for i := range episodes {
		sRows, err := s.St.DB.Query(`SELECT id FROM provider_streams WHERE provider_episode_id=? ORDER BY id`, episodes[i].ID)
		if err == nil {
			for sRows.Next() {
				var sid int64
				if sRows.Scan(&sid) == nil {
					episodes[i].Streams = append(episodes[i].Streams, sid)
				}
			}
			sRows.Close()
		}
	}

	type mediaLink struct {
		MediaID int64  `json:"media_id"`
		Title   string `json:"title"`
		Kind    string `json:"kind"`
	}
	links := []mediaLink{}
	lRows, err := s.St.DB.Query(`SELECT DISTINCT m.id, m.title, m.kind FROM media_items m JOIN media_sources ms ON ms.media_id=m.id WHERE ms.provider_item_id=? ORDER BY m.id`, itemID)
	if err == nil {
		for lRows.Next() {
			var l mediaLink
			if lRows.Scan(&l.MediaID, &l.Title, &l.Kind) == nil {
				links = append(links, l)
			}
		}
		lRows.Close()
	}

	return map[string]any{
		"item":        it,
		"extra":       decodeJSONMap(extraJSON),
		"streams":     streams,
		"episodes":    episodes,
		"media_links": links,
	}, nil
}

func (s *Server) handleProviderItemDetail(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid item id")
		return
	}
	detail, err := s.loadProviderItemDetail(id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			apiErr(w, http.StatusNotFound, "library item not found")
			return
		}
		apiErr(w, http.StatusInternalServerError, "could not load item")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleFetchItemEpisodes(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid item id")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Minute)
	defer cancel()
	if err := s.ensureSeriesEpisodes(ctx, id, true); err != nil {
		status := http.StatusBadGateway
		if strings.Contains(err.Error(), "not found") {
			status = http.StatusNotFound
		}
		if strings.Contains(err.Error(), "not a series") {
			status = http.StatusBadRequest
		}
		if strings.Contains(err.Error(), "M3U episodes") {
			status = http.StatusBadRequest
		}
		apiErr(w, status, err.Error())
		return
	}
	detail, err := s.loadProviderItemDetail(id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load episodes")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}
