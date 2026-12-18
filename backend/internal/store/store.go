// Package store owns the SQLite connection and the schema for Lounge TV.
package store

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// Store wraps the SQLite database. SQLite is deliberately the only stateful
// dependency in the backend: one file to back up, copy, or move.
type Store struct {
	DB *sql.DB
}

// Now returns the timestamp format used throughout the database and API.
// UTC with millisecond precision sorts correctly as text and is easy to parse.
func Now() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
}

// Open opens (and creates if needed) the SQLite database.
func Open(path string) (*Store, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return nil, fmt.Errorf("create database directory: %w", err)
	}
	slashPath := filepath.ToSlash(abs)
	if !strings.HasPrefix(slashPath, "/") {
		slashPath = "/" + slashPath
	}
	// Keep the pragma list unescaped: modernc's SQLite driver reads these as
	// query options, and parentheses are part of the value syntax.
	dsn := "file://" + slashPath + "?_pragma=busy_timeout(7000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=synchronous(NORMAL)"

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// A single writer removes SQLITE_BUSY surprises. All handlers are short;
	// provider imports and network work happen outside transactions.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &Store{DB: db}
	if err := s.migrate(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.DB.Close() }

func (s *Store) migrate() error {
	if _, err := s.DB.Exec(schema); err != nil {
		return fmt.Errorf("apply schema: %w", err)
	}
	for _, name := range []string{"Granny", "Me"} {
		if _, err := s.DB.Exec(`INSERT OR IGNORE INTO profiles(name, created_at) VALUES(?, ?)`, name, Now()); err != nil {
			return err
		}
	}
	if _, err := s.DB.Exec(`INSERT OR IGNORE INTO meta(key, value) VALUES('catalog_version', '0')`); err != nil {
		return err
	}
	return nil
}

// GetMeta reads a value from the meta table. Missing keys return "".
func (s *Store) GetMeta(key string) (string, error) {
	var v string
	err := s.DB.QueryRow(`SELECT value FROM meta WHERE key=?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return v, err
}

// BumpCatalogVersion increments the published catalog version and returns it.
func (s *Store) BumpCatalogVersion() (int64, error) {
	_, err := s.DB.Exec(`UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key='catalog_version'`)
	if err != nil {
		return 0, err
	}
	return s.CatalogVersion()
}

// CatalogVersion returns the current catalog version.
func (s *Store) CatalogVersion() (int64, error) {
	v, err := s.GetMeta("catalog_version")
	if err != nil {
		return 0, err
	}
	var n int64
	_, _ = fmt.Sscan(strings.TrimSpace(v), &n)
	return n, nil
}

const schema = `
CREATE TABLE IF NOT EXISTS meta (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
	id INTEGER PRIMARY KEY CHECK(id = 1),
	password_hash TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_sessions (
	token_hash TEXT PRIMARY KEY,
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL UNIQUE,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL DEFAULT '',
	kind TEXT NOT NULL DEFAULT 'tv',
	status TEXT NOT NULL DEFAULT 'pending',
	profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
	pairing_code TEXT UNIQUE,
	pairing_expires_at TEXT,
	pairing_secret_hash TEXT,
	token_hash TEXT UNIQUE,
	app_version TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	approved_at TEXT,
	last_seen_at TEXT,
	last_seen_ip TEXT NOT NULL DEFAULT '',
	playing_media_id INTEGER,
	playing_title TEXT NOT NULL DEFAULT '',
	playing_episode TEXT NOT NULL DEFAULT '',
	playing_kind TEXT NOT NULL DEFAULT '',
	playing_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_devices_secret ON devices(pairing_secret_hash);

CREATE TABLE IF NOT EXISTS providers (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL,
	kind TEXT NOT NULL CHECK(kind IN ('m3u','xtream','stalker')),
	config_json TEXT NOT NULL DEFAULT '{}',
	state_json TEXT NOT NULL DEFAULT '{}',
	enabled INTEGER NOT NULL DEFAULT 1,
	refresh_minutes INTEGER NOT NULL DEFAULT 0,
	last_import_at TEXT,
	last_import_status TEXT NOT NULL DEFAULT 'never',
	last_import_message TEXT NOT NULL DEFAULT '',
	last_import_counts TEXT NOT NULL DEFAULT '',
	import_started_at TEXT,
	epg_url TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_items (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
	remote_id TEXT NOT NULL,
	kind TEXT NOT NULL CHECK(kind IN ('live','movie','series')),
	title TEXT NOT NULL,
	category TEXT NOT NULL DEFAULT '',
	logo TEXT NOT NULL DEFAULT '',
	poster TEXT NOT NULL DEFAULT '',
	backdrop TEXT NOT NULL DEFAULT '',
	description TEXT NOT NULL DEFAULT '',
	year TEXT NOT NULL DEFAULT '',
	rating TEXT NOT NULL DEFAULT '',
	extra_json TEXT NOT NULL DEFAULT '{}',
	active INTEGER NOT NULL DEFAULT 1,
	episodes_fetched_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	UNIQUE(provider_id, kind, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_provider_items_lookup ON provider_items(provider_id, kind, active);
CREATE INDEX IF NOT EXISTS idx_provider_items_title ON provider_items(title);

CREATE TABLE IF NOT EXISTS provider_episodes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	provider_item_id INTEGER NOT NULL REFERENCES provider_items(id) ON DELETE CASCADE,
	remote_id TEXT NOT NULL,
	season_num INTEGER NOT NULL DEFAULT 1,
	episode_num INTEGER NOT NULL DEFAULT 0,
	title TEXT NOT NULL DEFAULT '',
	poster TEXT NOT NULL DEFAULT '',
	description TEXT NOT NULL DEFAULT '',
	extra_json TEXT NOT NULL DEFAULT '{}',
	active INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	UNIQUE(provider_item_id, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_provider_episodes_item ON provider_episodes(provider_item_id, active, season_num, episode_num);

CREATE TABLE IF NOT EXISTS provider_streams (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
	provider_item_id INTEGER NOT NULL REFERENCES provider_items(id) ON DELETE CASCADE,
	provider_episode_id INTEGER NOT NULL DEFAULT 0,
	remote_id TEXT NOT NULL,
	label TEXT NOT NULL DEFAULT '',
	direct_url TEXT NOT NULL DEFAULT '',
	headers_json TEXT NOT NULL DEFAULT '{}',
	extra_json TEXT NOT NULL DEFAULT '{}',
	active INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	UNIQUE(provider_item_id, provider_episode_id, remote_id)
);
CREATE INDEX IF NOT EXISTS idx_provider_streams_item ON provider_streams(provider_item_id, provider_episode_id, active);
CREATE INDEX IF NOT EXISTS idx_provider_streams_provider ON provider_streams(provider_id, active);

CREATE TABLE IF NOT EXISTS media_items (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	kind TEXT NOT NULL CHECK(kind IN ('live','movie','series')),
	title TEXT NOT NULL,
	artwork TEXT NOT NULL DEFAULT '',
	backdrop TEXT NOT NULL DEFAULT '',
	description TEXT NOT NULL DEFAULT '',
	year TEXT NOT NULL DEFAULT '',
	rating TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_sources (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
	provider_item_id INTEGER NOT NULL REFERENCES provider_items(id) ON DELETE CASCADE,
	provider_stream_id INTEGER NOT NULL DEFAULT 0,
	priority INTEGER NOT NULL DEFAULT 0,
	note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	UNIQUE(media_id, provider_item_id, provider_stream_id)
);
CREATE INDEX IF NOT EXISTS idx_media_sources_media ON media_sources(media_id, priority, id);
CREATE INDEX IF NOT EXISTS idx_media_sources_stream ON media_sources(provider_stream_id);

CREATE TABLE IF NOT EXISTS collections (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL,
	kind TEXT NOT NULL CHECK(kind IN ('live','movie','series')),
	position INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_entries (
	collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
	media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	position INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	PRIMARY KEY(collection_id, media_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_entries_media ON collection_entries(media_id);

CREATE TABLE IF NOT EXISTS favorites (
	profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
	media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY(profile_id, media_id)
);

CREATE TABLE IF NOT EXISTS watch_progress (
	profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
	media_id INTEGER NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	episode_key TEXT NOT NULL DEFAULT '',
	position_ms INTEGER NOT NULL DEFAULT 0,
	duration_ms INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL,
	PRIMARY KEY(profile_id, media_id, episode_key)
);
CREATE INDEX IF NOT EXISTS idx_progress_recent ON watch_progress(profile_id, updated_at);

CREATE TABLE IF NOT EXISTS playback_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	device_id INTEGER,
	profile_id INTEGER,
	media_id INTEGER,
	kind TEXT NOT NULL DEFAULT 'info',
	message TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS testers (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	name TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	last_seen_at TEXT,
	created_at TEXT NOT NULL,
	last_info TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS test_jobs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	mode TEXT NOT NULL CHECK(mode IN ('quick','deep')),
	scope TEXT NOT NULL,
	scope_ref TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','done')),
	tester_id INTEGER REFERENCES testers(id) ON DELETE SET NULL,
	item_count INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	started_at TEXT,
	finished_at TEXT
);

CREATE TABLE IF NOT EXISTS test_job_items (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	job_id INTEGER NOT NULL REFERENCES test_jobs(id) ON DELETE CASCADE,
	position INTEGER NOT NULL DEFAULT 0,
	provider_id INTEGER NOT NULL,
	provider_item_id INTEGER NOT NULL,
	provider_episode_id INTEGER NOT NULL DEFAULT 0,
	provider_stream_id INTEGER NOT NULL,
	media_id INTEGER NOT NULL DEFAULT 0,
	media_source_id INTEGER NOT NULL DEFAULT 0,
	title TEXT NOT NULL DEFAULT '',
	provider_name TEXT NOT NULL DEFAULT '',
	kind TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','ok','slow','failed')),
	result_json TEXT NOT NULL DEFAULT '',
	started_at TEXT,
	tested_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_test_job_items_job ON test_job_items(job_id, position);
CREATE INDEX IF NOT EXISTS idx_test_job_items_stream ON test_job_items(provider_stream_id, tested_at);
`
