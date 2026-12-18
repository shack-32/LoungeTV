package store

import (
	"path/filepath"
	"testing"
)

func TestOpenMigratesAndSeeds(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "lounge.db")
	st, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer st.Close()

	var profiles int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM profiles`).Scan(&profiles); err != nil {
		t.Fatalf("count profiles: %v", err)
	}
	if profiles != 2 {
		t.Fatalf("want 2 seeded profiles, got %d", profiles)
	}
	v, err := st.BumpCatalogVersion()
	if err != nil || v != 1 {
		t.Fatalf("BumpCatalogVersion = %d, %v; want 1", v, err)
	}
	// Reopening the same file must keep data and not fail the migration.
	st2, err := Open(path)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	v2, err := st2.CatalogVersion()
	if err != nil || v2 != 1 {
		t.Fatalf("CatalogVersion after reopen = %d, %v; want 1", v2, err)
	}
}
