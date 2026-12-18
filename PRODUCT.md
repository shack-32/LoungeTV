# Lounge TV — Product context

## What it is

A private, self-hosted family TV system for one household. The owner curates live channels, movies and series from their own IPTV sources into simple shelves. Granny opens one app on an Android TV (Mi Box S) or phone and watches. The owner manages everything remotely from a small admin panel.

## People and jobs

- **Owner (admin, phone + desktop):** adds M3U / Xtream / MAG sources, pulls all or some titles into lists, chooses backup sources, approves devices, and runs on-demand stream checks from a Windows PC on the same network as the TV.
- **Viewer (Granny, TV remote):** finds Continue watching, Favorites and curated shelves quickly. Needs very few concepts, large focus targets, predictable Back behavior, clear feedback when a channel is switching, and graceful “try another source” behavior without technical errors.
- **Owner's phone:** same app as the TV, touch-first, same account/profile model. Used for viewing and testing.

## Fixed decisions from the brief

- Video is always played directly by the device; the VPS never proxies streams.
- Sources: M3U, Xtream, MAG/Stalker portals. Combine several providers; create arbitrary ordered shelves. A curated title can hold multiple provider sources, tried top to bottom.
- Titles/artwork come from providers. Profiles: **Granny** and **Me**; shared curated shelves, separate favorites and Continue Watching.
- No EPG, no search, channel numbers, catch-up, parental lock or subtitles preferences on the TV in v1. ExoPlayer uses whatever tracks the stream provides.
- Pairing by short code shown on the device and approved in the admin panel. The TV never receives portal logins.
- Provider images only, no TMDB.
- Manual tests only: Testers → Live all (every curated live source) and Movies/series sample (up to two curated titles per provider), each Quick (≈3 s decode) or Deep (≈12 s decode, flags slow starts). Per-source Quick/Deep buttons exist in collections. Tests are queued for a Windows tester PC and never run by cron.
- Catalog is cached: the app keeps the last good manifest, shelves, series details and Me data until a new pull arrives. On launch, on resume after 10+ minutes stale, hourly, and manually refreshable.
- Existing sites and APIs on the owner's VPS must not be touched. Deployment adds an isolated service and site only.

## Surfaces

1. **Admin control room (web, responsive, Operate mode):** Overview, Providers, Library, Collections, Collection detail, Devices, Tests, Test run detail. The work is dense and operational; visual character is carried by a warm paper surface, ink rail, ember primary action, and “shelf” imagery.
2. **Android TV/phone app (native Compose, Operate mode):** dark living-room surface, ember accent, large type and focus borders. Touch phone gets the same structure with icon-only compact controls where space is tight.

## Non-goals for v1

Multi-tenant SaaS, payments, playback proxy, DVR/catch-up, EPG guide, in-app search/discovery, social features, iOS app, automatic background stream polling.
