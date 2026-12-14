# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Mon, 14 Dec 2026 14:05 (Claude Opus 5.5, Clopeux-Desktop: places and map, 0.5.0)

## Mandate

A Windows photo library and editor, migrated out of vault-explorer's Photos section (PR #1). It reads the library
and People through the vault-raggae gateway and works on local folders when the gateway is down (README).

## Live now

- **0.4.0** on `main` (#7 SFW / NSFW switch and filter chips, #8 plan phases 9-10, both merged Sun 13 Dec): Electron app; library, albums, favorites, image viewer (zoom, pan, slideshow), editor
  (saves a new PNG beside the original), denoise and edge detection (ImageMagick) and super-resolution
  (Real-ESRGAN from Vault Commander), People through the gateway's `/v1/faces/who`. Looks like vault-explorer's
  Photos tab (console shell, violet accent).
- **SFW and filters (0.4.0, phase 2):** Content switch, SFW by default (only pictures `vw tag-images` tagged safe in
  their sidecar; NSFW People galleries refused); filter chips (camera, lens, location, from / to month) from
  `/v1/photos/facets` (vault-raggae#239, live); the Info panel (`I`).
- **Reads (0.3.0, phase 1):** library, timeline, picture and person come from raggae-read (`127.0.0.1:8754`,
  vault-raggae#237, v0.65.0), with the gateway (`8750`) as the fallback for 60 s after a miss, then the local folder
  scan. Live on the PC: raggae-read and the gateway restarted on the new code Sat 12 Dec 22:25.
- **Data (phase 0):** `F:\Photos` (vault-raggae#236 made it `PHOTO_ROOTS`): `iCloud Photos` (2,235 of 2,236; IMG_1425.JPG
  would not download from iCloud) and `I-drive\...` (the 20,730 photos and Live clips raggae knew on I:, with
  `PHOTO_EXCLUDE`; 41 already gone from I:). Indexed with `vw media-index -Root F:\Photos -Execute` (22,078 masters).
  EXIF read (`python -m app.photos exif --execute`, 61 s): 21,786 images, 2,052 dated by EXIF, 562 with GPS, 209 Live
  pairs, 8 unreadable; copies kept their originals' dates (20,381 of 20,574 identical, none dated the copy day).
  The app's `photoRoots` on the PC is `F:\Photos` (old file kept as `settings.json.bak-20261212`). Checked on the PC
  Sat 12 Dec 22:55: the app lists `I-drive` and `iCloud Photos` and shows its first tile in 0.5 s.
- Query times on the live store: library page 0.9 ms (query), ~15 ms end to end; timeline 26-44 ms.

## In flight

- **PR #9 (0.5.0, branch `claude/places-map`, Claude Opus 5.5 on Clopeux-Desktop, Mon 14 Dec 2026):** plan phase 3
  in the app. **Places** in the sidebar: a summary, an offline world map and the places grouped by country (counts,
  newest picture as cover); a place, a country or a map dot filters the library (`place` / `country`, shown as a chip
  with the name). Map: inline SVG from `renderer/world-110m.js` (Natural Earth 1:110m countries, public domain, 52 KB,
  built by `scripts/build-world.js`), equirectangular, dots sized by the square root of the count, merged on a 36 px
  screen grid (zoom splits them; a cluster click zooms in), countries with photos shaded, 44 px hit areas. The Info
  panel names the place (`place, region, country`), never the coordinates. `/v1/photos/places` goes through the same
  SFW-scoped read as library / timeline / facets (`sfw=1` in SFW). Gateway down: the Places item hides. Checked on the
  PC Mon 14 Dec on `F:\Photos`: SFW 546 photos in 44 places, 9 countries (16 dots at the first zoom); NSFW 562 in 50
  places, 10 countries; a place filter (Saint-Joseph, 113 / 114 photos) and the Info panel's place name work; no page
  errors. Tests: `npm test` (foundation 11, UI 3, axe on the Places view).
- **vault-raggae#243 (v0.67.1, michael merges):** places' mean positions rounded to 2 decimals (~1 km). The app
  needs no change for it.

## Next actions

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> 2 -> 6 -> 3 -> **4** -> 5 -> 7 -> 9 -> 8 -> 10
(9 face-aware retouching and 10 shaders / 3D added Sun 13 Dec; model shortlist in the plan's Appendix A).

1. #9 waits for michael's review and merge (his call, Mon 14 Dec 2026, though this repo is Owner: agents). After it
   merges, on the PC: pull `main` (nothing to build or restart; the app reads the servers already live).
2. Phase 4 (content search over the album) is next in the plan's order; phase 6 (viewer) still owes people boxes in
   the Info panel (the place name is done in 0.5.0).
3. A camera filter walks the `taken` index (33-45 ms): an index on `photo_meta(model, taken)` in vault-raggae if it
   matters. Timeline under 20 ms still needs the covering index (26-44 ms).
4. `G:\Photos` holds a partial copy of the album (628 files, all also on F:): delete it (the agent's delete was
   refused as a protected path).
## Operator asks

- None open.

## Decisions on record

- Mon, 14 Dec 2026, Claude: the map's outline is a checked-in, pre-projected SVG path file (equirectangular, 0.1
  degree steps) rather than GeoJSON parsed at start: 52 KB, nothing to fetch or parse. Clusters show how many places
  they hold; a click on one zooms in, and at the closest zoom filters by its country.
- Sun, 13 Dec 2026, operator: the stores do save face data (the old "app never stores face data" rule was
  outdated). Plan phase 9: faces of a picture (512-D vectors + 106 landmarks) are computed and saved when it opens.
- Sun, 13 Dec 2026, operator: SFW is decided by each picture's tag-images sidecar (NudeNet and pose models), one read
  each; untagged pictures get tagged by a daily job on the Photos folders; no folder list for the user to keep.
  Untagged = hidden in SFW (the safe side). Supersedes the `nsfwFolders` list of Sat 12 Dec.
- Sat, 12 Dec 2026, operator: an SFW / NSFW switch like vault-raggae's catalog app, SFW by default, so adult pictures
  don't mix with the family album; SFW also hides the People galleries raggae counts as NSFW (`amd`, `gallery`).

- Sat, 12 Dec 2026, operator (interview): read path = raggae-read photo routes, gateway as fallback, folder scan last;
  features = EXIF filters / info, places + offline map, album content search, duplicates for **manual review only**
  (never deleted automatically); Clopeux-Desktop only, nothing on the VPSes; vault-photos replaces vault-explorer's
  Photos tab (after a check on the PC); viewer and editor are in the plan.

- Sat, 12 Dec 2026, Claude: STATE.md started; Owner: agents (a desktop app, not a public site).
- Sat, 12 Dec 2026, Claude: took vault-explorer's console look (violet accent) over the earlier cream header and
  sidebar, at the operator's request that vault-photos look as good as Explorer's Photos tab. Kept the 44px hit
  areas (drawn smaller with ::before/::after) and the accessibility work from PR #1.

## Ideas

- From vault-explorer's old roadmap: batch edits across the editor's filmstrip (the filmstrip itself exists).
