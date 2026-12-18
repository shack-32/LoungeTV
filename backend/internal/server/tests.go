package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"loungetv/internal/store"
)

type testCandidate struct {
	ProviderID        int64
	ProviderItemID    int64
	ProviderEpisodeID int64
	ProviderStreamID  int64
	MediaID           int64
	MediaSourceID     int64
	Title             string
	ProviderName      string
	Kind              string
}

type testJobView struct {
	ID         int64          `json:"id"`
	Mode       string         `json:"mode"`
	Scope      string         `json:"scope"`
	ScopeRef   string         `json:"scope_ref"`
	Status     string         `json:"status"`
	ItemCount  int            `json:"item_count"`
	CreatedAt  string         `json:"created_at"`
	StartedAt  string         `json:"started_at"`
	FinishedAt string         `json:"finished_at"`
	TesterName string         `json:"tester_name"`
	Counts     map[string]int `json:"counts"`
}

type testerView struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	LastSeenAt string `json:"last_seen_at"`
	Online     bool   `json:"online"`
	LastInfo   string `json:"last_info"`
	CreatedAt  string `json:"created_at"`
}

func testerOnlineCutoff() string {
	return time.Now().UTC().Add(-90 * time.Second).Format("2006-01-02T15:04:05.000Z")
}

func (s *Server) loadTesters() ([]testerView, error) {
	rows, err := s.St.DB.Query(`SELECT id, name, COALESCE(last_seen_at,''), COALESCE(last_info,''), created_at FROM testers ORDER BY id`)
	if err != nil {
		return nil, err
	}
	cutoff := testerOnlineCutoff()
	out := []testerView{}
	for rows.Next() {
		var t testerView
		if rows.Scan(&t.ID, &t.Name, &t.LastSeenAt, &t.LastInfo, &t.CreatedAt) == nil {
			t.Online = t.LastSeenAt > cutoff
			out = append(out, t)
		}
	}
	rows.Close()
	return out, nil
}

func (s *Server) handleListTesters(w http.ResponseWriter, r *http.Request) {
	list, err := s.loadTesters()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load testers")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"testers": list, "online_cutoff_seconds": 90})
}

func (s *Server) handleCreateTester(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		apiErr(w, http.StatusBadRequest, "tester name is required")
		return
	}
	if len(req.Name) > 80 {
		req.Name = req.Name[:80]
	}
	token, err := randomToken(32)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create tester token")
		return
	}
	res, err := s.St.DB.Exec(`INSERT INTO testers(name, token_hash, created_at) VALUES(?,?,?)`, req.Name, hashToken(token), store.Now())
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create tester")
		return
	}
	id, _ := res.LastInsertId()
	writeJSON(w, http.StatusCreated, map[string]any{"id": id, "name": req.Name, "token": token})
}

func (s *Server) handleDeleteTester(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid tester id")
		return
	}
	// Requeue running jobs owned by the deleted tester.
	var running []int64
	if rows, err := s.St.DB.Query(`SELECT id FROM test_jobs WHERE status='running' AND tester_id=?`, id); err == nil {
		for rows.Next() {
			var jid int64
			if rows.Scan(&jid) == nil {
				running = append(running, jid)
			}
		}
		rows.Close()
	}
	for _, jid := range running {
		_, _ = s.St.DB.Exec(`UPDATE test_jobs SET status='pending', tester_id=NULL, started_at=NULL WHERE id=?`, jid)
		_, _ = s.St.DB.Exec(`UPDATE test_job_items SET status='pending', started_at=NULL WHERE job_id=? AND status='running'`, jid)
	}
	res, err := s.St.DB.Exec(`DELETE FROM testers WHERE id=?`, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not delete tester")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "tester not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- job construction -------------------------------------------------------

func (s *Server) candidatesLiveAll() ([]testCandidate, error) {
	rows, err := s.St.DB.Query(`
		SELECT ms.id, ms.media_id, m.title, ms.provider_id, p.name, p.enabled,
		       ms.provider_item_id, i.active, ms.provider_stream_id, COALESCE(ps.active,0)
		FROM media_sources ms
		JOIN media_items m ON m.id=ms.media_id
		JOIN providers p ON p.id=ms.provider_id
		JOIN provider_items i ON i.id=ms.provider_item_id
		LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
		WHERE m.kind='live'
		ORDER BY ms.media_id, ms.priority, ms.id`)
	if err != nil {
		return nil, err
	}
	type row struct {
		msID, mediaID, providerID, itemID, streamID int64
		title, pname                                string
		enabled, itemActive, psActive               int
	}
	var raw []row
	for rows.Next() {
		var r row
		if rows.Scan(&r.msID, &r.mediaID, &r.title, &r.providerID, &r.pname, &r.enabled, &r.itemID, &r.itemActive, &r.streamID, &r.psActive) == nil {
			raw = append(raw, r)
		}
	}
	rows.Close()
	var out []testCandidate
	for _, r := range raw {
		if r.enabled != 1 || r.itemActive != 1 || r.streamID == 0 || r.psActive != 1 {
			continue
		}
		out = append(out, testCandidate{
			ProviderID: r.providerID, ProviderItemID: r.itemID, ProviderStreamID: r.streamID,
			MediaID: r.mediaID, MediaSourceID: r.msID, Title: r.title, ProviderName: r.pname, Kind: "live",
		})
	}
	return out, nil
}

type seriesEpisodePick struct {
	EpisodeID int64
	StreamID  int64
	Season    int
	Episode   int
}

func (s *Server) firstEpisodeStream(itemID int64) (*seriesEpisodePick, error) {
	var p seriesEpisodePick
	err := s.St.DB.QueryRow(`
		SELECT e.id, ps.id, e.season_num, e.episode_num
		FROM provider_episodes e
		JOIN provider_streams ps ON ps.provider_episode_id=e.id AND ps.active=1
		WHERE e.provider_item_id=? AND e.active=1
		ORDER BY e.season_num, e.episode_num, ps.id LIMIT 1`, itemID).Scan(&p.EpisodeID, &p.StreamID, &p.Season, &p.Episode)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &p, nil
}

// candidatesVODSample picks at most two curated movie/series sources per
// provider. VOD and series success is a provider-level property, so sampling
// avoids testing thousands of episodes when two are enough.
func (s *Server) candidatesVODSample() ([]testCandidate, error) {
	rows, err := s.St.DB.Query(`
		SELECT ms.id, ms.media_id, m.title, m.kind, ms.provider_id, p.name, p.enabled,
		       ms.provider_item_id, i.active, ms.provider_stream_id, COALESCE(ps.active,0)
		FROM media_sources ms
		JOIN media_items m ON m.id=ms.media_id
		JOIN providers p ON p.id=ms.provider_id
		JOIN provider_items i ON i.id=ms.provider_item_id
		LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
		WHERE m.kind IN ('movie','series')
		ORDER BY ms.provider_id, ms.media_id, ms.priority, ms.id`)
	if err != nil {
		return nil, err
	}
	type row struct {
		msID, mediaID, providerID, itemID, streamID int64
		mediaTitle, mediaKind, pname                string
		enabled, itemActive, psActive               int
	}
	var raw []row
	for rows.Next() {
		var r row
		if rows.Scan(&r.msID, &r.mediaID, &r.mediaTitle, &r.mediaKind, &r.providerID, &r.pname, &r.enabled, &r.itemID, &r.itemActive, &r.streamID, &r.psActive) == nil {
			raw = append(raw, r)
		}
	}
	rows.Close()

	perProvider := map[int64]int{}
	seenMedia := map[int64]map[int64]bool{}
	var out []testCandidate
	for _, r := range raw {
		if r.enabled != 1 || r.itemActive != 1 || perProvider[r.providerID] >= 2 {
			continue
		}
		if seenMedia[r.providerID] == nil {
			seenMedia[r.providerID] = map[int64]bool{}
		}
		if seenMedia[r.providerID][r.mediaID] {
			continue
		}
		cand := testCandidate{
			ProviderID: r.providerID, ProviderItemID: r.itemID, ProviderStreamID: r.streamID,
			MediaID: r.mediaID, MediaSourceID: r.msID, Title: r.mediaTitle, ProviderName: r.pname, Kind: r.mediaKind,
		}
		if r.mediaKind == "series" {
			ep, err := s.firstEpisodeStream(r.itemID)
			if err != nil || ep == nil {
				continue
			}
			cand.ProviderEpisodeID = ep.EpisodeID
			cand.ProviderStreamID = ep.StreamID
			cand.Title = fmt.Sprintf("%s · S%02dE%02d", r.mediaTitle, ep.Season, ep.Episode)
		} else {
			if r.streamID == 0 || r.psActive != 1 {
				continue
			}
		}
		out = append(out, cand)
		seenMedia[r.providerID][r.mediaID] = true
		perProvider[r.providerID]++
	}
	return out, nil
}

// candidatesProviderLive returns every active live channel stream in one
// provider catalog, whether or not it has been curated onto a shelf yet.
func (s *Server) candidatesProviderLive(providerID int64) ([]testCandidate, error) {
	p, err := loadProvider(s.St.DB, providerID)
	if err != nil {
		return nil, fmt.Errorf("provider not found")
	}
	if !p.Enabled {
		return nil, fmt.Errorf("provider %q is disabled", p.Name)
	}
	rows, err := s.St.DB.Query(`
		SELECT i.id, i.title, ps.id
		FROM provider_items i
		JOIN provider_streams ps ON ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1
		WHERE i.provider_id=? AND i.kind='live' AND i.active=1
		ORDER BY i.title COLLATE NOCASE, i.id, ps.id`, providerID)
	if err != nil {
		return nil, err
	}
	type raw struct {
		itemID, streamID int64
		title            string
	}
	var list []raw
	for rows.Next() {
		var r raw
		if rows.Scan(&r.itemID, &r.title, &r.streamID) == nil {
			list = append(list, r)
		}
	}
	rows.Close()
	out := make([]testCandidate, 0, len(list))
	for _, r := range list {
		out = append(out, testCandidate{ProviderID: providerID, ProviderItemID: r.itemID, ProviderStreamID: r.streamID, Title: r.title, ProviderName: p.Name, Kind: "live"})
	}
	return out, nil
}

// candidatesProviderSample picks at most two provider-catalog titles without
// requiring curation: one movie and one series when both exist, otherwise two
// from the available kind. Using import order avoids always sampling the first
// alphabetical title, which is not representative of the catalog.
func (s *Server) candidatesProviderSample(providerID int64) ([]testCandidate, error) {
	p, err := loadProvider(s.St.DB, providerID)
	if err != nil {
		return nil, fmt.Errorf("provider not found")
	}
	if !p.Enabled {
		return nil, fmt.Errorf("provider %q is disabled", p.Name)
	}
	var movies []testCandidate
	movRows, err := s.St.DB.Query(`
		SELECT i.id, i.title, ps.id
		FROM provider_items i
		JOIN provider_streams ps ON ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1
		WHERE i.provider_id=? AND i.kind='movie' AND i.active=1
		ORDER BY i.id, ps.id`, providerID)
	if err != nil {
		return nil, err
	}
	seenMovie := map[int64]bool{}
	for movRows.Next() {
		var itemID, streamID int64
		var title string
		if movRows.Scan(&itemID, &title, &streamID) != nil || seenMovie[itemID] {
			continue
		}
		seenMovie[itemID] = true
		movies = append(movies, testCandidate{ProviderID: providerID, ProviderItemID: itemID, ProviderStreamID: streamID, Title: title, ProviderName: p.Name, Kind: "movie"})
		if len(movies) >= 2 {
			break
		}
	}
	movRows.Close()

	var series []testCandidate
	serRows, err := s.St.DB.Query(`SELECT id, title FROM provider_items WHERE provider_id=? AND kind='series' AND active=1 ORDER BY id`, providerID)
	if err == nil {
		type ser struct {
			id    int64
			title string
		}
		var allSeries []ser
		for serRows.Next() {
			var r ser
			if serRows.Scan(&r.id, &r.title) == nil {
				allSeries = append(allSeries, r)
			}
		}
		serRows.Close()
		for _, sr := range allSeries {
			if len(series) >= 2 {
				break
			}
			ep, err := s.firstEpisodeStream(sr.id)
			if err != nil || ep == nil {
				continue
			}
			series = append(series, testCandidate{
				ProviderID: providerID, ProviderItemID: sr.id, ProviderEpisodeID: ep.EpisodeID, ProviderStreamID: ep.StreamID,
				Title: fmt.Sprintf("%s · S%02dE%02d", sr.title, ep.Season, ep.Episode), ProviderName: p.Name, Kind: "series",
			})
		}
	}

	out := make([]testCandidate, 0, 2)
	if len(movies) > 0 {
		out = append(out, movies[0])
	}
	if len(series) > 0 && len(out) < 2 {
		out = append(out, series[0])
	}
	if len(out) < 2 && len(movies) > 1 {
		out = append(out, movies[1])
	}
	if len(out) < 2 && len(series) > 1 {
		out = append(out, series[1])
	}
	return out, nil
}

// candidateForProviderItem tests one raw library/provider-catalog item. Series
// episodes are fetched lazily first if this provider needs a per-series call.
func (s *Server) candidateForProviderItem(ctx context.Context, itemID int64) (*testCandidate, error) {
	var providerID, streamID int64
	var providerName, kind, title string
	var itemActive, providerEnabled int
	err := s.St.DB.QueryRow(`
		SELECT i.provider_id, p.name, p.enabled, i.kind, i.title, i.active
		FROM provider_items i JOIN providers p ON p.id=i.provider_id WHERE i.id=?`, itemID).
		Scan(&providerID, &providerName, &providerEnabled, &kind, &title, &itemActive)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("library item not found")
		}
		return nil, err
	}
	if providerEnabled != 1 {
		return nil, fmt.Errorf("provider %q is disabled", providerName)
	}
	if itemActive != 1 {
		return nil, fmt.Errorf("this item is not active in the last import")
	}
	c := testCandidate{ProviderID: providerID, ProviderItemID: itemID, Title: title, ProviderName: providerName, Kind: kind}
	if kind == "series" {
		if err := s.ensureSeriesEpisodes(ctx, itemID, false); err != nil {
			return nil, fmt.Errorf("could not load episodes: %w", err)
		}
		ep, err := s.firstEpisodeStream(itemID)
		if err != nil {
			return nil, err
		}
		if ep == nil {
			return nil, fmt.Errorf("this series has no episode stream to test")
		}
		c.ProviderEpisodeID = ep.EpisodeID
		c.ProviderStreamID = ep.StreamID
		c.Title = fmt.Sprintf("%s · S%02dE%02d", title, ep.Season, ep.Episode)
		return &c, nil
	}
	err = s.St.DB.QueryRow(`SELECT id FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 AND active=1 ORDER BY id LIMIT 1`, itemID).Scan(&streamID)
	if err != nil {
		return nil, fmt.Errorf("this item has no active stream to test")
	}
	c.ProviderStreamID = streamID
	return &c, nil
}

func (s *Server) candidateForSource(sourceID int64) (*testCandidate, error) {
	var (
		c                                       testCandidate
		mediaTitle, mediaKind, pname, itemTitle string
		enabled, itemActive, psActive           int
		providerStreamID                        int64
	)
	err := s.St.DB.QueryRow(`
		SELECT ms.id, ms.media_id, m.title, m.kind, ms.provider_id, p.name, p.enabled,
		       ms.provider_item_id, i.title, i.active, ms.provider_stream_id, COALESCE(ps.active,0)
		FROM media_sources ms
		JOIN media_items m ON m.id=ms.media_id
		JOIN providers p ON p.id=ms.provider_id
		JOIN provider_items i ON i.id=ms.provider_item_id
		LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
		WHERE ms.id=?`, sourceID).
		Scan(&c.MediaSourceID, &c.MediaID, &mediaTitle, &mediaKind, &c.ProviderID, &pname, &enabled, &c.ProviderItemID, &itemTitle, &itemActive, &providerStreamID, &psActive)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("source not found")
		}
		return nil, err
	}
	if enabled != 1 {
		return nil, fmt.Errorf("provider %q is disabled", pname)
	}
	if itemActive != 1 {
		return nil, fmt.Errorf("provider item is missing from the last import")
	}
	c.Title = mediaTitle
	c.ProviderName = pname
	c.Kind = mediaKind
	if mediaKind == "series" {
		ep, err := s.firstEpisodeStream(c.ProviderItemID)
		if err != nil {
			return nil, err
		}
		if ep == nil {
			return nil, fmt.Errorf("this series source has no active episode stream")
		}
		c.ProviderEpisodeID = ep.EpisodeID
		c.ProviderStreamID = ep.StreamID
		c.Title = fmt.Sprintf("%s · S%02dE%02d", mediaTitle, ep.Season, ep.Episode)
		return &c, nil
	}
	if providerStreamID == 0 || psActive != 1 {
		return nil, fmt.Errorf("stream is missing from the last import")
	}
	c.ProviderStreamID = providerStreamID
	return &c, nil
}

func (s *Server) createTestJob(mode, scope, scopeRef string, cands []testCandidate) (int64, error) {
	if len(cands) == 0 {
		return 0, fmt.Errorf("no testable sources were found for this scope")
	}
	tx, err := s.St.DB.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	now := store.Now()
	res, err := tx.Exec(`INSERT INTO test_jobs(mode, scope, scope_ref, status, item_count, created_at) VALUES(?,?,?,'pending',?,?)`, mode, scope, scopeRef, len(cands), now)
	if err != nil {
		return 0, err
	}
	jobID, _ := res.LastInsertId()
	for i, c := range cands {
		if _, err := tx.Exec(`INSERT INTO test_job_items(job_id, position, provider_id, provider_item_id, provider_episode_id, provider_stream_id, media_id, media_source_id, title, provider_name, kind, status)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending')`,
			jobID, i, c.ProviderID, c.ProviderItemID, c.ProviderEpisodeID, c.ProviderStreamID, c.MediaID, c.MediaSourceID, c.Title, c.ProviderName, c.Kind); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return jobID, nil
}

// --- admin job endpoints ----------------------------------------------------

func (s *Server) handleCreateTestJob(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Mode           string `json:"mode"`
		Scope          string `json:"scope"`
		MediaSourceID  int64  `json:"media_source_id"`
		ProviderID     int64  `json:"provider_id"`
		ProviderItemID int64  `json:"provider_item_id"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if req.Mode != "quick" && req.Mode != "deep" {
		apiErr(w, http.StatusBadRequest, "mode must be quick or deep")
		return
	}
	var cands []testCandidate
	var err error
	scopeRef := ""
	switch req.Scope {
	case "live_all":
		cands, err = s.candidatesLiveAll()
	case "vod_sample":
		cands, err = s.candidatesVODSample()
	case "source":
		if req.MediaSourceID <= 0 {
			apiErr(w, http.StatusBadRequest, "media_source_id is required for scope=source")
			return
		}
		scopeRef = strconv.FormatInt(req.MediaSourceID, 10)
		var c *testCandidate
		c, err = s.candidateForSource(req.MediaSourceID)
		if err == nil && c != nil {
			cands = []testCandidate{*c}
		}
	case "provider_live":
		if req.ProviderID <= 0 {
			apiErr(w, http.StatusBadRequest, "provider_id is required for scope=provider_live")
			return
		}
		scopeRef = strconv.FormatInt(req.ProviderID, 10)
		cands, err = s.candidatesProviderLive(req.ProviderID)
	case "provider_sample":
		if req.ProviderID <= 0 {
			apiErr(w, http.StatusBadRequest, "provider_id is required for scope=provider_sample")
			return
		}
		scopeRef = strconv.FormatInt(req.ProviderID, 10)
		cands, err = s.candidatesProviderSample(req.ProviderID)
	case "provider_item":
		if req.ProviderItemID <= 0 {
			apiErr(w, http.StatusBadRequest, "provider_item_id is required for scope=provider_item")
			return
		}
		scopeRef = strconv.FormatInt(req.ProviderItemID, 10)
		var c *testCandidate
		c, err = s.candidateForProviderItem(r.Context(), req.ProviderItemID)
		if err == nil && c != nil {
			cands = []testCandidate{*c}
		}
	default:
		apiErr(w, http.StatusBadRequest, "scope must be live_all, vod_sample, source, provider_live, provider_sample or provider_item")
		return
	}
	if err != nil {
		apiErr(w, http.StatusBadRequest, "could not build test job: "+err.Error())
		return
	}
	if len(cands) == 0 {
		apiErr(w, http.StatusBadRequest, "no testable sources were found for this scope")
		return
	}
	jobID, err := s.createTestJob(req.Mode, req.Scope, scopeRef, cands)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create test job")
		return
	}
	detail, _ := s.loadTestJobDetail(jobID)
	writeJSON(w, http.StatusCreated, detail)
}

func (s *Server) loadTestJobSummaries(limit int) ([]testJobView, error) {
	if limit <= 0 || limit > 100 {
		limit = 20
	}
	rows, err := s.St.DB.Query(`
		SELECT j.id, j.mode, j.scope, j.scope_ref, j.status, j.item_count, j.created_at,
		       COALESCE(j.started_at,''), COALESCE(j.finished_at,''), COALESCE(t.name,'')
		FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id
		ORDER BY j.id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	var list []testJobView
	for rows.Next() {
		var j testJobView
		if rows.Scan(&j.ID, &j.Mode, &j.Scope, &j.ScopeRef, &j.Status, &j.ItemCount, &j.CreatedAt, &j.StartedAt, &j.FinishedAt, &j.TesterName) == nil {
			j.Counts = map[string]int{"pending": 0, "running": 0, "ok": 0, "slow": 0, "failed": 0}
			list = append(list, j)
		}
	}
	rows.Close()
	for i := range list {
		cRows, err := s.St.DB.Query(`SELECT status, COUNT(*) FROM test_job_items WHERE job_id=? GROUP BY status`, list[i].ID)
		if err == nil {
			for cRows.Next() {
				var st string
				var n int
				if cRows.Scan(&st, &n) == nil {
					list[i].Counts[st] = n
				}
			}
			cRows.Close()
		}
	}
	if list == nil {
		list = []testJobView{}
	}
	return list, nil
}

type testJobItemView struct {
	ID           int64  `json:"id"`
	Position     int    `json:"position"`
	Title        string `json:"title"`
	ProviderName string `json:"provider_name"`
	Kind         string `json:"kind"`
	Status       string `json:"status"`
	Result       any    `json:"result"`
	StartedAt    string `json:"started_at"`
	TestedAt     string `json:"tested_at"`
}

func (s *Server) loadTestJobDetail(jobID int64) (map[string]any, error) {
	var j testJobView
	err := s.St.DB.QueryRow(`
		SELECT j.id, j.mode, j.scope, j.scope_ref, j.status, j.item_count, j.created_at,
		       COALESCE(j.started_at,''), COALESCE(j.finished_at,''), COALESCE(t.name,'')
		FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id WHERE j.id=?`, jobID).
		Scan(&j.ID, &j.Mode, &j.Scope, &j.ScopeRef, &j.Status, &j.ItemCount, &j.CreatedAt, &j.StartedAt, &j.FinishedAt, &j.TesterName)
	if err != nil {
		return nil, err
	}
	j.Counts = map[string]int{"pending": 0, "running": 0, "ok": 0, "slow": 0, "failed": 0}
	rows, err := s.St.DB.Query(`SELECT id, position, title, provider_name, kind, status, result_json, COALESCE(started_at,''), COALESCE(tested_at,'') FROM test_job_items WHERE job_id=? ORDER BY position, id`, jobID)
	if err != nil {
		return nil, err
	}
	items := []testJobItemView{}
	for rows.Next() {
		var it testJobItemView
		var resultJSON string
		if rows.Scan(&it.ID, &it.Position, &it.Title, &it.ProviderName, &it.Kind, &it.Status, &resultJSON, &it.StartedAt, &it.TestedAt) == nil {
			j.Counts[it.Status]++
			if strings.TrimSpace(resultJSON) != "" {
				var parsed any
				if json.Unmarshal([]byte(resultJSON), &parsed) == nil {
					it.Result = parsed
				}
			}
			items = append(items, it)
		}
	}
	rows.Close()
	return map[string]any{"job": j, "items": items}, nil
}

func (s *Server) handleListTestJobs(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	list, err := s.loadTestJobSummaries(limit)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load test jobs")
		return
	}
	testers, _ := s.loadTesters()
	writeJSON(w, http.StatusOK, map[string]any{"jobs": list, "testers": testers})
}

func (s *Server) handleTestJobDetail(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid job id")
		return
	}
	detail, err := s.loadTestJobDetail(id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			apiErr(w, http.StatusNotFound, "test job not found")
			return
		}
		apiErr(w, http.StatusInternalServerError, "could not load test job")
		return
	}
	writeJSON(w, http.StatusOK, detail)
}

func (s *Server) handleCancelTestJob(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid job id")
		return
	}
	var status string
	if err := s.St.DB.QueryRow(`SELECT status FROM test_jobs WHERE id=?`, id).Scan(&status); err != nil {
		apiErr(w, http.StatusNotFound, "test job not found")
		return
	}
	if status == "done" {
		apiErr(w, http.StatusConflict, "test job is already finished")
		return
	}
	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE test_job_items SET status='failed', tested_at=?, result_json=? WHERE job_id=? AND status IN ('pending','running')`,
		now, jsonString(map[string]any{"error": "canceled by admin"}), id)
	_, _ = s.St.DB.Exec(`UPDATE test_jobs SET status='done', finished_at=?, tester_id=NULL WHERE id=?`, now, id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- tester job API ---------------------------------------------------------

func (s *Server) requeueStaleJobs() {
	cutoff := time.Now().UTC().Add(-2 * time.Minute).Format("2006-01-02T15:04:05.000Z")
	rows, err := s.St.DB.Query(`
		SELECT j.id FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id
		WHERE j.status='running' AND (j.tester_id IS NULL OR t.last_seen_at IS NULL OR t.last_seen_at < ?)`, cutoff)
	if err != nil {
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
	for _, id := range ids {
		_, _ = s.St.DB.Exec(`UPDATE test_jobs SET status='pending', tester_id=NULL, started_at=NULL WHERE id=? AND status='running'`, id)
		_, _ = s.St.DB.Exec(`UPDATE test_job_items SET status='pending', started_at=NULL WHERE job_id=? AND status='running'`, id)
	}
}

type claimedJob struct {
	ID    int64            `json:"id"`
	Mode  string           `json:"mode"`
	Items []claimedJobItem `json:"items"`
}

type claimedJobItem struct {
	ID           int64  `json:"id"`
	Position     int    `json:"position"`
	Title        string `json:"title"`
	ProviderName string `json:"provider_name"`
	Kind         string `json:"kind"`
}

func (s *Server) claimNextJob(testerID int64) (*claimedJob, error) {
	tx, err := s.St.DB.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var jobID int64
	err = tx.QueryRow(`SELECT id FROM test_jobs WHERE status='pending' ORDER BY id LIMIT 1`).Scan(&jobID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var mode string
	if err := tx.QueryRow(`SELECT mode FROM test_jobs WHERE id=?`, jobID).Scan(&mode); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE test_jobs SET status='running', tester_id=?, started_at=? WHERE id=? AND status='pending'`, testerID, store.Now(), jobID); err != nil {
		return nil, err
	}
	rows, err := tx.Query(`SELECT id, position, title, provider_name, kind FROM test_job_items WHERE job_id=? AND status IN ('pending','running') ORDER BY position, id`, jobID)
	if err != nil {
		return nil, err
	}
	job := &claimedJob{ID: jobID, Mode: mode}
	for rows.Next() {
		var it claimedJobItem
		if rows.Scan(&it.ID, &it.Position, &it.Title, &it.ProviderName, &it.Kind) == nil {
			job.Items = append(job.Items, it)
		}
	}
	rows.Close()
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	if job.Items == nil {
		job.Items = []claimedJobItem{}
	}
	return job, nil
}

func (s *Server) handleTesterHeartbeat(w http.ResponseWriter, r *http.Request) {
	t := testerFrom(r)
	var req struct {
		Info string `json:"info"`
	}
	_ = readJSON(r, &req)
	if len(req.Info) > 500 {
		req.Info = req.Info[:500]
	}
	_, _ = s.St.DB.Exec(`UPDATE testers SET last_seen_at=?, last_info=? WHERE id=?`, store.Now(), req.Info, t.ID)
	var pending int
	_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM test_jobs WHERE status='pending'`).Scan(&pending)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "pending_jobs": pending, "server_time": store.Now()})
}

func (s *Server) handleTesterClaim(w http.ResponseWriter, r *http.Request) {
	t := testerFrom(r)
	s.requeueStaleJobs()
	job, err := s.claimNextJob(t.ID)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not claim a job")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": job})
}

func (s *Server) testerJobItem(testerID, jobID, itemID int64) (mode, title, providerName string, err error) {
	err = s.St.DB.QueryRow(`
		SELECT j.mode, ti.title, ti.provider_name
		FROM test_job_items ti JOIN test_jobs j ON j.id=ti.job_id
		WHERE ti.id=? AND ti.job_id=? AND j.status='running' AND j.tester_id=?`, itemID, jobID, testerID).Scan(&mode, &title, &providerName)
	if errors.Is(err, sql.ErrNoRows) {
		err = fmt.Errorf("job item not found or job is not assigned to this tester")
	}
	return
}

func (s *Server) handleTesterResolve(w http.ResponseWriter, r *http.Request) {
	t := testerFrom(r)
	jobID, err1 := pathInt(r, "id")
	itemID, err2 := pathInt(r, "itemId")
	if err1 != nil || err2 != nil {
		apiErr(w, http.StatusBadRequest, "invalid ids")
		return
	}
	mode, title, pname, err := s.testerJobItem(t.ID, jobID, itemID)
	if err != nil {
		apiErr(w, http.StatusNotFound, err.Error())
		return
	}
	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE test_job_items SET status='running', started_at=COALESCE(started_at, ?) WHERE id=?`, now, itemID)
	var streamID int64
	if err := s.St.DB.QueryRow(`SELECT provider_stream_id FROM test_job_items WHERE id=?`, itemID).Scan(&streamID); err != nil {
		apiErr(w, http.StatusBadRequest, "test item has no stream")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 40*time.Second)
	defer cancel()
	info, err := s.resolveProviderStream(ctx, streamID)
	if err != nil {
		apiErr(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"url":           info.Stream.URL,
		"headers":       info.Stream.Headers,
		"mode":          mode,
		"title":         title,
		"provider_name": pname,
	})
}

func (s *Server) handleTesterResult(w http.ResponseWriter, r *http.Request) {
	t := testerFrom(r)
	jobID, err1 := pathInt(r, "id")
	itemID, err2 := pathInt(r, "itemId")
	if err1 != nil || err2 != nil {
		apiErr(w, http.StatusBadRequest, "invalid ids")
		return
	}
	if _, _, _, err := s.testerJobItem(t.ID, jobID, itemID); err != nil {
		apiErr(w, http.StatusNotFound, err.Error())
		return
	}
	var req struct {
		Status string         `json:"status"`
		Result map[string]any `json:"result"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if req.Status != "ok" && req.Status != "slow" && req.Status != "failed" {
		apiErr(w, http.StatusBadRequest, "status must be ok, slow or failed")
		return
	}
	resultJSON := jsonString(req.Result)
	if len(resultJSON) > 64*1024 {
		apiErr(w, http.StatusBadRequest, "result is too large")
		return
	}
	_, err := s.St.DB.Exec(`UPDATE test_job_items SET status=?, result_json=?, tested_at=? WHERE id=? AND job_id=?`, req.Status, resultJSON, store.Now(), itemID, jobID)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not save result")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTesterComplete(w http.ResponseWriter, r *http.Request) {
	t := testerFrom(r)
	jobID, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid job id")
		return
	}
	var jobStatus string
	var owner sql.NullInt64
	err = s.St.DB.QueryRow(`SELECT status, tester_id FROM test_jobs WHERE id=?`, jobID).Scan(&jobStatus, &owner)
	if err != nil || jobStatus != "running" || !owner.Valid || owner.Int64 != t.ID {
		apiErr(w, http.StatusConflict, "job is not running under this tester")
		return
	}
	now := store.Now()
	_, _ = s.St.DB.Exec(`UPDATE test_job_items SET status='failed', tested_at=?, result_json=? WHERE job_id=? AND status IN ('pending','running')`,
		now, jsonString(map[string]any{"error": "tester finished without reporting this item"}), jobID)
	_, _ = s.St.DB.Exec(`UPDATE test_jobs SET status='done', finished_at=? WHERE id=?`, now, jobID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
