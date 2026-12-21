# Lounge TV

A small, self-hosted family TV setup: one Android app for the living-room TV and phone, a lightweight Node.js control plane for your VPS, and a Windows stream tester. You curate the shelves; video always goes straight from your provider to the device.

Status: **local MVP built and tested**. Remote VPS deployment and real Mi Box validation are the next steps; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/VERIFICATION.md](docs/VERIFICATION.md). The current provider catalog storage is intentionally temporary and much heavier than the target VPS shape; see [docs/THIN-SERVER.md](docs/THIN-SERVER.md).

![Lounge TV admin overview](docs/screens/admin-overview.png)

## What is in this repo

| Path | What it is |
| --- | --- |
| `backend/` | Node.js control plane (Node >= 22): SQLite (`node:sqlite`), provider connectors, admin API + admin SPA in `src/static`, device API, tester job queue. Entry point `server.js`; Windows tester CLI `tester.js`. One dependency (`bcryptjs`, pure JS) — `npm install` or `npm ci` on the VPS. |
| `android/` | One Kotlin/Compose APK per ABI (arm64 + armeabi-v7a splits) for Android TV and Android phones. libVLC playback (software MP2/AC3/E-AC3 audio decoding), Coil images, pairing, cached catalog. |
| `fixtures/` | Local M3U playlist and generated HLS/MP4 media for smoke tests. |
| `scripts/` | Headless admin smoke test, asset generation, Windows build scripts. |
| `dist/` | Built artifacts from this workspace (server, tester, debug APK). |
| `docs/` | Deployment notes, verification log, screenshots. |

## How it works

```text
M3U / Xtream / MAG portals
            │  import (background, no video proxied)
            ▼
   Node backend + SQLite  ──────────────►  Admin SPA (phone + desktop)
   • provider catalog                      • providers, import, refresh
   • curated shelves + backup sources      • library, bulk add, collections
   • versioned app catalog                 • pending device approvals
   • just-in-time direct URL resolve       • manual test jobs, results
   • favorites / resume / playback events
            ▲                                   │
            │ tiny metadata + link resolve     │ tester queue
            │ (video never passes through)     ▼
   Android TV / phone app                 Windows tester PC
   • cached last-good shelves             • ffmpeg probes direct provider URL
   • D-pad live TV + VOD/series player    • quick 3s / deep 12s
```

### What was built

- **Providers:** M3U/M3U8, Xtream Codes, MAG/Stalker portal. Provider edits mask passwords; imports run in the background and never delete curated items when a provider changes (missing items are shown as unavailable instead). The **Test** button on a provider card queues live-channel or movie/series-sample checks for that provider even before you curate anything.
- **Curation:** typed collections (Live, Movies, Series), ordered on the TV. Titles can have multiple sources with priority fallback. Bulk-add all matching items from one provider/category into a shelf. Backup source picker. Per-source Quick/Deep test buttons; **Library** rows also have a **Test** button for one title, including series whose episodes are fetched lazily.
- **Artwork:** provider logos/posters/backdrops are used where present (relative M3U/Xtream paths are resolved against the playlist/API host). Xtream-style M3U URLs (`...get.php?...`) additionally get on-demand artwork from the Xtream player API for curated titles only. SVG logos are supported on the TV/phone. A plain M3U with no `tvg-logo` fields keeps the initial-letter fallback because the provider supplies no image.
- **App API:** signed device pairing (six-character code approved in admin), versioned manifest, collection pages, series episode aggregation, favorites, resume progress, playback events, direct URL resolution per attempt. No provider credentials are stored on the TV.
- **Local tester:** queued jobs only, never cron. Live scope tests every curated live source; VOD scope samples up to two curated movie/series titles per provider (one movie + one series when both exist); single-source scope tests one collection source; **provider** scopes test one provider's live channels (`provider_live`) or up to two catalog titles (`provider_sample`); **library** scope (`provider_item`) tests one provider title before curation. Single-source Quick/Deep buttons are on collection rows; Test buttons on Providers/Library open a Quick/Deep chooser. If no tester PC is online the UI warns you; the job detail says it is waiting for `lounge-tester.exe`. ffmpeg decoding is authoritative for pass/fail; ffprobe only enriches codec/resolution/bitrate, so slow metadata answers do not fail a stream that actually plays. Quick decodes ~3 s; Deep decodes ~12 s and flags slow starts; quick timeout 22 s, deep timeout 55 s.
- **Android app:** one APK with launcher entries for Android TV (Leanback) and phones. Pairing screen, Home (Continue Watching, Favorites, collection rows), collection grid/list, movie/series detail, live channel list, custom libVLC player screen (software audio decoding for MP2/AC3/E-AC3 streams that many TVs/phones cannot hardware-decode). **On Home and Favorites, tapping a title plays it directly** (movie starts/resumes; series starts the next unfinished episode; live starts the channel with its shelf as the zap queue); **See all** opens the full shelf. In a shelf grid, movies play directly and series tiles open the episode picker. TV remote: D-pad switches live channels with Up/Down, OK opens the HUD, Left/Right seeks VOD (or moves through HUD actions), Back hides the HUD then exits. Phone gets touch controls and same app. Last-good catalog, collection, media detail and Me data are cached for offline fallback. Channel logos are fitted (not cropped) in Home tiles.
- **Player errors/loading:** a source that cannot play never retries forever. The app retries the same stream once (handles expired MAG links), then tries the next backup source, then shows a clear error card with Try again/Back. A spinner covers link lookup and first-picture wait so there is no black gap; an 18 s startup watchdog and 15 s buffering watchdog catch silently stalled streams. Provider image support includes SVG (Coil SVG decoder).
- **Admin SPA:** responsive, warm-paper/ink-rail design, hash routing, no external CSS/JS/fonts. Screens: Overview, Providers, Library, Collections, Collection detail, Devices, Tests, Test run detail. Auto-refreshes live status while a view is open.

## Local quick start (Windows)

Requirements: Node.js 22+, JDK 17, Android SDK with platform 36 + build-tools 36, `ffmpeg` and `ffprobe` on `PATH` (tester PC only). The server needs no build step: `npm ci` installs the single pure-JS dependency, then `node server.js` runs it. This is a port of the earlier Go backend (still in git history); the SQLite schema and token hashes are unchanged, so an existing `lounge.db` and already-paired devices keep working.

### 1. Run the backend locally

```powershell
cd backend
npm install
$env:LOUNGE_ADMIN_PASSWORD = "local-test-pass-123"
$env:LOUNGE_DB = ".data\lounge.db"
node server.js --addr 127.0.0.1:8080
```

Open <http://127.0.0.1:8080/admin>. If no `LOUNGE_ADMIN_PASSWORD` is set on first run, the admin page asks you to create the admin password instead. Data lives in one SQLite file (`.data/lounge.db`); WAL mode is enabled. The **Overview** shows the server's **Remote URL** (the public address used to reach the panel, or `LOUNGE_PUBLIC_URL` on the VPS) and **Network URL** (LAN address) with Open/Copy buttons — use those on the TV, phone and tester PC. On the VPS, set `LOUNGE_PUBLIC_URL=https://tv.example.com` so the remote URL always shows your domain.

### 2. Try the local fixture (optional)

Serve the fixture media with any static file server, e.g. Node:

```powershell
node -e "import('node:http').then(async ({createServer}) => { const {readFile} = await import('node:fs/promises'); const {join} = await import('node:path'); createServer(async (req,res) => { try { const p = join('..','fixtures','media',req.url.split('?')[0]); const d = await readFile(p); res.writeHead(200); res.end(d); } catch { res.writeHead(404); res.end(); } }).listen(8090, '127.0.0.1'); });"
```

Or with Python: `python -m http.server 8090 --bind 127.0.0.1 --directory ..\fixtures\media`.

Then in admin → **Providers** → **Add provider**:

- Name: `Local M3U fixture`
- Type: `M3U`
- Playlist URL: `http://127.0.0.1:8090/sample.m3u`

Save; the import starts automatically. The fixture produces 2 live channels, 3 movies (one deliberately broken for testing failures), and 1 series with 2 episodes. Create shelves, add titles, then try **Library → Add all** or **Collections → Add titles**.

### 3. Run the tester PC

In admin → **Tests** → **Add tester**, name it, and copy the command shown. Keep the token safe; it is displayed once and stored only as a hash.

```powershell
cd backend
node tester.js --server http://127.0.0.1:8080 --token <TESTER_TOKEN>
```

For a single job then exit: add `--once`. The tester prints each source's result and posts it back. Add `--concurrency 2` (default) or change it if your provider limits connections.

Test a live sweep (`Quick live test`), a VOD sample (`Deep sample test`), or open a collection and press **Quick** / **Deep** on a source row.

### 4. Build and sideload the Android app

```powershell
cd android
.\gradlew.bat :app:assembleDebug "-Plounge.serverUrl=http://192.168.1.20:8080"
adb install -r app\build\outputs\apk\debug\app-debug.apk
```

Or from the repo root:

```powershell
.\scripts\build-android.ps1 -ServerUrl "http://192.168.1.20:8080" -OutputName "lounge-tv-local.apk"
```

- `lounge.serverUrl` bakes the backend address into the APK so you never type it with the TV remote. If omitted, the first app screen asks for the server address.
- `dist/lounge-tv-debug.apk` is a build with no baked URL (shows the server field first).
- Use your computer's LAN IP (not `127.0.0.1`) for the Mi Box. Both devices must be on the same network for local testing.
- Phone: the same APK works. On an Android emulator, use `http://10.0.2.2:8080` as the server address. To play the fixture streams from the emulator, run `adb reverse tcp:8090 tcp:8090` on the PC.

### 5. Pair the device

1. Open Lounge TV on the TV/phone. It shows a six-character code.
2. In admin, open **Devices**. The request appears under **Waiting for approval** within a few seconds.
3. Choose a profile (Granny / Me), press **Approve**. The device finishes pairing on its next poll (~2 s), downloads the manifest, and opens Home.

## Android behavior notes

- **Home:** “For Granny” with profile chip, Refresh and Settings (icon-only on phone), Continue Watching, Favorites, and the collection rows that have at least one title. Each row ends with a **See all** card opening the collection.
- **Series:** episode rows show Watched/Resume, progress bars, and Play. Finishing an episode automatically starts the next one (including across seasons); after the final episode a Finished panel offers Replay/Back.
- **Live:** Up/Down zaps through the current live queue; the channel banner (logo when the provider has one, title, “Channel n of total”, LIVE) stays for 8 seconds and restarts on every zap. A HUD button returns to the last channel. Live playback shows LIVE in the HUD.
- **Granny start channel:** in admin → Overview → **Granny start channel**, pick a live channel. Devices paired to the **Granny** profile open straight into live TV on launch — first to the last live channel that profile streamed (recorded server-side on play/heartbeat and sent in the manifest as `last_live_media_id`), then the admin-chosen start channel, then channel 1 of the first live shelf. That channel's shelf is the zap queue. The Me profile just opens Home and browses as before. No live shelves = Home.
- **Fallbacks:** on a player error the app re-resolves the same source once (handles expired MAG links) before moving to the next source. The server resolves candidates in priority order.
- **Caching:** manifest + Me are cached as JSON; collection and series-episode responses are cached per id and cleared when the catalog version changes. The last successful data is shown with a “Showing the saved copy” banner if a request fails.
- **Playback errors:** playback events are posted to the admin dashboard.
- **Insets:** phone screens respect status/navigation bars (Android 15+ edge-to-edge); the player extends behind bars with HUD controls padded.

Build with the Gradle wrapper (`android/gradlew.bat`). Debug APK is signed with the debug key for sideloading. Configure your own release keystore before distributing beyond your household.

## API summary (useful when debugging)

Admin (cookie `lounge_admin`, header `X-Lounge-Admin: 1` on mutations): `/api/admin/status`, `/login`, `/logout`, `/dashboard`, `/providers`, `/providers/{id}/import`, `/library`, `/provider-items/{id}`, `/collections`, `/collections/{id}`, `/collections/{id}/items`, `/collections/{id}/items/bulk`, `/collections/{id}/order`, `/media/{id}/sources`, `/devices`, `/devices/{id}/approve|deny|revoke`, `/testers`, `/tests`, `/tests/jobs`, `/tests/jobs/{id}/cancel`.

Test job scopes: `live_all` (curated live), `vod_sample` (up to 2 curated movie/series per provider), `source` (`media_source_id`), `provider_live` (`provider_id`), `provider_sample` (`provider_id`), `provider_item` (`provider_item_id`). All take `mode: quick|deep`.

App (Bearer device token): `POST /api/app/pair/start`, `GET /api/app/pair/status?token=`, `GET /api/app/manifest`, `/api/app/collections/{id}`, `/api/app/media/{id}`, `/api/app/me`, `POST /api/app/play`, `/progress`, `/heartbeat`, `/events`, `/media/{id}/favorite`.

Tester (Bearer tester token): `POST /api/tester/heartbeat`, `/claim`, `/jobs/{id}/items/{itemId}/resolve`, `/jobs/{id}/items/{itemId}/result`, `/jobs/{id}/complete`.

## Configuration

| Env | Default | Meaning |
| --- | --- | --- |
| `LOUNGE_ADDR` | `:8080` | Listen address (`--addr` overrides; `--port` also accepted). |
| `LOUNGE_DB` | `lounge.db` | SQLite path (`--db` overrides). |
| `LOUNGE_PUBLIC_URL` | unset | Public origin shown as the Remote URL in the admin panel, e.g. `https://tv.example.com`. |
| `LOUNGE_ADMIN_PASSWORD` | unset | Seeds the single admin account on first boot if no admin exists (min 8 chars). Not needed after first boot. |

Provider credentials live in SQLite. MAG links are resolved server-side by handshake + `create_link`; the app only receives the temporary direct URL and any required headers. Testers and devices use separate hashed tokens; devices can be revoked in admin.

## Testing

```powershell
cd backend
..\scripts\build-backend.ps1   # syntax-checks and packages dist\node-server (with node_modules installed)
node --check server.js

cd ..\android
.\gradlew.bat :app:assembleDebug
```

Headless admin smoke (needs Edge and a running backend with known admin password; writes `docs/screens/admin-*.png`):

```powershell
$env:LOUNGE_ADMIN_PASSWORD = "local-test-pass-123"
node scripts\admin_smoke.mjs http://127.0.0.1:8080
```

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for what was executed and what remains unverified (notably: real Mi Box hardware, real Xtream/MAG accounts, VPS deployment).

## Known limits / next steps

1. **Real provider validation.** M3U is exercised end-to-end. Xtream and MAG/Stalker connectors are implemented against the standard protocols but still need a real provider run in this setup. Portal handshakes and episode numbering vary; expect small adjustments when you enter your actual accounts.
2. **Mi Box / real TV remote.** The full TV UI compiles from the same code as the phone UI; a physical Mi Box run is still required to confirm focus order, D-pad feel, and codecs on that hardware. The emulator run verified phone layouts, pairing, catalog, and live playback.
3. **German VPS vs South African portals.** Link resolution runs on the backend. If a portal is sensitive to the VPS IP/region, resolve from the tester PC instead (a local resolver agent is the planned fallback; streams still stay direct).
4. **Deployment.** Not performed here. Follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md); it is written to add an isolated service and reverse-proxy site without modifying existing sites/APIs.
5. Series source merging currently picks the first linked provider series supplying a given season/episode; backups fill missing episodes. Per-episode manual remapping is a later admin feature.
6. Image URLs come from providers (no TMDB enrichment), matching the brief. M3U logos that are relative paths will show placeholders.
