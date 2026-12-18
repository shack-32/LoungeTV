// Provider CRUD + views (secrets masked), mirroring providers.go.
import { writeJSON, fail, pathInt, boolInt, jsonString, decodeJSONMap } from '../util.js';
import { nowISO } from '../store.js';

export const SECRET_MASK = '••••••';
const STALKER_MAC_RE = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

export function loadProvider(srv, id) {
  const row = srv.st.queryOne(`
    SELECT id, name, kind, config_json, state_json, enabled, refresh_minutes,
      COALESCE(last_import_at,'') AS last_import_at, last_import_status, last_import_message,
      COALESCE(import_started_at,'') AS import_started_at
    FROM providers WHERE id=?`, id);
  if (!row) throw new Error('provider not found');
  return {
    id: row.id, name: row.name, kind: row.kind,
    configJson: row.config_json, stateJson: row.state_json,
    enabled: row.enabled === 1, refreshMinutes: row.refresh_minutes,
    lastImportAt: row.last_import_at || '', lastStatus: row.last_import_status,
    lastMessage: row.last_import_message || '', importStarted: row.import_started_at || '',
  };
}

export function maskConfig(kind, cfg) {
  const out = { ...cfg };
  if (kind === 'xtream' || kind === 'stalker') {
    if (typeof out.password === 'string' && out.password !== '') out.password = SECRET_MASK;
  }
  return out;
}

export function validateProvider(kind, cfg) {
  const v = (k) => (typeof cfg[k] === 'string' ? cfg[k].trim() : '');
  switch (kind) {
    case 'm3u':
      if (!v('url')) throw new Error('M3U playlist URL is required');
      if (!v('url').startsWith('http://') && !v('url').startsWith('https://')) {
        throw new Error('M3U playlist URL must start with http:// or https://');
      }
      break;
    case 'xtream':
      if (!v('server')) throw new Error('Xtream server URL is required');
      if (!v('username')) throw new Error('Xtream username is required');
      if (!v('password')) throw new Error('Xtream password is required');
      break;
    case 'stalker':
      if (!v('portal')) throw new Error('Stalker portal URL is required');
      if (!v('portal').startsWith('http://') && !v('portal').startsWith('https://')) {
        throw new Error('Stalker portal URL must start with http:// or https://');
      }
      if (!STALKER_MAC_RE.test(v('mac'))) throw new Error('Stalker MAC must look like 00:1A:79:12:34:56');
      break;
    default:
      throw new Error(`unknown provider kind "${kind}"`);
  }
}

export function providerViewById(srv, id) {
  const row = srv.st.queryOne(`
    SELECT id, name, kind, config_json, enabled, refresh_minutes,
      COALESCE(last_import_at,'') AS last_import_at, last_import_status, last_import_message,
      last_import_counts, COALESCE(import_started_at,'') AS import_started_at, created_at
    FROM providers WHERE id=?`, id);
  if (!row) throw new Error('provider not found');
  let counts = {};
  if (row.last_import_counts && String(row.last_import_counts).trim()) {
    try { counts = JSON.parse(row.last_import_counts) || {}; } catch { counts = {}; }
  }
  const c = srv.st.queryOne(`
    SELECT
      COALESCE(SUM(CASE WHEN kind='live' AND active=1 THEN 1 ELSE 0 END),0) AS live_count,
      COALESCE(SUM(CASE WHEN kind='movie' AND active=1 THEN 1 ELSE 0 END),0) AS movie_count,
      COALESCE(SUM(CASE WHEN kind='series' AND active=1 THEN 1 ELSE 0 END),0) AS series_count
    FROM provider_items WHERE provider_id=?`, id);
  const ep = srv.st.queryOne(`
    SELECT COUNT(*) AS n FROM provider_episodes e JOIN provider_items i ON i.id=e.provider_item_id
    WHERE i.provider_id=? AND e.active=1`, id);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    config: maskConfig(row.kind, decodeJSONMap(row.config_json)),
    enabled: row.enabled === 1,
    refresh_minutes: row.refresh_minutes,
    last_import_at: row.last_import_at || '',
    last_import_status: row.last_import_status,
    last_import_message: row.last_import_message || '',
    last_import_counts: counts,
    import_started_at: row.import_started_at || '',
    importing: srv.imports.has(Number(id)),
    live_count: Number(c?.live_count) || 0,
    movie_count: Number(c?.movie_count) || 0,
    series_count: Number(c?.series_count) || 0,
    episode_count: Number(ep?.n) || 0,
    created_at: row.created_at,
  };
}

function trimConfigStrings(cfg) {
  const out = { ...(cfg || {}) };
  for (const [k, v] of Object.entries(out)) {
    if (typeof v === 'string') out[k] = v.trim();
  }
  return out;
}

export function registerProviderRoutes(srv, imports) {
  srv.add('GET', '/api/admin/providers', 'admin', async (ctx) => {
    const rows = srv.st.query(`SELECT id FROM providers ORDER BY id`);
    const out = [];
    for (const r of rows) {
      try { out.push(providerViewById(srv, r.id)); } catch { /* skip */ }
    }
    writeJSON(ctx.res, 200, { providers: out });
  });

  srv.add('POST', '/api/admin/providers', 'admin', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const name = String(req.name || '').trim();
    if (!name) fail(400, 'provider name is required');
    let cfg = trimConfigStrings(req.config || {});
    if (req.kind === 'stalker' && typeof cfg.mac === 'string' && cfg.mac !== '') {
      cfg.mac = cfg.mac.trim().toUpperCase();
    }
    try { validateProvider(req.kind, cfg); } catch (e) { fail(400, e.message); }
    const refresh = Math.max(0, parseInt(req.refresh_minutes, 10) || 0);
    const enabled = req.enabled === undefined || req.enabled === null ? true : !!req.enabled;
    const now = nowISO();
    const res = srv.st.exec(
      `INSERT INTO providers(name, kind, config_json, state_json, enabled, refresh_minutes, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)`,
      name, req.kind, jsonString(cfg), '{}', boolInt(enabled), refresh, now, now,
    );
    const id = Number(res.lastInsertRowid);
    writeJSON(ctx.res, 201, providerViewById(srv, id));
  });

  srv.add('PUT', '/api/admin/providers/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid provider id'); }
    if (srv.imports.has(id)) fail(409, 'provider is importing; wait for it to finish');
    let old;
    try { old = loadProvider(srv, id); } catch (e) {
      if (e.message.includes('not found')) fail(404, 'provider not found');
      fail(500, 'could not load provider');
    }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const name = String(req.name || '').trim();
    if (!name) fail(400, 'provider name is required');
    const oldCfg = decodeJSONMap(old.configJson);
    let cfg = req.config === undefined || req.config === null ? oldCfg : trimConfigStrings(req.config);
    if (typeof oldCfg.password === 'string' && oldCfg.password !== '' && cfg.password === SECRET_MASK) {
      cfg.password = oldCfg.password;
    }
    if (old.kind === 'stalker' && typeof cfg.mac === 'string' && cfg.mac !== '') {
      cfg.mac = cfg.mac.trim().toUpperCase();
    }
    try { validateProvider(old.kind, cfg); } catch (e) { fail(400, e.message); }
    const refresh = Math.max(0, parseInt(req.refresh_minutes, 10) || 0);
    const enabled = req.enabled === undefined || req.enabled === null ? old.enabled : !!req.enabled;
    srv.st.exec(
      `UPDATE providers SET name=?, config_json=?, state_json='{}', enabled=?, refresh_minutes=?, updated_at=? WHERE id=?`,
      name, jsonString(cfg), boolInt(enabled), refresh, nowISO(), id,
    );
    writeJSON(ctx.res, 200, providerViewById(srv, id));
  });

  srv.add('DELETE', '/api/admin/providers/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid provider id'); }
    if (srv.imports.has(id)) fail(409, 'provider is importing; wait for it to finish');
    const used = srv.st.queryOne(`SELECT COUNT(*) AS n FROM media_sources WHERE provider_id=?`, id);
    const usedN = Number(used?.n) || 0;
    if (usedN > 0) fail(409, `provider is used by ${usedN} curated source(s); remove those sources first`);
    const res = srv.st.exec(`DELETE FROM providers WHERE id=?`, id);
    if (!Number(res.changes)) fail(404, 'provider not found');
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/providers/:id/import', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid provider id'); }
    let started;
    try {
      started = imports.beginImport(id);
    } catch (e) {
      const status = String(e.message).includes('not found') ? 404 : 500;
      fail(status, e.message);
    }
    writeJSON(ctx.res, 202, { started, provider: providerViewById(srv, id) });
  });

  srv.add('GET', '/api/admin/providers/:id/import', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid provider id'); }
    try {
      writeJSON(ctx.res, 200, { provider: providerViewById(srv, id) });
    } catch { fail(404, 'provider not found'); }
  });
}
