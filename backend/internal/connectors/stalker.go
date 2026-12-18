package connectors

import (
	"context"
	"crypto/md5"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type stalkerConnector struct{}

const (
	stalkerUA         = "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 4 rev: 2116 Mobile Safari/533.3"
	stalkerSTBVersion = "ImageDescription: 0.2.16-250; ImageDate: 18 Mar 2013 19:56:53 GMT+0200; PORTAL version: 4.9.9; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566"
	stalkerHWVersion  = "1.7-BD-00"
)

type stalkerConfig struct {
	portal    string
	origin    string
	basePath  string
	pathIsPHP bool
	mac       string
	username  string
	password  string
	serial    string
	deviceID  string
	deviceID2 string
	signature string
	model     string
	timezone  string
	maxPages  int
	cfg       map[string]any
}

func sha1Upper(s string) string {
	h := sha1.Sum([]byte(strings.ToUpper(s)))
	return strings.ToUpper(hex.EncodeToString(h[:]))
}

func md5Upper(s string) string {
	h := md5.Sum([]byte(s))
	return strings.ToUpper(hex.EncodeToString(h[:]))
}

func sha256Upper(s string) string {
	h := sha256.Sum256([]byte(s))
	return strings.ToUpper(hex.EncodeToString(h[:]))
}

func loadStalkerConfig(cfg map[string]any) (*stalkerConfig, error) {
	portal := firstNonEmpty(str(cfg, "portal"), str(cfg, "url"))
	if portal == "" {
		return nil, fmt.Errorf("Stalker portal URL is required")
	}
	if !strings.Contains(portal, "://") {
		portal = "http://" + portal
	}
	u, err := url.Parse(portal)
	if err != nil || u.Host == "" {
		return nil, fmt.Errorf("invalid Stalker portal URL %q", portal)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("Stalker portal URL must be http or https")
	}
	path := strings.TrimRight(u.Path, "/")
	p := &stalkerConfig{
		portal:    portal,
		origin:    u.Scheme + "://" + u.Host,
		basePath:  path,
		pathIsPHP: strings.HasSuffix(strings.ToLower(path), ".php"),
		cfg:       cfg,
	}
	p.mac = strings.ToUpper(strings.TrimSpace(str(cfg, "mac")))
	if p.mac == "" {
		return nil, fmt.Errorf("Stalker MAC address is required")
	}
	if !regexp.MustCompile(`^([0-9A-F]{2}:){5}[0-9A-F]{2}$`).MatchString(p.mac) {
		return nil, fmt.Errorf("Stalker MAC must look like 00:1A:79:12:34:56")
	}
	p.username = str(cfg, "username")
	p.password = str(cfg, "password")
	p.model = firstNonEmpty(str(cfg, "model"), "MAG254")
	p.timezone = firstNonEmpty(str(cfg, "timezone"), "UTC")
	cleanMAC := strings.NewReplacer(":", "", "-", "").Replace(p.mac)
	p.serial = firstNonEmpty(str(cfg, "serial"), "0000000000000")
	p.deviceID = firstNonEmpty(str(cfg, "device_id"), cleanMAC+p.serial[:min(9, len(p.serial))])
	p.deviceID2 = firstNonEmpty(str(cfg, "device_id2"), "0123456789ABCDEF0123456789ABCDEF")
	p.signature = firstNonEmpty(str(cfg, "signature"), md5Upper(cleanMAC+p.serial+p.deviceID2))
	p.maxPages = asInt(cfg["max_pages"])
	if p.maxPages <= 0 {
		p.maxPages = 2000
	}
	return p, nil
}

func (p *stalkerConfig) prehash() string { return sha1Upper(p.mac) }

func (p *stalkerConfig) candidates(state map[string]any) []string {
	var out []string
	add := func(s string) {
		s = "/" + strings.TrimLeft(strings.TrimSpace(s), "/")
		if s == "/" {
			return
		}
		for _, old := range out {
			if old == s {
				return
			}
		}
		out = append(out, s)
	}
	if ep := str(state, "endpoint"); ep != "" {
		add(ep)
	}
	if p.pathIsPHP {
		add(p.basePath)
		return out
	}
	if p.basePath != "" {
		add(p.basePath + "/portal.php")
	}
	add("/portal.php")
	add("/stalker_portal/server/load.php")
	add("/c/portal.php")
	add("/server/load.php")
	return out
}

type stalkerSession struct {
	p        *stalkerConfig
	http     *http.Client
	endpoint string
	token    string
	random   string
}

func newStalkerSession(ctx context.Context, cfg, state map[string]any) (*stalkerSession, error) {
	p, err := loadStalkerConfig(cfg)
	if err != nil {
		return nil, err
	}
	s := &stalkerSession{
		p:    p,
		http: &http.Client{Timeout: 30 * time.Second},
	}
	if err := s.connect(ctx, state); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *stalkerSession) headers(withAuth bool, form bool) http.Header {
	h := http.Header{}
	h.Set("User-Agent", stalkerUA)
	h.Set("X-User-Agent", "Model: "+s.p.model+"; Link: Ethernet")
	h.Set("Accept", "*/*")
	h.Set("Accept-Language", "en-US,en;q=0.9")
	h.Set("Cookie", fmt.Sprintf("mac=%s; stb_lang=en; timezone=%s", s.p.mac, s.p.timezone))
	if s.random != "" {
		h.Set("X-Random", s.random)
	}
	if withAuth && s.token != "" {
		h.Set("Authorization", "Bearer "+s.token)
	}
	if form {
		h.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	return h
}

func stalkerPlainRefusal(body string) error {
	s := strings.TrimSpace(body)
	low := strings.ToLower(s)
	if strings.HasPrefix(low, "authorization failed") || strings.Contains(low, "access denied") || strings.Contains(low, "device_id mismatch") || strings.Contains(low, "unauthorized") || low == "login failed" {
		if len(s) > 200 {
			s = s[:200]
		}
		return fmt.Errorf("portal refused the session: %s", s)
	}
	return nil
}

// doJSON performs one portal API call and returns the decoded js payload.
func (s *stalkerSession) doJSON(ctx context.Context, endpoint string, q url.Values, withAuth bool) (any, error) {
	u := s.p.origin + endpoint + "?" + q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header = s.headers(withAuth, false)
	resp, err := s.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(body))
		if len(msg) > 180 {
			msg = msg[:180]
		}
		return nil, fmt.Errorf("portal HTTP %d: %s", resp.StatusCode, msg)
	}
	if err := stalkerPlainRefusal(string(body)); err != nil {
		return nil, err
	}
	var root map[string]any
	dec := json.NewDecoder(strings.NewReader(string(body)))
	dec.UseNumber()
	if err := dec.Decode(&root); err != nil {
		snippet := strings.TrimSpace(string(body))
		if len(snippet) > 140 {
			snippet = snippet[:140] + "…"
		}
		return nil, fmt.Errorf("portal returned non-JSON: %s", snippet)
	}
	js, ok := root["js"]
	if !ok || js == nil {
		if e := str(root, "error"); e != "" {
			return nil, fmt.Errorf("portal error: %s", e)
		}
		return nil, fmt.Errorf("portal response has no js payload")
	}
	switch t := js.(type) {
	case bool:
		if !t {
			if e := str(root, "text"); e != "" {
				return nil, fmt.Errorf("portal refused: %s", e)
			}
			return nil, fmt.Errorf("portal returned js=false")
		}
	case string:
		if err := stalkerPlainRefusal(t); err != nil {
			return nil, err
		}
		if strings.Contains(strings.ToLower(t), "authorization") || strings.Contains(strings.ToLower(t), "access denied") {
			return nil, fmt.Errorf("portal refused: %s", t)
		}
	case map[string]any:
		if e := str(t, "error"); e != "" && len(e) < 200 {
			return nil, fmt.Errorf("portal error: %s", e)
		}
	}
	return js, nil
}

func (s *stalkerSession) baseQuery(apiType, action string) url.Values {
	q := url.Values{}
	q.Set("type", apiType)
	q.Set("action", action)
	q.Set("JsHttpRequest", "1-xml")
	return q
}

func (s *stalkerSession) api(ctx context.Context, apiType, action string, extra url.Values) (any, error) {
	q := s.baseQuery(apiType, action)
	for k, vals := range extra {
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	if s.token != "" {
		q.Set("token", s.token)
		q.Set("mac", s.p.mac)
	}
	js, err := s.doJSON(ctx, s.endpoint, q, true)
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", apiType, action, err)
	}
	return js, nil
}

func (s *stalkerSession) connect(ctx context.Context, state map[string]any) error {
	var lastErr error
	for _, ep := range s.p.candidates(state) {
		q := s.baseQuery("stb", "handshake")
		q.Set("token", "")
		q.Set("prehash", s.p.prehash())
		js, err := s.doJSON(ctx, ep, q, false)
		if err != nil {
			lastErr = err
			continue
		}
		m, ok := js.(map[string]any)
		if !ok {
			lastErr = fmt.Errorf("handshake returned an unexpected shape")
			continue
		}
		token := str(m, "token")
		if token == "" {
			lastErr = fmt.Errorf("handshake returned no token")
			continue
		}
		s.endpoint = ep
		s.token = token
		s.random = str(m, "random")
		break
	}
	if s.endpoint == "" {
		if lastErr == nil {
			lastErr = fmt.Errorf("no endpoint candidates")
		}
		return fmt.Errorf("Stalker handshake failed: %w", lastErr)
	}

	sigSource := s.random
	if sigSource == "" {
		sigSource = s.token
	}
	sig := sha256Upper(sigSource)

	profile := func(secondStep bool) (map[string]any, error) {
		q := s.baseQuery("stb", "get_profile")
		q.Set("hd", "1")
		q.Set("num_banks", "1")
		q.Set("image_version", "218")
		q.Set("hw_version", stalkerHWVersion)
		q.Set("ver", stalkerSTBVersion)
		q.Set("stb_type", s.p.model)
		q.Set("sn", s.p.serial)
		q.Set("device_id", s.p.deviceID)
		q.Set("device_id2", s.p.deviceID2)
		q.Set("signature", s.p.signature)
		q.Set("client_type", "STB")
		q.Set("video_out", "hdmi")
		q.Set("prehash", s.p.prehash())
		q.Set("not_valid_token", "0")
		if secondStep {
			q.Set("auth_second_step", "1")
		} else {
			q.Set("auth_second_step", "0")
		}
		q.Set("token", s.token)
		q.Set("mac", s.p.mac)
		js, err := s.doJSON(ctx, s.endpoint, q, true)
		if err != nil {
			return nil, err
		}
		m, _ := js.(map[string]any)
		return m, nil
	}

	prof, err := profile(false)
	if err != nil {
		return fmt.Errorf("Stalker get_profile failed: %w", err)
	}
	// Some panels ask for a second authentication step with portal credentials.
	if str(prof, "status") == "2" && s.p.username != "" && s.p.password != "" {
		form := url.Values{}
		form.Set("type", "stb")
		form.Set("action", "do_auth")
		form.Set("login", s.p.username)
		form.Set("password", s.p.password)
		form.Set("device_id", s.p.deviceID)
		form.Set("device_id2", s.p.deviceID2)
		form.Set("JsHttpRequest", "1-xml")
		q := s.baseQuery("stb", "do_auth")
		q.Set("token", s.token)
		q.Set("mac", s.p.mac)
		u := s.p.origin + s.endpoint + "?" + q.Encode()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, u, strings.NewReader(form.Encode()))
		if err == nil {
			req.Header = s.headers(true, true)
			if resp, err2 := s.http.Do(req); err2 == nil {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
				resp.Body.Close()
				if resp.StatusCode < 200 || resp.StatusCode >= 300 {
					return fmt.Errorf("Stalker do_auth failed: HTTP %d", resp.StatusCode)
				}
				if er := stalkerPlainRefusal(string(body)); er != nil {
					return fmt.Errorf("Stalker do_auth failed: %w", er)
				}
				var root map[string]any
				if json.Unmarshal(body, &root) == nil {
					if b, ok := root["js"].(bool); ok && !b {
						return fmt.Errorf("Stalker do_auth failed: portal rejected the username/password")
					}
				}
			}
			if prof2, err := profile(true); err == nil && prof2 != nil {
				prof = prof2
			}
		}
	}
	if str(prof, "blocked") == "1" {
		return fmt.Errorf("Stalker portal reports this MAC/account is blocked")
	}
	_ = sig
	return nil
}

func (s *stalkerSession) absolute(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	low := strings.ToLower(raw)
	if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") {
		return raw
	}
	if strings.HasPrefix(raw, "//") {
		u, _ := url.Parse(s.p.origin)
		return u.Scheme + ":" + raw
	}
	if strings.HasPrefix(raw, "/") {
		return s.p.origin + raw
	}
	return s.p.origin + "/" + strings.TrimLeft(raw, "/")
}

func parseStalkerCategories(js any) map[string]string {
	out := map[string]string{}
	rows, _ := js.([]any)
	for _, r := range rows {
		m, ok := r.(map[string]any)
		if !ok {
			continue
		}
		id := firstNonEmpty(str(m, "id"), str(m, "category_id"))
		title := firstNonEmpty(str(m, "title"), str(m, "name"), str(m, "category_name"))
		if id != "" && title != "" {
			out[id] = title
		}
	}
	return out
}

func stalkerRows(js any) []map[string]any {
	m, ok := js.(map[string]any)
	if !ok {
		if arr, ok := js.([]any); ok {
			var out []map[string]any
			for _, el := range arr {
				if em, ok := el.(map[string]any); ok {
					out = append(out, em)
				}
			}
			return out
		}
		return nil
	}
	data := asSlice(m["data"])
	out := make([]map[string]any, 0, len(data))
	for _, el := range data {
		if em, ok := el.(map[string]any); ok {
			out = append(out, em)
		}
	}
	return out
}

func stalkerTotal(js any) int {
	if m, ok := js.(map[string]any); ok {
		return asInt(m["total_items"])
	}
	return 0
}

func (s *stalkerSession) orderedList(ctx context.Context, apiType string, base url.Values) ([]map[string]any, error) {
	var all []map[string]any
	for page := 1; page <= s.p.maxPages; page++ {
		q := url.Values{}
		for k, vals := range base {
			for _, v := range vals {
				q.Add(k, v)
			}
		}
		q.Set("p", strconv.Itoa(page))
		js, err := s.api(ctx, apiType, "get_ordered_list", q)
		if err != nil {
			return nil, err
		}
		rows := stalkerRows(js)
		if len(rows) == 0 {
			break
		}
		all = append(all, rows...)
		total := stalkerTotal(js)
		if total > 0 && len(all) >= total {
			break
		}
		if len(rows) < 14 && total == 0 {
			// Many panels default to 14 rows per page. When the panel does not
			// report a total, an undersized page is the end of the list.
			break
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(30 * time.Millisecond):
		}
	}
	return all, nil
}

func stalkerLogo(m map[string]any, s *stalkerSession) string {
	return s.absolute(firstNonEmpty(str(m, "logo"), str(m, "screenshot_uri"), str(m, "pic")))
}

func (s *stalkerSession) importLive(ctx context.Context) []ImportedItem {
	var rows []map[string]any
	genres := map[string]string{}
	if js, err := s.api(ctx, "itv", "get_all_channels", nil); err == nil {
		rows = stalkerRows(js)
	}
	if len(rows) == 0 {
		if js, err := s.api(ctx, "itv", "get_genres", nil); err == nil {
			genres = parseStalkerCategories(js)
		}
		base := url.Values{}
		base.Set("genre", "*")
		base.Set("fav", "0")
		base.Set("sortby", "number")
		base.Set("hd", "0")
		base.Set("without_epg", "1")
		if got, err := s.orderedList(ctx, "itv", base); err == nil {
			rows = got
		}
	}
	var out []ImportedItem
	seen := map[string]bool{}
	for _, m := range rows {
		id := str(m, "id")
		if id == "" {
			continue
		}
		cmd := str(m, "cmd")
		if cmd == "" {
			if cmds := asSlice(m["cmds"]); len(cmds) > 0 {
				if cm, ok := cmds[0].(map[string]any); ok {
					if sid := firstNonEmpty(str(cm, "id"), id); sid != "" {
						cmd = "ffmpeg http://localhost/ch/" + sid + "_"
					}
				}
			}
		}
		if cmd == "" || seen[id] {
			continue
		}
		seen[id] = true
		title := firstNonEmpty(str(m, "name"), "Channel "+id)
		cat := genres[str(m, "tv_genre_id")]
		out = append(out, ImportedItem{
			RemoteID: id,
			Kind:     "live",
			Title:    title,
			Category: cat,
			Logo:     stalkerLogo(m, s),
			Extra:    map[string]any{"channel_id": id, "tv_genre_id": str(m, "tv_genre_id"), "number": str(m, "number")},
			Streams: []ImportedStream{{
				RemoteID: "itv:" + id,
				Label:    "Portal live",
				Extra:    map[string]any{"cmd": cmd, "link_type": "itv", "channel_id": id},
			}},
		})
	}
	return out
}

func (s *stalkerSession) importVOD(ctx context.Context) []ImportedItem {
	cats := map[string]string{}
	if js, err := s.api(ctx, "vod", "get_categories", nil); err == nil {
		cats = parseStalkerCategories(js)
	}
	base := url.Values{}
	base.Set("genre", "*")
	base.Set("sortby", "added")
	rows, _ := s.orderedList(ctx, "vod", base)
	var out []ImportedItem
	seen := map[string]bool{}
	for _, m := range rows {
		id := firstNonEmpty(str(m, "id"), str(m, "vod_id"))
		cmd := str(m, "cmd")
		if id == "" || cmd == "" || seen[id] {
			continue
		}
		seen[id] = true
		poster := s.absolute(firstNonEmpty(str(m, "screenshot_uri"), str(m, "pic"), str(m, "cover")))
		year := str(m, "year")
		if len(year) > 4 {
			year = year[:4]
		}
		out = append(out, ImportedItem{
			RemoteID:    id,
			Kind:        "movie",
			Title:       firstNonEmpty(str(m, "name"), "Movie "+id),
			Category:    firstNonEmpty(cats[str(m, "category_id")], str(m, "category_name")),
			Logo:        poster,
			Poster:      poster,
			Backdrop:    poster,
			Description: str(m, "description"),
			Year:        year,
			Rating:      str(m, "rating_imdb"),
			Extra:       map[string]any{"vod_id": id, "category_id": str(m, "category_id")},
			Streams: []ImportedStream{{
				RemoteID: "vod:" + id,
				Label:    "Portal VOD",
				Extra:    map[string]any{"cmd": cmd, "link_type": "vod", "vod_id": id},
			}},
		})
	}
	return out
}

func (s *stalkerSession) importSeries(ctx context.Context) []ImportedItem {
	cats := map[string]string{}
	if js, err := s.api(ctx, "series", "get_categories", nil); err == nil {
		cats = parseStalkerCategories(js)
	}
	base := url.Values{}
	base.Set("genre", "*")
	base.Set("sortby", "added")
	rows, _ := s.orderedList(ctx, "series", base)
	var out []ImportedItem
	seen := map[string]bool{}
	for _, m := range rows {
		id := firstNonEmpty(str(m, "id"), str(m, "series_id"))
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		poster := s.absolute(firstNonEmpty(str(m, "screenshot_uri"), str(m, "pic"), str(m, "cover")))
		year := str(m, "year")
		if len(year) > 4 {
			year = year[:4]
		}
		out = append(out, ImportedItem{
			RemoteID:    id,
			Kind:        "series",
			Title:       firstNonEmpty(str(m, "name"), "Series "+id),
			Category:    firstNonEmpty(cats[str(m, "category_id")], str(m, "category_name")),
			Logo:        poster,
			Poster:      poster,
			Backdrop:    poster,
			Description: str(m, "description"),
			Year:        year,
			Rating:      str(m, "rating_imdb"),
			Extra:       map[string]any{"series_id": id, "category_id": str(m, "category_id")},
		})
	}
	return out
}

func (s stalkerConnector) Import(ctx context.Context, cfg map[string]any) ([]ImportedItem, map[string]any, error) {
	sess, err := newStalkerSession(ctx, cfg, nil)
	if err != nil {
		return nil, nil, err
	}
	var out []ImportedItem
	out = append(out, sess.importLive(ctx)...)
	out = append(out, sess.importVOD(ctx)...)
	out = append(out, sess.importSeries(ctx)...)
	state := map[string]any{"endpoint": sess.endpoint}
	if len(out) == 0 {
		return out, state, fmt.Errorf("portal authenticated but returned no live, VOD or series items")
	}
	return out, state, nil
}

func (s stalkerConnector) FetchSeriesEpisodes(ctx context.Context, cfg, state map[string]any, item ProviderItemRef) ([]ImportedEpisode, error) {
	sess, err := newStalkerSession(ctx, cfg, state)
	if err != nil {
		return nil, err
	}
	movieID := item.RemoteID
	if before, _, ok := strings.Cut(movieID, ":"); ok {
		movieID = before
	}
	categoryID := str(item.Extra, "category_id")

	base := url.Values{}
	base.Set("movie_id", movieID)
	if categoryID != "" {
		base.Set("category", categoryID)
	}
	base.Set("genre", "*")
	rows, err := sess.orderedList(ctx, "series", base)
	if err != nil {
		return nil, err
	}

	type seasonRow struct {
		num   int
		label string
		cmd   string
		eps   []int
	}
	var seasons []seasonRow
	numbered := regexp.MustCompile(`\d+`)
	for idx, m := range rows {
		cmd := str(m, "cmd")
		if cmd == "" {
			continue
		}
		label := firstNonEmpty(str(m, "name"), fmt.Sprintf("Season %d", idx+1))
		snum := 0
		if d := numbered.FindString(label); d != "" {
			snum, _ = strconv.Atoi(d)
		}
		if snum == 0 {
			snum = idx + 1
		}
		var eps []int
		if arr := asSlice(m["series"]); len(arr) > 0 {
			for _, v := range arr {
				if n := asInt(v); n > 0 {
					eps = append(eps, n)
				}
			}
		}
		if len(eps) == 0 {
			if n := asInt(m["number"]); n > 0 {
				eps = append(eps, n)
			}
		}
		if len(eps) == 0 {
			continue
		}
		sort.Ints(eps)
		seasons = append(seasons, seasonRow{num: snum, label: label, cmd: cmd, eps: eps})
	}
	sort.SliceStable(seasons, func(i, j int) bool { return seasons[i].num < seasons[j].num })

	var out []ImportedEpisode
	for _, sea := range seasons {
		for _, ep := range sea.eps {
			out = append(out, ImportedEpisode{
				RemoteID:   fmt.Sprintf("stk:%d:%d", sea.num, ep),
				SeasonNum:  sea.num,
				EpisodeNum: ep,
				Title:      fmt.Sprintf("Episode %d", ep),
				Extra:      map[string]any{"season": sea.num, "episode": ep},
				Streams: []ImportedStream{{
					RemoteID: fmt.Sprintf("stk:%d:%d", sea.num, ep),
					Label:    sea.label,
					Extra: map[string]any{
						"cmd":       sea.cmd,
						"link_type": "vod",
						"episode":   ep,
						"season":    sea.num,
					},
				}},
			})
		}
	}
	return out, nil
}

var stalkerSchemeRe = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9+.\-]*://`)
var stalkerChannelRe = regexp.MustCompile(`/ch/(\d+)_?`)

func extractStalkerLink(raw, portalOrigin string) (string, error) {
	raw = strings.TrimSpace(raw)
	portal, _ := url.Parse(portalOrigin)
	for _, token := range strings.Fields(raw) {
		t := strings.Trim(token, "\"'")
		if stalkerSchemeRe.MatchString(t) {
			u, err := url.Parse(t)
			if err != nil {
				continue
			}
			host := strings.ToLower(u.Hostname())
			if host == "localhost" || host == "127.0.0.1" || host == "0.0.0.0" || host == "::1" {
				u.Host = portal.Host
			}
			return u.String(), nil
		}
	}
	for _, token := range strings.Fields(raw) {
		t := strings.Trim(token, "\"'")
		if strings.HasPrefix(t, "/") && len(t) > 1 {
			return strings.TrimRight(portalOrigin, "/") + t, nil
		}
	}
	return "", fmt.Errorf("portal returned an unusable play command: %s", clip(raw, 180))
}

func clip(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

func sameHost(a, b string) bool {
	ua, err1 := url.Parse(a)
	ub, err2 := url.Parse(b)
	if err1 != nil || err2 != nil {
		return false
	}
	return strings.EqualFold(ua.Hostname(), ub.Hostname())
}

func (s stalkerConnector) Resolve(ctx context.Context, cfg, state map[string]any, ref StreamRef) (ResolvedStream, error) {
	cmd := str(ref.Extra, "cmd")
	if cmd == "" {
		return ResolvedStream{}, fmt.Errorf("Stalker stream has no portal play command")
	}
	linkType := firstNonEmpty(str(ref.Extra, "link_type"), "vod")
	if ref.ItemKind == "live" {
		linkType = "itv"
	}
	sess, err := newStalkerSession(ctx, cfg, state)
	if err != nil {
		return ResolvedStream{}, err
	}
	q := url.Values{}
	q.Set("cmd", cmd)
	q.Set("series", "")
	q.Set("forced_storage", "undefined")
	q.Set("disable_ad", "0")
	q.Set("download", "0")
	if ep := asInt(firstNonZeroAny(ref.Extra["episode"], ref.EpisodeExtra["episode"], ref.EpisodeNum)); ep > 0 {
		q.Set("series", strconv.Itoa(ep))
	}
	if linkType == "itv" {
		if m := stalkerChannelRe.FindStringSubmatch(cmd); len(m) == 2 {
			q.Set("stream", m[1])
		}
	}
	apiType := "vod"
	if linkType == "itv" {
		apiType = "itv"
	}
	js, err := sess.api(ctx, apiType, "create_link", q)
	if err != nil {
		return ResolvedStream{}, fmt.Errorf("Stalker create_link: %w", err)
	}
	m, ok := js.(map[string]any)
	if !ok {
		return ResolvedStream{}, fmt.Errorf("Stalker create_link returned an unexpected response")
	}
	raw := str(m, "cmd")
	if raw == "" {
		return ResolvedStream{}, fmt.Errorf("Stalker create_link returned no playable command")
	}
	link, err := extractStalkerLink(raw, sess.p.origin)
	if err != nil {
		return ResolvedStream{}, err
	}

	headers := cloneHeaders(ref.Headers)
	addIfMissing(headers, "User-Agent", stalkerUA)
	addIfMissing(headers, "X-User-Agent", "Model: "+sess.p.model+"; Link: Ethernet")
	addIfMissing(headers, "Accept", "*/*")
	addIfMissing(headers, "Referer", sess.p.origin+"/")
	if sameHost(link, sess.p.origin) {
		addIfMissing(headers, "Cookie", fmt.Sprintf("mac=%s; stb_lang=en; timezone=%s", sess.p.mac, sess.p.timezone))
		if sess.token != "" {
			addIfMissing(headers, "Authorization", "Bearer "+sess.token)
		}
	}
	return ResolvedStream{URL: link, Headers: headers}, nil
}

func firstNonZeroAny(vals ...any) any {
	for _, v := range vals {
		if v == nil {
			continue
		}
		if asInt(v) != 0 {
			return v
		}
		if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
			return s
		}
	}
	return nil
}

// keep net imported on platforms where name resolution errors are wrapped.
var _ = net.IPv4len
