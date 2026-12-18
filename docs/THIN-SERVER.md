# Moving heavy catalog work off the VPS

This is a direction note, not yet a migration. It records the plan for keeping the server thin, per the "ideally that is all on the phone" side note.

## What is heavy today

- The local backend imports complete provider catalogs into SQLite. The real database in `dist/windows` currently has three large M3U imports: ~168k provider items and ~795k streams/episodes, and is roughly 900 MB including the WAL.
- M3U imports fetch and store every live channel, movie and episode before you curate anything. That is what makes the database large and the imports slow.
- The VPS only needs to answer small catalog/pairing requests at watch time, plus an optional link-resolution call for portals (MAG links are short-lived). It does not need to hold most of that catalog.
- The Windows tester already does the heaviest network work from your side (probing streams). Artwork lookup was deliberately added as on-demand for curated titles only, not as another full crawl.

## Target split

| Concern | Where it should live |
| --- | --- |
| Curated shelves, ordering, backup sources, profile favorites/progress | VPS, tiny SQLite or JSON file |
| Device pairing, published catalog versions, API manifest/play resolution | VPS |
| Provider catalog browsing/search (full M3U/Xtream/MAG lists) | Admin client or a small companion process on your PC/phone |
| Provider imports / re-scans / category pulls | On demand from the admin client; only selected provider refs are pushed to the server |
| Artwork lookup | On demand for curated titles (already implemented for Xtream-style M3U providers) |
| Stream testing (Quick/Deep) | Windows tester PC (already the case) |
| Image + catalog cache, episode lists | Phone/TV local cache (Room/SQLite later; JSON cache today) |

## How to get there without breaking curation

1. **Back up first** (`sqlite3 ... ".backup ..."`); the current real database is the source of truth for source mappings and tokens.
2. Add a thin-catalog mode: the VPS stores collections, curated `media_items`/`media_sources` and provider credentials, but not full provider catalogs. The admin UI asks a local PC companion for provider lists/search.
3. The companion fetches provider catalogs transiently (streaming parse, not persistent SQLite), lets you curate, and posts only selected items + their source refs to the VPS. Bulk category add remains a companion-side operation that sends only the chosen refs.
4. Keep the existing "import" path until the companion flow has passed a Mi Box run; then prune inactive/uncurated `provider_items`, `provider_streams`, `provider_episodes` and run `VACUUM` to shrink the DB.
5. MAG/Stalker link resolution stays on the VPS initially (tiny, no catalog scan). If portal IP sensitivity becomes an issue, move only the resolver call into the same local companion or have the TV resolve directly with its own portal credentials.
6. The Android app can move its JSON caches into Room and hold episode lists/artwork locally without changing the server API contract — do this after the catalog moves so caching matches the thinner payload.

## Immediate boundaries

- Do not put provider scanning or full-catalog imports on the phone yet; first make the PC companion the catalog browser and the VPS catalog-only.
- Keep images out of the VPS database: store URLs, cache bitmaps on the TV/phone. Provider images that are missing at source (e.g. a bare HLS playlist with no `tvg-logo`) will still use the local initial-letter fallback.
