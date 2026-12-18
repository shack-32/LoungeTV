package connectors

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

type xtreamConnector struct{}

type xtreamClient struct {
	base string
	user string
	pass string
	http *http.Client
	cfg  map[string]any
}

func normalizeXtreamBase(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "http://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil {
		return strings.TrimRight(raw, "/")
	}
	u.RawQuery = ""
	u.Fragment = ""
	p := strings.TrimRight(u.Path, "/")
	p = strings.TrimSuffix(p, "/player_api.php")
	u.Path = strings.TrimRight(p, "/")
	return strings.TrimRight(u.String(), "/")
}

func newXtreamClient(cfg map[string]any) (*xtreamClient, error) {
	base := normalizeXtreamBase(firstNonEmpty(str(cfg, "server"), str(cfg, "url")))
	user, pass := str(cfg, "username"), str(cfg, "password")
	if base == "" || user == "" {
		return nil, fmt.Errorf("Xtream server and username are required")
	}
	return &xtreamClient{
		base: base,
		user: user,
		pass: pass,
		cfg:  cfg,
		http: &http.Client{Timeout: 45 * time.Second},
	}, nil
}

func (c *xtreamClient) get(ctx context.Context, action string, extra url.Values) (any, error) {
	u, err := url.Parse(c.base + "/player_api.php")
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("username", c.user)
	q.Set("password", c.pass)
	if action != "" {
		q.Set("action", action)
	}
	for k, vals := range extra {
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	u.RawQuery = q.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json,text/plain,*/*")
	req.Header.Set("User-Agent", firstNonEmpty(str(c.cfg, "user_agent"), "LoungeTV/1.0"))
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("Xtream API %s: %w", action, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("Xtream API %s: HTTP %d", action, resp.StatusCode)
	}
	dec := json.NewDecoder(strings.NewReader(string(body)))
	dec.UseNumber()
	var out any
	if err := dec.Decode(&out); err != nil {
		snippet := strings.TrimSpace(string(body))
		if len(snippet) > 160 {
			snippet = snippet[:160] + "…"
		}
		return nil, fmt.Errorf("Xtream API %s returned non-JSON: %s", action, snippet)
	}
	return out, nil
}

func (c *xtreamClient) checkAuth(ctx context.Context) error {
	v, err := c.get(ctx, "", nil)
	if err != nil {
		return err
	}
	if m, ok := v.(map[string]any); ok {
		if ui, ok := m["user_info"].(map[string]any); ok {
			if auth, ok := ui["auth"]; ok && str(ui, "auth") != "1" && str(ui, "auth") != "true" {
				_ = auth
				return fmt.Errorf("Xtream authentication failed: check server, username and password")
			}
		}
	}
	return nil
}

func (c *xtreamClient) list(ctx context.Context, action string) ([]map[string]any, error) {
	v, err := c.get(ctx, action, nil)
	if err != nil {
		return nil, err
	}
	arr, ok := v.([]any)
	if !ok {
		if m, ok := v.(map[string]any); ok {
			// Some panels return {"error": "..."} or the user_info block for bad credentials.
			if ui, ok := m["user_info"].(map[string]any); ok && str(ui, "auth") != "1" {
				return nil, fmt.Errorf("Xtream authentication failed")
			}
			if e := str(m, "error"); e != "" {
				return nil, fmt.Errorf("Xtream API %s: %s", action, e)
			}
		}
		return nil, fmt.Errorf("Xtream API %s: expected a list", action)
	}
	out := make([]map[string]any, 0, len(arr))
	for _, el := range arr {
		if m, ok := el.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out, nil
}

func (c *xtreamClient) categories(ctx context.Context, action string) map[string]string {
	out := map[string]string{}
	rows, err := c.list(ctx, action)
	if err != nil {
		return out
	}
	for _, m := range rows {
		id := str(m, "category_id")
		if id == "" {
			id = str(m, "id")
		}
		if id != "" {
			out[id] = firstNonEmpty(str(m, "category_name"), str(m, "name"))
		}
	}
	return out
}

func (c *xtreamClient) liveURL(id string) string {
	return fmt.Sprintf("%s/live/%s/%s/%s.m3u8", c.base, url.PathEscape(c.user), url.PathEscape(c.pass), url.PathEscape(id))
}

func (c *xtreamClient) movieURL(id, ext string) string {
	if ext == "" {
		ext = "mp4"
	}
	return fmt.Sprintf("%s/movie/%s/%s/%s.%s", c.base, url.PathEscape(c.user), url.PathEscape(c.pass), url.PathEscape(id), strings.TrimPrefix(ext, "."))
}

func (c *xtreamClient) seriesURL(id, ext string) string {
	if ext == "" {
		ext = "mp4"
	}
	return fmt.Sprintf("%s/series/%s/%s/%s.%s", c.base, url.PathEscape(c.user), url.PathEscape(c.pass), url.PathEscape(id), strings.TrimPrefix(ext, "."))
}

func backdropString(v any) string {
	switch t := v.(type) {
	case string:
		s := strings.TrimSpace(t)
		if strings.HasPrefix(s, "http") || strings.HasPrefix(s, "/") {
			return s
		}
	case []any:
		for _, it := range t {
			if s, ok := it.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func (x xtreamConnector) Import(ctx context.Context, cfg map[string]any) ([]ImportedItem, map[string]any, error) {
	c, err := newXtreamClient(cfg)
	if err != nil {
		return nil, nil, err
	}
	if err := c.checkAuth(ctx); err != nil {
		return nil, nil, err
	}

	var out []ImportedItem

	liveCats := c.categories(ctx, "get_live_categories")
	if rows, err := c.list(ctx, "get_live_streams"); err == nil {
		for _, m := range rows {
			id := str(m, "stream_id")
			if id == "" {
				continue
			}
			title := firstNonEmpty(str(m, "name"), "Channel "+id)
			cat := liveCats[str(m, "category_id")]
			out = append(out, ImportedItem{
				RemoteID: id,
				Kind:     "live",
				Title:    title,
				Category: cat,
				Logo:     firstNonEmpty(str(m, "stream_icon"), str(m, "icon")),
				Extra:    map[string]any{"stream_id": id, "epg_channel_id": str(m, "epg_channel_id")},
				Streams: []ImportedStream{{
					RemoteID:  "live:" + id,
					Label:     "Xtream live",
					DirectURL: c.liveURL(id),
					Extra:     map[string]any{"stream_id": id},
				}},
			})
		}
	}

	vodCats := c.categories(ctx, "get_vod_categories")
	if rows, err := c.list(ctx, "get_vod_streams"); err == nil {
		for _, m := range rows {
			id := str(m, "stream_id")
			if id == "" {
				continue
			}
			ext := firstNonEmpty(str(m, "container_extension"), "mp4")
			out = append(out, ImportedItem{
				RemoteID:    id,
				Kind:        "movie",
				Title:       firstNonEmpty(str(m, "name"), "Movie "+id),
				Category:    vodCats[str(m, "category_id")],
				Logo:        firstNonEmpty(str(m, "stream_icon"), str(m, "movie_image")),
				Poster:      firstNonEmpty(str(m, "stream_icon"), str(m, "movie_image")),
				Backdrop:    backdropString(m["backdrop_path"]),
				Description: str(m, "plot"),
				Year:        str(m, "year"),
				Rating:      firstNonEmpty(str(m, "rating"), str(m, "rating_5based")),
				Extra:       map[string]any{"stream_id": id, "container_extension": ext},
				Streams: []ImportedStream{{
					RemoteID:  "movie:" + id,
					Label:     "Xtream VOD",
					DirectURL: c.movieURL(id, ext),
					Extra:     map[string]any{"stream_id": id, "container_extension": ext},
				}},
			})
		}
	}

	seriesCats := c.categories(ctx, "get_series_categories")
	if rows, err := c.list(ctx, "get_series"); err == nil {
		for _, m := range rows {
			id := str(m, "series_id")
			if id == "" {
				continue
			}
			year := str(m, "year")
			if year == "" {
				if rd := str(m, "releaseDate"); len(rd) >= 4 {
					year = rd[:4]
				}
			}
			poster := firstNonEmpty(str(m, "cover"), str(m, "stream_icon"))
			out = append(out, ImportedItem{
				RemoteID:    id,
				Kind:        "series",
				Title:       firstNonEmpty(str(m, "name"), "Series "+id),
				Category:    firstNonEmpty(seriesCats[str(m, "category_id")], str(m, "category_name")),
				Poster:      poster,
				Logo:        poster,
				Backdrop:    backdropString(m["backdrop_path"]),
				Description: str(m, "plot"),
				Year:        year,
				Rating:      str(m, "rating"),
				Extra:       map[string]any{"series_id": id, "category_id": str(m, "category_id")},
			})
		}
	}
	imageBase := c.base + "/"
	for i := range out {
		out[i].Logo = resolveMediaURL(imageBase, out[i].Logo)
		out[i].Poster = resolveMediaURL(imageBase, out[i].Poster)
		out[i].Backdrop = resolveMediaURL(imageBase, out[i].Backdrop)
	}
	return out, map[string]any{}, nil
}

func (x xtreamConnector) FetchSeriesEpisodes(ctx context.Context, cfg, _ map[string]any, item ProviderItemRef) ([]ImportedEpisode, error) {
	c, err := newXtreamClient(cfg)
	if err != nil {
		return nil, err
	}
	if err := c.checkAuth(ctx); err != nil {
		return nil, err
	}
	v, err := c.get(ctx, "get_series_info", url.Values{"series_id": {item.RemoteID}})
	if err != nil {
		return nil, err
	}
	root, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("Xtream get_series_info: unexpected response")
	}
	eps, ok := root["episodes"].(map[string]any)
	if !ok {
		return []ImportedEpisode{}, nil
	}
	seasonKeys := make([]string, 0, len(eps))
	for k := range eps {
		seasonKeys = append(seasonKeys, k)
	}
	sort.Slice(seasonKeys, func(i, j int) bool {
		a, _ := strconv.Atoi(seasonKeys[i])
		b, _ := strconv.Atoi(seasonKeys[j])
		return a < b
	})

	var out []ImportedEpisode
	ordinal := 0
	for _, sk := range seasonKeys {
		list, _ := eps[sk].([]any)
		seasonNum, err := strconv.Atoi(strings.TrimSpace(sk))
		if err != nil || seasonNum < 0 {
			ordinal++
			seasonNum = ordinal
		}
		epNo := 0
		for _, ev := range list {
			m, ok := ev.(map[string]any)
			if !ok {
				continue
			}
			epNo++
			streamID := firstNonEmpty(str(m, "stream_id"), str(m, "id"))
			if streamID == "" {
				continue
			}
			num := asInt(m["episode_num"])
			if num == 0 {
				num = epNo
			}
			info := asMap(m["info"])
			ext := firstNonEmpty(str(m, "container_extension"), str(info, "container_extension"), "mp4")
			poster := firstNonEmpty(str(info, "movie_image"), str(m, "movie_image"), str(info, "cover"))
			title := firstNonEmpty(str(m, "title"), str(info, "name"), fmt.Sprintf("Episode %d", num))
			out = append(out, ImportedEpisode{
				RemoteID:    "xce:" + streamID,
				SeasonNum:   seasonNum,
				EpisodeNum:  num,
				Title:       title,
				Poster:      resolveMediaURL(c.base+"/", poster),
				Description: str(info, "plot"),
				Extra:       map[string]any{"season": seasonNum, "episode": num, "stream_id": streamID},
				Streams: []ImportedStream{{
					RemoteID:  "series:" + streamID,
					Label:     fmt.Sprintf("S%02dE%02d", seasonNum, num),
					DirectURL: c.seriesURL(streamID, ext),
					Extra:     map[string]any{"stream_id": streamID, "container_extension": ext},
				}},
			})
		}
	}
	return out, nil
}

func (x xtreamConnector) Resolve(_ context.Context, cfg, _ map[string]any, ref StreamRef) (ResolvedStream, error) {
	if ref.DirectURL == "" {
		return ResolvedStream{}, fmt.Errorf("Xtream stream has no direct URL")
	}
	headers := cloneHeaders(ref.Headers)
	addIfMissing(headers, "User-Agent", firstNonEmpty(str(cfg, "user_agent"), "LoungeTV/1.0"))
	addIfMissing(headers, "Referer", str(cfg, "referer"))
	return ResolvedStream{URL: ref.DirectURL, Headers: headers}, nil
}
