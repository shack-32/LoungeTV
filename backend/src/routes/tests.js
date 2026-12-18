// Tester management, test jobs, and the tester self-service API.
// Mirrors tests.go. Jobs are only ever created manually from the admin UI.
import { writeJSON, fail, pathInt, randomToken, hashToken, jsonString, decodeJSONMap } from '../util.js';
import { nowISO, formatISO } from '../store.js';
import { loadProvider } from './providers.js';
import { resolveProviderStream } from './resolve.js';

function testerOnlineCutoff() {
  return formatISO(new Date(Date.now() - 90 * 1000));
}

function episodeTitle(title, season, episode) {
  return `${title} · S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

export function registerTestRoutes(srv, imports) {
  // ---------- testers (admin) ----------
  srv.add('GET', '/api/admin/testers', 'admin', async (ctx) => {
    writeJSON(ctx.res, 200, { testers: loadTesters(srv), online_cutoff_seconds: 90 });
  });

  srv.add('POST', '/api/admin/testers', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    let name = String(req.name || '').trim();
    if (!name) fail(400, 'tester name is required');
    if (name.length > 80) name = name.slice(0, 80);
    const token = randomToken(32);
    const res = srv.st.exec(`INSERT INTO testers(name, token_hash, created_at) VALUES(?,?,?)`, name, hashToken(token), nowISO());
    writeJSON(ctx.res, 201, { id: Number(res.lastInsertRowid), name, token });
  });

  srv.add('DELETE', '/api/admin/testers/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid tester id'); }
    const running = srv.st.query(`SELECT id FROM test_jobs WHERE status='running' AND tester_id=?`, id).map((r) => r.id);
    for (const jid of running) {
      srv.st.exec(`UPDATE test_jobs SET status='pending', tester_id=NULL, started_at=NULL WHERE id=?`, jid);
      srv.st.exec(`UPDATE test_job_items SET status='pending', started_at=NULL WHERE job_id=? AND status='running'`, jid);
    }
    const res = srv.st.exec(`DELETE FROM testers WHERE id=?`, id);
    if (!Number(res.changes)) fail(404, 'tester not found');
    writeJSON(ctx.res, 200, { ok: true });
  });

  // ---------- jobs (admin) ----------
  srv.add('POST', '/api/admin/tests', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const mode = req.mode;
    if (mode !== 'quick' && mode !== 'deep') fail(400, 'mode must be quick or deep');
    let cands;
    let scopeRef = '';
    try {
      switch (req.scope) {
        case 'live_all':
          cands = candidatesLiveAll(srv);
          break;
        case 'vod_sample':
          cands = candidatesVODSample(srv);
          break;
        case 'source': {
          const id = parseInt(req.media_source_id, 10);
          if (!Number.isFinite(id) || id <= 0) fail(400, 'media_source_id is required for scope=source');
          scopeRef = String(id);
          cands = [candidateForSource(srv, id)];
          break;
        }
        case 'provider_live': {
          const id = parseInt(req.provider_id, 10);
          if (!Number.isFinite(id) || id <= 0) fail(400, 'provider_id is required for scope=provider_live');
          scopeRef = String(id);
          cands = candidatesProviderLive(srv, id);
          break;
        }
        case 'provider_sample': {
          const id = parseInt(req.provider_id, 10);
          if (!Number.isFinite(id) || id <= 0) fail(400, 'provider_id is required for scope=provider_sample');
          scopeRef = String(id);
          cands = candidatesProviderSample(srv, id);
          break;
        }
        case 'provider_item': {
          const id = parseInt(req.provider_item_id, 10);
          if (!Number.isFinite(id) || id <= 0) fail(400, 'provider_item_id is required for scope=provider_item');
          scopeRef = String(id);
          cands = [await candidateForProviderItem(srv, imports, id)];
          break;
        }
        default:
          fail(400, 'scope must be live_all, vod_sample, source, provider_live, provider_sample or provider_item');
      }
    } catch (e) {
      if (e && e.status) throw e;
      fail(400, `could not build test job: ${e.message || e}`);
    }
    if (!cands || !cands.length) fail(400, 'no testable sources were found for this scope');
    const jobID = createTestJob(srv, mode, req.scope, scopeRef, cands);
    writeJSON(ctx.res, 201, loadTestJobDetail(srv, jobID));
  });

  srv.add('GET', '/api/admin/tests/jobs', 'admin', async (ctx) => {
    const limit = parseInt(ctx.query.get('limit') || '', 10);
    writeJSON(ctx.res, 200, { jobs: loadTestJobSummaries(srv, limit), testers: loadTesters(srv) });
  });

  srv.add('GET', '/api/admin/tests/jobs/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid job id'); }
    try {
      writeJSON(ctx.res, 200, loadTestJobDetail(srv, id));
    } catch { fail(404, 'test job not found'); }
  });

  srv.add('POST', '/api/admin/tests/jobs/:id/cancel', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid job id'); }
    const job = srv.st.queryOne(`SELECT status FROM test_jobs WHERE id=?`, id);
    if (!job) fail(404, 'test job not found');
    if (job.status === 'done') fail(409, 'test job is already finished');
    const now = nowISO();
    srv.st.exec(`UPDATE test_job_items SET status='failed', tested_at=?, result_json=? WHERE job_id=? AND status IN ('pending','running')`,
      now, jsonString({ error: 'canceled by admin' }), id);
    srv.st.exec(`UPDATE test_jobs SET status='done', finished_at=?, tester_id=NULL WHERE id=?`, now, id);
    writeJSON(ctx.res, 200, { ok: true });
  });

  // ---------- tester self-service ----------
  srv.add('POST', '/api/tester/heartbeat', 'tester', async (ctx) => {
    const t = ctx.tester;
    const req = await ctx.bodyOrEmpty();
    let info = String(req.info || '');
    if (info.length > 500) info = info.slice(0, 500);
    srv.st.exec(`UPDATE testers SET last_seen_at=?, last_info=? WHERE id=?`, nowISO(), info, t.id);
    const row = srv.st.queryOne(`SELECT COUNT(*) AS n FROM test_jobs WHERE status='pending'`);
    writeJSON(ctx.res, 200, { ok: true, pending_jobs: Number(row?.n) || 0, server_time: nowISO() });
  });

  srv.add('POST', '/api/tester/claim', 'tester', async (ctx) => {
    const t = ctx.tester;
    requeueStaleJobs(srv);
    let job;
    try {
      job = claimNextJob(srv, t.id);
    } catch { fail(500, 'could not claim a job'); }
    writeJSON(ctx.res, 200, { job });
  });

  srv.add('POST', '/api/tester/jobs/:id/items/:itemId/resolve', 'tester', async (ctx) => {
    const t = ctx.tester;
    let jobID, itemID;
    try { jobID = pathInt(ctx.params, 'id'); itemID = pathInt(ctx.params, 'itemId'); } catch { fail(400, 'invalid ids'); }
    const owner = testerJobItem(srv, t.id, jobID, itemID);
    if (!owner) fail(404, 'job item not found or job is not assigned to this tester');
    srv.st.exec(`UPDATE test_job_items SET status='running', started_at=COALESCE(started_at, ?) WHERE id=?`, nowISO(), itemID);
    const row = srv.st.queryOne(`SELECT provider_stream_id FROM test_job_items WHERE id=?`, itemID);
    if (!row) fail(400, 'test item has no stream');
    const signal = AbortSignal.timeout(40_000);
    let info;
    try {
      info = await resolveProviderStream(srv, row.provider_stream_id, signal);
    } catch (e) {
      fail(502, e.message || String(e));
    }
    writeJSON(ctx.res, 200, {
      url: info.stream.url, headers: info.stream.headers || {},
      mode: owner.mode, title: owner.title, provider_name: owner.providerName,
    });
  });

  srv.add('POST', '/api/tester/jobs/:id/items/:itemId/result', 'tester', async (ctx) => {
    const t = ctx.tester;
    let jobID, itemID;
    try { jobID = pathInt(ctx.params, 'id'); itemID = pathInt(ctx.params, 'itemId'); } catch { fail(400, 'invalid ids'); }
    if (!testerJobItem(srv, t.id, jobID, itemID)) fail(404, 'job item not found or job is not assigned to this tester');
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    if (req.status !== 'ok' && req.status !== 'slow' && req.status !== 'failed') {
      fail(400, 'status must be ok, slow or failed');
    }
    const resultJSON = jsonString(req.result || {});
    if (resultJSON.length > 64 * 1024) fail(400, 'result is too large');
    srv.st.exec(`UPDATE test_job_items SET status=?, result_json=?, tested_at=? WHERE id=? AND job_id=?`,
      req.status, resultJSON, nowISO(), itemID, jobID);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/tester/jobs/:id/complete', 'tester', async (ctx) => {
    const t = ctx.tester;
    let jobID;
    try { jobID = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid job id'); }
    const job = srv.st.queryOne(`SELECT status, tester_id FROM test_jobs WHERE id=?`, jobID);
    if (!job || job.status !== 'running' || !job.tester_id || Number(job.tester_id) !== t.id) {
      fail(409, 'job is not running under this tester');
    }
    const now = nowISO();
    srv.st.exec(`UPDATE test_job_items SET status='failed', tested_at=?, result_json=? WHERE job_id=? AND status IN ('pending','running')`,
      now, jsonString({ error: 'tester finished without reporting this item' }), jobID);
    srv.st.exec(`UPDATE test_jobs SET status='done', finished_at=? WHERE id=?`, now, jobID);
    writeJSON(ctx.res, 200, { ok: true });
  });
}

function loadTesters(srv) {
  const cutoff = testerOnlineCutoff();
  return srv.st.query(`SELECT id, name, COALESCE(last_seen_at,'') AS last_seen_at, COALESCE(last_info,'') AS last_info, created_at FROM testers ORDER BY id`)
    .map((t) => ({
      id: t.id, name: t.name, last_seen_at: t.last_seen_at || '',
      online: (t.last_seen_at || '') > cutoff, last_info: t.last_info || '', created_at: t.created_at,
    }));
}

function firstEpisodeStream(srv, itemID) {
  const row = srv.st.queryOne(`
    SELECT e.id AS episode_id, ps.id AS stream_id, e.season_num, e.episode_num
    FROM provider_episodes e
    JOIN provider_streams ps ON ps.provider_episode_id=e.id AND ps.active=1
    WHERE e.provider_item_id=? AND e.active=1
    ORDER BY e.season_num, e.episode_num, ps.id LIMIT 1`, itemID);
  if (!row) return null;
  return { episodeId: row.episode_id, streamId: row.stream_id, season: row.season_num, episode: row.episode_num };
}

function emptyCand() {
  return {
    providerId: 0, providerItemId: 0, providerEpisodeId: 0, providerStreamId: 0,
    mediaId: 0, mediaSourceId: 0, title: '', providerName: '', kind: '',
  };
}

function candidatesLiveAll(srv) {
  const rows = srv.st.query(`
    SELECT ms.id AS ms_id, ms.media_id, m.title, ms.provider_id, p.name AS pname, p.enabled,
           ms.provider_item_id, i.active AS item_active, ms.provider_stream_id, COALESCE(ps.active,0) AS ps_active
    FROM media_sources ms
    JOIN media_items m ON m.id=ms.media_id
    JOIN providers p ON p.id=ms.provider_id
    JOIN provider_items i ON i.id=ms.provider_item_id
    LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
    WHERE m.kind='live'
    ORDER BY ms.media_id, ms.priority, ms.id`);
  const out = [];
  for (const r of rows) {
    if (r.enabled !== 1 || r.item_active !== 1 || !r.provider_stream_id || r.ps_active !== 1) continue;
    out.push({
      providerId: r.provider_id, providerItemId: r.provider_item_id, providerEpisodeId: 0,
      providerStreamId: r.provider_stream_id, mediaId: r.media_id, mediaSourceId: r.ms_id,
      title: r.title, providerName: r.pname, kind: 'live',
    });
  }
  return out;
}

function candidatesVODSample(srv) {
  const rows = srv.st.query(`
    SELECT ms.id AS ms_id, ms.media_id, m.title AS media_title, m.kind AS media_kind, ms.provider_id,
           p.name AS pname, p.enabled, ms.provider_item_id, i.active AS item_active,
           ms.provider_stream_id, COALESCE(ps.active,0) AS ps_active
    FROM media_sources ms
    JOIN media_items m ON m.id=ms.media_id
    JOIN providers p ON p.id=ms.provider_id
    JOIN provider_items i ON i.id=ms.provider_item_id
    LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
    WHERE m.kind IN ('movie','series')
    ORDER BY ms.provider_id, ms.media_id, ms.priority, ms.id`);
  const perProvider = new Map();
  const seenMedia = new Map();
  const out = [];
  for (const r of rows) {
    if (r.enabled !== 1 || r.item_active !== 1) continue;
    if ((perProvider.get(r.provider_id) || 0) >= 2) continue;
    if (!seenMedia.has(r.provider_id)) seenMedia.set(r.provider_id, new Set());
    if (seenMedia.get(r.provider_id).has(r.media_id)) continue;
    const cand = {
      providerId: r.provider_id, providerItemId: r.provider_item_id, providerEpisodeId: 0,
      providerStreamId: r.provider_stream_id, mediaId: r.media_id, mediaSourceId: r.ms_id,
      title: r.media_title, providerName: r.pname, kind: r.media_kind,
    };
    if (r.media_kind === 'series') {
      const ep = firstEpisodeStream(srv, r.provider_item_id);
      if (!ep) continue;
      cand.providerEpisodeId = ep.episodeId;
      cand.providerStreamId = ep.streamId;
      cand.title = episodeTitle(r.media_title, ep.season, ep.episode);
    } else {
      if (!r.provider_stream_id || r.ps_active !== 1) continue;
    }
    out.push(cand);
    seenMedia.get(r.provider_id).add(r.media_id);
    perProvider.set(r.provider_id, (perProvider.get(r.provider_id) || 0) + 1);
  }
  return out;
}

function candidatesProviderLive(srv, providerID) {
  let p;
  try { p = loadProvider(srv, providerID); } catch { throw new Error('provider not found'); }
  if (!p.enabled) throw new Error(`provider "${p.name}" is disabled`);
  return srv.st.query(`
    SELECT i.id AS item_id, i.title, ps.id AS stream_id
    FROM provider_items i
    JOIN provider_streams ps ON ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1
    WHERE i.provider_id=? AND i.kind='live' AND i.active=1
    ORDER BY i.title COLLATE NOCASE, i.id, ps.id`, providerID).map((r) => ({
      providerId: providerID, providerItemId: r.item_id, providerEpisodeId: 0,
      providerStreamId: r.stream_id, mediaId: 0, mediaSourceId: 0,
      title: r.title, providerName: p.name, kind: 'live',
    }));
}

function candidatesProviderSample(srv, providerID) {
  let p;
  try { p = loadProvider(srv, providerID); } catch { throw new Error('provider not found'); }
  if (!p.enabled) throw new Error(`provider "${p.name}" is disabled`);
  const movies = [];
  const seen = new Set();
  for (const r of srv.st.query(`
    SELECT i.id AS item_id, i.title, ps.id AS stream_id
    FROM provider_items i
    JOIN provider_streams ps ON ps.provider_item_id=i.id AND ps.provider_episode_id=0 AND ps.active=1
    WHERE i.provider_id=? AND i.kind='movie' AND i.active=1
    ORDER BY i.id, ps.id`, providerID)) {
    if (seen.has(r.item_id)) continue;
    seen.add(r.item_id);
    movies.push({
      providerId: providerID, providerItemId: r.item_id, providerEpisodeId: 0,
      providerStreamId: r.stream_id, mediaId: 0, mediaSourceId: 0,
      title: r.title, providerName: p.name, kind: 'movie',
    });
    if (movies.length >= 2) break;
  }
  const series = [];
  for (const sr of srv.st.query(`SELECT id, title FROM provider_items WHERE provider_id=? AND kind='series' AND active=1 ORDER BY id`, providerID)) {
    if (series.length >= 2) break;
    const ep = firstEpisodeStream(srv, sr.id);
    if (!ep) continue;
    series.push({
      providerId: providerID, providerItemId: sr.id, providerEpisodeId: ep.episodeId,
      providerStreamId: ep.streamId, mediaId: 0, mediaSourceId: 0,
      title: episodeTitle(sr.title, ep.season, ep.episode), providerName: p.name, kind: 'series',
    });
  }
  const out = [];
  if (movies[0]) out.push(movies[0]);
  if (series[0] && out.length < 2) out.push(series[0]);
  if (out.length < 2 && movies[1]) out.push(movies[1]);
  if (out.length < 2 && series[1]) out.push(series[1]);
  return out;
}

async function candidateForProviderItem(srv, imports, itemID) {
  const r = srv.st.queryOne(`
    SELECT i.provider_id, p.name AS provider_name, p.enabled, i.kind, i.title, i.active AS item_active
    FROM provider_items i JOIN providers p ON p.id=i.provider_id WHERE i.id=?`, itemID);
  if (!r) throw new Error('library item not found');
  if (r.enabled !== 1) throw new Error(`provider "${r.provider_name}" is disabled`);
  if (r.item_active !== 1) throw new Error('this item is not active in the last import');
  const c = {
    ...emptyCand(),
    providerId: r.provider_id, providerItemId: itemID, title: r.title,
    providerName: r.provider_name, kind: r.kind,
  };
  if (r.kind === 'series') {
    try {
      await imports.ensureSeriesEpisodes(srv, itemID, false);
    } catch (e) {
      throw new Error(`could not load episodes: ${e.message || e}`);
    }
    const ep = firstEpisodeStream(srv, itemID);
    if (!ep) throw new Error('this series has no episode stream to test');
    c.providerEpisodeId = ep.episodeId;
    c.providerStreamId = ep.streamId;
    c.title = episodeTitle(r.title, ep.season, ep.episode);
    return c;
  }
  const srow = srv.st.queryOne(`SELECT id FROM provider_streams WHERE provider_item_id=? AND provider_episode_id=0 AND active=1 ORDER BY id LIMIT 1`, itemID);
  if (!srow) throw new Error('this item has no active stream to test');
  c.providerStreamId = srow.id;
  return c;
}

function candidateForSource(srv, sourceID) {
  const r = srv.st.queryOne(`
    SELECT ms.id AS ms_id, ms.media_id, m.title AS media_title, m.kind AS media_kind, ms.provider_id,
           p.name AS pname, p.enabled, ms.provider_item_id, i.title AS item_title, i.active AS item_active,
           ms.provider_stream_id, COALESCE(ps.active,0) AS ps_active
    FROM media_sources ms
    JOIN media_items m ON m.id=ms.media_id
    JOIN providers p ON p.id=ms.provider_id
    JOIN provider_items i ON i.id=ms.provider_item_id
    LEFT JOIN provider_streams ps ON ps.id=ms.provider_stream_id AND ms.provider_stream_id<>0
    WHERE ms.id=?`, sourceID);
  if (!r) throw new Error('source not found');
  if (r.enabled !== 1) throw new Error(`provider "${r.pname}" is disabled`);
  if (r.item_active !== 1) throw new Error('provider item is missing from the last import');
  const c = {
    ...emptyCand(),
    mediaSourceId: r.ms_id, mediaId: r.media_id, providerId: r.provider_id,
    providerItemId: r.provider_item_id, title: r.media_title, providerName: r.pname, kind: r.media_kind,
  };
  if (r.media_kind === 'series') {
    const ep = firstEpisodeStream(srv, r.provider_item_id);
    if (!ep) throw new Error('this series source has no active episode stream');
    c.providerEpisodeId = ep.episodeId;
    c.providerStreamId = ep.streamId;
    c.title = episodeTitle(r.media_title, ep.season, ep.episode);
    return c;
  }
  if (!r.provider_stream_id || r.ps_active !== 1) throw new Error('stream is missing from the last import');
  c.providerStreamId = r.provider_stream_id;
  return c;
}

function createTestJob(srv, mode, scope, scopeRef, cands) {
  if (!cands.length) throw new Error('no testable sources were found for this scope');
  return srv.st.transaction((st) => {
    const now = nowISO();
    const res = st.exec(`INSERT INTO test_jobs(mode, scope, scope_ref, status, item_count, created_at) VALUES(?,?,?,'pending',?,?)`,
      mode, scope, scopeRef, cands.length, now);
    const jobID = Number(res.lastInsertRowid);
    cands.forEach((c, i) => {
      st.exec(`INSERT INTO test_job_items(job_id, position, provider_id, provider_item_id, provider_episode_id, provider_stream_id, media_id, media_source_id, title, provider_name, kind, status)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending')`,
        jobID, i, c.providerId, c.providerItemId, c.providerEpisodeId || 0, c.providerStreamId,
        c.mediaId || 0, c.mediaSourceId || 0, c.title, c.providerName, c.kind);
    });
    return jobID;
  });
}

function jobView(r) {
  return {
    id: r.id, mode: r.mode, scope: r.scope, scope_ref: r.scope_ref, status: r.status,
    item_count: Number(r.item_count) || 0, created_at: r.created_at,
    started_at: r.started_at || '', finished_at: r.finished_at || '',
    tester_name: r.tester_name || '',
    counts: { pending: 0, running: 0, ok: 0, slow: 0, failed: 0 },
  };
}

function loadTestJobSummaries(srv, limit) {
  if (!Number.isFinite(limit) || limit <= 0 || limit > 100) limit = 20;
  const rows = srv.st.query(`
    SELECT j.id, j.mode, j.scope, j.scope_ref, j.status, j.item_count, j.created_at,
           COALESCE(j.started_at,'') AS started_at, COALESCE(j.finished_at,'') AS finished_at,
           COALESCE(t.name,'') AS tester_name
    FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id
    ORDER BY j.id DESC LIMIT ?`, limit);
  const list = rows.map(jobView);
  for (const j of list) {
    for (const r of srv.st.query(`SELECT status, COUNT(*) AS n FROM test_job_items WHERE job_id=? GROUP BY status`, j.id)) {
      j.counts[r.status] = Number(r.n) || 0;
    }
  }
  return list;
}

function loadTestJobDetail(srv, jobID) {
  const r = srv.st.queryOne(`
    SELECT j.id, j.mode, j.scope, j.scope_ref, j.status, j.item_count, j.created_at,
           COALESCE(j.started_at,'') AS started_at, COALESCE(j.finished_at,'') AS finished_at,
           COALESCE(t.name,'') AS tester_name
    FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id WHERE j.id=?`, jobID);
  if (!r) throw new Error('test job not found');
  const job = jobView(r);
  const items = srv.st.query(
    `SELECT id, position, title, provider_name, kind, status, result_json, COALESCE(started_at,'') AS started_at, COALESCE(tested_at,'') AS tested_at FROM test_job_items WHERE job_id=? ORDER BY position, id`,
    jobID,
  ).map((it) => {
    job.counts[it.status] = (job.counts[it.status] || 0) + 1;
    let result = null;
    if (it.result_json && String(it.result_json).trim()) {
      try { result = JSON.parse(it.result_json); } catch { result = null; }
    }
    return {
      id: it.id, position: it.position, title: it.title, provider_name: it.provider_name,
      kind: it.kind, status: it.status, result,
      started_at: it.started_at || '', tested_at: it.tested_at || '',
    };
  });
  return { job, items };
}

function requeueStaleJobs(srv) {
  const cutoff = formatISO(new Date(Date.now() - 2 * 60 * 1000));
  const ids = srv.st.query(`
    SELECT j.id AS id FROM test_jobs j LEFT JOIN testers t ON t.id=j.tester_id
    WHERE j.status='running' AND (j.tester_id IS NULL OR t.last_seen_at IS NULL OR t.last_seen_at < ?)`, cutoff).map((r) => r.id);
  for (const id of ids) {
    srv.st.exec(`UPDATE test_jobs SET status='pending', tester_id=NULL, started_at=NULL WHERE id=? AND status='running'`, id);
    srv.st.exec(`UPDATE test_job_items SET status='pending', started_at=NULL WHERE job_id=? AND status='running'`, id);
  }
}

function claimNextJob(srv, testerID) {
  return srv.st.transaction((st) => {
    const next = st.queryOne(`SELECT id FROM test_jobs WHERE status='pending' ORDER BY id LIMIT 1`);
    if (!next) return null;
    const jobRow = st.queryOne(`SELECT mode FROM test_jobs WHERE id=?`, next.id);
    st.exec(`UPDATE test_jobs SET status='running', tester_id=?, started_at=? WHERE id=? AND status='pending'`, testerID, nowISO(), next.id);
    const items = st.query(
      `SELECT id, position, title, provider_name, kind FROM test_job_items WHERE job_id=? AND status IN ('pending','running') ORDER BY position, id`,
      next.id,
    ).map((it) => ({ id: it.id, position: it.position, title: it.title, provider_name: it.provider_name, kind: it.kind }));
    return { id: next.id, mode: jobRow.mode, items };
  });
}

function testerJobItem(srv, testerID, jobID, itemID) {
  const row = srv.st.queryOne(`
    SELECT j.mode AS mode, ti.title AS title, ti.provider_name AS provider_name
    FROM test_job_items ti JOIN test_jobs j ON j.id=ti.job_id
    WHERE ti.id=? AND ti.job_id=? AND j.status='running' AND j.tester_id=?`, itemID, jobID, testerID);
  if (!row) return null;
  return { mode: row.mode, title: row.title, providerName: row.provider_name };
}
