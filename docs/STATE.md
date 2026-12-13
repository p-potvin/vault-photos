# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sun, 13 Dec 2026 00:45 (Claude Opus 5.5, Clopeux-Desktop: SFW from the tag-images sidecars)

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

- **This PR (0.4.0, branch `claude/sfw-and-filters`):** Content switch (SFW / NSFW) like vault-raggae's catalog app,
  SFW by default; plan phase 2 in the app (filter chips: camera, lens, location, from / to month; the viewer's Info
  panel, `I`). SFW needs no setup (operator, Sun 13 Dec): only pictures `vw tag-images` tagged safe in their JSON
  sidecar are shown. Library, timeline and filters ask the servers for `sfw=1`; a person's photos and a photo's details
  tagged nude are dropped; the offline scan reads the sidecars itself (`src/sfw.js`, the same rule as vault-raggae
  `photos.nsfw_of`); the NSFW People galleries (`amd` = People, `gallery` = Performers) are refused. Not tagged yet =
  hidden in SFW until the daily runnable **Photos Tag** (`vw tag-images F:\Photos -SkipDedupe`, nothing moved) reaches
  it; Media Watch reads the new flags within the hour. Also fixes a grid that kept the old tiles when a reload's first
  page had as many tiles as the last one (`loadMore` appended). The `nsfwFolders` setting of the first version is gone.
- **vault-raggae#239 (v0.66.0):** `sfw`, `make` / `model` / `lens` / `from` / `to` / `gps` on
  `/v1/photos/library|timeline` and `GET /v1/photos/facets`, in raggae-read and the gateway. Live store: facets 420 ms
  cold / 2 ms cached, a camera filter 33-45 ms. Until it is live, the filter row stays hidden
  (no facets) and the reads fall back as today. vault-commander#43: the tagger reads HEIC and GIF (the iCloud photos).

## Next actions

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> 2 -> 6 -> **3** -> 4 -> 5 -> 7 -> 9 -> 8 -> 10
(9 face-aware retouching and 10 shaders / 3D added Sun 13 Dec; model shortlist in the plan's Appendix A).

1. After #239 merges: build raggae-read, restart it and the gateway (vault-raggae AGENTS.md), then check the filter
   row on the PC with the default `RAGGAE_READ_URL`.
2. Phase 6 (viewer): people boxes and place in the Info panel (place names come with phase 3).
3. A camera filter walks the `taken` index (33-45 ms): an index on `photo_meta(model, taken)` in vault-raggae if it
   matters. Timeline under 20 ms still needs the covering index (26-44 ms).
4. `G:\Photos` holds a partial copy of the album (628 files, all also on F:): delete it (the agent's delete was
   refused as a protected path).
## Operator asks

- Plan phase 9 (face-aware retouching, added Sun 13 Dec): where face vectors and landmarks are kept. Recommended: a
  gateway store (`photo-faces.db`), nothing in the app, nobody matched unless asked (keeps `AGENTS.md`'s rule); and
  whether opening a picture is enough to compute them or the face tools wait for a first click.

## Decisions on record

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
