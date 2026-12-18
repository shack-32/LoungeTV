package connectors

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchM3UArtworkFromXtreamAPI(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/player_api.php" {
			http.NotFound(w, r)
			return
		}
		switch r.URL.Query().Get("action") {
		case "get_live_streams":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"stream_id": 101, "name": "News One", "stream_icon": "/logos/news.png"},
			})
		case "get_vod_info":
			if r.URL.Query().Get("vod_id") != "555" {
				http.NotFound(w, r)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"info":       map[string]any{"movie_image": "https://img.test/poster.jpg", "backdrop_path": []any{"https://img.test/backdrop.jpg"}},
				"movie_data": map[string]any{"name": "Film"},
			})
		case "get_series":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"series_id": 9, "name": "Lockerbie: A Search for Truth", "cover": "https://img.test/series.jpg"},
			})
		default:
			http.Error(w, "unexpected action", http.StatusBadRequest)
		}
	}))
	defer srv.Close()

	cfg := map[string]any{"url": srv.URL + "/get.php?username=user&password=pass&type=m3u"}
	refs := []ArtworkRef{
		{ID: 1, Kind: "live", Title: "News One", StreamURL: srv.URL + "/live/user/pass/101.ts"},
		{ID: 2, Kind: "movie", Title: "Film", StreamURL: srv.URL + "/movie/user/pass/555.mkv"},
		{ID: 3, Kind: "series", Title: "EN - Lockerbie: A Search for Truth"},
	}
	got := FetchM3UArtwork(context.Background(), cfg, refs)
	if got[1].Logo != srv.URL+"/logos/news.png" {
		t.Errorf("live logo = %q", got[1].Logo)
	}
	if got[2].Poster != "https://img.test/poster.jpg" || got[2].Backdrop != "https://img.test/backdrop.jpg" {
		t.Errorf("movie art = %+v", got[2])
	}
	if got[3].Poster != "https://img.test/series.jpg" {
		t.Errorf("series art = %+v", got[3])
	}
}

func TestFetchM3UArtworkSkipsPlainPlaylist(t *testing.T) {
	got := FetchM3UArtwork(context.Background(), map[string]any{"url": "http://cdn.test/list.m3u8"}, []ArtworkRef{{ID: 1, Kind: "live", Title: "One"}})
	if len(got) != 0 {
		t.Fatalf("expected no artwork for plain playlist, got %+v", got)
	}
}
