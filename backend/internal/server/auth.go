package server

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"loungetv/internal/store"
)

func (s *Server) adminExists() (bool, error) {
	var n int
	err := s.St.DB.QueryRow(`SELECT COUNT(*) FROM admins`).Scan(&n)
	return n > 0, err
}

func (s *Server) adminAuthenticated(r *http.Request) bool {
	c, err := r.Cookie(adminCookieName)
	if err != nil || c.Value == "" {
		return false
	}
	var expires string
	err = s.St.DB.QueryRow(`SELECT expires_at FROM admin_sessions WHERE token_hash=?`, hashToken(c.Value)).Scan(&expires)
	return err == nil && parseTime(expires).After(time.Now().UTC())
}

// SeedAdmin creates the single admin account when it does not exist yet. It is
// called with LOUNGE_ADMIN_PASSWORD on first boot.
func (s *Server) SeedAdmin(password string) error {
	exists, err := s.adminExists()
	if err != nil {
		return err
	}
	if exists {
		return nil
	}
	if len(password) < 8 {
		return errors.New("LOUNGE_ADMIN_PASSWORD must be at least 8 characters")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	_, err = s.St.DB.Exec(`INSERT INTO admins(id, password_hash, created_at) VALUES(1, ?, ?)`, string(hash), store.Now())
	return err
}

func (s *Server) handleAdminStatus(w http.ResponseWriter, r *http.Request) {
	exists, err := s.adminExists()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	ver, _ := s.St.CatalogVersion()
	writeJSON(w, http.StatusOK, map[string]any{
		"app":           "Lounge TV",
		"needs_setup":   !exists,
		"authenticated": exists && s.adminAuthenticated(r),
		"version":       ver,
	})
}

func requireAdminHeader(w http.ResponseWriter, r *http.Request) bool {
	if r.Header.Get("X-Lounge-Admin") != "1" {
		apiErr(w, http.StatusForbidden, "missing admin request header")
		return false
	}
	return true
}

func (s *Server) handleAdminSetup(w http.ResponseWriter, r *http.Request) {
	if !requireAdminHeader(w, r) {
		return
	}
	exists, err := s.adminExists()
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	if exists {
		apiErr(w, http.StatusConflict, "admin is already set up; sign in instead")
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	if len(req.Password) < 8 {
		apiErr(w, http.StatusBadRequest, "password must be at least 8 characters")
		return
	}
	if len(req.Password) > 200 {
		apiErr(w, http.StatusBadRequest, "password is too long")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not hash password")
		return
	}
	_, err = s.St.DB.Exec(`INSERT INTO admins(id, password_hash, created_at) VALUES(1, ?, ?)`, string(hash), store.Now())
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create admin")
		return
	}
	if err := s.createAdminSession(w, r); err != nil {
		apiErr(w, http.StatusInternalServerError, "admin created but session failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAdminLogin(w http.ResponseWriter, r *http.Request) {
	if !requireAdminHeader(w, r) {
		return
	}
	ip := clientIP(r)
	if s.tooManyLoginAttempts(ip) {
		apiErr(w, http.StatusTooManyRequests, "too many attempts; wait a couple of minutes")
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	var hash string
	err := s.St.DB.QueryRow(`SELECT password_hash FROM admins WHERE id=1`).Scan(&hash)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			apiErr(w, http.StatusConflict, "admin is not set up yet")
			return
		}
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	if bcrypt.CompareHashAndPassword([]byte(hash), []byte(req.Password)) != nil {
		s.noteLoginFailure(ip)
		apiErr(w, http.StatusUnauthorized, "incorrect password")
		return
	}
	s.clearLoginFailures(ip)
	if err := s.createAdminSession(w, r); err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAdminLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(adminCookieName); err == nil && c.Value != "" {
		_, _ = s.St.DB.Exec(`DELETE FROM admin_sessions WHERE token_hash=?`, hashToken(c.Value))
	}
	http.SetCookie(w, &http.Cookie{
		Name:     adminCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isSecureRequest(r),
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// handleDashboard returns a compact operations snapshot for the admin home.
func (s *Server) handleDashboard(w http.ResponseWriter, r *http.Request) {
	now := time.Now().UTC()
	onlineCutoff := now.Add(-3 * time.Minute).Format("2006-01-02T15:04:05.000Z")
	testerCutoff := now.Add(-90 * time.Second).Format("2006-01-02T15:04:05.000Z")

	ver, _ := s.St.CatalogVersion()
	count := func(q string, args ...any) int {
		var n int
		_ = s.St.DB.QueryRow(q, args...).Scan(&n)
		return n
	}

	dash := map[string]any{
		"app":             "Lounge TV",
		"version":         ver,
		"providers":       count(`SELECT COUNT(*) FROM providers`),
		"collections":     count(`SELECT COUNT(*) FROM collections`),
		"media":           count(`SELECT COUNT(*) FROM media_items`),
		"devices":         count(`SELECT COUNT(*) FROM devices WHERE status='approved'`),
		"pending_devices": count(`SELECT COUNT(*) FROM devices WHERE status='pending' AND pairing_expires_at > ?`, store.Now()),
		"online_devices":  count(`SELECT COUNT(*) FROM devices WHERE status='approved' AND last_seen_at > ?`, onlineCutoff),
		"testers_total":   count(`SELECT COUNT(*) FROM testers`),
		"testers_online":  count(`SELECT COUNT(*) FROM testers WHERE last_seen_at > ?`, testerCutoff),
	}

	// Latest test status per provider stream.
	testSummary := map[string]int{"ok": 0, "slow": 0, "failed": 0, "pending": 0}
	rows, err := s.St.DB.Query(`
		SELECT t.status, COUNT(*) FROM test_job_items t
		WHERE t.tested_at IS NOT NULL AND t.id = (
			SELECT t2.id FROM test_job_items t2
			WHERE t2.provider_stream_id = t.provider_stream_id AND t2.tested_at IS NOT NULL
			ORDER BY t2.id DESC LIMIT 1
		) GROUP BY t.status`)
	if err == nil {
		for rows.Next() {
			var st string
			var n int
			if rows.Scan(&st, &n) == nil {
				testSummary[st] = n
			}
		}
		rows.Close()
	}
	dash["tests"] = testSummary

	type providerRow struct {
		ID                int64  `json:"id"`
		Name              string `json:"name"`
		Kind              string `json:"kind"`
		Enabled           bool   `json:"enabled"`
		LastImportStatus  string `json:"last_import_status"`
		LastImportAt      string `json:"last_import_at"`
		LastImportMessage string `json:"last_import_message"`
	}
	var providers []providerRow
	if pr, err := s.St.DB.Query(`SELECT id, name, kind, enabled, last_import_status, COALESCE(last_import_at,''), last_import_message FROM providers ORDER BY id`); err == nil {
		for pr.Next() {
			var p providerRow
			var en int
			if pr.Scan(&p.ID, &p.Name, &p.Kind, &en, &p.LastImportStatus, &p.LastImportAt, &p.LastImportMessage) == nil {
				p.Enabled = en == 1
				providers = append(providers, p)
			}
		}
		pr.Close()
	}
	if providers == nil {
		providers = []providerRow{}
	}
	dash["providers_status"] = providers

	type eventRow struct {
		ID        int64  `json:"id"`
		Device    string `json:"device"`
		Message   string `json:"message"`
		Kind      string `json:"kind"`
		CreatedAt string `json:"created_at"`
	}
	var events []eventRow
	if er, err := s.St.DB.Query(`
		SELECT e.id, COALESCE(d.name,''), e.message, e.kind, e.created_at
		FROM playback_events e LEFT JOIN devices d ON d.id = e.device_id
		ORDER BY e.id DESC LIMIT 15`); err == nil {
		for er.Next() {
			var e eventRow
			if er.Scan(&e.ID, &e.Device, &e.Message, &e.Kind, &e.CreatedAt) == nil {
				events = append(events, e)
			}
		}
		er.Close()
	}
	if events == nil {
		events = []eventRow{}
	}
	dash["recent_events"] = events

	// Device rows include whether the TV is currently reporting playback.
	type deviceRow struct {
		ID           int64  `json:"id"`
		Name         string `json:"name"`
		Kind         string `json:"kind"`
		Profile      string `json:"profile"`
		Status       string `json:"status"`
		LastSeenAt   string `json:"last_seen_at"`
		Online       bool   `json:"online"`
		PlayingTitle string `json:"playing_title"`
		PlayingKind  string `json:"playing_kind"`
		PlayingAt    string `json:"playing_at"`
		PairingCode  string `json:"pairing_code"`
	}
	var devices []deviceRow
	if dr, err := s.St.DB.Query(`
		SELECT d.id, d.name, d.kind, COALESCE(p.name,''), d.status, COALESCE(d.last_seen_at,''),
		       COALESCE(d.playing_title,''), COALESCE(d.playing_kind,''), COALESCE(d.playing_at,''),
		       CASE WHEN d.status='pending' THEN COALESCE(d.pairing_code,'') ELSE '' END
		FROM devices d LEFT JOIN profiles p ON p.id = d.profile_id
		WHERE d.status IN ('approved','pending')
		ORDER BY CASE WHEN d.status='pending' THEN 0 ELSE 1 END, d.id DESC LIMIT 30`); err == nil {
		for dr.Next() {
			var d deviceRow
			if dr.Scan(&d.ID, &d.Name, &d.Kind, &d.Profile, &d.Status, &d.LastSeenAt, &d.PlayingTitle, &d.PlayingKind, &d.PlayingAt, &d.PairingCode) == nil {
				d.Online = d.LastSeenAt > onlineCutoff
				devices = append(devices, d)
			}
		}
		dr.Close()
	}
	if devices == nil {
		devices = []deviceRow{}
	}
	dash["devices_status"] = devices

	dash["server_time"] = store.Now()
	writeJSON(w, http.StatusOK, dash)
}

// Optional helper kept for small ad-hoc checks in development.
func normalizeNewlines(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
}
