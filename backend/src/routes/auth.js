// Admin auth (single admin, bcrypt) and the Overview dashboard payload.
import bcrypt from 'bcryptjs';
import { writeJSON, fail, clientIP } from '../util.js';
import { nowISO, formatISO } from '../store.js';

export function adminExists(srv) {
  return srv.adminExists();
}

export async function seedAdmin(srv, password) {
  if (srv.adminExists()) return;
  if (password.length < 8) throw new Error('LOUNGE_ADMIN_PASSWORD must be at least 8 characters');
  const hash = bcrypt.hashSync(password, 10);
  srv.st.exec(`INSERT INTO admins(id, password_hash, created_at) VALUES(1, ?, ?)`, hash, nowISO());
}

function requireHeader(ctx) {
  if (ctx.req.headers['x-lounge-admin'] !== '1') fail(403, 'missing admin request header');
}

export function registerAuthRoutes(srv) {
  srv.add('GET', '/api/admin/status', 'public', async (ctx) => {
    let exists = false;
    try { exists = srv.adminExists(); } catch { fail(500, 'database unavailable'); }
    writeJSON(ctx.res, 200, {
      app: 'Lounge TV',
      needs_setup: !exists,
      authenticated: exists && srv.adminAuthenticated(ctx.req),
      version: srv.st.catalogVersion(),
      urls: srv.urlsFor(ctx.req),
    });
  });

  srv.add('POST', '/api/admin/setup', 'adminHeader', async (ctx) => {
    requireHeader(ctx);
    if (srv.adminExists()) fail(409, 'admin is already set up; sign in instead');
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const password = String(req.password || '');
    if (password.length < 8) fail(400, 'password must be at least 8 characters');
    if (password.length > 200) fail(400, 'password is too long');
    const hash = bcrypt.hashSync(password, 10);
    try {
      srv.st.exec(`INSERT INTO admins(id, password_hash, created_at) VALUES(1, ?, ?)`, hash, nowISO());
    } catch { fail(500, 'could not create admin'); }
    try { srv.createAdminSession(ctx.req, ctx.res); } catch { fail(500, 'admin created but session failed'); }
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/login', 'adminHeader', async (ctx) => {
    requireHeader(ctx);
    const ip = clientIP(ctx.req);
    if (srv.tooManyLoginAttempts(ip)) fail(429, 'too many attempts; wait a couple of minutes');
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const row = srv.st.queryOne(`SELECT password_hash FROM admins WHERE id=1`);
    if (!row) fail(409, 'admin is not set up yet');
    let ok = false;
    try { ok = bcrypt.compareSync(String(req.password || ''), row.password_hash); } catch { ok = false; }
    if (!ok) {
      srv.noteLoginFailure(ip);
      fail(401, 'incorrect password');
    }
    srv.clearLoginFailures(ip);
    srv.createAdminSession(ctx.req, ctx.res);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/logout', 'public', async (ctx) => {
    srv.clearAdminSession(ctx.req, ctx.res);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('GET', '/api/admin/dashboard', 'admin', async (ctx) => {
    handleDashboard(srv, ctx);
  });
}

function handleDashboard(srv, ctx) {
  const now = new Date();
  const onlineCutoff = formatISO(new Date(now.getTime() - 3 * 60 * 1000));
  const testerCutoff = formatISO(new Date(now.getTime() - 90 * 1000));
  const count = (sql, ...args) => {
    const row = srv.st.queryOne(sql, ...args);
    const key = row ? Object.values(row)[0] : 0;
    return Number(key) || 0;
  };

  const dash = {
    app: 'Lounge TV',
    version: srv.st.catalogVersion(),
    providers: count(`SELECT COUNT(*) AS n FROM providers`),
    collections: count(`SELECT COUNT(*) AS n FROM collections`),
    media: count(`SELECT COUNT(*) AS n FROM media_items`),
    devices: count(`SELECT COUNT(*) AS n FROM devices WHERE status='approved'`),
    pending_devices: count(`SELECT COUNT(*) AS n FROM devices WHERE status='pending' AND pairing_expires_at > ?`, nowISO()),
    online_devices: count(`SELECT COUNT(*) AS n FROM devices WHERE status='approved' AND last_seen_at > ?`, onlineCutoff),
    testers_total: count(`SELECT COUNT(*) AS n FROM testers`),
    testers_online: count(`SELECT COUNT(*) AS n FROM testers WHERE last_seen_at > ?`, testerCutoff),
    urls: srv.urlsFor(ctx.req),
  };

  const testSummary = { ok: 0, slow: 0, failed: 0, pending: 0 };
  try {
    const rows = srv.st.query(`
      SELECT t.status AS status, COUNT(*) AS n FROM test_job_items t
      WHERE t.tested_at IS NOT NULL AND t.id = (
        SELECT t2.id FROM test_job_items t2
        WHERE t2.provider_stream_id = t.provider_stream_id AND t2.tested_at IS NOT NULL
        ORDER BY t2.id DESC LIMIT 1
      ) GROUP BY t.status`);
    for (const r of rows) testSummary[r.status] = Number(r.n) || 0;
  } catch { /* keep zeros */ }
  dash.tests = testSummary;

  dash.providers_status = srv.st.query(`
    SELECT id, name, kind, enabled, last_import_status, COALESCE(last_import_at,'') AS last_import_at, last_import_message
    FROM providers ORDER BY id`).map((p) => ({
      id: p.id, name: p.name, kind: p.kind, enabled: p.enabled === 1,
      last_import_status: p.last_import_status, last_import_at: p.last_import_at,
      last_import_message: p.last_import_message,
    }));

  dash.recent_events = (srv.st.query(`
    SELECT e.id AS id, COALESCE(d.name,'') AS device, e.message AS message, e.kind AS kind, e.created_at AS created_at
    FROM playback_events e LEFT JOIN devices d ON d.id = e.device_id
    ORDER BY e.id DESC LIMIT 15`) || []).map((e) => ({
      id: e.id, device: e.device || '', message: e.message, kind: e.kind, created_at: e.created_at,
    }));

  dash.devices_status = srv.st.query(`
    SELECT d.id, d.name, d.kind, COALESCE(p.name,'') AS profile, d.status,
           COALESCE(d.last_seen_at,'') AS last_seen_at,
           COALESCE(d.playing_title,'') AS playing_title,
           COALESCE(d.playing_kind,'') AS playing_kind,
           COALESCE(d.playing_at,'') AS playing_at,
           CASE WHEN d.status='pending' THEN COALESCE(d.pairing_code,'') ELSE '' END AS pairing_code
    FROM devices d LEFT JOIN profiles p ON p.id = d.profile_id
    WHERE d.status IN ('approved','pending')
    ORDER BY CASE WHEN d.status='pending' THEN 0 ELSE 1 END, d.id DESC LIMIT 30`).map((d) => ({
      id: d.id, name: d.name, kind: d.kind, profile: d.profile || '', status: d.status,
      last_seen_at: d.last_seen_at || '',
      online: (d.last_seen_at || '') > onlineCutoff,
      playing_title: d.playing_title || '', playing_kind: d.playing_kind || '',
      playing_at: d.playing_at || '', pairing_code: d.pairing_code || '',
    }));

  dash.server_time = nowISO();
  writeJSON(ctx.res, 200, dash);
}
