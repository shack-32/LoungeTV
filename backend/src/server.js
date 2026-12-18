// HTTP server core: routing, auth guards, static admin SPA hosting.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  writeJSON, apiErr, parseCookieHeader, hashToken, randomToken, clientIP,
  isSecureRequest, bearerToken, computeUrls, parseTimeMs, jsonString, HttpError, fail,
} from './util.js';
import { nowISO, formatISO } from './store.js';

const ADMIN_COOKIE = 'lounge_admin';
const ADMIN_SESSION_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_JSON_BODY_GUARD = 4 << 20;

function compilePattern(pattern) {
  const keys = [];
  const rx = pattern.replace(/:([A-Za-z]+)/g, (_, k) => {
    keys.push(k);
    return '([^/]+)';
  });
  return { keys, regex: new RegExp(`^${rx}$`) };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export class LoungeServer {
  constructor(store, log, opts = {}) {
    this.st = store;
    this.log = log;
    this.port = opts.port || 8080;
    this.publicUrl = opts.publicUrl || '';
    this.imports = new Set();
    this.artworkRunning = false;
    this.artworkDirty = false;
    this.loginFails = new Map();
    this.routes = [];
    this.dir = dirname(fileURLToPath(import.meta.url));
    this.staticDir = join(this.dir, 'static');
    // Imports interrupted by a restart cannot still be running.
    try {
      store.exec(`UPDATE providers SET last_import_status='error', last_import_message='Import interrupted by server restart', import_started_at=NULL WHERE last_import_status='running'`);
    } catch { /* fresh db */ }
  }

  add(method, pattern, auth, handler) {
    const { keys, regex } = compilePattern(pattern);
    this.routes.push({ method, pattern, keys, regex, auth, handler });
  }

  // --- catalog helpers shared by route modules ---
  bumpCatalog() {
    try {
      this.st.bumpCatalogVersion();
    } catch (e) {
      this.log.error('could not bump catalog version', { error: e });
    }
  }

  cleanupOrphanMedia() {
    try {
      this.st.exec(`DELETE FROM media_items WHERE NOT EXISTS (SELECT 1 FROM collection_entries e WHERE e.media_id=media_items.id)`);
    } catch { /* ignore */ }
  }

  urlsFor(req) {
    return computeUrls(req, { port: this.port, publicUrl: this.publicUrl });
  }

  // --- admin session helpers ---
  adminExists() {
    const row = this.st.queryOne(`SELECT COUNT(*) AS n FROM admins`);
    return (row?.n || 0) > 0;
  }

  adminAuthenticated(req) {
    const cookies = parseCookieHeader(req);
    const token = cookies[ADMIN_COOKIE];
    if (!token) return false;
    const row = this.st.queryOne(`SELECT expires_at FROM admin_sessions WHERE token_hash=?`, hashToken(token));
    return !!row && parseTimeMs(row.expires_at) > Date.now();
  }

  tooManyLoginAttempts(ip) {
    const cutoff = Date.now() - 2 * 60 * 1000;
    const keep = (this.loginFails.get(ip) || []).filter((t) => t > cutoff);
    this.loginFails.set(ip, keep);
    return keep.length >= 8;
  }

  noteLoginFailure(ip) {
    const list = this.loginFails.get(ip) || [];
    list.push(Date.now());
    this.loginFails.set(ip, list);
  }

  clearLoginFailures(ip) {
    this.loginFails.delete(ip);
  }

  createAdminSession(req, res) {
    const token = randomToken(32);
    const now = new Date();
    this.st.exec(
      `INSERT INTO admin_sessions(token_hash, created_at, expires_at) VALUES(?,?,?)`,
      hashToken(token), formatISO(now), formatISO(new Date(now.getTime() + ADMIN_SESSION_TTL_MS)),
    );
    const secure = isSecureRequest(req) ? '; Secure' : '';
    const maxAge = Math.floor(ADMIN_SESSION_TTL_MS / 1000);
    res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`);
    this.st.exec(`DELETE FROM admin_sessions WHERE expires_at < ?`, nowISO());
  }

  clearAdminSession(req, res) {
    const cookies = parseCookieHeader(req);
    if (cookies[ADMIN_COOKIE]) {
      try { this.st.exec(`DELETE FROM admin_sessions WHERE token_hash=?`, hashToken(cookies[ADMIN_COOKIE])); } catch { /* ignore */ }
    }
    const secure = isSecureRequest(req) ? '; Secure' : '';
    res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; Max-Age=-1; HttpOnly; SameSite=Lax${secure}`);
  }

  // --- request handling ---
  async handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const query = url.searchParams;
    try {
      if (path === '/healthz' && req.method === 'GET') {
        return writeJSON(res, 200, { ok: true, time: nowISO() });
      }
      if (path === '/' ) {
        if (req.method !== 'GET') return apiErr(res, 404, 'not found');
        res.writeHead(302, { Location: '/admin' });
        return res.end();
      }
      if (path === '/admin' || path === '/admin/') {
        if (req.method !== 'GET') return apiErr(res, 404, 'not found');
        return this.serveAdminIndex(res);
      }
      if (path.startsWith('/static/')) {
        if (req.method !== 'GET') return apiErr(res, 404, 'not found');
        return this.serveStatic(res, path.slice('/static/'.length));
      }
      // API routes
      for (const route of this.routes) {
        if (route.method !== req.method) continue;
        const m = route.regex.exec(path);
        if (!m) continue;
        const params = {};
        route.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        const ctx = this.makeCtx(req, res, params, query);
        this.guard(route.auth, ctx);
        await route.handler(ctx);
        return;
      }
      return apiErr(res, 404, 'not found');
    } catch (e) {
      if (e instanceof HttpError) return apiErr(res, e.status, e.message);
      this.log.error('request failed', { error: e, method: req.method, path });
      if (!res.headersSent) return apiErr(res, 500, 'internal server error');
      try { res.end(); } catch { /* ignore */ }
    }
  }

  makeCtx(req, res, params, query) {
    let bodyPromise = null;
    return {
      srv: this,
      req,
      res,
      params,
      query,
      body: async () => {
        if (!bodyPromise) {
          bodyPromise = new Promise((resolveBody, reject) => {
            const chunks = [];
            let size = 0;
            req.on('data', (c) => {
              size += c.length;
              if (size > MAX_JSON_BODY_GUARD) { reject(new Error('empty request body')); req.destroy(); }
              else chunks.push(c);
            });
            req.on('end', () => {
              const text = Buffer.concat(chunks).toString('utf8');
              if (!text.trim()) return reject(new Error('empty request body'));
              try { resolveBody(JSON.parse(text)); } catch (e) { reject(e); }
            });
            req.on('error', reject);
          });
        }
        return bodyPromise;
      },
      // body that tolerates empty input (heartbeat etc.)
      bodyOrEmpty: async () => {
        try { return await this.body(); } catch { return {}; }
      },
      device: null,
      tester: null,
    };
  }

  guard(auth, ctx) {
    const { req, res } = ctx;
    if (auth === 'public') return;
    if (auth === 'admin' || auth === 'adminHeader') {
      if (auth === 'admin') {
        const cookies = parseCookieHeader(req);
        const token = cookies[ADMIN_COOKIE];
        if (!token) fail(401, 'admin login required');
        const row = this.st.queryOne(`SELECT expires_at FROM admin_sessions WHERE token_hash=?`, hashToken(token));
        if (!row || parseTimeMs(row.expires_at) <= Date.now()) fail(401, 'admin session expired');
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (req.headers['x-lounge-admin'] !== '1') fail(403, 'missing admin request header');
      }
      return;
    }
    if (auth === 'app') {
      const token = bearerToken(req);
      if (!token) fail(401, 'device token required');
      const row = this.st.queryOne(
        `SELECT id, COALESCE(profile_id, 0) AS profile_id, name, kind FROM devices WHERE token_hash=? AND status='approved'`,
        hashToken(token),
      );
      if (!row) fail(401, 'unknown or revoked device');
      if (!row.profile_id) fail(403, 'device has no profile');
      const ver = req.headers['x-app-version'] || '';
      this.st.exec(
        `UPDATE devices SET last_seen_at=?, last_seen_ip=?, app_version=CASE WHEN ?<>'' THEN ? ELSE app_version END WHERE id=?`,
        nowISO(), clientIP(req), ver, ver, row.id,
      );
      ctx.device = { id: row.id, profileId: row.profile_id, name: row.name, kind: row.kind };
      return;
    }
    if (auth === 'tester') {
      const token = bearerToken(req);
      if (!token) fail(401, 'tester token required');
      const row = this.st.queryOne(`SELECT id, name FROM testers WHERE token_hash=?`, hashToken(token));
      if (!row) fail(401, 'unknown tester token');
      this.st.exec(`UPDATE testers SET last_seen_at=? WHERE id=?`, nowISO(), row.id);
      ctx.tester = { id: row.id, name: row.name };
      return;
    }
  }

  async serveAdminIndex(res) {
    try {
      const html = await readFile(join(this.staticDir, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (e) {
      this.log.error('index.html missing', { error: e });
      apiErr(res, 500, 'admin panel missing');
    }
  }

  async serveStatic(res, rel) {
    const safe = normalize('/' + rel).slice(1);
    if (safe.startsWith('..')) return apiErr(res, 404, 'not found');
    try {
      const data = await readFile(join(this.staticDir, safe));
      const type = MIME[extname(safe)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch {
      apiErr(res, 404, 'not found');
    }
  }

  listen(port, host) {
    const server = createServer((req, res) => { void this.handle(req, res); });
    server.headersTimeout = 10_000;
    server.requestTimeout = 0;
    server.keepAliveTimeout = 120_000;
    return new Promise((resolveListen, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolveListen(server));
    });
  }
}

export function jsonStringSafe(v) {
  return jsonString(v);
}
