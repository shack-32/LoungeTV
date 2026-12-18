package connectors

import (
	"context"
	"strings"
	"testing"
)

const samplePlaylist = `#EXTM3U
#EXTINF:-1 tvg-id="news" tvg-name="News One" tvg-logo="http://img/logo.png" group-title="News",News One
http://stream.test/live/news.m3u8
#EXTINF:-1 tvg-name="Cinema One (2024)" tvg-logo="http://img/p.jpg" group-title="Movies",Cinema One (2024)
http://stream.test/movie/one.mp4
#EXTINF:-1 tvg-name="Cinema Two (2023)" tvg-logo="http://img/p2.jpg" group-title="Movies",Cinema Two (2023)
#EXTVLCOPT:http-user-agent=SpecialPlayer/1.0
http://stream.test/movie/two.mkv
#EXTINF:-1 tvg-name="Night Garden S01E01" tvg-logo="http://img/s.jpg" group-title="Series",Night Garden S01E01
http://stream.test/series/ng1.mp4
#EXTINF:-1 tvg-name="Night Garden S01E02" tvg-logo="http://img/s.jpg" group-title="Series",Night Garden S01E02
http://stream.test/series/ng2.mp4
#EXTINF:-1 tvg-name="Night Garden S02E01" tvg-logo="http://img/s.jpg" group-title="Series",Night Garden S02E01
http://stream.test/series/ng3.mp4
#EXTINF:-1 tvg-name="Skip Me" group-title="Misc",No URL here
`

func TestParseM3UClassifiesAndGroups(t *testing.T) {
	items, err := parseM3U(context.Background(), strings.NewReader(samplePlaylist))
	if err != nil {
		t.Fatalf("parseM3U: %v", err)
	}
	if len(items) != 4 {
		t.Fatalf("want 4 items, got %d: %+v", len(items), items)
	}
	byTitle := map[string]ImportedItem{}
	for _, it := range items {
		byTitle[it.Title] = it
	}
	news, ok := byTitle["News One"]
	if !ok || news.Kind != "live" || len(news.Streams) != 1 {
		t.Fatalf("live item wrong: %+v", byTitle)
	}
	movies := 0
	var cinemaTwo ImportedItem
	for _, it := range items {
		if it.Kind == "movie" {
			movies++
			if it.Title == "Cinema Two" {
				cinemaTwo = it
			}
		}
	}
	if movies != 2 {
		t.Fatalf("want 2 movies, got %d", movies)
	}
	if cinemaTwo.Year != "2023" || len(cinemaTwo.Streams) != 1 || cinemaTwo.Streams[0].Headers["User-Agent"] != "SpecialPlayer/1.0" {
		t.Fatalf("movie metadata/headers wrong: %+v", cinemaTwo)
	}
	garden, ok := byTitle["Night Garden"]
	if !ok || garden.Kind != "series" || !garden.EpisodesInline || len(garden.Episodes) != 3 {
		t.Fatalf("series grouping wrong: %+v", garden)
	}
	if garden.Episodes[0].SeasonNum != 1 || garden.Episodes[0].EpisodeNum != 1 || garden.Episodes[2].SeasonNum != 2 {
		t.Fatalf("episode numbering wrong: %+v", garden.Episodes)
	}
}

func TestM3UResolveUsesStreamHeaders(t *testing.T) {
	c, _ := ForKind("m3u")
	got, err := c.Resolve(context.Background(), map[string]any{"user_agent": "PlaylistBot/1.0"}, nil, StreamRef{
		DirectURL: "http://stream.test/live/news.m3u8",
		Headers:   map[string]string{"Referer": "http://ref.test/"},
	})
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if got.URL != "http://stream.test/live/news.m3u8" {
		t.Fatalf("URL = %q", got.URL)
	}
	if got.Headers["User-Agent"] != "PlaylistBot/1.0" || got.Headers["Referer"] != "http://ref.test/" {
		t.Fatalf("headers = %+v", got.Headers)
	}
}

func TestStalkerLinkExtraction(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"ffmpeg http://portal.test/live/abc.m3u8?token=x", "http://portal.test/live/abc.m3u8?token=x"},
		{"ffrt http://localhost/ch/12345_", "http://portal.test:8080/ch/12345_"},
		{`"http://cdn.example/stream/1.m3u8"`, "http://cdn.example/stream/1.m3u8"},
		{"/rel/path/stream.m3u8", "http://portal.test:8080/rel/path/stream.m3u8"},
	}
	for _, tc := range cases {
		got, err := extractStalkerLink(tc.raw, "http://portal.test:8080")
		if err != nil || got != tc.want {
			t.Errorf("extractStalkerLink(%q) = %q, %v; want %q", tc.raw, got, err, tc.want)
		}
	}
}
