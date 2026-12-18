package connectors

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type m3uConnector struct{}

var (
	m3uAttrRe    = regexp.MustCompile(`([A-Za-z0-9_-]+)="([^"]*)"`)
	m3uYearRe    = regexp.MustCompile(`\((\d{4})\)|\s(\d{4})$`)
	m3uSxxEyyRe  = regexp.MustCompile(`(?i)^(.*?)[\s._-]+S(\d{1,2})[\s._-]*E(\d{1,3})(?:[\s._-]+(.*))?$`)
	m3uNxNRe     = regexp.MustCompile(`(?i)^(.*?)[\s._-]+(\d{1,2})x(\d{1,3})(?:[\s._-]+(.*))?$`)
	m3uExtRe     = regexp.MustCompile(`(?i)\.(mp4|mkv|avi|mov|webm|m4v|wmv|flv|mpg|mpeg)$`)
	m3uVodHints  = []string{"/movie/", "/movies/", "/vod/", "/film/", "/films/", "vod_", "movie_"}
	m3uVodGroups = []string{"movie", "movies", "vod", "film", "films", "cinema", "series"}
)

type m3uEntry struct {
	attrs      map[string]string
	title      string
	group      string
	url        string
	headers    map[string]string
	groupTitle string
}

// Import downloads and parses an M3U/M3U8 playlist. It treats VOD-looking URLs
// and SxxEyy titles as movies/series and everything else as live TV.
func (m3uConnector) Import(ctx context.Context, cfg map[string]any) ([]ImportedItem, map[string]any, error) {
	playlistURL := str(cfg, "url")
	if playlistURL == "" {
		return nil, nil, fmt.Errorf("M3U playlist URL is required")
	}
	if _, err := url.ParseRequestURI(playlistURL); err != nil {
		return nil, nil, fmt.Errorf("invalid M3U playlist URL: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, playlistURL, nil)
	if err != nil {
		return nil, nil, err
	}
	ua := firstNonEmpty(str(cfg, "user_agent"), "VLC/3.0.20 LibVLC/3.0.20")
	req.Header.Set("User-Agent", ua)
	if ref := str(cfg, "referer"); ref != "" {
		req.Header.Set("Referer", ref)
	}
	client := &http.Client{Timeout: 90 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, fmt.Errorf("download M3U: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, nil, fmt.Errorf("download M3U: HTTP %d", resp.StatusCode)
	}

	items, err := parseM3U(ctx, io.LimitReader(resp.Body, 128<<20))
	if err != nil {
		return nil, nil, err
	}
	for i := range items {
		items[i].Logo = resolveMediaURL(playlistURL, items[i].Logo)
		items[i].Poster = resolveMediaURL(playlistURL, items[i].Poster)
		items[i].Backdrop = resolveMediaURL(playlistURL, items[i].Backdrop)
		for j := range items[i].Episodes {
			items[i].Episodes[j].Poster = resolveMediaURL(playlistURL, items[i].Episodes[j].Poster)
		}
	}
	return items, map[string]any{}, nil
}

func parseM3U(ctx context.Context, r io.Reader) ([]ImportedItem, error) {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 0, 256*1024), 4*1024*1024)

	var order []string
	items := map[string]*ImportedItem{}
	pending := &m3uEntry{attrs: map[string]string{}}
	lineNo := 0

	clean := func(s string) string {
		return strings.TrimSpace(strings.TrimPrefix(s, "\ufeff"))
	}

	for scanner.Scan() {
		lineNo++
		if lineNo%500 == 0 {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			default:
			}
		}
		line := clean(scanner.Text())
		if line == "" {
			continue
		}
		switch {
		case strings.HasPrefix(line, "#EXTINF:"):
			pending = &m3uEntry{attrs: map[string]string{}}
			parseExtInf(strings.TrimPrefix(line, "#EXTINF:"), pending)
		case strings.HasPrefix(line, "#EXTGRP:"):
			pending.group = clean(strings.TrimPrefix(line, "#EXTGRP:"))
		case strings.HasPrefix(line, "#EXTVLCOPT:"):
			if pending.headers == nil {
				pending.headers = map[string]string{}
			}
			opt := strings.TrimSpace(strings.TrimPrefix(line, "#EXTVLCOPT:"))
			if k, v, ok := strings.Cut(opt, "="); ok {
				switch strings.ToLower(strings.TrimSpace(k)) {
				case "http-user-agent":
					pending.headers["User-Agent"] = strings.TrimSpace(v)
				case "http-referrer":
					pending.headers["Referer"] = strings.TrimSpace(v)
				}
			}
		case strings.HasPrefix(line, "#"):
			continue
		default:
			if !strings.HasPrefix(line, "#") && (strings.Contains(line, "://") || strings.HasPrefix(line, "/")) {
				pending.url = line
				addM3UEntry(items, &order, pending)
				pending = &m3uEntry{attrs: map[string]string{}}
			}
		}
	}
	if err := scanner.Err(); err != nil {
		return nil, fmt.Errorf("read M3U: %w", err)
	}
	out := make([]ImportedItem, 0, len(order))
	for _, key := range order {
		out = append(out, *items[key])
	}
	return out, nil
}

func parseExtInf(raw string, e *m3uEntry) {
	// Attributes live before the first comma that is outside double quotes.
	inQuote := false
	comma := -1
	for i, r := range raw {
		if r == '"' {
			inQuote = !inQuote
			continue
		}
		if r == ',' && !inQuote {
			comma = i
			break
		}
	}
	head := raw
	if comma >= 0 {
		head = raw[:comma]
		e.title = strings.TrimSpace(strings.TrimLeft(raw[comma+1:], " "))
	}
	if e.title == "" {
		e.title = "Unknown title"
	}
	for _, m := range m3uAttrRe.FindAllStringSubmatch(head, -1) {
		e.attrs[strings.ToLower(m[1])] = strings.TrimSpace(m[2])
	}
	e.groupTitle = firstNonEmpty(e.attrs["group-title"], e.attrs["group"], e.attrs["group_title"])
}

func addM3UEntry(items map[string]*ImportedItem, order *[]string, e *m3uEntry) {
	title := firstNonEmpty(e.attrs["tvg-name"], e.title)
	logo := firstNonEmpty(e.attrs["tvg-logo"], e.attrs["logo"])
	group := firstNonEmpty(e.groupTitle, e.group, e.attrs["category"])

	lowerURL := strings.ToLower(e.url)
	lowerTitle := strings.ToLower(title)
	lowerGroup := strings.ToLower(group)
	uPath := ""
	if u, err := url.Parse(e.url); err == nil {
		uPath = strings.ToLower(u.Path)
	}
	ext := strings.ToLower(strings.TrimPrefix(path.Ext(uPath), "."))
	isMovieExt := ext == "mp4" || ext == "mkv" || ext == "avi" || ext == "mov" || ext == "webm" || ext == "m4v" || ext == "wmv" || ext == "flv"
	vhint := false
	for _, h := range m3uVodHints {
		if strings.Contains(lowerURL, h) || strings.Contains(uPath, h) || strings.Contains(lowerTitle, h) {
			vhint = true
			break
		}
	}
	groupVod := false
	for _, h := range m3uVodGroups {
		if strings.Contains(lowerGroup, h) {
			groupVod = true
			break
		}
	}
	// MPEG-TS live channels are usually .ts; never treat .ts/.m3u8 as movies.
	isVOD := isMovieExt || (vhint && ext != "m3u8" && ext != "ts") || (groupVod && ext != "m3u8" && ext != "ts")

	headers := cloneHeaders(e.headers)
	stream := ImportedStream{
		RemoteID:  "m3u:" + hashID(e.url)[:16],
		Label:     "Playlist",
		DirectURL: e.url,
		Headers:   headers,
	}

	if isVOD {
		if seriesTitle, season, episode, epTitle, ok := matchSeriesTitle(title); ok {
			baseKey := strings.ToLower(strings.TrimSpace(seriesTitle))
			seriesKey := "series|" + baseKey + "|" + lowerGroup
			remoteID := "m3u-series:" + hashID(baseKey, lowerGroup)[:16]
			parent, exists := items[remoteID]
			if !exists {
				parent = &ImportedItem{
					RemoteID:       remoteID,
					Kind:           "series",
					Title:          seriesTitle,
					Category:       group,
					Poster:         logo,
					Logo:           logo,
					Extra:          map[string]any{"series_key": seriesKey, "source": "m3u"},
					EpisodesInline: true,
				}
				items[remoteID] = parent
				*order = append(*order, remoteID)
			}
			if parent.Poster == "" {
				parent.Poster = logo
			}
			epName := strings.TrimSpace(epTitle)
			if epName == "" {
				epName = fmt.Sprintf("Episode %d", episode)
			}
			parent.Episodes = append(parent.Episodes, ImportedEpisode{
				RemoteID:   "ep:" + hashID(e.url)[:16],
				SeasonNum:  season,
				EpisodeNum: episode,
				Title:      epName,
				Poster:     logo,
				Extra:      map[string]any{"source": "m3u"},
				Streams:    []ImportedStream{stream},
			})
			return
		}

		movieTitle, year := splitYear(title)
		remoteID := "m3u:" + hashID(e.url)[:16]
		if _, exists := items[remoteID]; exists {
			return
		}
		items[remoteID] = &ImportedItem{
			RemoteID:    remoteID,
			Kind:        "movie",
			Title:       movieTitle,
			Category:    group,
			Logo:        logo,
			Poster:      logo,
			Year:        year,
			Description: "",
			Extra:       map[string]any{"source": "m3u"},
			Streams:     []ImportedStream{stream},
		}
		*order = append(*order, remoteID)
		return
	}

	remoteID := "m3u:" + hashID(e.url)[:16]
	if _, exists := items[remoteID]; exists {
		return
	}
	items[remoteID] = &ImportedItem{
		RemoteID: remoteID,
		Kind:     "live",
		Title:    title,
		Category: group,
		Logo:     logo,
		Extra:    map[string]any{"source": "m3u", "stream_key": "live|" + strings.ToLower(title)},
		Streams:  []ImportedStream{stream},
	}
	*order = append(*order, remoteID)
}

func matchSeriesTitle(title string) (series string, season, episode int, epTitle string, ok bool) {
	for _, re := range []*regexp.Regexp{m3uSxxEyyRe, m3uNxNRe} {
		if m := re.FindStringSubmatch(title); m != nil {
			s, _ := strconv.Atoi(m[2])
			e, _ := strconv.Atoi(m[3])
			series = strings.TrimSpace(strings.TrimRight(m[1], " ._-"))
			if series == "" {
				continue
			}
			epTitle = strings.TrimSpace(m[4])
			return series, s, e, epTitle, true
		}
	}
	return "", 0, 0, "", false
}

func splitYear(title string) (string, string) {
	if m := m3uYearRe.FindStringSubmatch(title); m != nil {
		year := firstNonEmpty(m[1], m[2])
		return strings.TrimSpace(strings.TrimSuffix(title, m[0])), year
	}
	return strings.TrimSpace(m3uExtRe.ReplaceAllString(title, "")), ""
}

func (m3uConnector) FetchSeriesEpisodes(context.Context, map[string]any, map[string]any, ProviderItemRef) ([]ImportedEpisode, error) {
	return nil, fmt.Errorf("M3U episodes are imported with the playlist")
}

func (m3uConnector) Resolve(_ context.Context, cfg, _ map[string]any, ref StreamRef) (ResolvedStream, error) {
	if ref.DirectURL == "" {
		return ResolvedStream{}, fmt.Errorf("M3U stream has no URL")
	}
	headers := cloneHeaders(ref.Headers)
	addIfMissing(headers, "User-Agent", firstNonEmpty(str(cfg, "user_agent"), "VLC/3.0.20 LibVLC/3.0.20"))
	addIfMissing(headers, "Referer", str(cfg, "referer"))
	return ResolvedStream{URL: ref.DirectURL, Headers: headers}, nil
}

// m3uSummary is used only in tests and diagnostics.
func m3uSummary(items []ImportedItem) string {
	counts := map[string]int{}
	for _, it := range items {
		counts[it.Kind]++
	}
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s=%d", k, counts[k]))
	}
	return strings.Join(parts, " ")
}
