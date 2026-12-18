// Small HTTP/util helpers shared by the route modules. Behaviour mirrors the
// Go helpers in server.go (JSON errors, token hashing with SHA-256 hex so
// device/tester tokens issued by the Go server keep working, etc.).
import { randomBytes, createHash } from 'node:crypto';
import { networkInterfaces } from 'node:os';

export const MAX_JSON_BODY = 4 << 20;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function fail(status, message) {
  throw new HttpError(status, message);
}

export function writeJSON(res, status, value) {
  const body = value === undefined || value === null ? '' : JSON.stringify(value);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export function apiErr(res, status, msg) {
  writeJSON(res, status, { error: msg });
}

// Read and parse a JSON request body. Throws Error('empty request body') for
// empty input, matching the Go readJSON behaviour callers expect.
export function readJSON(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_JSON_BODY) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) {
        reject(new Error('empty request body'));
        return;
      }
      try {
        resolveBody(JSON.parse(text));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

export function pathInt(params, name) {
  const raw = String(params[name] ?? '');
  if (!/^\d+$/.test(raw)) throw new Error(`invalid ${name}`);
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`invalid ${name}`);
  return n;
}

export function randomToken(nBytes) {
  return randomBytes(nBytes).toString('hex');
}

export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function boolInt(v) {
  return v ? 1 : 0;
}

export function jsonString(v) {
  try {
    return JSON.stringify(v ?? {});
  } catch {
    return '{}';
  }
}

export function decodeJSONMap(raw) {
  if (!raw || !String(raw).trim()) return {};
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

export function decodeStringMap(raw) {
  const m = decodeJSONMap(raw);
  const out = {};
  for (const [k, v] of Object.entries(m)) out[k] = v === null || v === undefined ? '' : String(v);
  return out;
}

export function parseTimeMs(v) {
  if (!v) return 0;
  const ms = Date.parse(String(v));
  return Number.isFinite(ms) ? ms : 0;
}

export function parseCookieHeader(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function clientIP(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) {
    const first = String(xff).split(',')[0].trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || '';
}

export function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.toLowerCase() === 'https';
}

export function bearerToken(req) {
  const h = (req.headers.authorization || '').trim();
  if (h.length > 7 && h.slice(0, 7).toLowerCase() === 'bearer ') return h.slice(7).trim();
  return '';
}

export function placeholders(n) {
  if (n <= 0) return '';
  return Array.from({ length: n }, () => '?').join(',');
}

export function firstNonEmptyStr(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim() !== '') return v.trim();
  }
  return '';
}

// --- server URLs for the admin panel ---------------------------------------

// LAN IPv4 addresses of this machine (for "network" URLs on the same Wi-Fi).
export function lanAddresses() {
  const out = [];
  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const e of entries || []) {
      if (e.family === 'IPv4' && !e.internal) out.push(e.address);
    }
  }
  return out;
}

// Build the URL set shown in the admin panel.
// - remote: the public URL this request arrived through (X-Forwarded-* aware),
//   or LOUNGE_PUBLIC_URL when configured on the VPS.
// - network: http://<LAN-IP>:<port>/admin for each local interface address.
export function computeUrls(req, { port, publicUrl }) {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = (typeof protoHeader === 'string' && protoHeader) || (req.socket?.encrypted ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${port}`;
  const requestOrigin = `${proto}://${host}`;
  const pub = publicUrl ? String(publicUrl).trim().replace(/\/+$/, '') : '';
  const remote = pub || requestOrigin;
  const network = lanAddresses().map((ip) => `http://${ip}:${port}/admin`);
  if (!network.length) network.push(`http://localhost:${port}/admin`);
  return {
    remote,
    remote_admin: `${remote}/admin`,
    request_origin: requestOrigin,
    network,
    public_url: pub || null,
  };
}

// Minimal structured logger matching the Go server's slog-ish output.
export function makeLog() {
  const fmt = (level, msg, attrs) => {
    const parts = [new Date().toISOString(), `level=${level}`, `msg=${JSON.stringify(msg)}`];
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) parts.push(`${k}=${v instanceof Error ? v.message : JSON.stringify(v)}`);
    }
    console.log(parts.join(' '));
  };
  return {
    info: (msg, attrs) => fmt('INFO', msg, attrs),
    warn: (msg, attrs) => fmt('WARN', msg, attrs),
    error: (msg, attrs) => fmt('ERROR', msg, attrs),
    debug: (msg, attrs) => fmt('DEBUG', msg, attrs),
  };
}
