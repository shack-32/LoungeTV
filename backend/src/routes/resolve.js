// Shared stream resolution: load one stored provider stream, verify it is
// still active, and ask its connector for a fresh direct URL. Used by both
// the TV app (/api/app/play) and the Windows tester resolve endpoint.
import { forKind } from '../connectors/index.js';
import { decodeJSONMap, decodeStringMap } from '../util.js';

export async function resolveProviderStream(srv, streamID, signal) {
  const row = srv.st.queryOne(`
    SELECT ps.provider_id, ps.provider_item_id, ps.provider_episode_id, ps.remote_id,
           ps.direct_url, ps.headers_json, ps.extra_json, ps.active AS stream_active,
           i.remote_id AS item_remote, i.title AS item_title, i.kind AS item_kind,
           i.extra_json AS item_extra, i.active AS item_active,
           p.kind AS provider_kind, p.name AS provider_name, p.config_json, p.state_json, p.enabled,
           e.remote_id AS ep_remote, e.title AS ep_title, e.extra_json AS ep_extra,
           e.season_num AS ep_season, e.episode_num AS ep_num, e.active AS ep_active
    FROM provider_streams ps
    JOIN provider_items i ON i.id=ps.provider_item_id
    JOIN providers p ON p.id=ps.provider_id
    LEFT JOIN provider_episodes e ON e.id=ps.provider_episode_id AND ps.provider_episode_id<>0
    WHERE ps.id=?`, streamID);
  if (!row) throw new Error('stream no longer exists');
  if (row.enabled !== 1) throw new Error(`provider "${row.provider_name}" is disabled`);
  if (row.item_active !== 1) throw new Error('the provider item is missing from the last import');
  if (row.stream_active !== 1) throw new Error('the stream is missing from the last import');
  const episodeID = Number(row.provider_episode_id) || 0;
  if (episodeID > 0 && row.ep_active !== 1) {
    throw new Error('the episode is missing from the last provider refresh');
  }
  const conn = forKind(row.provider_kind);
  const ref = {
    remoteId: row.remote_id,
    directUrl: row.direct_url || '',
    headers: decodeStringMap(row.headers_json),
    extra: decodeJSONMap(row.extra_json),
    itemRemoteId: row.item_remote,
    itemTitle: row.item_title,
    itemKind: row.item_kind,
    itemExtra: decodeJSONMap(row.item_extra),
    providerStream: Number(streamID),
    episodeRemote: '',
    episodeNum: 0,
    episodeSeason: 0,
    episodeExtra: {},
  };
  const info = {
    providerId: row.provider_id,
    providerName: row.provider_name,
    providerKind: row.provider_kind,
    providerItemId: row.provider_item_id,
    itemTitle: row.item_title,
    itemKind: row.item_kind,
    providerEpisodeId: episodeID,
    episodeSeason: 0,
    episodeNum: 0,
    episodeTitle: '',
    stream: null,
  };
  if (episodeID > 0 && row.ep_remote) {
    ref.episodeRemote = row.ep_remote;
    ref.episodeSeason = Number(row.ep_season) || 0;
    ref.episodeNum = Number(row.ep_num) || 0;
    ref.episodeExtra = decodeJSONMap(row.ep_extra);
    info.episodeSeason = ref.episodeSeason;
    info.episodeNum = ref.episodeNum;
    info.episodeTitle = row.ep_title || '';
  }
  const resolved = await conn.resolve(decodeJSONMap(row.config_json), decodeJSONMap(row.state_json), ref, { signal });
  if (!resolved?.url) throw new Error('provider returned an empty stream URL');
  info.stream = resolved;
  return info;
}
