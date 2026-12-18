# Lounge TV — Design notes

## Direction

“Warm paper control room, dark living-room screen.” The admin is a daytime/anytime operational tool: warm paper background, ink sidebar, ember accent reserved for primary actions and active state. The TV app is a dim-room surface: near-black ink with warm paper text and ember focus/selection. One shared brand mark: a rounded TV outline with a pulse line.

## Tokens

| Role | Admin (hex) | Android (hex) |
| --- | --- | --- |
| Background | `#F3F0E9` | `#0C0F13` Ink |
| Surface | `#FBFAF7` | `#13171D` / `#1C222A` raised |
| Text | `#1A1D21` / muted `#68635B` | `#F5F0E7` / muted `#A9A296` |
| Rail | `#161A1F` with `#A9A398` muted | n/a |
| Accent | `#C2410C` ember, hover `#A13608` | `#E0612B` Ember, bright `#F07C47` |
| Accent soft | `#FBE6DB` | `#382016` |
| Success / warning / error | `#1F7A55`, `#925B06`, `#B23A2E` on light tints | `#76D6A5`, `#F0B45A`, `#FF9A8B` on dark tints |
| Lines | `#DDD7CC` / strong `#C9C2B6` | `#2B323B` |

Admin type: system UI stack (`Segoe UI Variable`, Segoe UI, system-ui) for product familiarity; mono (`Cascadia Mono`, Consolas) only for codes, commands, tokens and numerals. Radii: 14 px panels, 9–12 px controls, 999 px small status pills only. Elevation: 1 px borders on resting panels; soft offset shadow only on dialogs and toasts. Motion: 150–200 ms state feedback; no ambient decoration; reduced-motion respected.

Android type: Material 3 dark scheme, Roboto defaults via `FontFamily.SansSerif`; Display 38 sp, Headline 30 sp, Titles 18–22 sp, Body 15–17 sp, Labels 13–15 sp. Minimum 50 dp icon buttons; poster cards at 148 dp (TV) / 112 dp (phone); channel tiles ≥ 80 dp tall. Focus state = 3 dp ember border + slight scale, with a 1 px line border at rest.

## Layout notes

- **Admin shell:** 236 px sticky ink rail on desktop; under 920 px it becomes a compact top bar with horizontal-scrolling section nav and icon-only sign-out. Page max width 1260 px. Cards are not nested; lists live inside single panels. Tables are avoided in favour of row lists with a main column and a wrapping action side column.
- **Admin dialogs:** side sheets for forms and pickers (`dialog.dlg-side`), centred compact dialogs for confirmations and one-time tokens (`dialog.dlg-center`). On phones side sheets become bottom sheets at 94 dvh. Native `<dialog>` supplies focus containment and Esc.
- **Admin states:** skeleton blocks for initial loading, inline error banners, teaching empty states, disabled busy buttons with spinner + label, toast confirmations/errors, 4.5:1+ text contrast, visible focus rings, themed selection/scrollbars.
- **Android edge-to-edge:** non-player content is inset with status/navigation bar padding; the player draws full-screen, with HUD top/bottom bars padded for system bars.
- **TV player HUD:** hidden by default. OK opens a top scrim (title, LIVE tag, subtitle, channel position) and a bottom row of manual-focus actions rendered as large ember-selected chips. Up/Down zaps live when hidden; Left/Right seeks VOD when hidden; Back hides the HUD first and exits second.

## Iconography

Admin: hand-authored 24 px stroke icons (1.8 stroke, round caps) embedded in `admin.js`, no emoji, no icon font. Android: Material Icons core only (PlayArrow, Favorite, Refresh, Settings, ArrowBack, Close, Warning, Info), plus text labels on HUD actions; no icon-only TV action without a visible label.

## Content voice

Plain, calm, specific. Admin empty states teach the next action. Errors say what failed and what to try without technical noise on the TV; technical detail stays in admin/tester results. No exclamation marks in UI chrome.
