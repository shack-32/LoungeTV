package server

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"loungetv/internal/connectors"
)

type resolvedInfo struct {
	Stream            connectors.ResolvedStream
	ProviderID        int64
	ProviderName      string
	ProviderKind      string
	ProviderItemID    int64
	ItemTitle         string
	ItemKind          string
	ProviderEpisodeID int64
	EpisodeSeason     int
	EpisodeNum        int
	EpisodeTitle      string
}

// resolveProviderStream loads one stored provider stream, checks that it is
// still active, and asks the provider connector for a fresh direct URL. This is
// the single resolution path used by both the TV app and the local tester.
func (s *Server) resolveProviderStream(ctx context.Context, streamID int64) (*resolvedInfo, error) {
	var (
		info                                           resolvedInfo
		providerID, itemID, episodeID                  int64
		streamRemote, directURL, headersJSON, strExtra string
		itemRemote, itemTitle, itemKind, itemExtra     string
		providerKind, cfgJSON, stateJSON, pname        string
		enabled, streamActive, itemActive              int
		epRemote, epTitle, epExtra                     sql.NullString
		epSeason, epNum                                sql.NullInt64
		epActive                                       sql.NullInt64
	)
	err := s.St.DB.QueryRow(`
		SELECT ps.provider_id, ps.provider_item_id, ps.provider_episode_id, ps.remote_id, ps.direct_url, ps.headers_json, ps.extra_json, ps.active,
		       i.remote_id, i.title, i.kind, i.extra_json, i.active,
		       p.kind, p.name, p.config_json, p.state_json, p.enabled,
		       e.remote_id, e.title, e.extra_json, e.season_num, e.episode_num, e.active
		FROM provider_streams ps
		JOIN provider_items i ON i.id=ps.provider_item_id
		JOIN providers p ON p.id=ps.provider_id
		LEFT JOIN provider_episodes e ON e.id=ps.provider_episode_id AND ps.provider_episode_id<>0
		WHERE ps.id=?`, streamID).
		Scan(&providerID, &itemID, &episodeID, &streamRemote, &directURL, &headersJSON, &strExtra, &streamActive,
			&itemRemote, &itemTitle, &itemKind, &itemExtra, &itemActive,
			&providerKind, &pname, &cfgJSON, &stateJSON, &enabled,
			&epRemote, &epTitle, &epExtra, &epSeason, &epNum, &epActive)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("stream no longer exists")
		}
		return nil, err
	}
	if enabled != 1 {
		return nil, fmt.Errorf("provider %q is disabled", pname)
	}
	if itemActive != 1 {
		return nil, fmt.Errorf("the provider item is missing from the last import")
	}
	if streamActive != 1 {
		return nil, fmt.Errorf("the stream is missing from the last import")
	}
	if episodeID > 0 && (!epActive.Valid || epActive.Int64 != 1) {
		return nil, fmt.Errorf("the episode is missing from the last provider refresh")
	}
	conn, err := connectors.ForKind(providerKind)
	if err != nil {
		return nil, err
	}
	ref := connectors.StreamRef{
		RemoteID:       streamRemote,
		DirectURL:      directURL,
		Headers:        decodeStringMap(headersJSON),
		Extra:          decodeJSONMap(strExtra),
		ItemRemoteID:   itemRemote,
		ItemTitle:      itemTitle,
		ItemKind:       itemKind,
		ItemExtra:      decodeJSONMap(itemExtra),
		ProviderStream: streamID,
	}
	info = resolvedInfo{
		ProviderID: providerID, ProviderName: pname, ProviderKind: providerKind,
		ProviderItemID: itemID, ItemTitle: itemTitle, ItemKind: itemKind,
		ProviderEpisodeID: episodeID,
	}
	if episodeID > 0 && epRemote.Valid {
		ref.EpisodeRemote = epRemote.String
		ref.EpisodeSeason = int(epSeason.Int64)
		ref.EpisodeNum = int(epNum.Int64)
		ref.EpisodeExtra = decodeJSONMap(epExtra.String)
		info.EpisodeSeason = int(epSeason.Int64)
		info.EpisodeNum = int(epNum.Int64)
		info.EpisodeTitle = epTitle.String
	}
	resolved, err := conn.Resolve(ctx, decodeJSONMap(cfgJSON), decodeJSONMap(stateJSON), ref)
	if err != nil {
		return nil, err
	}
	if resolved.URL == "" {
		return nil, fmt.Errorf("provider returned an empty stream URL")
	}
	info.Stream = resolved
	return &info, nil
}
