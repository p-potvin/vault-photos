# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 22:50 (Claude Opus 5.5, Clopeux-Desktop: plan phases 0 and 1 done)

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

- vault-raggae#238 (v0.65.1): Media Sync skips a volume with no change journal. The new D: has none, so every pass
  since Sat 12 Dec 18:00 stopped for all drives. D: also needs `fsutil usn createjournal` (operator, admin).

## Next actions

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> **2** -> 6 -> 3 -> 4 -> 5 -> 7 -> 8.

1. Phase 2: `make` / `model` / `lens` / `from` / `to` / `gps` filters and `GET /v1/photos/facets` in both raggae
   servers (vault-raggae PR, michael merges), then the info panel and filter chips here.
2. Timeline under 20 ms needs a covering index on `photo_meta` (path, taken) in vault-raggae; not urgent (26-44 ms).
3. `G:\Photos` holds a partial copy of the album (628 files, all also on F:): delete it (the agent's delete was
   refused as a protected path).
## Operator asks

- None open.

## Decisions on record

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
