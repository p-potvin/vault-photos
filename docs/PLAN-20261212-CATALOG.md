# Plan: vault-photos on vault-raggae's catalogs (Sat, 12 Dec 2026)

Owner: agents. Status: approved by the operator (interview, Sat, 12 Dec 2026). Progress is tracked in `docs/STATE.md`.

## Goal

vault-photos reads its library from vault-raggae's catalogs, using local lookups first and the Python gateway only as
the fallback. It becomes the only photo app (vault-explorer's Photos tab goes once this app has been checked on the
PC). The plan covers the library, the viewer and the editor.

## What the operator decided (interview, Sat, 12 Dec 2026)

| Question | Answer |
| --- | --- |
| Main read path | Photo routes in raggae-read (Rust, `127.0.0.1:8754`), with the gateway (`8750`) as the fallback, then the local folder scan |
| Features | EXIF filters and info, places and a map, content search over the real album, duplicates and similar photos |
| Duplicates | **Never deleted automatically.** They are listed for manual review only |
| Machines | Clopeux-Desktop only. No photo data on the VPSes |
| Explorer's Photos tab | Replaced by vault-photos |
| Scope | Viewer and editor are part of the plan |

## Where things stood (measured on Clopeux-Desktop, Sat, 12 Dec 2026)

- `photo_meta` in `vw-media.db` has 20,848 rows, all on `I:`. raggae's `config.PHOTO_ROOTS` is `I:\`, and the app's
  own `photoRoots` setting is `I:\FDrive\gallery`.
- The real album, `%USERPROFILE%\Pictures\iCloud Photos` (2,236 files), is **not in the media index at all**:
  no `media` rows, no `photo_meta`. Without phase 0, every feature below has nothing to show.
- Query times on the gateway today: library page 75 ms (range scan on `photo_meta_path`, then a temp B-tree to
  sort), month timeline 49 ms. `group_concat` in the timeline reads every path of every period to keep four.
  The person view pages with `OFFSET`.
- Only 324 of the 20,848 rows have GPS. Places only becomes useful once the album (phones) is read.

## Limits this plan respects

- **PC:** 32 GB RAM, RTX 3060 12 GB (the gateway's model; jobs reach it through the gateway, never a second copy),
  RTX 2060 6 GB (background helpers only, temperature-watched; see vault-raggae `docs/state/MACHINES.md`).
- **VPSes** (ovhcloud, greencloud, greencloud-panopticam): not used. Photos and their metadata stay on the PC and
  the tailnet.
- **No outside calls:** no map tile server and no online geocoder. Place names come from an offline table, and the
  map is drawn from a bundled world outline.
- **raggae's contracts:** new routes and fields are additions (do it, then flag). Existing routes keep their shapes.

## Phases

Each phase is one PR per repo it touches. vault-raggae PRs follow that repo's AGENTS.md and STATE.md.

### 0. Real album in the catalog (vault-raggae; vault-photos settings)

1. Copies go to `F:\Photos` (operator, Sat, 12 Dec 2026: G: is filling up). `F:\Photos\iCloud Photos` is the album
   from C: (never scanned, operator, Wed 21 Oct 2026; iCloud placeholders, so the copy downloads about 12.5 GB).
   `F:\Photos\I-drive\...` holds the photos already in `photo_meta` on I:, filtered by `PHOTO_EXCLUDE`, with their
   Live Photo clips. `F:\` is already a media root.
2. vault-raggae#236: `PHOTO_ROOTS` defaults to `F:\Photos` (was `I:\`). After it merges, the hourly Media Watch
   reads EXIF there, or run `python -m app.photos exif --execute` once. The app's `photoRoots` setting moves to
   `F:\Photos`.
3. In vault-photos, a first-run hint when a saved root is on a drive raggae lists as offline, instead of
   silently scanning it.

Done when `/v1/photos/library?roots=<album>` returns the album, newest first.

### 1. Local read path (vault-raggae: raggae-read; vault-photos: client)

1. raggae-read gets `GET /v1/photos/library`, `/timeline`, `/{vw_id}`, `/person/{gallery}/{id}`, with the same
   JSON as the gateway (stats recorded like its other routes).
2. Query work, the same in both servers:
   - Timeline covers with `row_number() OVER (PARTITION BY period ORDER BY taken DESC) <= 4`, not `group_concat` of
     every path.
   - Person view keyset-paged (`before=<taken|vw_id>`), with `offset` kept for old callers.
   - A partial index for the library order (`photo_meta(taken DESC, vw_id DESC)`), so the newest page doesn't sort
     the whole range. Decide by `EXPLAIN QUERY PLAN` and timings on the album, not by guesswork.
3. vault-photos' `Gateway` sends GETs to `8754` first and falls back to `8750` on a refused connection, 404 or
   503, then waits 60 s before trying `8754` again (the same back-off vault-music uses). Writes, `/v1/img` and
   `/v1/faces/who` stay on `8750`.
4. Grid thumbnails come from raggae's existing previews (`media::Previews` in raggae-core), not from decoding full
   files in the renderer.

Done when the library and timeline answer from `8754` in under 20 ms a page on the album, the app still works with
`8754` stopped, and it still works with both servers stopped (folder scan).

### 2. EXIF filters and info

1. raggae: `make`, `model`, `lens`, `from`, `to`, `gps` filters on the library route (both servers), plus
   `GET /v1/photos/facets` (counts per camera and lens in scope, cached like raggae-read's slow counts).
2. App: an info panel in the viewer (date and where it came from, camera, lens, ISO, aperture, shutter, focal
   length, size, place, people) and filter chips in the library.

### 3. Places and map

1. raggae: an offline GeoNames table (`cities1000`, about 30 MB in `G:\Catalogs`), and `place` / `country` filled
   in during the EXIF read (nearest city on a lat/lon grid bucket, no outside call). `GET /v1/photos/places`
   (counts per place, with a cover).
2. App: a Places view (list, grouped by country) and a map drawn from a bundled low-resolution world outline, with
   clustered dots. No tiles.

### 4. Content search over the album

1. raggae: embed the album's pictures with EmbeddingGemma 2 through the gateway (`--gpu gateway`), incrementally
   in the daily Catalog Embed window. 2.2k pictures fit in RAM, so search is a brute-force cosine scan.
   `GET /v1/photos/search?q=` and `/v1/photos/similar?vw_id=`. Only the real album is embedded (raggae decision,
   Sun 22 Nov 2026). Flag the job (GPU).
2. App: a search bar in the library, and "More like this" in the viewer.

### 5. Duplicates and similar photos (manual review only)

1. raggae: `GET /v1/photos/duplicates` groups exact copies (raggae's Dupes Sync hashes) and near copies (picture
   vectors from phase 4, cosine >= 0.97, same day), with the paths, sizes and dimensions to compare.
2. App: a review screen with each group side by side and the larger or original-dated copy suggested as the keeper.
   **Nothing is deleted unless the user clicks.** A removal goes to the Recycle Bin through raggae's `ops.py`, so
   the index follows and it can be undone.

### 6. Viewer

- Info panel (phase 2), people boxes from `/v1/photos/{id}` (exists), place (phase 3).
- Live Photos: play the paired clip (`live` column) silently on demand, never on hover scrub (raggae rule).
- Preload neighbours, HEIC through `/v1/img` with an on-disk cache in the app's user-data folder (size-capped),
  rotate / favourite / recycle from the keyboard.

### 7. Editor

- Keeps: crop, rotate, flip, light, blur / sharpen, text, draw, undo, denoise / edge (ImageMagick), super-resolution
  (Real-ESRGAN).
- Adds: batch edits across the filmstrip (old Explorer idea); edits remembered in the shared v2 sidecar so they can
  be reapplied; super-resolution on the 2060 with raggae's temperature watch, or on the 3060 when the gateway is idle.
- Saving stays non-destructive (a new file beside the original). After a save the app asks raggae to index the new
  file (`/v1/media/by-path`), so it shows up without waiting for the hourly Media Sync.

### 8. Replace vault-explorer's Photos tab

After the operator has checked vault-photos on the PC (0.2.0 or later), open a PR in vault-explorer that removes its
Photos tab and points users to vault-photos.

## Order

0 → 1 → 2 → 6 (info panel) → 3 → 4 → 5 → 7 → 8. Phase 0 blocks everything; phase 1 is the read path every later
route is added to; 2 and 6 are cheap and visible; 3-5 need data jobs in raggae; 8 waits on the operator.
