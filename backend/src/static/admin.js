'use strict';

/* ------------------------------------------------------------------ *
 * Lounge TV admin core: helpers, auth shell, overview, providers, library
 * ------------------------------------------------------------------ */

const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  broadcast: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="m3 13 9 5 9-5"/>',
  shelves: '<path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  devices: '<rect x="2.5" y="4" width="13" height="10" rx="2"/><path d="M6.5 18h5M9 14v4"/><rect x="17" y="9" width="4.5" height="11" rx="1.5"/>',
  pulse: '<path d="M3 12h4l2.5-7 4.5 14 2.5-7H21"/>',
  logout: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M15 16l4-4-4-4M19 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.4-3.6L4 9M4 4v5h5M4 13a8 8 0 0 0 14.4 3.6L20 15M20 20v-5h-5"/>',
  trash: '<path d="M4 7h16M9 7V4.5h6V7M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7M10 11v5.5M14 11v5.5"/>',
  edit: '<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m13.5 7 3 3"/>',
  play: '<path d="M8 5.5v13l11-6.5-11-6.5Z"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  up: '<path d="m6 14 6-6 6 6"/>',
  down: '<path d="m6 10 6 6 6-6"/>',
  left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  alert: '<path d="M12 4 3 20h18L12 4Z"/><path d="M12 10v4M12 17h.01"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  terminal: '<path d="m5 7 5 5-5 5M12 17h7"/>',
  tv: '<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M8 21h8M12 18v3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4M10 9.5v5l4-2.5-4-2.5Z"/>',
  link: '<path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.5Z"/>',
  shield: '<path d="M12 3 5 6v5c0 4.4 2.9 8.4 7 10 4.1-1.6 7-5.6 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/>',
  wifi: '<path d="M3.5 9.5a13 13 0 0 1 17 0M6.5 12.5a8.5 8.5 0 0 1 11 0M9.5 15.5a4 4 0 0 1 5 0M12 19h.01"/>',
  routes: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H14a3 3 0 0 0 0-6h-4a3 3 0 0 1 0-6h5.5"/>'
};

const APP = {
  authenticated: false,
  route: { page: 'overview', id: null },
  timers: [],
  providers: [],
  collections: [],
  profiles: [],
  lib: { provider_id: '', kind: '', category: '', q: '', page: 1 },
  libData: null,
  picker: null,
  collectionDetail: null,
  confirmFn: null,
  dashboard: null,
  devicesData: null
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function ic(name, size = 18) {
  const body = ICONS[name] || '';
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
function markSvg(size = 22) {
  return `<svg viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="11" width="36" height="24" rx="5"/><path d="M17 41h14M24 35v6M19 22.5c1.6-2.2 4-2.2 5 0s3.4 2.2 5 0"/></svg>`;
}
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function safeUrl(u) {
  u = String(u || '').trim();
  return /^https?:\/\//i.test(u) || u.startsWith('/') ? u : '';
}
function fmtNum(n) { return new Intl.NumberFormat().format(Number(n) || 0); }
function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const opts = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return new Intl.DateTimeFormat(undefined, opts).format(d);
}
function timeAgo(iso) {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)} d ago`;
  return fmtDate(iso);
}
function kindLabel(k) { return k === 'live' ? 'Live TV' : k === 'movie' ? 'Movies' : k === 'series' ? 'Series' : 'All'; }
function providerKindLabel(k) { return k === 'm3u' ? 'M3U' : k === 'xtream' ? 'Xtream' : k === 'stalker' ? 'MAG / Stalker' : k; }
function scopeLabel(scope) {
  if (scope === 'live_all') return 'Every live source';
  if (scope === 'vod_sample') return 'VOD sample · up to 2 per provider';
  if (scope === 'source') return 'Single source';
  if (scope === 'provider_live') return 'Provider live channels';
  if (scope === 'provider_sample') return 'Provider VOD sample · up to 2';
  if (scope === 'provider_item') return 'One library title';
  return scope;
}
function modeLabel(mode) { return mode === 'deep' ? 'Deep' : 'Quick'; }
function testCountLabel(n) { return n === 1 ? '1 stream' : `${n} streams`; }
function thumbHtml(url, kind, extra = '') {
  const u = safeUrl(url);
  return `<div class="thumb ${kind === 'live' ? 'logo' : ''} ${extra}">${ic(kind === 'live' ? 'tv' : 'film', 17)}${u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</div>`;
}
function schedule(fn, ms) {
  const id = setTimeout(() => { APP.timers = APP.timers.filter(t => t !== id); fn(); }, ms);
  APP.timers.push(id);
  return id;
}
function every(fn, ms) { const id = setInterval(fn, ms); APP.timers.push(id); return id; }
function clearTimers() {
  for (const id of APP.timers) { clearTimeout(id); clearInterval(id); }
  APP.timers = [];
}
function formFieldFocused() {
  const a = document.activeElement;
  const v = $('#view');
  return !!(a && v && v.contains(a) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName));
}

/* ------------------------------ API ------------------------------ */

async function adminApi(path, { method = 'GET', body, noAuthRedirect = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') headers['X-Lounge-Admin'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, headers, credentials: 'same-origin', cache: 'no-store', body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new Error('Could not reach the backend.');
  }
  if (res.status === 401 && !noAuthRedirect) {
    APP.authenticated = false;
    clearTimers();
    closeDlgSilent();
    renderLogin('Your session ended. Sign in again to continue.');
    throw new Error('Signed out');
  }
  const text = await res.text();
  let data = null;
  if (text) { try { data = JSON.parse(text); } catch (e) { data = null; } }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data ?? {};
}

/* --------------------------- UI primitives ----------------------- */

function toast(message, type = 'success') {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`;
  el.innerHTML = `<span class="t-ico">${ic(type === 'error' ? 'alert' : 'check', 16)}</span><span>${esc(message)}</span>`;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('leaving'); setTimeout(() => el.remove(), 220); }, type === 'error' ? 6000 : 3600);
}
function setBusy(btn, busy, label = 'Working…') {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.orig) btn.dataset.orig = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="spin">${ic('refresh', 15)}</span><span>${esc(label)}</span>`;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.orig) { btn.innerHTML = btn.dataset.orig; delete btn.dataset.orig; }
  }
}
function showFormError(sel, msg) {
  const el = $(sel);
  if (!el) return;
  el.innerHTML = msg ? `<div class="form-error">${ic('alert', 16)}<span>${esc(msg)}</span></div>` : '';
}
function openDialog({ title, sub = '', body = '', foot = '', mode = 'side', narrow = false, onClose = null }) {
  const dlg = $('#dlg');
  dlg.className = 'sheet ' + (mode === 'center' ? 'dlg-center' + (narrow ? ' narrow' : '') : 'dlg-side');
  dlg.innerHTML = `<div class="dlg-head"><div><h2 id="dlg-title">${esc(title)}</h2>${sub ? `<p class="dlg-sub">${esc(sub)}</p>` : ''}</div><button class="btn ghost icon small" type="button" onclick="closeDlg()" aria-label="Close">${ic('x', 18)}</button></div><div class="dlg-body">${body}</div>${foot ? `<div class="dlg-foot">${foot}</div>` : ''}`;
  dlg.onclose = () => { document.body.classList.remove('modal-open'); if (onClose) onClose(); };
  dlg.onclick = e => { if (e.target === dlg) closeDlg(); };
  if (!dlg.open) dlg.showModal();
  document.body.classList.add('modal-open');
}
function closeDlg() { const d = $('#dlg'); if (d.open) d.close(); }
function closeDlgSilent() { const d = $('#dlg'); if (d && d.open) { d.onclose = null; d.close(); document.body.classList.remove('modal-open'); } }
function confirmAction(title, message, label, fn) {
  APP.confirmFn = fn;
  openDialog({
    title, mode: 'center', narrow: true,
    body: `<p class="small-text muted" style="line-height:1.55">${esc(message)}</p>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="button" onclick="runConfirm()">${esc(label)}</button>`,
    onClose: () => { APP.confirmFn = null; }
  });
}
function runConfirm() { const fn = APP.confirmFn; APP.confirmFn = null; closeDlg(); if (fn) fn(); }
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); toast('Copied to clipboard.'); return; }
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
    toast('Copied to clipboard.');
  } catch (e) { toast('Copy failed — select the text and copy it manually.', 'error'); }
}

function skeletonPage() {
  return `<div class="page"><div class="skel skel-line" style="height:28px;width:210px;margin-bottom:14px"></div><div class="skel skel-line w60" style="margin-bottom:26px"></div><div class="stats">${'<div class="skel" style="height:108px;border-radius:14px"></div>'.repeat(4)}</div><div style="height:20px"></div><div class="skel skel-block"></div><div class="skel skel-block"></div></div>`;
}
function renderError(message) {
  $('#view').innerHTML = `<div class="page"><div class="panel"><div class="empty"><div class="empty-ico">${ic('alert', 20)}</div><h3>That didn’t load</h3><p>${esc(message)}</p><button class="btn primary" onclick="handleRoute()">${ic('refresh', 15)} Try again</button></div></div></div>`;
}
function emptyHtml(icon, title, text, action = '') {
  return `<div class="empty"><div class="empty-ico">${ic(icon, 20)}</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div>`;
}
function statusPill(status) {
  const map = { ok: ['ok', 'OK'], slow: ['warn', 'Slow'], failed: ['fail', 'Failed'], pending: ['outline', 'Waiting'], running: ['info', 'Running'] };
  const m = map[status] || ['', status || 'Untested'];
  return `<span class="pill ${m[0]}">${m[1]}</span>`;
}

/* ----------------------------- Auth ------------------------------ */

function authShell({ title, desc, form, foot }) {
  return `<div class="auth-shell">
    <aside class="auth-aside">
      <a class="auth-brand" href="/admin"><span class="mark">${markSvg(20)}</span>Lounge TV</a>
      <div><h2>One quiet place for the living-room screen.</h2><p>Curate live channels, movies and series from every provider. Keep the remote simple.</p></div>
      <div class="aside-foot"><span class="dot"></span>Private control room</div>
    </aside>
    <main class="auth-panel"><div class="auth-card">
      <h1>${esc(title)}</h1><p class="lede">${esc(desc)}</p>
      ${form}<p class="auth-foot">${esc(foot)}</p>
    </div></main>
  </div>`;
}
function renderLogin(message = '') {
  clearTimers(); APP.authenticated = false; document.title = 'Sign in · Lounge TV';
  $('#app').innerHTML = authShell({
    title: 'Welcome back',
    desc: 'Sign in with the single admin password to manage the shelves, pair devices and run stream checks.',
    form: `<form class="auth-form" id="login-form" novalidate>
      <div class="field"><label for="login-password">Admin password</label><input id="login-password" type="password" autocomplete="current-password" required autofocus></div>
      <div id="login-error">${message ? `<div class="form-error">${ic('alert', 16)}<span>${esc(message)}</span></div>` : ''}</div>
      <button class="btn primary" id="login-btn" type="submit">Sign in</button>
    </form>`,
    foot: 'The admin password is stored as a bcrypt hash on your server.'
  });
  $('#login-form').addEventListener('submit', handleLogin);
}
async function handleLogin(e) {
  e.preventDefault();
  const pw = $('#login-password').value;
  const btn = $('#login-btn');
  if (!pw) { showFormError('#login-error', 'Enter the admin password.'); return; }
  setBusy(btn, true, 'Signing in…');
  showFormError('#login-error', '');
  try {
    await adminApi('/api/admin/login', { method: 'POST', body: { password: pw }, noAuthRedirect: true });
    APP.authenticated = true;
    await enterApp();
  } catch (err) {
    showFormError('#login-error', err.message);
    setBusy(btn, false);
  }
}
function renderSetup() {
  clearTimers(); APP.authenticated = false; document.title = 'Set up · Lounge TV';
  $('#app').innerHTML = authShell({
    title: 'Set up the control room',
    desc: 'Choose the single admin password. You’ll use it to enter this panel; the TV never sees it.',
    form: `<form class="auth-form" id="setup-form" novalidate>
      <div class="field"><label for="setup-pw">Admin password</label><input id="setup-pw" type="password" autocomplete="new-password" minlength="8" required autofocus><div class="hint">At least 8 characters.</div></div>
      <div class="field"><label for="setup-pw2">Repeat password</label><input id="setup-pw2" type="password" autocomplete="new-password" minlength="8" required></div>
      <div id="setup-error"></div>
      <button class="btn primary" id="setup-btn" type="submit">Create admin password</button>
    </form>`,
    foot: 'This screen disappears once an admin password exists.'
  });
  $('#setup-form').addEventListener('submit', handleSetup);
}
async function handleSetup(e) {
  e.preventDefault();
  const pw = $('#setup-pw').value, pw2 = $('#setup-pw2').value;
  const btn = $('#setup-btn');
  if (pw.length < 8) { showFormError('#setup-error', 'Use at least 8 characters.'); return; }
  if (pw !== pw2) { showFormError('#setup-error', 'The two passwords do not match.'); return; }
  setBusy(btn, true, 'Creating…');
  showFormError('#setup-error', '');
  try {
    await adminApi('/api/admin/setup', { method: 'POST', body: { password: pw }, noAuthRedirect: true });
    APP.authenticated = true;
    await enterApp();
  } catch (err) {
    showFormError('#setup-error', err.message);
    setBusy(btn, false);
  }
}
async function logout() {
  try { await adminApi('/api/admin/logout', { method: 'POST', body: {}, noAuthRedirect: true }); } catch (e) {}
  clearTimers(); closeDlgSilent();
  if (location.hash) history.replaceState(null, '', location.pathname);
  renderLogin();
}
async function enterApp() {
  renderShell();
  if (!location.hash || location.hash === '#/' || location.hash === '#') history.replaceState(null, '', location.pathname + location.search + '#/overview');
  await handleRoute();
}

/* ------------------------------ Shell ---------------------------- */

const NAV = [
  ['overview', 'Overview', 'grid'],
  ['providers', 'Providers', 'broadcast'],
  ['library', 'Library', 'layers'],
  ['collections', 'Collections', 'shelves'],
  ['devices', 'Devices', 'devices'],
  ['tests', 'Tests', 'pulse']
];
function renderShell() {
  document.title = 'Control room · Lounge TV';
  $('#app').innerHTML = `<div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#/overview" aria-label="Lounge TV overview"><span class="brand-mark">${markSvg(20)}</span><span><span class="brand-name">Lounge TV</span><span class="brand-sub" style="display:block">Control room</span></span></a>
      <nav class="side-nav" aria-label="Sections">
        ${NAV.map(([page, label, icon]) => `<a class="nav-link" data-nav="${page}" href="#/${page}">${ic(icon, 18)}<span>${label}</span><span class="nav-count" id="nav-count-${page}" hidden></span></a>`).join('')}
      </nav>
      <div class="side-foot">
        <div class="side-user"><strong>Single admin</strong>Private session</div>
        <button class="logout-btn" type="button" onclick="logout()" aria-label="Sign out">${ic('logout', 18)}<span class="logout-label">Sign out</span></button>
      </div>
    </aside>
    <main class="main" id="view" tabindex="-1"></main>
  </div>`;
  updateNav();
}
function updateNav() {
  const page = APP.route.page;
  const active = page === 'job' ? 'tests' : page;
  $$('.nav-link').forEach(a => {
    const on = a.dataset.nav === active;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}
function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean).map(p => decodeURIComponent(p));
  if (parts[0] === 'tests' && parts[1] === 'job' && parts[2]) return { page: 'job', id: Number(parts[2]) };
  return { page: parts[0] || 'overview', id: parts[1] ? Number(parts[1]) : null };
}
function navTo(hash) {
  const target = '#/' + hash;
  if (location.hash === target) handleRoute(); else location.hash = target;
}
async function handleRoute() {
  if (!APP.authenticated) return;
  clearTimers();
  closeDlgSilent();
  APP.route = parseHash();
  updateNav();
  const view = $('#view');
  if (view) view.scrollTop = 0;
  window.scrollTo(0, 0);
  switch (APP.route.page) {
    case 'overview': await renderOverview(); break;
    case 'providers': await renderProviders(); break;
    case 'library': await renderLibrary(); break;
    case 'collections': if (APP.route.id) await renderCollectionDetail(APP.route.id); else await renderCollections(); break;
    case 'devices': await renderDevices(); break;
    case 'tests': await renderTests(); break;
    case 'job': await renderJobDetail(APP.route.id); break;
    default: navTo('overview');
  }
}

/* ----------------------------- Profiles -------------------------- */

function profileOptions(selectedId) {
  let profiles = APP.profiles || [];
  if (!profiles.length) profiles = [{ id: 1, name: 'Granny' }, { id: 2, name: 'Me' }];
  return profiles.map(p => `<option value="${Number(p.id)}" ${Number(p.id) === Number(selectedId) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
}
function defaultProfileId(kind) {
  const profiles = APP.profiles || [];
  const wanted = kind === 'tv' ? 'Granny' : 'Me';
  const found = profiles.find(p => p.name.toLowerCase() === wanted.toLowerCase());
  return found ? found.id : (profiles[0] ? profiles[0].id : 0);
}

/* ----------------------------- Overview -------------------------- */

async function renderOverview() {
  $('#view').innerHTML = skeletonPage();
  await refreshOverview(false);
}
async function refreshOverview(isPoll) {
  if (!APP.authenticated) return;
  if (APP.route.page !== 'overview') return;
  if (isPoll && (formFieldFocused() || $('#dlg').open)) {
    schedule(() => refreshOverview(true), 5000);
    return;
  }
  try {
    const [dash, devices, settings] = await Promise.all([
      adminApi('/api/admin/dashboard'),
      adminApi('/api/admin/devices'),
      adminApi('/api/admin/settings').catch(() => null),
    ]);
    if (APP.route.page !== 'overview') return;
    APP.dashboard = dash;
    APP.settings = settings;
    APP.devicesData = devices;
    APP.profiles = devices.profiles || [];
    paintOverview(dash);
  } catch (e) {
    if (e.message === 'Signed out') return;
    if (!isPoll) { renderError(e.message); return; }
  }
  if (APP.route.page === 'overview' && APP.authenticated) schedule(() => refreshOverview(true), 5000);
}
function providerStatusPill(p) {
  if (p.importing || p.last_import_status === 'running') return `<span class="pill info">${ic('refresh', 13)} Importing</span>`;
  if (p.last_import_status === 'ok') return `<span class="pill ok">Ready</span>`;
  if (p.last_import_status === 'error') return `<span class="pill fail">Import failed</span>`;
  return `<span class="pill outline">Not imported</span>`;
}
function pendingItemsHtml(devices, selectPrefix) {
  if (!devices.length) return '';
  return `<div class="pending-strip">
    <div class="pending-title">${ic('tv', 17)} Waiting for approval <span class="pill accent">${devices.length} code${devices.length > 1 ? 's' : ''}</span></div>
    ${devices.map(p => `<div class="pending-item">
      <span class="pair-code">${esc(p.pairing_code)}</span>
      <div class="pending-meta"><div class="title-line">${esc(p.name || 'Android device')}</div><div class="meta-line">${p.kind === 'tv' ? 'Android TV' : 'Phone'} · entered from the device · expires ${fmtDate(p.pairing_expires_at)}</div></div>
      <div class="pending-actions">
        <select class="input small" id="${selectPrefix}-prof-${Number(p.id)}" aria-label="Profile for ${esc(p.name || 'device')}">${profileOptions(p.profile_id || defaultProfileId(p.kind))}</select>
        <button class="btn small primary" type="button" onclick="approveDevice(${Number(p.id)}, '${selectPrefix}-prof-${Number(p.id)}')">${ic('check', 14)} Approve</button>
        <button class="btn small danger" type="button" onclick="denyDevice(${Number(p.id)})">Deny</button>
      </div>
    </div>`).join('')}
  </div>`;
}
function urlsPanelHtml(urls) {
  const u = urls || {};
  const remote = u.remote_admin || (u.remote ? u.remote + '/admin' : '');
  const network = Array.isArray(u.network) ? u.network : [];
  const row = (label, value, note) => value ? `<div class="url-row">
      <div class="url-main"><div class="url-label">${esc(label)}</div><div class="url-value mono">${esc(value)}</div>${note ? `<div class="url-note">${esc(note)}</div>` : ''}</div>
      <div class="url-actions"><a class="btn small" href="${esc(value)}" target="_blank" rel="noopener">${ic('external', 13)} Open</a><button class="btn small" type="button" onclick="copyText('${esc(value).replace(/'/g, "\\'")}')">${ic('copy', 13)} Copy</button></div>
    </div>` : '';
  if (!remote && !network.length) return '';
  return `<section class="panel urls-panel">
    <div class="panel-head"><h2>${ic('link', 16)} Server URLs</h2><span class="panel-note">use these on the TV, phone and tester PC</span></div>
    <div class="list">
      ${row('Remote URL', remote, u.public_url ? '' : 'The address used to reach this panel right now. On the VPS, set LOUNGE_PUBLIC_URL to your https domain so this always shows the public address.')}
      ${network.map((n, i) => row(i === 0 ? 'Network URL' : 'Network URL ' + (i + 1), n, i === 0 ? 'Same Wi-Fi / LAN address for the TV and phone.' : '')).join('')}
    </div>
  </section>`;
}
function grannyStartPanelHtml(settings) {
  const s = settings || {};
  const channels = s.live_channels || [];
  const current = Number(s.default_start_media_id) || 0;
  const optFor = (value, label) => `<option value="${value}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;
  const options = [optFor(0, 'No start channel — open Home')];
  let lastColl = null;
  for (const ch of channels) {
    if (ch.collection_id !== lastColl) {
      if (lastColl !== null) options.push('</optgroup>');
      options.push(`<optgroup label="${esc(ch.collection_name)}">`);
      lastColl = ch.collection_id;
    }
    options.push(optFor(Number(ch.media_id), `${Number(ch.position) + 1}. ${ch.title}`));
  }
  if (lastColl !== null) options.push('</optgroup>');
  const currentCh = channels.find(c => Number(c.media_id) === current);
  return `<section class="panel">
    <div class="panel-head"><h2>${ic('play', 16)} Granny start channel</h2><span class="panel-note">opens by default on the Granny profile</span></div>
    <div class="list-row" style="gap:10px">
      <div class="main-col">
        <div class="meta-line">When the TV app opens for Granny, this channel starts playing. Up/Down then moves through its shelf in shelf order. The Me profile is unchanged.</div>
        ${currentCh ? '' : `<div class="meta-line">No start channel set yet.</div>`}
      </div>
      <div class="side-col">
        <select class="input" id="granny-start-select" aria-label="Granny start channel" style="max-width:320px">${options.join('')}</select>
        <button class="btn small primary" type="button" onclick="saveGrannyStart(this)">${ic('check', 14)} Save</button>
      </div>
    </div>
  </section>`;
}
async function saveGrannyStart(btn) {
  const sel = $('#granny-start-select');
  if (!sel) return;
  setBusy(btn, true, 'Saving…');
  try {
    await adminApi('/api/admin/settings', { method: 'PUT', body: { default_start_media_id: Number(sel.value) || 0 } });
    toast('Start channel saved. The TV picks it up on its next refresh.');
    setBusy(btn, false);
  } catch (e) { toast(e.message, 'error'); setBusy(btn, false); }
}
function paintOverview(d) {
  const t = d.tests || {};
  const testTotal = (t.ok || 0) + (t.slow || 0) + (t.failed || 0);
  const devicesStatus = d.devices_status || [];
  const freshDevices = (APP.devicesData && APP.devicesData.devices) || [];
  const pending = freshDevices.filter(x => x.status === 'pending');
  const approved = devicesStatus.filter(x => x.status === 'approved');
  const provs = d.providers_status || [];
  const events = d.recent_events || [];
  const statTestValue = testTotal ? `${fmtNum(t.ok || 0)} <small>ok</small>` : `<small>Untested</small>`;
  const testNote = testTotal ? `${fmtNum(t.slow || 0)} slow · ${fmtNum(t.failed || 0)} failed · latest check per source` : 'No stream checks have run yet.';
  const testerValue = d.testers_total ? (d.testers_online ? `${d.testers_online} <small>online</small>` : 'Offline') : 'Not set up';
  const testerNote = d.testers_total ? `${d.testers_online} of ${d.testers_total} tester${d.testers_total === 1 ? '' : 's'} connected` : 'Add your Windows PC as a tester.';
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  $('#view').innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1>${greeting}</h1><p class="page-desc">What the TV can see, what needs a hand, and what’s waiting for approval.</p></div>
      <div class="page-actions">
        <a class="btn" href="#/devices">${ic('devices', 16)} Devices</a>
        <a class="btn primary" href="#/tests">${ic('pulse', 16)} Test streams</a>
      </div>
    </div>

    <div class="stats">
      <div class="stat"><div class="stat-top">${ic('devices', 16)} On the shelves</div><div class="stat-value">${fmtNum(d.online_devices || 0)} <small>/ ${fmtNum(d.devices || 0)} online</small></div><div class="stat-note">${pending.length ? `${pending.length} device${pending.length > 1 ? 's' : ''} waiting for approval` : 'Paired TV and phones that checked in recently'}</div></div>
      <div class="stat"><div class="stat-top">${ic('layers', 16)} Catalog</div><div class="stat-value">v${fmtNum(d.version || 0)}</div><div class="stat-note">${fmtNum(d.collections || 0)} shelves · ${fmtNum(d.media || 0)} curated titles</div></div>
      <div class="stat"><div class="stat-top">${ic('pulse', 16)} Stream tests</div><div class="stat-value">${statTestValue}</div><div class="stat-note">${testNote}</div></div>
      <div class="stat"><div class="stat-top">${ic('terminal', 16)} Tester PC</div><div class="stat-value">${testerValue}</div><div class="stat-note">${testerNote}</div></div>
    </div>

    <div style="height:20px"></div>
    ${urlsPanelHtml(d.urls)}
    <div style="height:20px"></div>
    ${grannyStartPanelHtml(APP.settings)}
    <div style="height:20px"></div>
    <div class="overview-grid">
      <div class="stack">
        ${pending.length ? pendingItemsHtml(pending, 'ov') : ''}
        <section class="panel">
          <div class="panel-head"><h2>On the TV right now</h2><a class="small-text" href="#/devices">Manage devices</a></div>
          ${approved.length ? `<div class="list">${approved.map(dv => `<div class="watch-row">
            <div class="watch-icon">${ic(dv.kind === 'tv' ? 'tv' : 'devices', 18)}</div>
            <div class="main-col"><div class="row" style="gap:7px"><span class="title-line">${esc(dv.name || 'Android device')}</span><span class="dot ${dv.online ? 'on' : 'off'}" title="${dv.online ? 'Online' : 'Offline'}"></span><span class="small-text muted">${dv.profile || 'No profile'}</span></div>
              <div class="meta-line">${dv.online ? `Seen ${timeAgo(dv.last_seen_at)}` : `Last seen ${timeAgo(dv.last_seen_at)}`}${dv.playing_title ? '' : ' · idle'}</div>
              ${dv.playing_title ? `<div class="now-line"><span class="device-now">${ic('play', 13)} ${esc(dv.playing_title)}</span></div>` : ''}
            </div></div>`).join('')}</div>` : emptyHtml('tv', 'No devices paired yet', 'Open Lounge TV on the Android TV or phone. It shows a six-character code — it will appear here for approval.')}
        </section>
        <section class="panel">
          <div class="panel-head"><h2>Providers</h2><a class="small-text" href="#/providers">Manage providers</a></div>
          ${provs.length ? `<div class="list">${provs.map(p => `<div class="list-row no-thumb">
            <div class="main-col"><div class="row" style="gap:7px"><span class="title-line">${esc(p.name)}</span><span class="pill outline">${providerKindLabel(p.kind)}</span></div>
              <div class="meta-line">${p.last_import_at ? `Imported ${timeAgo(p.last_import_at)}` : 'Never imported'}${p.enabled ? '' : ' · disabled'}${p.last_import_status === 'error' && p.last_import_message ? ` · ${esc(p.last_import_message)}` : ''}</div>
            </div>
            <div class="side-col">${providerStatusPill(p)}</div>
          </div>`).join('')}</div>` : emptyHtml('broadcast', 'No providers yet', 'Add an M3U link, Xtream login or MAG portal to start building the catalog.', `<a class="btn primary" href="#/providers">${ic('plus', 15)} Add a provider</a>`)}
        </section>
      </div>
      <div class="stack">
        <section class="panel">
          <div class="panel-head"><h2>Recent playback activity</h2><span class="panel-note">from paired devices</span></div>
          ${events.length ? events.map(e => `<div class="event-row"><span class="event-dot ${e.kind === 'error' ? 'error' : e.kind === 'warn' ? 'warn' : e.kind === 'info' ? 'info' : ''}"></span><div class="event-text">${esc(e.message || 'Event')}${e.device ? `<div class="muted small-text">${esc(e.device)} · ${timeAgo(e.created_at)}</div>` : ''}</div></div>`).join('') : emptyHtml('info', 'Nothing to report', 'Playback starts, source fallbacks and errors from the TV will show up here.')}
        </section>
      </div>
    </div>
  </div>`;
}

/* ---------------------------- Providers -------------------------- */

function parseHost(u) { try { return new URL(u).host; } catch (e) { return u || ''; } }
function providerConfigSummary(p) {
  const c = p.config || {};
  if (p.kind === 'm3u') return parseHost(c.url);
  if (p.kind === 'xtream') return `${parseHost(c.server)} · user ${c.username || '—'}`;
  if (p.kind === 'stalker') return `${parseHost(c.portal)} · MAC ${c.mac || '—'}`;
  return '';
}
function providerCardHtml(p) {
  const counts = p.last_import_counts || {};
  const icon = p.kind === 'stalker' ? 'terminal' : p.kind === 'xtream' ? 'broadcast' : 'link';
  const refresh = p.refresh_minutes > 0 ? `auto every ${p.refresh_minutes >= 60 ? (p.refresh_minutes / 60) + 'h' : p.refresh_minutes + 'm'}` : 'manual refresh';
  const running = p.importing || p.last_import_status === 'running';
  return `<article class="provider-card">
    <div class="provider-main">
      <div class="provider-icon">${ic(icon, 20)}</div>
      <div class="provider-info">
        <div class="row" style="gap:7px"><h3 class="provider-name">${esc(p.name)}</h3><span class="pill outline">${providerKindLabel(p.kind)}</span>${p.enabled ? '' : '<span class="pill">Disabled</span>'}</div>
        <div class="meta-line">${esc(providerConfigSummary(p))}<span class="sep">·</span>${refresh}<span class="sep">·</span>${p.last_import_at ? `last import ${timeAgo(p.last_import_at)}` : 'never imported'}</div>
        ${p.last_import_status === 'error' && p.last_import_message ? `<div class="provider-msg">${esc(p.last_import_message)}</div>` : ''}
      </div>
      <div class="provider-actions">
        <button class="btn small" type="button" title="Test streams from this provider" onclick="openProviderTestDialog(${Number(p.id)})" ${running || !(Number(p.live_count) + Number(p.movie_count) + Number(p.series_count)) ? 'disabled' : ''}>${ic('pulse', 14)} Test</button>
        <button class="btn small" type="button" onclick="importProvider(${Number(p.id)}, this)" ${running ? 'disabled' : ''}>${running ? `<span class="spin">${ic('refresh', 14)}</span> Importing…` : `${ic('refresh', 14)} Import now`}</button>
        <button class="btn small icon" type="button" title="Edit provider" aria-label="Edit ${esc(p.name)}" onclick="openProviderDialog(${Number(p.id)})" ${running ? 'disabled' : ''}>${ic('edit', 15)}</button>
        <button class="btn small icon danger" type="button" title="Delete provider" aria-label="Delete ${esc(p.name)}" onclick="deleteProvider(${Number(p.id)})" ${running ? 'disabled' : ''}>${ic('trash', 15)}</button>
      </div>
    </div>
    <div class="provider-stats">
      ${p.last_import_status === 'ok' ? `${providerStatusPill(p)}<span><b>${fmtNum(p.live_count)}</b> live</span><span><b>${fmtNum(p.movie_count)}</b> movies</span><span><b>${fmtNum(p.series_count)}</b> series</span><span><b>${fmtNum(p.episode_count)}</b> episodes</span>${counts.streams ? `<span><b>${fmtNum(counts.streams)}</b> streams in last import</span>` : ''}` : providerStatusPill(p)}
    </div>
  </article>`;
}
async function renderProviders() {
  $('#view').innerHTML = skeletonPage();
  try {
    const data = await adminApi('/api/admin/providers');
    APP.providers = data.providers || [];
    paintProviders();
    maybePollProviders();
  } catch (e) { if (e.message !== 'Signed out') renderError(e.message); }
}
function paintProviders() {
  const anyRunning = APP.providers.some(p => p.importing || p.last_import_status === 'running');
  $('#view').innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1>Providers</h1><p class="page-desc">Your source lists. Imports refresh the provider catalog in the background; curated shelves and their sources are never deleted when a list changes.</p></div>
      <div class="page-actions"><button class="btn primary" type="button" onclick="openProviderDialog(0)">${ic('plus', 16)} Add provider</button></div>
    </div>
    ${APP.providers.length ? `<div class="stack" id="provider-list">${APP.providers.map(providerCardHtml).join('')}</div>` : `<div class="panel" id="provider-list">${emptyHtml('broadcast', 'Bring in your first list', 'M3U and Xtream links work directly. MAG portals need their portal URL and MAC address, exactly as your STB app uses them.', `<button class="btn primary" type="button" onclick="openProviderDialog(0)">${ic('plus', 15)} Add provider</button>`)}</div>`}
    ${anyRunning ? `<p class="hint" style="margin-top:14px">Importing in the background. This page refreshes itself while an import is running.</p>` : ''}
  </div>`;
}
function maybePollProviders() {
  if (APP.route.page !== 'providers') return;
  if (!APP.providers.some(p => p.importing || p.last_import_status === 'running')) return;
  schedule(async () => {
    if (APP.route.page !== 'providers') return;
    if (formFieldFocused() || $('#dlg').open) { maybePollProviders(); return; }
    try {
      const data = await adminApi('/api/admin/providers');
      if (APP.route.page !== 'providers') return;
      APP.providers = data.providers || [];
      paintProviders();
    } catch (e) { if (e.message === 'Signed out') return; }
    maybePollProviders();
  }, 1600);
}
function providerFields(kind, c = {}) {
  const val = k => esc(c[k] || '');
  if (kind === 'm3u') {
    return `<div class="form-grid">
      <div class="field"><label for="f-url">M3U playlist URL</label><input id="f-url" type="url" required placeholder="https://provider.example/playlist.m3u" value="${val('url')}"><div class="hint">Use the exact URL your player uses. M3U items with <span class="mono">S01E02</span> titles are grouped into series; video-looking links become movies.</div></div>
      <div class="form-row"><div class="field"><label for="f-ua">User-Agent <span class="optional">optional</span></label><input id="f-ua" type="text" placeholder="VLC/3.0.20 LibVLC/3.0.20" value="${val('user_agent')}"></div><div class="field"><label for="f-referer">Referer <span class="optional">optional</span></label><input id="f-referer" type="url" placeholder="https://provider.example/" value="${val('referer')}"></div></div>
    </div>`;
  }
  if (kind === 'xtream') {
    return `<div class="form-grid">
      <div class="field"><label for="f-server">Xtream server URL</label><input id="f-server" type="url" required placeholder="http://host:8080" value="${val('server')}"></div>
      <div class="form-row"><div class="field"><label for="f-username">Username</label><input id="f-username" type="text" required autocomplete="off" value="${val('username')}"></div><div class="field"><label for="f-password">Password</label><input id="f-password" type="password" required autocomplete="new-password" value="${val('password')}"></div></div>
      <div class="hint">Xtream catalogs fetch live channels, VOD and series metadata on import. Series episodes are loaded when a series is first added to a shelf.</div>
    </div>`;
  }
  if (kind === 'stalker') {
    return `<div class="form-grid">
      <div class="form-row"><div class="field"><label for="f-portal">Portal URL</label><input id="f-portal" type="url" required placeholder="http://host:port/c/" value="${val('portal')}"><div class="hint">The portal address used by the MAG/STB app.</div></div><div class="field"><label for="f-mac">MAC address</label><input id="f-mac" type="text" required placeholder="00:1A:79:12:34:56" value="${val('mac')}" autocomplete="off"></div></div>
      <div class="form-row"><div class="field"><label for="f-su">Portal username <span class="optional">optional</span></label><input id="f-su" type="text" autocomplete="off" value="${val('username')}"></div><div class="field"><label for="f-sp">Portal password <span class="optional">optional</span></label><input id="f-sp" type="password" autocomplete="new-password" value="${val('password')}"></div></div>
      <details class="advanced"><summary>Advanced STB identity</summary><div class="form-grid">
        <div class="form-row"><div class="field"><label for="f-tz">Timezone</label><input id="f-tz" type="text" placeholder="UTC" value="${val('timezone')}"></div><div class="field"><label for="f-serial">Serial number <span class="optional">optional</span></label><input id="f-serial" type="text" placeholder="auto from MAC" value="${val('serial')}"></div></div>
        <div class="field"><label for="f-deviceid">Device ID / Device ID 2 / Signature <span class="optional">optional</span></label><input id="f-deviceid" type="text" placeholder="auto from MAC" value="${val('device_id')}"><div class="hint">Leave these blank unless your portal is bound to a specific STB fingerprint.</div></div>
      </div></details>
      <div class="hint">MAG links are resolved fresh by the backend each time someone presses Play. The TV only receives the temporary direct URL and required headers.</div>
    </div>`;
  }
  return '';
}
function toggleProviderKind() {
  const kind = $('#p-kind').value;
  const box = $('#provider-kind-fields');
  const isEdit = box.dataset.edit === '1';
  box.innerHTML = providerFields(kind, isEdit ? JSON.parse(box.dataset.cfg || '{}') : {});
}
function openProviderDialog(id) {
  const p = id ? APP.providers.find(x => Number(x.id) === Number(id)) : null;
  const cfg = p ? (p.config || {}) : {};
  const kind = p ? p.kind : 'm3u';
  const refresh = p ? p.refresh_minutes : 0;
  const refreshOpts = [[0, 'Manual only'], [360, 'Every 6 hours'], [720, 'Every 12 hours'], [1440, 'Every 24 hours']].map(([v, l]) => `<option value="${v}" ${Number(refresh) === v ? 'selected' : ''}>${l}</option>`).join('');
  openDialog({
    title: p ? 'Edit provider' : 'Add provider',
    sub: p ? 'Changing the connection resets the discovered portal endpoint; the next import reconnects.' : 'Start with the list you already use in your player.',
    body: `<form id="provider-form" class="form-grid" onsubmit="event.preventDefault(); saveProvider(${p ? Number(p.id) : 0})">
      <div class="form-row"><div class="field"><label for="p-name">Name</label><input id="p-name" type="text" required maxlength="80" placeholder="e.g. Living room portal" value="${p ? esc(p.name) : ''}"></div>
        <div class="field"><label for="p-kind">Type</label><select id="p-kind" ${p ? 'disabled' : ''} onchange="toggleProviderKind()">${['m3u', 'xtream', 'stalker'].map(k => `<option value="${k}" ${kind === k ? 'selected' : ''}>${providerKindLabel(k)}</option>`).join('')}</select></div></div>
      <div id="provider-kind-fields" data-edit="${p ? '1' : '0'}" data-cfg="${p ? esc(JSON.stringify(cfg)) : '{}'}">${providerFields(kind, cfg)}</div>
      <div class="form-row"><div class="field"><label for="p-refresh">Refresh catalog</label><select id="p-refresh">${refreshOpts}</select><div class="hint">Scheduled imports only run while the backend is up. Stream health is never checked in the background.</div></div>
        <div class="field"><label>Availability</label><label class="check-row"><input id="p-enabled" type="checkbox" ${!p || p.enabled ? 'checked' : ''}><span>Enabled for playback and tests</span></label></div></div>
      <div id="provider-form-error"></div>
    </form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="provider-form" id="provider-save">${p ? 'Save changes' : 'Add provider'}</button>`
  });
}
function collectProviderForm() {
  const kind = $('#p-kind').value;
  const g = id => { const el = $('#' + id); return el ? el.value.trim() : ''; };
  const cfg = {};
  if (kind === 'm3u') {
    cfg.url = g('f-url'); cfg.user_agent = g('f-ua'); cfg.referer = g('f-referer');
  } else if (kind === 'xtream') {
    cfg.server = g('f-server'); cfg.username = g('f-username'); cfg.password = g('f-password');
  } else if (kind === 'stalker') {
    cfg.portal = g('f-portal'); cfg.mac = g('f-mac').toUpperCase(); cfg.username = g('f-su'); cfg.password = g('f-sp');
    cfg.timezone = g('f-tz'); cfg.serial = g('f-serial'); cfg.device_id = g('f-deviceid');
  }
  return { name: $('#p-name').value.trim(), kind, config: cfg, refresh_minutes: Number($('#p-refresh').value) || 0, enabled: $('#p-enabled').checked };
}
async function saveProvider(id) {
  const body = collectProviderForm();
  const btn = $('#provider-save');
  if (!body.name) { showFormError('#provider-form-error', 'Give this provider a name.'); return; }
  setBusy(btn, true, id ? 'Saving…' : 'Adding…');
  showFormError('#provider-form-error', '');
  try {
    if (id) {
      await adminApi(`/api/admin/providers/${id}`, { method: 'PUT', body });
      closeDlg(); toast('Provider saved.');
      await handleRoute();
    } else {
      const created = await adminApi('/api/admin/providers', { method: 'POST', body });
      closeDlg(); toast('Provider added — importing its catalog now.');
      try { await adminApi(`/api/admin/providers/${Number(created.id)}/import`, { method: 'POST', body: {} }); } catch (e) { toast(e.message, 'error'); }
      await handleRoute();
    }
  } catch (e) { showFormError('#provider-form-error', e.message); setBusy(btn, false); }
}
async function importProvider(id, btn) {
  setBusy(btn, true, 'Starting…');
  try {
    await adminApi(`/api/admin/providers/${id}/import`, { method: 'POST', body: {} });
    toast('Import started.');
    await handleRoute();
  } catch (e) { toast(e.message, 'error'); setBusy(btn, false); }
}
function deleteProvider(id) {
  const p = APP.providers.find(x => Number(x.id) === Number(id));
  if (!p) return;
  confirmAction('Delete provider?', `“${p.name}” and its imported catalog will be removed. This only works while no curated source uses it; shelves are not touched otherwise.`, 'Delete provider', async () => {
    try {
      await adminApi(`/api/admin/providers/${id}`, { method: 'DELETE' });
      toast('Provider deleted.'); await handleRoute();
    } catch (e) { toast(e.message, 'error'); }
  });
}

/* ----------------------------- Library --------------------------- */

async function renderLibrary() {
  $('#view').innerHTML = skeletonPage();
  try {
    const [providers, collections] = await Promise.all([adminApi('/api/admin/providers'), adminApi('/api/admin/collections')]);
    APP.providers = providers.providers || [];
    APP.collections = collections.collections || [];
    await loadLibraryData(APP.lib.page, true);
  } catch (e) { if (e.message !== 'Signed out') renderError(e.message); }
}
function libraryQuery(page) {
  const p = new URLSearchParams();
  if (APP.lib.provider_id) p.set('provider_id', APP.lib.provider_id);
  if (APP.lib.kind) p.set('kind', APP.lib.kind);
  if (APP.lib.category) p.set('category', APP.lib.category);
  if (APP.lib.q) p.set('q', APP.lib.q);
  p.set('page', page);
  p.set('limit', '50');
  return p.toString();
}
async function loadLibraryData(page, repaint = false) {
  APP.lib.page = Math.max(1, Number(page) || 1);
  const data = await adminApi('/api/admin/library?' + libraryQuery(APP.lib.page));
  APP.libData = data;
  paintLibrary(data);
}
function paintLibrary(data) {
  const cats = data.categories || [];
  const provOpts = `<option value="">All providers</option>` + APP.providers.map(p => `<option value="${Number(p.id)}" ${String(p.id) === String(APP.lib.provider_id) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const kindOpts = [['', 'All types'], ['live', 'Live TV'], ['movie', 'Movies'], ['series', 'Series']].map(([v, l]) => `<option value="${v}" ${APP.lib.kind === v ? 'selected' : ''}>${l}</option>`).join('');
  const catOpts = `<option value="">All categories</option>` + cats.map(c => `<option value="${esc(c)}" ${c === APP.lib.category ? 'selected' : ''}>${esc(c)}</option>`).join('');
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.limit || 50)));
  $('#view').innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Library</h1><p class="page-desc">Everything imported from your providers. Add titles to shelves here, or attach a title from another provider as a backup source inside a collection.</p></div></div>
    <section class="panel filter-panel">
      <form class="filter-row" onsubmit="event.preventDefault(); applyLibraryFilters()">
        <div class="field"><label for="lib-provider">Provider</label><select id="lib-provider">${provOpts}</select></div>
        <div class="field"><label for="lib-kind">Type</label><select id="lib-kind">${kindOpts}</select></div>
        <div class="field"><label for="lib-category">Category</label><select id="lib-category">${catOpts}</select></div>
        <div class="field q grow"><label for="lib-q">Search</label><input id="lib-q" type="search" placeholder="Title or category" value="${esc(APP.lib.q)}"></div>
        <button class="btn primary" type="submit">${ic('search', 15)} Apply</button>
      </form>
    </section>
    <div style="height:14px"></div>
    ${paintLibraryResults(data, totalPages)}
  </div>`;
}
function paintLibraryResults(data, totalPages) {
  const items = data.items || [];
  if (!items.length) {
    const hasFilters = APP.lib.provider_id || APP.lib.kind || APP.lib.category || APP.lib.q;
    return `<div class="panel">${emptyHtml('layers', hasFilters ? 'Nothing matches those filters' : 'The library is empty', hasFilters ? 'Try a broader search or clear the filters.' : 'Add a provider and run its first import. Imported live channels, movies and series will appear here.', hasFilters ? `<button class="btn" type="button" onclick="clearLibraryFilters()">Clear filters</button>` : `<a class="btn primary" href="#/providers">${ic('plus', 15)} Add a provider</a>`)}</div>`;
  }
  const matchingCollections = k => APP.collections.filter(c => c.kind === k);
  const canBulk = !!APP.lib.provider_id;
  const bulkKind = APP.lib.kind;
  const bulkColls = bulkKind ? matchingCollections(bulkKind) : APP.collections;
  const providerName = APP.providers.find(p => String(p.id) === String(APP.lib.provider_id))?.name || '';
  let bulkBar = '';
  if (canBulk && bulkColls.length) {
    bulkBar = `<div class="bulk-bar" style="margin:12px 18px 0">${ic('plus', 15)}<span>Add all <b>${fmtNum(data.total)}</b> matching ${bulkKind ? kindLabel(bulkKind) : 'items'} to</span><select id="bulk-col" aria-label="Collection for bulk add">${bulkColls.map(c => `<option value="${Number(c.id)}">${esc(c.name)}</option>`).join('')}</select><button class="btn small primary" type="button" onclick="bulkAdd(this)">Add all</button></div>`;
  } else if (canBulk && !bulkColls.length) {
    bulkBar = `<div class="bulk-bar" style="margin:12px 18px 0">${ic('info', 15)}<span>Create a ${bulkKind ? kindLabel(bulkKind) : ''} collection first to enable “Add all”.</span><a href="#/collections" class="btn small">Collections</a></div>`;
  } else if (!canBulk) {
    bulkBar = `<div class="hint" style="padding:12px 18px 0">${ic('info', 15)}<span style="display:inline">Choose a provider to unlock “Add all matching” for pulling a whole category into one shelf.</span></div>`;
  }
  const rows = items.map(it => {
    const colls = matchingCollections(it.kind);
    const art = it.kind === 'live' ? (it.logo || it.poster || it.backdrop) : (it.poster || it.logo || it.backdrop);
    const counts = it.kind === 'series' ? `${fmtNum(it.episode_count)} episodes${it.episodes_loaded ? '' : ' · loads on add'}` : `${fmtNum(it.stream_count)} stream${it.stream_count === 1 ? '' : 's'}`;
    return `<div class="list-row lib-row">
      ${thumbHtml(art, it.kind)}
      <div class="main-col"><div class="row" style="gap:6px"><span class="title-line">${esc(it.title)}</span>${it.year ? `<span class="small-text muted">${esc(it.year)}</span>` : ''}</div>
        <div class="meta-line"><span>${esc(it.provider_name)}</span><span class="sep">·</span><span>${kindLabel(it.kind)}</span>${it.category ? `<span class="sep">·</span><span>${esc(it.category)}</span>` : ''}<span class="sep">·</span><span>${counts}</span>${it.curated_count ? `<span class="sep">·</span><span>${fmtNum(it.curated_count)} in use</span>` : ''}</div></div>
      <div class="side-col"><div class="lib-add"><button class="btn small" type="button" title="Test this title on your tester PC" aria-label="Test ${esc(it.title)}" onclick="openLibraryTestDialog(${Number(it.id)})">${ic('pulse', 14)} Test</button>${colls.length ? `<select class="input small" id="addcol-${Number(it.id)}" aria-label="Collection for ${esc(it.title)}">${colls.map(c => `<option value="${Number(c.id)}">${esc(c.name)}</option>`).join('')}</select><button class="btn small primary" type="button" onclick="addLibraryItem(${Number(it.id)}, this)">${ic('plus', 14)} Add</button>` : ''}</div>${colls.length ? '' : `<span class="small-text muted">No ${kindLabel(it.kind)} collection yet</span><a class="btn small" href="#/collections">Create one</a>`}</div>
    </div>`;
  }).join('');
  return `<section class="panel">
    <div class="results-meta"><span><b style="color:var(--ink-2)">${fmtNum(data.total)}</b> item${data.total === 1 ? '' : 's'}${providerName ? ` from ${esc(providerName)}` : ' across all providers'}</span><span>Page ${APP.lib.page} of ${totalPages}</span></div>
    ${bulkBar}
    <div class="list" style="${bulkBar ? 'margin-top:12px;border-top:1px solid var(--line)' : ''}">${rows}</div>
    <div class="pager"><span>Showing ${(APP.lib.page - 1) * (data.limit || 50) + 1}–${Math.min(data.total, APP.lib.page * (data.limit || 50))} of ${fmtNum(data.total)}</span><div class="row" style="gap:6px"><button class="btn small" type="button" onclick="libraryPage(-1)" ${APP.lib.page <= 1 ? 'disabled' : ''}>${ic('left', 14)} Previous</button><button class="btn small" type="button" onclick="libraryPage(1)" ${APP.lib.page >= totalPages ? 'disabled' : ''}>Next</button></div></div>
  </section>`;
}
async function applyLibraryFilters() {
  const provider = $('#lib-provider').value, kind = $('#lib-kind').value;
  const scopeChanged = provider !== String(APP.lib.provider_id) || kind !== APP.lib.kind;
  APP.lib.provider_id = provider; APP.lib.kind = kind;
  APP.lib.category = scopeChanged ? '' : $('#lib-category').value;
  APP.lib.q = $('#lib-q').value.trim();
  APP.lib.page = 1;
  try { await loadLibraryData(1); } catch (e) { if (e.message !== 'Signed out') toast(e.message, 'error'); }
}
function clearLibraryFilters() { APP.lib = { provider_id: '', kind: '', category: '', q: '', page: 1 }; loadLibraryData(1).catch(e => { if (e.message !== 'Signed out') toast(e.message, 'error'); }); }
function libraryPage(delta) {
  const totalPages = Math.max(1, Math.ceil(((APP.libData && APP.libData.total) || 0) / 50));
  const next = Math.min(totalPages, Math.max(1, APP.lib.page + delta));
  if (next === APP.lib.page) return;
  loadLibraryData(next).catch(e => { if (e.message !== 'Signed out') toast(e.message, 'error'); });
}
async function addLibraryItem(itemId, btn) {
  const sel = $('#addcol-' + itemId);
  if (!sel) return;
  const collId = Number(sel.value);
  setBusy(btn, true, 'Adding…');
  try {
    await adminApi(`/api/admin/collections/${collId}/items`, { method: 'POST', body: { provider_item_id: itemId } });
    toast('Added to the collection.');
    await loadLibraryData(APP.lib.page);
  } catch (e) {
    if (e.message !== 'Signed out') toast(e.message, 'error');
    setBusy(btn, false);
  }
}
function bulkAdd(btn) {
  const sel = $('#bulk-col');
  if (!sel || !APP.lib.provider_id) return;
  const coll = APP.collections.find(c => Number(c.id) === Number(sel.value));
  if (!coll) return;
  const provider = APP.providers.find(p => String(p.id) === String(APP.lib.provider_id));
  const label = APP.lib.kind ? kindLabel(APP.lib.kind) : 'items';
  const detail = [APP.lib.category ? `category “${APP.lib.category}”` : '', APP.lib.q ? `matching “${APP.lib.q}”` : ''].filter(Boolean).join(' + ');
  confirmAction('Add every matching title?', `Add all ${detail ? detail + ' ' : ''}${label} from ${provider ? provider.name : 'this provider'} to “${coll.name}”? Already-added titles are skipped. Series episodes are fetched while adding, so a large run can take a little while.`, 'Add all', async () => {
    setBusy(btn, true, 'Adding all…');
    try {
      const r = await adminApi(`/api/admin/collections/${coll.id}/items/bulk`, { method: 'POST', body: { provider_id: Number(APP.lib.provider_id), category: APP.lib.category, q: APP.lib.q } });
      const failed = r.failed ? `, ${r.failed} failed` : '';
      toast(`Added ${r.added} · skipped ${r.skipped}${failed}.`, r.failed ? 'error' : 'success');
      if (r.errors && r.errors.length) toast(r.errors[0], 'error');
      await loadLibraryData(APP.lib.page);
    } catch (e) { if (e.message !== 'Signed out') toast(e.message, 'error'); setBusy(btn, false); }
  });
}
