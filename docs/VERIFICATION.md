# Verification log

Date: 2026-12-18 (Africa/Johannesburg). Environment: Windows, Go 1.27.5, JDK 17.0.18, Android SDK platform 36, build-tools 36, Gradle 8.14.3, Android emulator API 35 (Pixel 8 profile), Microsoft Edge headless, ffmpeg/ffprobe 9.1.

## Follow-up pass (same day, after phone/server were linked)

1. **Tests accessible beyond the Test page.**
   - Added job scopes `provider_live`, `provider_sample`, `provider_item` in `backend/internal/server/tests.go`; `provider_sample` now picks one movie + one series (import order) rather than the first two alphabetically.
   - Admin: Test button + Quick/Deep chooser on every imported Provider card; Test button + Quick/Deep chooser on every Library row. Queuing fetches tester status and warns when no tester PC is online; job detail shows a persistent waiting note while pending.
   - Verified with continuous `lounge-tester.exe` (not `--once`) on a clean verification DB: job #1 `provider_live quick` = 2/2 ok (2 live); job #2 `provider_sample deep` = 2/2 ok (one movie The Long Afternoon + series Night Garden S01E01, 12.0 s decoded each); job #5 rerun after sampling change = same one movie + one series; job #3 `provider_item` on Broken Movie = failed with provider 404; job #4 `provider_item` series = Night Garden S01E01 ok. The tester claimed four successive jobs without restarting.
2. **Player no longer hangs on a bad stream.**
   - Root cause found on emulator: `resolvePlayer` cleared `retriedSameAttempt` after every successful play-link resolution, so each ExoPlayer error restarted the same attempt forever (events every ~4 s, blank screen, no error card). Fixed by keeping the retry marker until the source attempt changes.
   - Added a loading overlay for the gap between link resolution and first rendered frame, an 18 s first-frame watchdog, a 15 s buffering watchdog, readable error reasons, and a clear “Can't play this right now” card with Try again / Back.
   - Emulator verification (updated APK, fixture Broken Movie clicked directly from Home): loading spinner shown, error card appeared after bounded retries with “The provider rejected the stream link. Try again or choose something else.”; event count stopped at bounded attempts. Screenshots: `emulator-player-loading.png`, `emulator-player-error.png`.
3. **Home click behavior.**
   - Home shelf preview cards and Favorites now call `playCollectionCard` / `playCardDirect`: movies start/resume directly, live starts with shelf queue, series starts the next unfinished episode; See all still opens the collection. Collection grids play movies directly and keep series on the episode picker.
   - Emulator: tapping Broken Movie from Home opened the player (not the collection); tapping Lounge News from Home decoded the live test pattern directly. See All unchanged.
4. **Thumbnails.**
   - Real providers are all M3U: two Xtream `get.php?type=m3u` playlists (bare, no `tvg-logo`) and one plain HLS list. DB inspection showed 0/168k provider items with any artwork.
   - Added on-demand artwork enrichment (`connectors.FetchM3UArtwork`, background backfill for curated titles only) that derives Xtream API credentials from `get.php?...`, fetches live icons/VOD info/series covers and updates provider_items; relative image URLs are resolved; curated art refreshes and catalog version bumps. Dynamic artwork fallback was also added to app manifest/collection/me queries.
   - Real server restart on the existing database (preserved in `dist/windows/lounge.db`) filled artwork for 6 curated items (5 live channel logos + the Die Hard poster); the one remaining item is from the plain playlist provider that supplies no image files. Real phone screenshot `phone-home.png` shows the logos and poster; channel logos now use Fit instead of cropping. Added Coil SVG decoder and rebuilt/installed the APK.
5. **Housekeeping.**
   - Real server was rebuilt and restarted from `dist/windows` against the existing DB; admin static files are embedded so a browser refresh is required to see UI changes.
   - The current real catalog DB is ~900 MB including WAL because of three full M3U imports (168k provider items / ~795k streams). [THIN-SERVER.md](THIN-SERVER.md) records the plan for moving catalog browsing/scans to the admin PC/phone while keeping only curated shelves on the VPS.


## Automated checks

| Check | Command | Result |
| --- | --- | --- |
| Go formatting / vet | `gofmt -w ./cmd ./internal; go vet ./...` | Pass |
| Go unit tests | `go test ./...` | Pass: `internal/connectors` (M3U parse/classify/grouping, M3U resolve headers, Stalker link extraction), `internal/store` (migration, seeding, version bump, reopen) |
| Admin JS syntax | `node --check admin.js`, `node --check admin-more.js` | Pass |
| Admin SPA in real browser | `scripts/admin_smoke.mjs` against local backend via headless Edge | Pass: Overview, Providers, Library, Collection detail, Tests, Devices, Add-titles picker all rendered; zero runtime exceptions / console errors |
| Android build | `android/gradlew.bat :app:assembleDebug` | Pass, APK ≈ 14 MB |
| Android lint/build with edge-to-edge insets and playback fixes | rebuilt after insets + session/fallback handling | Pass |

## Manual/API checks against the local backend

1. **Admin auth:** seeded via `LOUNGE_ADMIN_PASSWORD`; login cookie + `X-Lounge-Admin: 1` accepted; status/authenticated works.
2. **M3U import:** imported `fixtures/sample.m3u` (served at `http://127.0.0.1:8090/sample.m3u`): result `live=2, movies=3, series=1, episodes=2, streams=7`. `Night Garden S01E01/E02` grouped into one series. Broken Movie intentionally kept a direct URL to `/missing.mp4`.
3. **Curation:** created Live/Movies/Series collections; added one live channel from each provider item; attached a second provider item as a backup source to `Lounge News` (2 sources displayed); added three movies and the series; reordering and source reordering endpoints exercised indirectly via the SPA smoke pass. Bulk add test: `POST /api/admin/collections/{id}/items/bulk` with provider=1, category=Movies matched 3, added 3, failed 0; the temporary test collection was then deleted. The admin SPA loaded the filled Collection detail and Add-titles picker with zero runtime exceptions.
4. **Pairing + app API:** emulator pairing code `4AJCW5` approved as profile `Me`; poll returned a 64-hex device token. Manifest returned v12, 3 collections with expected previews. Series media returned 1 season / 2 episodes. `POST /api/app/play` resolved a live direct URL, and series episode 2 resolved its direct URL. Progress POST (42 s / 120 s) appeared in `GET /api/app/me` as Continue Watching with `S01 E02`; favorite POST showed The Long Afternoon in favorites; heartbeat appeared in dashboard “On the TV right now” as `Night Garden · S01 E02`.
5. **Admin API integration:** provider import runs async; status moves `never → running → ok`; provider counts and error capture (initially hit a fixture 404 before the playlist file was in the media directory, and it surfaced correctly in the UI). Collection detail initially exposed a scan bug (caught and fixed); this run reflects the fixed query.
6. **Tester queue:**
   - Tester created in admin; token saved only in local `.data` (not shipped).
   - Job #1 `live_all` + `quick` (3 live sources incl. backup): all `ok`; `[ok] ... startup ~90–104 ms, decoded 3.0/3.0 s, 640×360 h264, audio aac`.
   - Job #2 `vod_sample` + `deep` (2 sources: movie + first episode of series, because the sample caps at two curated titles per provider): both `ok`, 12.0/12.0 s decoded, audio aac, ~710 kbps.
   - Job #3 `source` + `quick` against the deliberately broken movie: `failed`, result carried ffprobe’s `Server returned 404 Not Found`.
   - Job state transitions observed: `pending → running → done`; counts per status reported correctly; tester identity `Dev PC` recorded.
7. **Local fixture media:** generated HLS (7 × 4 s TS segments) and 14 s MP4 via ffmpeg; served with `cmd/devmedia`; direct playback via Media3 succeeded.

## Android emulator run (API 35, phone profile)

APK installed with `adb install -r`; run against local backend via `http://10.0.2.2:8080`; fixture streams reached through `adb reverse tcp:8090 tcp:8090`.

- Setup screen rendered and accepted a typed backend address; `ImeAction.Go` submitted pairing.
- Pairing screen displayed code `4AJCW5`, device name, and waiting spinner; after admin approval the app received its token and loaded Home without restarting.
- Home rendered profile `Me`, Live TV / Movie Night / Series rows, 2/3/1 titles, See-all cards; placeholder initials shown for fixture artwork because its URLs pointed at the emulator’s `127.0.0.1:8090` only after `adb reverse` (poster URLs were not requested in these screenshots).
- Live TV collection rendered two channel tiles; tapping `Lounge News` opened the player and decoded the HLS test pattern.
- Tapping the video showed the player HUD: top scrim with title, LIVE pill, “channel 1 of 2”, Favorite and Close player actions; `Back` handling compiled and used through BackHandler.
- Android 15 edge-to-edge overlap found during the first screenshot (status bar overlapped the Home refresh/settings buttons); fixed with status/nav bar padding and verified on the next screenshot.
- **Not run on a physical Mi Box or with a real TV remote.** TV-only paths (D-pad key handler for channel zap/seek/HUD actions, Leanback launcher banner, 2-column/5-column grids) are compiled and code-reviewed but need the hardware pass.

Screenshots captured from the emulator are in `docs/screens/`: `emulator-setup.png`, `emulator-pairing.png`, `emulator-home.png`, `emulator-live-collection.png`, `emulator-player-live.png`, `emulator-player-hud.png`.

Admin screenshots from the headless Edge smoke pass: `admin-overview.png`, `admin-providers.png`, `admin-library.png`, `admin-collection-detail.png`, `admin-tests.png`, `admin-devices.png`, `admin-picker.png`.

## Not yet verified (deliberately deferred)

- Real Xtream Codes account import/playback. Code paths: live/VOD/series metadata, `get_series_info` episodes, direct URL construction; no live account used.
- Real MAG/Stalker portal. Handshake/get_profile, get_all_channels with ordered-list fallback, VOD/series category lists, season/episode retrieval and `create_link` resolution are implemented; a real portal must confirm handshake quirks, ID formats and link handling. In particular, port/geo behaviour from the German VPS is untested.
- Real provider stream codecs beyond H.264/AAC (HEVC, AC-3, etc.) on Mi Box.
- HTTPS reverse-proxy insertion on the existing VPS; scripts/docs are prepared but no remote changes were made.
- Session expiry UX on the TV (401 sign-out path compiled, not exercised on hardware).
- Very large catalogs (thousands of series): Xtream/MAG episode fetch is lazy per series when first added; bulk-adding hundreds of series may take a while and was only exercised with one fixture series.
- Release signing (debug APK is suitable for household sideload; configure your keystore before wider distribution).

## Node port pass (2026-12-18, later)

The Go backend was ported to Node.js (>= 22, built-in `node:sqlite`, single pure-JS dependency `bcryptjs`) so the VPS runs it with plain `node server.js`. The Go source was removed from the working tree (still in git history at fdd8e33). Same SQLite schema, same SHA-256 token hashes, bcrypt admin passwords verify (`$2a$` prefix confirmed on the real DB).

Verified end-to-end on a fresh Node DB (port 18080, fixture media on 8090):
- Health, admin login, status (URLs present), provider create + import (2 live / 3 movies / 1 series / 2 episodes), library list with artwork URLs.
- Curation (collection + add item), device pairing (code -> approve -> 64-hex token), manifest (profile/collections/artwork), favorite, play resolve (direct fixture HLS URL), `/api/app/me`.
- Node tester (`backend/tester.js`) against Node server: `provider_live quick` 2/2 ok; `provider_item` on the deliberately broken movie failed with provider 404; `provider_sample deep` picked one movie + one series, both ok at 12.0 s decoded.
- Headless Edge admin smoke against the Node server: all pages render, zero runtime exceptions; Overview now shows a **Server URLs** panel with Remote URL (from `LOUNGE_PUBLIC_URL` or the request origin) and Network URL(s) (LAN addresses) with Open/Copy buttons. Screenshot: `admin-overview.png`.
- Existing Go database compatibility: Node opened `dist/windows/lounge.db` read-only and read providers/items/collections/devices/catalog_version (29) unchanged.

Not re-verified in this pass: real Xtream/MAG accounts over the network (mock-server connector tests passed during the port), Mi Box hardware, and the actual VPS deployment itself.

## Granny start channel + zap banner pass (2026-12-18, later)

- Backend: `default_start_media_id` meta setting with `GET/PUT /api/admin/settings` (live channels listed from live shelves, validation that the choice is a live channel on a shelf). Manifest now carries `default_start_media_id` + `default_start_collection_id`. Setting it bumps the catalog version so TVs pick it up on refresh.
- Admin: Overview gained a Granny start channel picker (grouped by shelf) with Save.
- Android (v0.2.0): Granny-profile devices auto-start the default channel once per launch after the first successful catalog load (queue = that channel's full shelf, fetched fresh or from cache). Me profile unchanged.
- Zap banner: now shows channel logo (or initial), title, "Channel n of total" and LIVE for 8 seconds, restarting on each zap. The OK HUD subtitle already showed the same position text.
- Verified: settings GET/PUT and manifest fields on a test instance (default media 1 / collection 3 returned correctly; a shorthand-property bug found and fixed in getDefaultStart). APK rebuilt (versionCode 2 / 0.2.0) and installed to the Mi TV over ADB without launching, per request (pidof empty afterwards). Phone install from the previous request unchanged (already paired, server http://192.168.3.113:8080).
- Auto-start and banner visuals were not re-screenshotted on the TV in this pass because the app was deliberately not launched after install; code path is the same playLive/zap machinery verified earlier.

## Last-live resume for Granny (2026-12-18, later still)

- Backend records the last live channel per profile (`last_live_media_<profileId>` meta) on successful `/api/app/play` resolution and on playing heartbeats, and sends `last_live_media_id` + `last_live_collection_id` in the manifest.
- Android v0.2.1 Granny auto-start precedence: last streamed live channel -> admin default start channel -> channel 1 of first live shelf. Each candidate resolves its full shelf as the zap queue (fresh fetch, cache, then manifest preview fallback). Me profile unchanged (opens Home).
- Verified on test instance: manifest last_live was 0, after play+heartbeat for media 1 it reported last_live=1, collection=3. Main local server restarted in terminal with the new code.
- APK v0.2.1 (versionCode 3) installed to the Mi TV over ADB without launching (pidof empty afterwards), per request. The VPS endpoint tv.meditation-studio.com needs this commit deployed to record/resume last-live there too.

## Silent-audio investigation + libVLC player (2026-12-21)

- ffprobe survey of the 9 curated live channels on the VPS: 5x MP2 audio, 1x AC3 5.1, 1x E-AC3 5.1, 2x AAC stereo. The working Mi TV (Amlogic) lists hardware decoders OMX.amlogic.audio.decoder.mp2/.ac3/.eac3 (dumpsys media.player), which is why sound worked there with ExoPlayer. Devices without those vendor decoders (phone, Granny TV) only have the stock MP3 decoder for audio/mpeg, so MP2/AC3/E-AC3 audio was silent. StarShare/MySTB-style players use FFmpeg and decode in software.
- Fix: player engine swapped from ExoPlayer/Media3 to libVLC (org.videolan.android:libvlc-all) in PlayerScreen only; ViewModel zap/fallback/HUD semantics unchanged (VLC events mapped: Playing/Paused/Buffering/Vout=first frame/EndReached/EncounteredError, stale-event guards during zap). media3-decoder-ffmpeg is not published to Google Maven, hence libVLC.
- Packaging: per-ABI split APKs (arm64-v8a, armeabi-v7a, x86_64; no universal) because the 161 MB universal APK did not fit the TV (334 MB free). TV is armeabi-v7a only. Phone got the arm64 split.
- Verified on the connected TV: auto-start resumed channel 3 (immediate Loading banner), Up zapped to channel 4 (E-AC3) playing with VLC logs and no decoder errors. On the phone: B4U Movies (MP2) playing under VLC with an active AudioTrack for com.loungetv.app.
- StarShare APK (92 MB, from TV /sdcard/Download) installed on the TV after freeing its downloaded copy (PC copy kept in backend/.run, ignored by git) and trimming caches; TV storage is tight (~355 MB free afterwards) - worth a cleanup on that box.
- VPS profile fix included: phone device was assigned to Granny on the VPS; moved to Me (profile_id 2), backup at /data/lounge-before-profile-fix.db in the container. TV remains Granny.

## False stall-error fix (2026-12-21, later)

- Symptom: live channels played, then showed "Trying another source..." and finally the can't-play card while video continued underneath.
- Cause: the mid-stream stall watchdog trusted VLC Buffering events, which fire during healthy live playback and never reliably clear (no Playing/Vout refires), so it false-fired ~15s after buffering started; the retry restarted playback, the cycle repeated, retries exhausted, and the error card appeared while the restarted stream kept playing because nothing stopped the player in the error state.
- Fix (v0.2.6): stall detection is now position-based in the 1s progress loop (playing + first frame + position frozen for 20s), the buffering flag clears whenever position advances, and an effect stops the player whenever the error state is shown. First-frame 18s watchdog unchanged.
- Phone updated to v0.2.6 (arm64 split). TV update pending storage: the 32-bit Mi TV has ~335 MB free (93% used; largest apps StarShare 93 MB, GPTR TV 89 MB, Vyse TV 86 MB) and the installer needs more headroom. User chose to free space manually; install of app-armeabi-v7a-debug.apk to be retried after.
- TV update completed after user freed space: v0.2.6 (armeabi-v7a split) installed and verified with a 90s playback watch on B4U Movies (MP2): clean video at 50s and 90s captures, no retry/error card. Screenshots: tv-watch-50s.png, tv-watch-90s.png.

## Native libVLC crash fix + zap-from-error + movie progress (2026-12-25, v0.2.9-v0.2.11)

- Crash signature (TV crash buffer): repeated SIGSEGV in libvlc.so nettle_memxor3 (fault addr ~0x344), on HTTPS streams via voiceinside.site (Zee TV, B4U Music/Movies, movies) — the bundled GnuTLS/Nettle TLS stack in libVLC 3.6.4 dies intermittently (cipher/session dependent), especially around zap transitions. Also still present after bump to 3.7.8 (same signature, new BuildId), so version bump alone was not sufficient.
- Fix in v0.2.11: playback URLs are scheme-downgraded https->http in PlayerScreen (the panel/CDN serves the identical 302 chain and 200 HLS playlist over plain HTTP — verified from the VPS), so VLC never enters the GnuTLS path for these streams. libVLC also bumped 3.6.4 -> 3.7.8 in v0.2.10, and the temporary --verbose=2 diagnostic logging used for the hunt was removed.
- v0.2.9 also: Up/Down (and CH+/-) now zap live channels from ANY state (loading, HUD visible, error/ended cards); live EndReached auto-retries up to 2 times (streak resets after 10s of real progress or on zap) instead of dead-ending on "Stream ended"; movies/series get a slim always-visible bottom progress bar plus position/duration time in the HUD subtitle.
- Verified on TV (0.2.11): auto-start Zee TV playing 30s+, zap Down B4U Music and B4U Movies playing (no crash, pid stable), Switch-to-movies grid, movie Aaj Ka Arjun playing with bottom progress bar and HUD time "9:15 / 2:46:39". Phone updated to 0.2.11 (arm64) and Download copies refreshed.

## libVLC lifecycle audit fixes (2026-12-21, v0.2.8)

- Audit (no device connection, per user) of the libVLC swap found: (1) vlcPlayer.attachViews ran in AndroidView `update` — i.e. on EVERY recomposition (progress tick writes state 1x/s, plus every event/HUD flip) — recreating the video surface constantly during playback/zaps; (2) stop() called twice per zap (loading effect + prepare); (3) LibVLC created and released on every player-screen entry (full native re-init + plugin scan each open, slow on TV); (4) network-caching=4000 delaying first frame/zaps; (5) unguarded vlcPlayer.time/length/play calls in the VLC event listener and prepare effect — exceptions on VLC's callback thread or races with release() kill the process (crash-to-home), and prepare had no try/catch at all.
- Fixes: attach views exactly once in the AndroidView factory (update removed); removed both redundant stop() paths (assigning new Media stops the old input); LibVLC held in a process-wide holder (MediaPlayer still per-screen, only player released on dispose); network-caching 4000 -> 2000 ms; listener wrapped with disposed guard + try/catch and guarded time/length reads; prepare wrapped in try/catch routing to the normal onPlaybackError retry/fallback; ticking loop and seekBy player reads guarded with runCatching.
- Build passes (assembleDebug). NOT installed on devices yet per user instruction (audit only); verify on TV/phone after install: launch-to-picture time, zap latency across all 9 shelf channels, no crash-to-home, no false stall retries.
