# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 23:55 (Claude Opus 5.5, Clopeux-Desktop: SFW switch and plan phase 2 in the app)

## Mandate

A Windows photo library and editor, migrated out of vault-explorer's Photos section (PR #1). It reads the library
and People through the vault-raggae gateway and works on local folders when the gateway is down (README).

## Live now

- **0.3.0** on `main`: Electron app; library, albums, favorites, image viewer (zoom, pan, slideshow), editor
  (saves a new PNG beside the original), denoise and edge detection (ImageMagick) and super-resolution
  (Real-ESRGAN from Vault Commander), People through the gateway's `/v1/faces/who`. Looks like vault-explorer's
  Photos tab (console shell, violet accent).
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

- **This PR (0.4.0, branch `claude/sfw-and-filters`, operator merges):** Content switch (SFW / NSFW) like vault-raggae's
  catalog app, SFW by default; plan phase 2 in the app (filter chips: camera, lens, location, from / to month; the
  viewer's Info panel, `I`). SFW is enforced in the main process (`src/sfw.js`): hidden folders go out as `skip`,
  anything under them that comes back anyway is dropped (the live servers ignore `skip` until vault-raggae#239 merges,
  so until then the timeline's counts still include hidden photos, but no hidden picture is shown), the NSFW People
  galleries (`amd`, `gallery`) are refused, and the folder list and offline scan skip them. Also fixes a grid that kept
  the old tiles when a reload's first page had as many tiles as the last one (`loadMore` appended).
  On the PC: `nsfwFolders` set Sat 12 Dec 23:50 to three folders under `F:\Photos\I-drive` (old file kept as
  `settings.json.bak-20261212-sfw`): SFW shows 4,490 of 21,786 photos, none from those folders (checked live, with
  raggae-read from #239 on a spare port).
- **vault-raggae#239 (v0.66.0, michael merges):** `skip`, `make` / `model` / `lens` / `from` / `to` / `gps` on
  `/v1/photos/library|timeline` and `GET /v1/photos/facets`, in raggae-read and the gateway. Live store: facets 420 ms
  cold / 2 ms cached, a `skip` page 8-15 ms, a camera filter 33-45 ms. Until it is live, the filter row stays hidden
  (no facets) and the reads fall back as today.

## Next actions

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> 2 -> **6** -> 3 -> 4 -> 5 -> 7 -> 8.

1. After #239 merges: build raggae-read, restart it and the gateway (vault-raggae AGENTS.md), then check the filter
   row on the PC with the default `RAGGAE_READ_URL`.
2. Phase 6 (viewer): people boxes and place in the Info panel (place names come with phase 3).
3. A camera filter walks the `taken` index (33-45 ms): an index on `photo_meta(model, taken)` in vault-raggae if it
   matters. Timeline under 20 ms still needs the covering index (26-44 ms).
4. `G:\Photos` holds a partial copy of the album (628 files, all also on F:): delete it (the agent's delete was
   refused as a protected path).
## Operator asks

- None open.

## Decisions on record

- Sat, 12 Dec 2026, operator: an SFW / NSFW switch like vault-raggae's catalog app, SFW by default, so the adult
  folders copied from I: don't mix with the family album. The folder list is a local setting (`nsfwFolders`), never
  in this public repo; SFW also hides the People galleries raggae counts as NSFW (`amd`, `gallery`).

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
