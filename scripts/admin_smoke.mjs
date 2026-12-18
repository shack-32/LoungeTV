// Headless-Edge smoke pass over the admin SPA. Uses the Chrome DevTools
// Protocol directly (Node 22+ global WebSocket/fetch) so there is no test
// dependency to install. Run: node scripts/admin_smoke.mjs [baseUrl]
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = (process.argv[2] || 'http://127.0.0.1:8080').replace(/\/$/, '');
const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, '..', 'docs', 'screens');
mkdirSync(outDir, { recursive: true });
const edgeCandidates = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
];
const edge = edgeCandidates.find(p => existsSync(p));
if (!edge) { console.error('Edge not found'); process.exit(2); }
const port = 9333;
const profile = mkdtempSync(join(tmpdir(), 'lounge-edge-'));
const browser = spawn(edge, [
  '--headless=new', `--remote-debugging-port=${port}`, '--disable-gpu', '--no-first-run',
  '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitJson(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch {}
    await sleep(250);
  }
  throw new Error('DevTools endpoint did not appear');
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id) { const p = this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }
      else this.events.push(m);
    };
  }
  open() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
  send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.id; this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); }); }
  close() { this.ws.close(); }
}

let cdp;
try {
  await waitJson(`http://127.0.0.1:${port}/json/version`);
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.open();
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');

  // Real admin session via the public login endpoint.
  const login = await fetch(`${base}/api/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lounge-Admin': '1' },
    body: JSON.stringify({ password: process.env.LOUNGE_ADMIN_PASSWORD || 'local-test-pass-123' }),
  });
  if (!login.ok) throw new Error('login failed: ' + login.status + ' ' + await login.text());
  const setCookies = typeof login.headers.getSetCookie === 'function' ? login.headers.getSetCookie() : [login.headers.get('set-cookie')];
  const cookiePair = (setCookies.find(x => x && x.startsWith('lounge_admin=')) || '').split(';')[0];
  if (!cookiePair) throw new Error('no admin cookie in login response');
  await cdp.send('Network.setCookie', { name: 'lounge_admin', value: cookiePair.split('=')[1], url: base + '/admin', path: '/' });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  async function evaluate(expression) {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
    return r.result?.value;
  }
  async function goto(hash, waitMs = 1800) {
    await cdp.send('Page.navigate', { url: `${base}/admin${hash}` });
    await sleep(waitMs);
    return await evaluate(`document.body.innerText.replace(/\\s+/g,' ').trim().slice(0, 700)`);
  }
  async function clickText(text, nth = 0) {
    return await evaluate(`(() => { const els = [...document.querySelectorAll('button,a')].filter(e => e.innerText.trim() === ${JSON.stringify(text)}); const el = els[${nth}]; if (!el) return 'NOT FOUND: ' + ${JSON.stringify(text)}; el.click(); return 'clicked ' + ${JSON.stringify(text)}; })()`);
  }
  async function shot(name) {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(outDir, name), Buffer.from(r.data, 'base64'));
  }

  let text = await goto('#/overview', 2500);
  console.log('OVERVIEW:', text.slice(0, 320));
  await shot('admin-overview.png');

  console.log('CLICK PROVIDERS NAV:', await clickText('Providers'));
  await sleep(1600);
  console.log('PROVIDERS:', (await evaluate(`document.body.innerText.replace(/\\s+/g,' ').trim().slice(0, 420)`)));
  await shot('admin-providers.png');
  console.log('PROVIDER TEST BUTTONS:', await evaluate(`document.querySelectorAll('.provider-actions button[title="Test streams from this provider"]').length`));
  console.log('CLICK PROVIDER TEST:', await evaluate(`(() => { const b = document.querySelector('.provider-actions button[title="Test streams from this provider"]'); if (!b) return 'NO TEST BUTTON'; b.click(); return 'clicked'; })()`));
  await sleep(800);
  console.log('PROVIDER TEST DIALOG:', (await evaluate(`document.querySelector('#dlg')?.innerText.replace(/\\s+/g,' ').trim().slice(0, 260) || 'NO DIALOG'`)));
  await shot('admin-provider-test.png');
  await evaluate(`closeDlg()`);
  await sleep(300);

  text = await goto('#/library', 2000);
  console.log('LIBRARY:', text.slice(0, 380));
  console.log('LIBRARY TEST BUTTONS:', await evaluate(`document.querySelectorAll('button[title="Test this title on your tester PC"]').length`));
  console.log('CLICK LIBRARY TEST:', await evaluate(`(() => { const b = document.querySelector('button[title="Test this title on your tester PC"]'); if (!b) return 'NO TEST BUTTON'; b.click(); return 'clicked'; })()`));
  await sleep(800);
  console.log('LIBRARY TEST DIALOG:', (await evaluate(`document.querySelector('#dlg')?.innerText.replace(/\\s+/g,' ').trim().slice(0, 260) || 'NO DIALOG'`)));
  await shot('admin-library-test.png');
  await evaluate(`closeDlg()`);
  await shot('admin-library.png');

  text = await goto('#/collections/1', 2000);
  console.log('COLLECTION 1:', text.slice(0, 520));
  await shot('admin-collection-detail.png');

  text = await goto('#/tests', 2000);
  console.log('TESTS:', text.slice(0, 460));
  await shot('admin-tests.png');

  text = await goto('#/devices', 1600);
  console.log('DEVICES:', text.slice(0, 420));
  await shot('admin-devices.png');

  // Open the first collection, then the add-titles picker, to exercise dialogs.
  await goto('#/collections/1', 1500);
  console.log('CLICK ADD TITLES:', await clickText('Add titles'));
  await sleep(1500);
  console.log('PICKER:', (await evaluate(`document.querySelector('#dlg')?.innerText.replace(/\\s+/g,' ').trim().slice(0, 300) || 'NO DIALOG'`)));
  await shot('admin-picker.png');

  const errs = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown').map(e => e.params.exceptionDetails.exception?.description || e.params.exceptionDetails.text);
  const consoleErrs = cdp.events.filter(e => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error').map(e => e.params.args.map(a => a.value || a.description).join(' '));
  console.log('RUNTIME_EXCEPTIONS:', JSON.stringify(errs));
  console.log('CONSOLE_ERRORS:', JSON.stringify(consoleErrs));
  if (errs.length) process.exitCode = 1;
} catch (e) {
  console.error('SMOKE FAILED:', e.message || e);
  process.exitCode = 1;
} finally {
  try { cdp?.close(); } catch {}
  try { browser.kill(); } catch {}
}
