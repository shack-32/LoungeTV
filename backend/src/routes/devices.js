// Device pairing (public) + admin device management. Mirrors devices.go.
import { randomInt } from 'node:crypto';
import { writeJSON, fail, pathInt, randomToken, hashToken } from '../util.js';
import { nowISO, formatISO } from '../store.js';

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_TTL_MS = 10 * 60 * 1000;

function newPairingCode() {
  let code = '';
  for (let i = 0; i < 6; i++) code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  return code;
}

export function registerDeviceRoutes(srv) {
  srv.add('POST', '/api/app/pair/start', 'public', async (ctx) => {
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    let kind = String(req.kind || '').trim().toLowerCase();
    if (kind !== 'tv' && kind !== 'phone') kind = 'phone';
    let name = String(req.name || '').trim();
    if (!name) name = kind === 'tv' ? 'TV' : 'Android device';
    if (name.length > 80) name = name.slice(0, 80);
    let appVersion = String(req.app_version || '');
    if (appVersion.length > 40) appVersion = appVersion.slice(0, 40);
    const secret = randomToken(32);

    srv.st.exec(`DELETE FROM devices WHERE status='pending' AND pairing_expires_at < ?`, nowISO());

    const now = new Date();
    const expires = formatISO(new Date(now.getTime() + PAIRING_TTL_MS));
    let id = 0;
    let code = '';
    for (let attempt = 0; attempt < 8 && !id; attempt++) {
      code = newPairingCode();
      try {
        const res = srv.st.exec(
          `INSERT INTO devices(name, kind, status, pairing_code, pairing_expires_at, pairing_secret_hash, app_version, created_at) VALUES(?,?,?,?,?,?,?,?)`,
          name, kind, 'pending', code, expires, hashToken(secret), appVersion, formatISO(now),
        );
        id = Number(res.lastInsertRowid);
      } catch (e) {
        if (!String(e.message).toLowerCase().includes('unique')) fail(500, 'could not create pairing');
      }
    }
    if (!id) fail(500, 'could not allocate a pairing code');
    writeJSON(ctx.res, 200, {
      code, poll_token: secret, expires_at: expires, server_time: nowISO(), device_id: id,
    });
  });

  srv.add('GET', '/api/app/pair/status', 'public', async (ctx) => {
    const secret = (ctx.query.get('token') || '').trim();
    if (!secret) fail(400, 'token is required');
    const row = srv.st.queryOne(
      `SELECT id, status, profile_id, pairing_expires_at, name, kind FROM devices WHERE pairing_secret_hash=?`,
      hashToken(secret),
    );
    if (!row) return writeJSON(ctx.res, 200, { status: 'claimed' });
    if (row.status === 'pending') {
      if (row.pairing_expires_at && Date.parse(row.pairing_expires_at) < Date.now()) {
        return writeJSON(ctx.res, 200, { status: 'expired' });
      }
      return writeJSON(ctx.res, 200, { status: 'pending', expires_at: row.pairing_expires_at || '' });
    }
    if (row.status !== 'approved' || !row.profile_id) {
      return writeJSON(ctx.res, 200, { status: row.status });
    }
    const token = randomToken(32);
    const now = nowISO();
    const res = srv.st.exec(
      `UPDATE devices SET token_hash=?, pairing_secret_hash=NULL, last_seen_at=?, approved_at=COALESCE(approved_at,?) WHERE id=? AND pairing_secret_hash=?`,
      hashToken(token), now, now, row.id, hashToken(secret),
    );
    if (!Number(res.changes)) return writeJSON(ctx.res, 200, { status: 'claimed' });
    const prof = srv.st.queryOne(`SELECT name FROM profiles WHERE id=?`, row.profile_id);
    writeJSON(ctx.res, 200, {
      status: 'approved',
      token,
      device: { id: row.id, name: row.name, kind: row.kind },
      profile: { id: row.profile_id, name: prof?.name || '' },
      version: srv.st.catalogVersion(),
    });
  });

  srv.add('GET', '/api/admin/devices', 'admin', async (ctx) => {
    const list = loadAdminDevices(srv, true);
    const profiles = srv.st.query(`SELECT id, name FROM profiles ORDER BY id`).map((p) => ({ id: p.id, name: p.name }));
    writeJSON(ctx.res, 200, { devices: list, profiles });
  });

  srv.add('POST', '/api/admin/devices/:id/approve', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid device id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'profile_id is required'); }
    const profileID = parseInt(req.profile_id, 10);
    if (!Number.isFinite(profileID) || profileID <= 0) fail(400, 'profile_id is required');
    if (!srv.st.queryOne(`SELECT name FROM profiles WHERE id=?`, profileID)) fail(400, 'profile not found');
    const dev = srv.st.queryOne(`SELECT status FROM devices WHERE id=?`, id);
    if (!dev) fail(404, 'device not found');
    if (dev.status !== 'pending') fail(409, 'this device is not waiting for approval');
    srv.st.exec(`UPDATE devices SET status='approved', profile_id=?, approved_at=?, pairing_code=NULL, pairing_expires_at=NULL WHERE id=? AND status='pending'`, profileID, nowISO(), id);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/devices/:id/deny', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid device id'); }
    const dev = srv.st.queryOne(`SELECT status FROM devices WHERE id=?`, id);
    if (!dev) fail(404, 'device not found');
    if (dev.status !== 'pending') fail(409, 'only pending pairing requests can be denied');
    srv.st.exec(`UPDATE devices SET status='revoked', pairing_code=NULL, pairing_expires_at=NULL, pairing_secret_hash=NULL WHERE id=?`, id);
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('POST', '/api/admin/devices/:id/revoke', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid device id'); }
    const res = srv.st.exec(`UPDATE devices SET status='revoked', token_hash=NULL, pairing_code=NULL, pairing_expires_at=NULL, pairing_secret_hash=NULL, playing_media_id=NULL, playing_title='', playing_at=NULL WHERE id=?`, id);
    if (!Number(res.changes)) fail(404, 'device not found');
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('PUT', '/api/admin/devices/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid device id'); }
    let req;
    try { req = await ctx.body(); } catch { fail(400, 'invalid request'); }
    const name = String(req.name || '').trim();
    if (!name || name.length > 80) fail(400, 'device name is required (max 80 characters)');
    const profileID = parseInt(req.profile_id, 10);
    if (!srv.st.queryOne(`SELECT 1 AS one FROM profiles WHERE id=?`, profileID)) fail(400, 'profile not found');
    const res = srv.st.exec(`UPDATE devices SET name=?, profile_id=? WHERE id=? AND status='approved'`, name, profileID, id);
    if (!Number(res.changes)) fail(404, 'approved device not found');
    writeJSON(ctx.res, 200, { ok: true });
  });

  srv.add('DELETE', '/api/admin/devices/:id', 'admin', async (ctx) => {
    let id;
    try { id = pathInt(ctx.params, 'id'); } catch { fail(400, 'invalid device id'); }
    const res = srv.st.exec(`DELETE FROM devices WHERE id=?`, id);
    if (!Number(res.changes)) fail(404, 'device not found');
    writeJSON(ctx.res, 200, { ok: true });
  });
}

export function loadAdminDevices(srv, includeRevoked) {
  let query = `SELECT d.id, d.name, d.kind, d.status, COALESCE(d.profile_id,0) AS profile_id, COALESCE(p.name,'') AS profile_name,
      CASE WHEN d.status='pending' THEN COALESCE(d.pairing_code,'') ELSE '' END AS pairing_code,
      COALESCE(d.pairing_expires_at,'') AS pairing_expires_at, d.created_at, COALESCE(d.approved_at,'') AS approved_at,
      COALESCE(d.last_seen_at,'') AS last_seen_at, d.last_seen_ip, d.app_version,
      COALESCE(d.playing_title,'') AS playing_title, COALESCE(d.playing_kind,'') AS playing_kind,
      COALESCE(d.playing_episode,'') AS playing_episode, COALESCE(d.playing_at,'') AS playing_at
    FROM devices d LEFT JOIN profiles p ON p.id=d.profile_id`;
  if (!includeRevoked) query += ` WHERE d.status IN ('pending','approved')`;
  query += ` ORDER BY CASE d.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, d.id DESC LIMIT 100`;
  const onlineCutoff = formatISO(new Date(Date.now() - 3 * 60 * 1000));
  const playingCutoff = formatISO(new Date(Date.now() - 2 * 60 * 1000));
  return srv.st.query(query).map((d) => {
    let playingTitle = d.playing_title || '';
    let playingKind = d.playing_kind || '';
    let playingEpisode = d.playing_episode || '';
    let playingAt = d.playing_at || '';
    if (playingAt && playingAt < playingCutoff) {
      playingTitle = ''; playingKind = ''; playingEpisode = ''; playingAt = '';
    }
    return {
      id: d.id, name: d.name, kind: d.kind, status: d.status,
      profile_id: Number(d.profile_id) || 0, profile_name: d.profile_name || '',
      pairing_code: d.pairing_code || '', pairing_expires_at: d.pairing_expires_at || '',
      created_at: d.created_at, approved_at: d.approved_at || '',
      last_seen_at: d.last_seen_at || '', last_seen_ip: d.last_seen_ip || '',
      app_version: d.app_version || '',
      online: (d.last_seen_at || '') > onlineCutoff,
      playing_title: playingTitle, playing_kind: playingKind,
      playing_episode: playingEpisode, playing_at: playingAt,
    };
  });
}
