// Package server contains the HTTP API, admin SPA host, importer, and tester
// coordination for Lounge TV.
package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"loungetv/internal/store"
)

//go:embed static/*
var staticFiles embed.FS

const (
	adminCookieName = "lounge_admin"
	adminSessionTTL = 30 * 24 * time.Hour
	pairingTTL      = 10 * time.Minute
	maxJSONBody     = 4 << 20
)

// Server is the Lounge TV control plane.
type Server struct {
	St   *store.Store
	Log  *slog.Logger
	http *http.Client

	importMu sync.Mutex
	imports  map[int64]bool

	artworkMu      sync.Mutex
	artworkRunning bool
	artworkDirty   bool

	limitMu      sync.Mutex
	loginFails   map[string][]time.Time
	setupChecked bool
}

// New constructs a Server.
func New(st *store.Store, logger *slog.Logger) *Server {
	if logger == nil {
		logger = slog.Default()
	}
	s := &Server{
		St:         st,
		Log:        logger,
		http:       &http.Client{Timeout: 30 * time.Second},
		imports:    map[int64]bool{},
		loginFails: map[string][]time.Time{},
	}
	// An import that was mid-flight during a restart cannot still be running.
	_, _ = st.DB.Exec(`UPDATE providers SET last_import_status='error', last_import_message='Import interrupted by server restart', import_started_at=NULL WHERE last_import_status='running'`)
	return s
}

// Handler builds the complete HTTP handler.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Public admin endpoints.
	mux.HandleFunc("GET /api/admin/status", s.handleAdminStatus)
	mux.HandleFunc("POST /api/admin/setup", s.handleAdminSetup)
	mux.HandleFunc("POST /api/admin/login", s.handleAdminLogin)
	mux.HandleFunc("POST /api/admin/logout", s.handleAdminLogout)

	// Protected admin API.
	adminMux := http.NewServeMux()
	s.registerAdminRoutes(adminMux)
	mux.Handle("/api/admin/", s.adminAuth(s.requireAdminHeader(adminMux)))

	// Public pairing endpoints.
	mux.HandleFunc("POST /api/app/pair/start", s.handlePairStart)
	mux.HandleFunc("GET /api/app/pair/status", s.handlePairStatus)

	// Protected device API.
	appMux := http.NewServeMux()
	s.registerAppRoutes(appMux)
	mux.Handle("/api/app/", s.appAuth(appMux))

	// Local tester API (tester token).
	testerMux := http.NewServeMux()
	s.registerTesterRoutes(testerMux)
	mux.Handle("/api/tester/", s.testerAuth(testerMux))

	// Admin SPA and static files.
	indexHTML, _ := staticFiles.ReadFile("static/index.html")
	mux.HandleFunc("GET /admin", serveAdminIndex(indexHTML))
	mux.HandleFunc("GET /admin/", serveAdminIndex(indexHTML))
	sub, err := fs.Sub(staticFiles, "static")
	if err == nil {
		fileServer := http.FileServer(http.FS(sub))
		mux.Handle("GET /static/", http.StripPrefix("/static/", noCacheStatic(fileServer)))
	}
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "time": store.Now()})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, "/admin", http.StatusFound)
	})

	return s.accessLog(mux)
}

func serveAdminIndex(index []byte) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(index)
	}
}

func noCacheStatic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) accessLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		if strings.HasPrefix(r.URL.Path, "/static/") {
			return
		}
		s.Log.Debug("http", "method", r.Method, "path", r.URL.Path, "dur", time.Since(start).Round(time.Millisecond).String(), "remote", clientIP(r))
	})
}

// --- small HTTP helpers ----------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func apiErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

func readJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, maxJSONBody))
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return fmt.Errorf("empty request body")
		}
		return err
	}
	return nil
}

func pathInt(r *http.Request, name string) (int64, error) {
	v := r.PathValue(name)
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid %s", name)
	}
	return n, nil
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func hashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if first := strings.TrimSpace(strings.Split(xff, ",")[0]); first != "" {
			return first
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func isSecureRequest(r *http.Request) bool {
	if r.TLS != nil {
		return true
	}
	return strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func parseTime(v string) time.Time {
	t, _ := time.Parse("2006-01-02T15:04:05.000Z", v)
	if t.IsZero() {
		t, _ = time.Parse(time.RFC3339Nano, v)
	}
	return t
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

func jsonString(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "{}"
	}
	return string(b)
}

func decodeJSONMap(raw string) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	_ = dec.Decode(&out)
	if out == nil {
		out = map[string]any{}
	}
	return out
}

func decodeJSONMapBytes(raw []byte) map[string]any {
	out := map[string]any{}
	if len(raw) == 0 {
		return out
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	_ = dec.Decode(&out)
	if out == nil {
		out = map[string]any{}
	}
	return out
}

func decodeStringMap(raw string) map[string]string {
	out := map[string]string{}
	if strings.TrimSpace(raw) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	if out == nil {
		out = map[string]string{}
	}
	return out
}

func sqlNullInt(v int64) any {
	if v == 0 {
		return nil
	}
	return v
}

func placeholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// --- admin auth ------------------------------------------------------------

func (s *Server) adminAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(adminCookieName)
		if err != nil || c.Value == "" {
			apiErr(w, http.StatusUnauthorized, "admin login required")
			return
		}
		var expires string
		err = s.St.DB.QueryRow(`SELECT expires_at FROM admin_sessions WHERE token_hash=?`, hashToken(c.Value)).Scan(&expires)
		if err != nil || parseTime(expires).Before(time.Now().UTC()) {
			apiErr(w, http.StatusUnauthorized, "admin session expired")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requireAdminHeader(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("X-Lounge-Admin") != "1" {
			apiErr(w, http.StatusForbidden, "missing admin request header")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// TooManyLoginAttempts returns true when this IP has failed login too often.
func (s *Server) tooManyLoginAttempts(ip string) bool {
	s.limitMu.Lock()
	defer s.limitMu.Unlock()
	cutoff := time.Now().Add(-2 * time.Minute)
	var keep []time.Time
	for _, t := range s.loginFails[ip] {
		if t.After(cutoff) {
			keep = append(keep, t)
		}
	}
	s.loginFails[ip] = keep
	return len(keep) >= 8
}

func (s *Server) noteLoginFailure(ip string) {
	s.limitMu.Lock()
	defer s.limitMu.Unlock()
	s.loginFails[ip] = append(s.loginFails[ip], time.Now())
}

func (s *Server) clearLoginFailures(ip string) {
	s.limitMu.Lock()
	defer s.limitMu.Unlock()
	delete(s.loginFails, ip)
}

func (s *Server) createAdminSession(w http.ResponseWriter, r *http.Request) error {
	token, err := randomToken(32)
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	_, err = s.St.DB.Exec(`INSERT INTO admin_sessions(token_hash, created_at, expires_at) VALUES(?,?,?)`,
		hashToken(token), store.Now(), now.Add(adminSessionTTL).Format("2006-01-02T15:04:05.000Z"))
	if err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     adminCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isSecureRequest(r),
		MaxAge:   int(adminSessionTTL / time.Second),
	})
	// Sweep stale sessions opportunistically.
	_, _ = s.St.DB.Exec(`DELETE FROM admin_sessions WHERE expires_at < ?`, store.Now())
	return nil
}

// --- device and tester auth ------------------------------------------------

type deviceCtx struct {
	ID        int64
	ProfileID int64
	Name      string
	Kind      string
}

type ctxKey string

const deviceCtxKey ctxKey = "device"

func (s *Server) appAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := bearerToken(r)
		if token == "" {
			apiErr(w, http.StatusUnauthorized, "device token required")
			return
		}
		var d deviceCtx
		err := s.St.DB.QueryRow(`SELECT id, COALESCE(profile_id, 0), name, kind FROM devices WHERE token_hash=? AND status='approved'`, hashToken(token)).Scan(&d.ID, &d.ProfileID, &d.Name, &d.Kind)
		if err != nil {
			apiErr(w, http.StatusUnauthorized, "unknown or revoked device")
			return
		}
		if d.ProfileID == 0 {
			apiErr(w, http.StatusForbidden, "device has no profile")
			return
		}
		_, _ = s.St.DB.Exec(`UPDATE devices SET last_seen_at=?, last_seen_ip=?, app_version=CASE WHEN ?<>'' THEN ? ELSE app_version END WHERE id=?`,
			store.Now(), clientIP(r), r.Header.Get("X-App-Version"), r.Header.Get("X-App-Version"), d.ID)
		r = r.WithContext(contextWithDevice(r, d))
		next.ServeHTTP(w, r)
	})
}

func contextWithDevice(r *http.Request, d deviceCtx) context.Context {
	return context.WithValue(r.Context(), deviceCtxKey, d)
}

func deviceFrom(r *http.Request) deviceCtx {
	d, _ := r.Context().Value(deviceCtxKey).(deviceCtx)
	return d
}

type testerCtx struct {
	ID   int64
	Name string
}

const testerCtxKey ctxKey = "tester"

func (s *Server) testerAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := bearerToken(r)
		if token == "" {
			apiErr(w, http.StatusUnauthorized, "tester token required")
			return
		}
		var t testerCtx
		err := s.St.DB.QueryRow(`SELECT id, name FROM testers WHERE token_hash=?`, hashToken(token)).Scan(&t.ID, &t.Name)
		if err != nil {
			apiErr(w, http.StatusUnauthorized, "unknown tester token")
			return
		}
		_, _ = s.St.DB.Exec(`UPDATE testers SET last_seen_at=? WHERE id=?`, store.Now(), t.ID)
		r = r.WithContext(context.WithValue(r.Context(), testerCtxKey, t))
		next.ServeHTTP(w, r)
	})
}

func testerFrom(r *http.Request) testerCtx {
	t, _ := r.Context().Value(testerCtxKey).(testerCtx)
	return t
}

func bearerToken(r *http.Request) string {
	h := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(h) > 7 && strings.EqualFold(h[:7], "Bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

// openSQLite is a tiny helper for callers that only need a DB handle, such as tests.
func openSQLite(path string) (*sql.DB, error) {
	st, err := store.Open(path)
	if err != nil {
		return nil, err
	}
	return st.DB, nil
}
