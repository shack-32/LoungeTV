// Shared helpers ported from backend/internal/connectors/types.go.
import { createHash } from 'node:crypto';

/**
 * Mirrors Go's str(m, key): missing/nil -> "", strings trimmed, numbers
 * rendered without a trailing ".0" when integral, booleans "true"/"false".
 */
export function strVal(obj, key) {
  if (obj === null || obj === undefined || typeof obj !== 'object') return '';
  const v = obj[key];
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'NaN';
    if (v === Infinity) return '+Inf';
    if (v === -Infinity) return '-Inf';
    if (Object.is(v, -0)) return '0';
    return String(v);
  }
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v).trim();
}

/** Go asMap: only plain JSON objects qualify; everything else is an empty object. */
export function asMap(v) {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) return v;
  return {};
}

/** Go asSlice: only arrays qualify; everything else is nil (null). */
export function asSlice(v) {
  return Array.isArray(v) ? v : null;
}

/** Go asInt: truncated numbers, trimmed decimal strings, everything else 0. */
export function asInt(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return 0;
    return Math.trunc(v);
  }
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^[+-]?[0-9]+$/.test(s)) return 0;
    const n = Number(s);
    if (!Number.isFinite(n)) return 0;
    return Math.trunc(n);
  }
  if (v !== null && typeof v === 'object' && typeof v.toString === 'function' && v.toString !== Object.prototype.toString) {
    return asInt(String(v));
  }
  return 0;
}

/** Returns the first trimmed non-empty value, or "". */
export function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s !== '') return s;
  }
  return '';
}

export function cloneHeaders(obj) {
  const out = {};
  if (obj !== null && obj !== undefined && typeof obj === 'object') {
    for (const k of Object.keys(obj)) out[k] = obj[k];
  }
  return out;
}

/** Go addIfMissing: skips empty values and headers already present in any case. */
export function addIfMissing(headers, key, value) {
  if (value === '' || value === null || value === undefined || headers === null || headers === undefined) return;
  const lower = String(key).toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === lower) return;
  }
  headers[key] = value;
}

/** SHA-1 of parts joined with "|", lowercase hex, first 20 characters. */
export function hashID(...parts) {
  const h = createHash('sha1');
  h.update(parts.map((p) => String(p)).join('|'), 'utf8');
  return h.digest('hex').slice(0, 20);
}

/** Resolve a possibly-relative image path against a playlist/API URL. */
export function resolveMediaURL(baseStr, raw) {
  raw = raw === null || raw === undefined ? '' : String(raw).trim();
  if (raw === '') return '';
  const b = baseStr === null || baseStr === undefined ? '' : String(baseStr).trim();
  let base;
  try {
    base = new URL(b);
  } catch {
    return raw;
  }
  if (!base.protocol) return raw;
  // Go url.Parse + IsAbs: a leading URI scheme means "already absolute".
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return raw;
  try {
    return new URL(raw, base).toString();
  } catch {
    return raw;
  }
}

/** Go backdropString: a string if http… or /…; or the first non-empty array string. */
export function backdropString(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.startsWith('http') || s.startsWith('/')) return s;
    return '';
  }
  if (Array.isArray(v)) {
    for (const it of v) {
      if (typeof it === 'string' && it.trim() !== '') return it.trim();
    }
  }
  return '';
}
