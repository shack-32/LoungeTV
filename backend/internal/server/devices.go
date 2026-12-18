package server

import (
	"crypto/rand"
	"database/sql"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"time"

	"loungetv/internal/store"
)

const pairingAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func newPairingCode() (string, error) {
	b := make([]byte, 6)
	max := big.NewInt(int64(len(pairingAlphabet)))
	for i := range b {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		b[i] = pairingAlphabet[n.Int64()]
	}
	return string(b), nil
}

func (s *Server) handlePairStart(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name       string `json:"name"`
		Kind       string `json:"kind"`
		AppVersion string `json:"app_version"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Kind = strings.ToLower(strings.TrimSpace(req.Kind))
	if req.Kind != "tv" && req.Kind != "phone" {
		req.Kind = "phone"
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		if req.Kind == "tv" {
			req.Name = "TV"
		} else {
			req.Name = "Android device"
		}
	}
	if len(req.Name) > 80 {
		req.Name = req.Name[:80]
	}
	if len(req.AppVersion) > 40 {
		req.AppVersion = req.AppVersion[:40]
	}
	secret, err := randomToken(32)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create pairing")
		return
	}

	// Drop stale pending requests so the codes and rows do not accumulate.
	_, _ = s.St.DB.Exec(`DELETE FROM devices WHERE status='pending' AND pairing_expires_at < ?`, store.Now())

	now := time.Now().UTC()
	expires := now.Add(pairingTTL).Format("2006-01-02T15:04:05.000Z")
	var id int64
	code := ""
	for attempt := 0; attempt < 8; attempt++ {
		code, err = newPairingCode()
		if err != nil {
			apiErr(w, http.StatusInternalServerError, "could not create pairing code")
			return
		}
		res, err := s.St.DB.Exec(`INSERT INTO devices(name, kind, status, pairing_code, pairing_expires_at, pairing_secret_hash, app_version, created_at) VALUES(?,?,?,?,?,?,?,?)`,
			req.Name, req.Kind, "pending", code, expires, hashToken(secret), req.AppVersion, now.Format("2006-01-02T15:04:05.000Z"))
		if err == nil {
			id, _ = res.LastInsertId()
			break
		}
		if !strings.Contains(strings.ToLower(err.Error()), "unique") {
			apiErr(w, http.StatusInternalServerError, "could not create pairing")
			return
		}
		id = 0
	}
	if id == 0 {
		apiErr(w, http.StatusInternalServerError, "could not allocate a pairing code")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"code":        code,
		"poll_token":  secret,
		"expires_at":  expires,
		"server_time": store.Now(),
		"device_id":   id,
	})
}

func (s *Server) handlePairStatus(w http.ResponseWriter, r *http.Request) {
	secret := strings.TrimSpace(r.URL.Query().Get("token"))
	if secret == "" {
		apiErr(w, http.StatusBadRequest, "token is required")
		return
	}
	var id int64
	var status, name, kind string
	var profileID sql.NullInt64
	var expires sql.NullString
	err := s.St.DB.QueryRow(`SELECT id, status, profile_id, pairing_expires_at, name, kind FROM devices WHERE pairing_secret_hash=?`, hashToken(secret)).Scan(&id, &status, &profileID, &expires, &name, &kind)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeJSON(w, http.StatusOK, map[string]any{"status": "claimed"})
			return
		}
		apiErr(w, http.StatusInternalServerError, "database unavailable")
		return
	}
	if status == "pending" {
		if expires.Valid && parseTime(expires.String).Before(time.Now().UTC()) {
			writeJSON(w, http.StatusOK, map[string]any{"status": "expired"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"status": "pending", "expires_at": expires.String})
		return
	}
	if status != "approved" || !profileID.Valid {
		writeJSON(w, http.StatusOK, map[string]any{"status": status})
		return
	}

	// Approval happened. Mint the long-lived device token exactly once.
	token, err := randomToken(32)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not create device token")
		return
	}
	now := store.Now()
	res, err := s.St.DB.Exec(`UPDATE devices SET token_hash=?, pairing_secret_hash=NULL, last_seen_at=?, approved_at=COALESCE(approved_at,?) WHERE id=? AND pairing_secret_hash=?`,
		hashToken(token), now, now, id, hashToken(secret))
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not activate device")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"status": "claimed"})
		return
	}
	var profileName string
	_ = s.St.DB.QueryRow(`SELECT name FROM profiles WHERE id=?`, profileID.Int64).Scan(&profileName)
	ver, _ := s.St.CatalogVersion()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":  "approved",
		"token":   token,
		"device":  map[string]any{"id": id, "name": name, "kind": kind},
		"profile": map[string]any{"id": profileID.Int64, "name": profileName},
		"version": ver,
	})
}

type adminDeviceView struct {
	ID             int64  `json:"id"`
	Name           string `json:"name"`
	Kind           string `json:"kind"`
	Status         string `json:"status"`
	ProfileID      int64  `json:"profile_id"`
	ProfileName    string `json:"profile_name"`
	PairingCode    string `json:"pairing_code"`
	PairingExpires string `json:"pairing_expires_at"`
	CreatedAt      string `json:"created_at"`
	ApprovedAt     string `json:"approved_at"`
	LastSeenAt     string `json:"last_seen_at"`
	LastSeenIP     string `json:"last_seen_ip"`
	AppVersion     string `json:"app_version"`
	Online         bool   `json:"online"`
	PlayingTitle   string `json:"playing_title"`
	PlayingKind    string `json:"playing_kind"`
	PlayingEpisode string `json:"playing_episode"`
	PlayingAt      string `json:"playing_at"`
}

func (s *Server) loadAdminDevices(includeRevoked bool) ([]adminDeviceView, error) {
	query := `SELECT d.id, d.name, d.kind, d.status, COALESCE(d.profile_id,0), COALESCE(p.name,''),
		CASE WHEN d.status='pending' THEN COALESCE(d.pairing_code,'') ELSE '' END,
		COALESCE(d.pairing_expires_at,''), d.created_at, COALESCE(d.approved_at,''), COALESCE(d.last_seen_at,''),
		d.last_seen_ip, d.app_version, COALESCE(d.playing_title,''), COALESCE(d.playing_kind,''), COALESCE(d.playing_episode,''), COALESCE(d.playing_at,'')
		FROM devices d LEFT JOIN profiles p ON p.id=d.profile_id`
	if !includeRevoked {
		query += ` WHERE d.status IN ('pending','approved')`
	}
	query += ` ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, d.id DESC LIMIT 100`
	rows, err := s.St.DB.Query(query)
	if err != nil {
		return nil, err
	}
	var list []adminDeviceView
	onlineCutoff := time.Now().UTC().Add(-3 * time.Minute).Format("2006-01-02T15:04:05.000Z")
	for rows.Next() {
		var v adminDeviceView
		if err := rows.Scan(&v.ID, &v.Name, &v.Kind, &v.Status, &v.ProfileID, &v.ProfileName, &v.PairingCode, &v.PairingExpires, &v.CreatedAt, &v.ApprovedAt, &v.LastSeenAt, &v.LastSeenIP, &v.AppVersion, &v.PlayingTitle, &v.PlayingKind, &v.PlayingEpisode, &v.PlayingAt); err == nil {
			v.Online = v.LastSeenAt > onlineCutoff
			if v.PlayingAt != "" {
				if playingCutoff := time.Now().UTC().Add(-2 * time.Minute).Format("2006-01-02T15:04:05.000Z"); v.PlayingAt < playingCutoff {
					v.PlayingTitle = ""
					v.PlayingKind = ""
					v.PlayingEpisode = ""
					v.PlayingAt = ""
				}
			}
			list = append(list, v)
		}
	}
	rows.Close()
	if list == nil {
		list = []adminDeviceView{}
	}
	return list, nil
}

func (s *Server) handleAdminDevices(w http.ResponseWriter, r *http.Request) {
	list, err := s.loadAdminDevices(true)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not load devices")
		return
	}
	rows, err := s.St.DB.Query(`SELECT id, name FROM profiles ORDER BY id`)
	profiles := []map[string]any{}
	if err == nil {
		for rows.Next() {
			var id int64
			var name string
			if rows.Scan(&id, &name) == nil {
				profiles = append(profiles, map[string]any{"id": id, "name": name})
			}
		}
		rows.Close()
	}
	writeJSON(w, http.StatusOK, map[string]any{"devices": list, "profiles": profiles})
}

func (s *Server) handleApproveDevice(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid device id")
		return
	}
	var req struct {
		ProfileID int64 `json:"profile_id"`
	}
	if err := readJSON(r, &req); err != nil || req.ProfileID <= 0 {
		apiErr(w, http.StatusBadRequest, "profile_id is required")
		return
	}
	var profileName string
	if err := s.St.DB.QueryRow(`SELECT name FROM profiles WHERE id=?`, req.ProfileID).Scan(&profileName); err != nil {
		apiErr(w, http.StatusBadRequest, "profile not found")
		return
	}
	var status string
	if err := s.St.DB.QueryRow(`SELECT status FROM devices WHERE id=?`, id).Scan(&status); err != nil {
		apiErr(w, http.StatusNotFound, "device not found")
		return
	}
	if status != "pending" {
		apiErr(w, http.StatusConflict, "this device is not waiting for approval")
		return
	}
	_, err = s.St.DB.Exec(`UPDATE devices SET status='approved', profile_id=?, approved_at=?, pairing_code=NULL, pairing_expires_at=NULL WHERE id=? AND status='pending'`, req.ProfileID, store.Now(), id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not approve device")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDenyDevice(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid device id")
		return
	}
	var status string
	if err := s.St.DB.QueryRow(`SELECT status FROM devices WHERE id=?`, id).Scan(&status); err != nil {
		apiErr(w, http.StatusNotFound, "device not found")
		return
	}
	if status != "pending" {
		apiErr(w, http.StatusConflict, "only pending pairing requests can be denied")
		return
	}
	_, _ = s.St.DB.Exec(`UPDATE devices SET status='revoked', pairing_code=NULL, pairing_expires_at=NULL, pairing_secret_hash=NULL WHERE id=?`, id)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRevokeDevice(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid device id")
		return
	}
	res, err := s.St.DB.Exec(`UPDATE devices SET status='revoked', token_hash=NULL, pairing_code=NULL, pairing_expires_at=NULL, pairing_secret_hash=NULL, playing_media_id=NULL, playing_title='', playing_at=NULL WHERE id=?`, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not revoke device")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "device not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleUpdateDevice(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid device id")
		return
	}
	var req struct {
		Name      string `json:"name"`
		ProfileID int64  `json:"profile_id"`
	}
	if err := readJSON(r, &req); err != nil {
		apiErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len(req.Name) > 80 {
		apiErr(w, http.StatusBadRequest, "device name is required (max 80 characters)")
		return
	}
	var exists int
	if err := s.St.DB.QueryRow(`SELECT 1 FROM profiles WHERE id=?`, req.ProfileID).Scan(&exists); err != nil {
		apiErr(w, http.StatusBadRequest, "profile not found")
		return
	}
	res, err := s.St.DB.Exec(`UPDATE devices SET name=?, profile_id=? WHERE id=? AND status='approved'`, req.Name, req.ProfileID, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not update device")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "approved device not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDeleteDevice(w http.ResponseWriter, r *http.Request) {
	id, err := pathInt(r, "id")
	if err != nil {
		apiErr(w, http.StatusBadRequest, "invalid device id")
		return
	}
	res, err := s.St.DB.Exec(`DELETE FROM devices WHERE id=?`, id)
	if err != nil {
		apiErr(w, http.StatusInternalServerError, "could not delete device")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		apiErr(w, http.StatusNotFound, "device not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
