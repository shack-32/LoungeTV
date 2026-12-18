package connectors

import (
	"context"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

// ArtworkRef is one curated provider item whose thumbnail we still need.
type ArtworkRef struct {
	ID        int64
	Kind      string
	Title     string
	StreamURL string
}

// ArtworkResult holds the image URLs discovered for one provider item.
type ArtworkResult struct {
	Logo     string
	Poster   string
	Backdrop string
}

var langPrefixRe = regexp.MustCompile(`^[a-z]{2,3}\s*[-|:]\s*`)

// FetchM3UArtwork fills missing artwork for a handful of curated items from
// the Xtream player API behind an Xtream-style M3U URL. This is deliberately
// on-demand: only the requested items are resolved, never the full catalog.
// Non-Xtream playlists simply return an empty map.
func FetchM3UArtwork(ctx context.Context, cfg map[string]any, refs []ArtworkRef) map[int64]ArtworkResult {
	out := map[int64]ArtworkResult{}
	if len(refs) == 0 {
		return out
	}
	c, ok := xtreamClientFromM3U(cfg)
	if !ok {
		return out
	}
	var liveRefs, movieRefs, seriesRefs []ArtworkRef
	for _, ref := range refs {
		switch ref.Kind {
		case "live":
			liveRefs = append(liveRefs, ref)
		case "movie":
			movieRefs = append(movieRefs, ref)
		case "series":
			seriesRefs = append(seriesRefs, ref)
		}
	}

	if len(liveRefs) > 0 && ctx.Err() == nil {
		if rows, err := c.list(ctx, "get_live_streams"); err == nil {
			byID := map[string]string{}
			byName := map[string]string{}
			for _, m := range rows {
				iconRaw := firstNonEmpty(str(m, "stream_icon"), str(m, "icon"))
				if iconRaw == "" {
					continue
				}
				icon := resolveMediaURL(c.base+"/", iconRaw)
				if id := str(m, "stream_id"); id != "" {
					byID[id] = icon
				}
				if key := artworkTitleKey(str(m, "name")); len(key) >= 3 {
					if _, exists := byName[key]; !exists {
						byName[key] = icon
					}
				}
			}
			for _, ref := range liveRefs {
				icon := ""
				if id := lastNumericPathPart(ref.StreamURL); id != "" {
					icon = byID[id]
				}
				if icon == "" {
					if key := artworkTitleKey(ref.Title); len(key) >= 3 {
						icon = byName[key]
					}
				}
				if icon != "" {
					out[ref.ID] = ArtworkResult{Logo: icon}
				}
			}
		}
	}

	for _, ref := range movieRefs {
		if ctx.Err() != nil {
			break
		}
		id := lastNumericPathPart(ref.StreamURL)
		if id == "" {
			continue
		}
		v, err := c.get(ctx, "get_vod_info", url.Values{"vod_id": {id}})
		if err != nil {
			continue
		}
		root, ok := v.(map[string]any)
		if !ok {
			continue
		}
		info := asMap(root["info"])
		data := asMap(root["movie_data"])
		posterRaw := firstNonEmpty(
			str(info, "poster"), str(info, "cover_big"), str(info, "movie_image"), str(info, "cover"),
			str(data, "movie_image"), str(data, "stream_icon"),
		)
		backdropRaw := firstNonEmpty(
			backdropString(info["backdrop_path"]), backdropString(info["backdrop"]), backdropString(data["backdrop_path"]),
		)
		poster := resolveMediaURL(c.base+"/", posterRaw)
		backdrop := resolveMediaURL(c.base+"/", backdropRaw)
		if poster == "" {
			poster = backdrop
		}
		if poster == "" && backdrop == "" {
			continue
		}
		out[ref.ID] = ArtworkResult{Logo: poster, Poster: poster, Backdrop: backdrop}
	}

	if len(seriesRefs) > 0 && ctx.Err() == nil {
		if rows, err := c.list(ctx, "get_series"); err == nil {
			byKey := map[string]ArtworkResult{}
			for _, m := range rows {
				coverRaw := firstNonEmpty(str(m, "cover"), str(m, "stream_icon"), str(m, "poster"))
				bdRaw := backdropString(m["backdrop_path"])
				cover := resolveMediaURL(c.base+"/", coverRaw)
				bd := resolveMediaURL(c.base+"/", bdRaw)
				if cover == "" {
					cover = bd
				}
				if cover == "" {
					continue
				}
				key := artworkTitleKey(firstNonEmpty(str(m, "name"), str(m, "title")))
				if len(key) < 3 {
					continue
				}
				if _, exists := byKey[key]; !exists {
					byKey[key] = ArtworkResult{Logo: cover, Poster: cover, Backdrop: bd}
				}
			}
			for _, ref := range seriesRefs {
				key := artworkTitleKey(ref.Title)
				if len(key) < 3 {
					continue
				}
				if art, ok := byKey[key]; ok {
					out[ref.ID] = art
				}
			}
		}
	}
	return out
}

// xtreamClientFromM3U derives an Xtream API client from an Xtream get.php M3U
// URL (the common `get.php?username=...&password=...&type=m3u` form).
func xtreamClientFromM3U(cfg map[string]any) (*xtreamClient, bool) {
	raw := str(cfg, "url")
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, false
	}
	lowerPath := strings.ToLower(u.Path)
	idx := strings.LastIndex(lowerPath, "get.php")
	if idx < 0 {
		return nil, false
	}
	q := u.Query()
	username, password := q.Get("username"), q.Get("password")
	if username == "" || password == "" {
		return nil, false
	}
	prefix := strings.TrimRight(u.Path[:idx], "/")
	serverBase := u.Scheme + "://" + u.Host + prefix
	c, err := newXtreamClient(map[string]any{
		"server": serverBase, "username": username, "password": password, "user_agent": str(cfg, "user_agent"),
	})
	if err != nil {
		return nil, false
	}
	return c, true
}

// lastNumericPathPart returns the trailing numeric stream id from URL paths
// like /live/user/pass/12345.ts, /movie/user/pass/12345.mkv or /user/pass/12345.
func lastNumericPathPart(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Path == "" {
		return ""
	}
	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	if len(segs) == 0 {
		return ""
	}
	last := segs[len(segs)-1]
	if i := strings.LastIndex(last, "."); i > 0 {
		last = last[:i]
	}
	if last == "" {
		return ""
	}
	for _, r := range last {
		if r < '0' || r > '9' {
			return ""
		}
	}
	return last
}

// artworkTitleKey makes provider/API series titles comparable:
// "EN - Lockerbie: A Search for Truth" and "Lockerbie: A Search for Truth"
// both become "lockerbie a search for truth".
func artworkTitleKey(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	if loc := langPrefixRe.FindStringIndex(s); loc != nil {
		s = s[loc[1]:]
	}
	var b strings.Builder
	space := false
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
			space = false
		} else if !space {
			b.WriteByte(' ')
			space = true
		}
	}
	return strings.TrimSpace(b.String())
}
