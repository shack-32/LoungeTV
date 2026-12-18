#!/usr/bin/env node
// Lounge TV control-plane server (Node >= 22).
// Usage: node server.js [--addr host:port] [--db path]
// Env: LOUNGE_ADDR (default :8080), LOUNGE_DB (default lounge.db),
//      LOUNGE_ADMIN_PASSWORD (seeds admin on first boot),
//      LOUNGE_PUBLIC_URL (public origin shown in admin, e.g. https://tv.example.com)
import { openStore } from './src/store.js';
import { LoungeServer } from './src/server.js';
import { makeLog, lanAddresses } from './src/util.js';
import { registerAuthRoutes, seedAdmin } from './src/routes/auth.js';
import { registerProviderRoutes } from './src/routes/providers.js';
import { createImports, startScheduler } from './src/routes/imports.js';
import { registerLibraryRoutes } from './src/routes/library.js';
import { registerCurationRoutes } from './src/routes/curation.js';
import { registerDeviceRoutes } from './src/routes/devices.js';
import { registerAppRoutes } from './src/routes/appApi.js';
import { registerTestRoutes } from './src/routes/tests.js';
import { registerSettingsRoutes } from './src/routes/settings.js';
import { attachArtwork } from './src/routes/artwork.js';

function parseArgs(argv) {
  const out = { addr: process.env.LOUNGE_ADDR || ':8080', db: process.env.LOUNGE_DB || 'lounge.db' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--addr' && argv[i + 1]) out.addr = argv[++i];
    else if (a.startsWith('--addr=')) out.addr = a.slice('--addr='.length);
    else if (a === '--db' && argv[i + 1]) out.db = argv[++i];
    else if (a.startsWith('--db=')) out.db = a.slice('--db='.length);
    else if (a === '--port' && argv[i + 1]) out.addr = `:${argv[++i]}`;
    else if (a.startsWith('--port=')) out.addr = `:${a.slice('--port='.length)}`;
  }
  return out;
}

function parseListen(addr) {
  // ":8080" or "127.0.0.1:18080" or "8080"
  const a = String(addr).trim();
  if (/^\d+$/.test(a)) return { host: undefined, port: parseInt(a, 10) };
  const idx = a.lastIndexOf(':');
  if (idx >= 0) {
    const host = a.slice(0, idx) || undefined;
    const port = parseInt(a.slice(idx + 1), 10);
    return { host, port: Number.isFinite(port) ? port : 8080 };
  }
  return { host: undefined, port: 8080 };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { host, port } = parseListen(args.addr);
  const publicUrl = process.env.LOUNGE_PUBLIC_URL || '';

  const log = makeLog();
  let store;
  try {
    store = openStore(args.db);
  } catch (e) {
    log.error('could not open database', { error: e });
    process.exit(1);
  }

  const srv = new LoungeServer(store, log, { port, publicUrl });
  attachArtwork(srv);
  const imports = createImports(srv);

  registerAuthRoutes(srv);
  registerProviderRoutes(srv, imports);
  registerLibraryRoutes(srv, imports);
  registerCurationRoutes(srv, imports);
  registerDeviceRoutes(srv);
  registerAppRoutes(srv);
  registerTestRoutes(srv, imports);
  registerSettingsRoutes(srv);

  if (process.env.LOUNGE_ADMIN_PASSWORD) {
    try {
      await seedAdmin(srv, process.env.LOUNGE_ADMIN_PASSWORD);
    } catch (e) {
      log.error('could not seed admin password', { error: e });
      process.exit(1);
    }
  }
  if (!srv.adminExists()) {
    log.warn('no admin account yet: open /admin to create the admin password, or set LOUNGE_ADMIN_PASSWORD');
  }

  const schedulerTimer = startScheduler(srv, imports);
  srv.startArtworkBackfill();

  let server;
  try {
    server = await srv.listen(port, host);
  } catch (e) {
    log.error('server stopped', { error: e });
    process.exit(1);
  }

  const lan = lanAddresses().map((ip) => `http://${ip}:${port}/admin`);
  log.info('Lounge TV backend listening', { addr: args.addr, db: args.db });
  if (publicUrl) log.info('public URL', { url: `${publicUrl.replace(/\/+$/, '')}/admin` });
  for (const u of lan) log.info('network URL', { url: u });
  log.info('local URL', { url: `http://localhost:${port}/admin` });

  const shutdown = () => {
    log.info('shutting down');
    clearInterval(schedulerTimer);
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
