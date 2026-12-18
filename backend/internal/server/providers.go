package server

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"loungetv/internal/store"
)

const secretMask = "••••••"

var stalkerMACRe = regexp.MustCompile(`^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$`)

type providerView struct {
	ID                int64          `json:"id"`
	Name              string         `json:"name"`
	Kind              string         `json:"kind"`
	Config            map[string]any `json:"config"`
	Enabled           bool           `json:"enabled"`
	RefreshMinutes    int            `json:"refresh_minutes"`
	LastImportAt      string         `json:"last_import_at"`
	LastImportStatus  string         `json:"last_import_status"`
	LastImportMessage string         `json:"last_import_message"`
	LastImportCounts  map[string]int `json:"last_import_counts"`
	ImportStartedAt   string         `json:"import_started_at"`
	Importing         bool           `json:"importing"`
	LiveCount         int            `json:"live_count"`
	MovieCount        int            `json:"movie_count"`
	SeriesCount       int            `json:"series_count"`
	EpisodeCount      int            `json:"episode_count"`
	CreatedAt         string         `json:"created_at"`
}

func maskConfig(kind string, cfg map[string]any) map[string]any {
	out := make(map[string]any, len(cfg))
	for k, v := range cfg {
		out[k] = v
	}
	if kind == "xtream" || kind == "stalker" {
		if pwd, _ := out["password"].(string); pwd != "" {
			out["password"] = secretMask
		}
	}
	return out
}

func validateProvider(kind string, cfg map[string]any) error {
	strVal := func(k string) string {
		v, _ := cfg[k].(string)
		return strings.TrimSpace(v)
	}
	switch kind {
	case "m3u":
		if strVal("url") == "" {
			return errors.New("M3U playlist URL is required")
		}
		if !strings.HasPrefix(strVal("url"), "http://") && !strings.HasPrefix(strVal("url"), "https://") {
			return errors.New("M3U playlist URL must start with http:// or https://")
		}
	case "xtream":
		if strVal("server") == "" {
			return errors.New("Xtream server URL is required")
		}
		if strVal("username") == "" {
			return errors.New("Xtream username is required")
		}
		if strVal("password") == "" {
			return errors.New("Xtream password is required")
		}
	case "stalker":
		if strVal("portal") == "" {
			return errors.New("Stalker portal URL is required")
		}
		if !strings.HasPrefix(strVal("portal"), "http://") && !strings.HasPrefix(strVal("portal"), "https://") {
			return errors.New("Stalker portal URL must start with http:// or https://")
		}
		if !stalkerMACRe.MatchString(strVal("mac")) {
			return errors.New("Stalker MAC must look like 00:1A:79:12:34:56")
		}
	default:
		return fmt.Errorf("unknown provider kind %q", kind)
	}
	return nil
}

func (s *Server) providerViewByID(id int64) (*providerView, error) {
	var p providerView
	var cfgJSON, stateJSON, countsJSON string
	var enabled int
	err := s.St.DB.QueryRow(`SELECT id, name, kind, config_json, state_json, enabled, refresh_minutes,
		COALESCE(last_import_at,''), last_import_status, last_import_message, last_import_counts,
		COALESCE(import_started_at,''), created_at FROM providers WHERE id=?`, id).
		Scan(&p.ID, &p.Name, &p.Kind, &cfgJSON, &stateJSON, &enabled, &p.RefreshMinutes, &p.LastImportAt, &p.LastImportStatus, &p.LastImportMessage, &countsJSON, &p.ImportStartedAt, &p.CreatedAt)
	if err != nil {
		return nil, err
	}
	_ = stateJSON
	p.Enabled = enabled == 1
	p.Config = maskConfig(p.Kind, decodeJSONMap(cfgJSON))
	p.LastImportCounts = map[string]int{}
	if strings.TrimSpace(countsJSON) != "" {
		_ = json.Unmarshal([]byte(countsJSON), &p.LastImportCounts)
	}
	p.Importing = s.isImporting(p.ID)
	_ = s.St.DB.QueryRow(`SELECT
		COALESCE(SUM(CASE WHEN kind='live' AND active=1 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN kind='movie' AND active=1 THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN kind='series' AND active=1 THEN 1 ELSE 0 END),0)
		FROM provider_items WHERE provider_id=?`, id).Scan(&p.LiveCount, &p.MovieCount, &p.SeriesCount)
	_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM provider_episodes e JOIN provider_items i ON i.id=e.provider_item_id WHERE i.provider_id=? AND e.active=1`, id).Scan(&p.EpisodeCount)
	return &p, nil
}

func (s *Server) handleListProviders(w http.ResponseWriter, r *http.Request) {
	rows, err := s.St.DB.Query(`SELECT id FROM providers ORDER BY id`)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load providers")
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
	out := make([]*providerView, 0, len(ids))
	for _, id := range ids {
		if v, err := s.providerViewByID(id); err == nil {
			out = append(out, v)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"providers": out})
}

func (s *Server) handleCreateProvider(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name           string         `json:"name"`
		Kind           string         `json:"kind"`
		Config         map[string]any `json:"config"`
		RefreshMinutes int            `json:"refresh_minutes"`
		Enabled        *bool          `json:"enabled"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		apiErr(w, http.StatusBadRequest, "provider name is required")
		return
	}
	if req.Config == nil {
		req.Config = map[string]any{}
	}
	// Trim string config values for consistency.
	for k, v := range req.Config {
		if s, ok := v.(string); ok {
			req.Config[k] = strings.TrimSpace(s)
		}
	}
	if req.Kind == "stalker" {
		if mac, _ := req.Config["mac"].(string); mac != "" {
			req.Config["mac"] = strings.ToUpper(strings.TrimSpace(mac))
		}
	}
	if err := validateProvider(req.Kind, req.Config); err != nil {
		apiErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.RefreshMinutes < 0 {
		req.RefreshMinutes = 0
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	now := store.Now()
	res, err := s.St.DB.Exec(`INSERT INTO providers(name, kind, config_json, state_json, enabled, refresh_minutes, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)`,
		req.Name, req.Kind, jsonString(req.Config), "{}", boolInt(enabled), req.RefreshMinutes, now, now)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create provider")
		return
	}
	id, _ := res.LastInsertId()
	v, _ := s.providerViewByID(id)
	writeJSON(w, http.StatusCreated, v)
}

func (s *Server) handleUpdateProvider(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid provider id")
		return
	}
	if s.isImporting(id) {
		apiErr(w, http.StatusConflict, "provider is importing; wait for it to finish")
		return
	}
	old, err := loadProvider(s.St.DB, id)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			apiErr(w, http.StatusNotFound, "provider not found")
			return
		}
		apiErr(w, http.StatusInternalServerError, "could not load provider")
		return
	}
	var req struct {
		Name           string         `json:"name"`
		Config         map[string]any `json:"config"`
		RefreshMinutes int            `json:"refresh_minutes"`
		Enabled        *bool          `json:"enabled"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		apiErr(w, http.StatusBadRequest, "provider name is required")
		return
	}
	oldCfg := decodeJSONMap(old.ConfigJSON)
	if req.Config == nil {
		req.Config = oldCfg
	}
	for k, v := range req.Config {
		if s, ok := v.(string); ok {
			req.Config[k] = strings.TrimSpace(s)
		}
	}
	// Keep existing secrets when the browser submits the masked placeholder.
	if oldPwd, _ := oldCfg["password"].(string); oldPwd != "" {
		if np, _ := req.Config["password"].(string); np == secretMask {
			req.Config["password"] = oldPwd
		}
	}
	if old.Kind == "stalker" {
		if mac, _ := req.Config["mac"].(string); mac != "" {
			req.Config["mac"] = strings.ToUpper(strings.TrimSpace(mac))
		}
	}
	if err := validateProvider(old.Kind, req.Config); err != nil {
		apiErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.RefreshMinutes < 0 {
		req.RefreshMinutes = 0
	}
	enabled := old.Enabled
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	// State (discovered Stalker endpoint, etc.) is reset when config changes so
	// the next import rediscovers it cleanly.
	newCfgJSON := jsonString(req.Config)
	now := store.Now()
	_, err = s.St.DB.Exec(`UPDATE providers SET name=?, config_json=?, state_json='{}', enabled=?, refresh_minutes=?, updated_at=? WHERE id=?`,
		req.Name, newCfgJSON, boolInt(enabled), req.RefreshMinutes, now, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not update provider")
		return
	}
	v, _ := s.providerViewByID(id)
	writeJSON(w, http.StatusOK, v)
}

func (s *Server) handleDeleteProvider(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid provider id")
		return
	}
	if s.isImporting(id) {
		apiErr(w, http.StatusConflict, "provider is importing; wait for it to finish")
		return
	}
	var used int
	_ = s.St.DB.QueryRow(`SELECT COUNT(*) FROM media_sources WHERE provider_id=?`, id).Scan(&used)
	if used > 0 {
		apiErr(w, http.StatusConflict, fmt.Sprintf("provider is used by %d curated source(s); remove those sources first", used))
		return
	}
	res, err := s.St.DB.Exec(`DELETE FROM providers WHERE id=?`, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not delete provider")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "provider not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleImportProvider(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid provider id")
		return
	}
	started, err := s.beginImport(id)
	if err != nil {
		status := http.StatusInternalServerError
		if strings.Contains(err.Error(), "not found") {
			status = http.StatusNotFound
		}
		apiErr(w, status, err.Error())
		return
	}
	v, _ := s.providerViewByID(id)
	writeJSON(w, http.StatusAccepted, map[string]any{"started": started, "provider": v})
}

func (s *Server) handleProviderImportStatus(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid provider id")
		return
	}
	v, err := s.providerViewByID(id)
	if err != nil {
		apiErr(w, http.StatusNotFound, "provider not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": v})
}
