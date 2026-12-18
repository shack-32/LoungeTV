// Package connectors turns M3U, Xtream and MAG/Stalker portals into one
// normalized catalog and resolves a playable direct URL on demand.
package connectors

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// resolveMediaURL makes provider image links usable by the TV: relative logo
// or poster paths are resolved against the playlist/API base.
func resolveMediaURL(baseStr, raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	base, err := url.Parse(strings.TrimSpace(baseStr))
	if err != nil || base.Scheme == "" {
		return raw
	}
	ref, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	if ref.IsAbs() {
		return raw
	}
	return base.ResolveReference(ref).String()
}

// ImportedItem is one normalized provider catalog entry.
type ImportedItem struct {
	RemoteID       string
	Kind           string // live, movie, series
	Title          string
	Category       string
	Logo           string
	Poster         string
	Backdrop       string
	Description    string
	Year           string
	Rating         string
	Extra          map[string]any
	Streams        []ImportedStream // live and movie sources
	Episodes       []ImportedEpisode
	EpisodesInline bool // true when episodes are delivered by Import (M3U)
}

// ImportedEpisode is an episode belonging to a provider series.
type ImportedEpisode struct {
	RemoteID    string
	SeasonNum   int
	EpisodeNum  int
	Title       string
	Poster      string
	Description string
	Extra       map[string]any
	Streams     []ImportedStream
}

// ImportedStream is a provider-level stream reference. DirectURL is set for
// sources that need no session (M3U, Xtream). Stalker keeps its portal command
// in Extra and resolves it at play time.
type ImportedStream struct {
	RemoteID  string
	Label     string
	DirectURL string
	Headers   map[string]string
	Extra     map[string]any
}

// StreamRef is everything Resolve needs for one stored stream.
type StreamRef struct {
	RemoteID       string
	DirectURL      string
	Headers        map[string]string
	Extra          map[string]any
	ItemRemoteID   string
	ItemTitle      string
	ItemKind       string
	ItemExtra      map[string]any
	EpisodeRemote  string
	EpisodeNum     int
	EpisodeSeason  int
	EpisodeExtra   map[string]any
	ProviderStream int64
}

// ProviderItemRef describes a provider series for FetchSeriesEpisodes.
type ProviderItemRef struct {
	RemoteID    string
	Title       string
	Poster      string
	Backdrop    string
	Description string
	Year        string
	Rating      string
	Extra       map[string]any
}

// ResolvedStream is the direct playback URL plus headers the app should send.
type ResolvedStream struct {
	URL     string
	Headers map[string]string
}

// Connector is the small common surface all three provider kinds implement.
type Connector interface {
	Import(ctx context.Context, cfg map[string]any) (items []ImportedItem, state map[string]any, err error)
	FetchSeriesEpisodes(ctx context.Context, cfg, state map[string]any, item ProviderItemRef) ([]ImportedEpisode, error)
	Resolve(ctx context.Context, cfg, state map[string]any, ref StreamRef) (ResolvedStream, error)
}

// ForKind returns the connector for a provider kind.
func ForKind(kind string) (Connector, error) {
	switch kind {
	case "m3u":
		return m3uConnector{}, nil
	case "xtream":
		return xtreamConnector{}, nil
	case "stalker":
		return stalkerConnector{}, nil
	default:
		return nil, fmt.Errorf("unknown provider kind %q", kind)
	}
}

// hashID returns a short stable identifier derived from the given parts.
func hashID(parts ...string) string {
	h := sha1.Sum([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(h[:])[:20]
}

func str(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, ok := m[key]
	if !ok || v == nil {
		return ""
	}
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		if t == float64(int64(t)) {
			return strconv.FormatInt(int64(t), 10)
		}
		return strconv.FormatFloat(t, 'f', -1, 64)
	case int:
		return strconv.Itoa(t)
	case int64:
		return strconv.FormatInt(t, 10)
	case bool:
		return strconv.FormatBool(t)
	default:
		return strings.TrimSpace(fmt.Sprint(t))
	}
}

func asMap(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

func asSlice(v any) []any {
	if s, ok := v.([]any); ok {
		return s
	}
	return nil
}

func asInt(v any) int {
	switch t := v.(type) {
	case float64:
		return int(t)
	case int:
		return t
	case int64:
		return int(t)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(t))
		return n
	case fmt.Stringer:
		n, _ := strconv.Atoi(strings.TrimSpace(t.String()))
		return n
	default:
		return 0
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func cloneHeaders(in map[string]string) map[string]string {
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

func addIfMissing(h map[string]string, key, value string) {
	if value == "" || h == nil {
		return
	}
	for k := range h {
		if strings.EqualFold(k, key) {
			return
		}
	}
	h[key] = value
}
