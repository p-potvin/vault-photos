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

### 9. Face-aware retouching (from ColONEL-KFC) — added Sun, 13 Dec 2026

The operator's words (Sun, 13 Dec 2026), kept as written:

> add to the plan more photo manipulation features from colonel-kfc:
> #1 upon opening a picture, use the kfc pipeline to generate ArcFace 512D vectors + 106D landmarks, saved into
> vault-photos' db or use the existing records if the picture is inside G:\Galleries (they are all already embedded).
> #2 Once we have the vectors we can apply any of the KFC adjustments; scan the repo for files like identity_assets.py
> who contain methods with no AI upscalers: Gaze alignment and Iris enhancing. We can add more touch ups like this that
> dont require any AI models; clearing red eyes, fixing skin blemishes.
> find some AI enhancers on HuggingFace: codeformer, GFPGAN 1.4, PEN, etc.
> also on HuggingFace: AI Upscaler models like the nomos8k* models, RealESRGAN, etc.

**9a. Faces of the open picture (vault-raggae gateway).** What ColONEL-KFC does today (scan of Sun, 13 Dec 2026):

- `face_organizer/face_engine.py`: InsightFace **antelopev2** as one contract (SCRFD-10G detection, GlintR100
  512-D recognition, `2d106det` landmarks, `1k3d68`, GenderAge); vectors L2-normalised. The gateway's `app/faces.py`
  already loads the same bundle for `/v1/faces/who`, but only `detection` + `recognition`: adding the
  `landmark_2d_106` module (about 5 MB, a few ms a face) gives the 106 points without a second model.
- Each gallery's `gallery.db` (owned by the gateway) has `face_crops`: `image_path` (NOCASE index), `bbox`,
  `landmarks_5pts`, `landmarks_106` (JSON), `embedding` (512 float32), `coord_space`, the measured size. Rows older
  than PR #11 may be in the 1600-px detection space: KFC's `db.fit_factors` / `scale_points` and
  `identity_assets._normalize_crop_coordinates` rescale them, so a reader must do the same.

Route: `GET /v1/photos/{vw_id}/faces` (and `?path=` for a file outside the library) returns, per face, `bbox`,
`kps5`, `lm106`, `score`, the measured size, and whether the vector is stored. A picture under `G:\Galleries\<g>\`
reads its `face_crops` rows; any other picture is run through antelopev2 once and kept. The app asks when a picture
opens in the viewer or the editor, in the background: the picture shows at once and the face tools light up when
the answer comes (about 50-100 ms on the 3060).

**Where the vectors live — open question for the operator.** The words say "vault-photos' db", but vault-photos has
no database of its own (it reads raggae), and `AGENTS.md` says the app never stores face data and face recognition
runs only when the user asks. Recommended: a new gateway store (`photo-faces.db`, registered in raggae's
`app/stores.py`, keyed by `vw_id` + face index, vectors as 2 KB blobs), tailnet only like the galleries. The app
holds nothing; opening a picture computes and stores vectors and landmarks but **matches nobody**: naming people
stays the People action the user asks for. That keeps the hard rule's intent. Storing vectors for the family album
is still biometric data on disk, so the operator decides (a) this store and (b) whether "on open" is enough
consent or the face tools need a first click. vault-raggae is michael's: a new store is an addition (done, then
flagged), but it is his merge.

**9b. Model-free touch-ups (no AI model; landmarks only).** Found in ColONEL-KFC, reusable as they are (numpy +
OpenCV; the gateway imports them from KFC's checkout, as it already borrows KFC's torch, rather than copying them):

| Touch-up | Where in KFC | What it does |
| --- | --- | --- |
| Gaze alignment | `gaze_alignment.redirect_both_eyes_gaze` | Moves each iris rigidly toward the centre of the eye opening (106 points), clipped by the eyelid, sclera filled on the vacated side, both eyes kept consistent; strength 0-1 (KFC uses 0.75) |
| Pose levelling | `gaze_alignment.smooth_inner_face_reorient` | Small yaw centring of nose and mouth with a smooth RBF warp; contour and eye corners pinned |
| Iris / eye clarity | `identity_assets._enhance_eye_regions` | LAB micro-contrast on iris and lashes, limbal ring and pupil definition, soft catchlight hold, iris colour; elliptical feathered masks |
| Straighten by the eyes | `identity_assets._derotate_portrait` | Levels head roll of 2-22 degrees around the eye midpoint (Lanczos) |
| Detail recovery | `identity_assets.create_face_thumbnail` (end) | Masked unsharp (noise-gated) after an upscale |
| Portrait crop | `identity_assets.create_face_thumbnail` | Square head crop, eye line at 38.5 % height, never pads with mirrored borders |

New ones to write (same style, all previewed before saving):

- **Red eye:** eye polygons from the 106 points; inside each, pixels with red far above green and blue get red
  set to the mean of green and blue, feathered. Works without landmarks too, as a brush.
- **Blemishes:** a spot-heal brush (`cv2.inpaint`, or a copied patch blended with `seamlessClone`), and an
  "auto" pass that finds small dark or red spots (difference of Gaussians on L and a*) inside a skin mask built
  from the landmarks (face contour minus eyes, brows and mouth), sized by the eye distance. Auto proposes; the user
  keeps or drops each spot.
- **Skin smoothing:** frequency separation inside the same skin mask (edge-preserving low band, texture band kept
  at a set share) so skin keeps its pores.
- **Teeth whitening:** inside the inner-mouth polygon, lower yellow (b*) and lift L slightly.
- **Face-weighted exposure / white balance:** auto levels measured on the faces instead of the whole frame.

**9c. AI face restorers and upscalers.** Shortlist in "Appendix A". Rules: weights downloaded once to the models
folder on the PC (never bundled in the app), run in the gateway or the 2060 helper (phase 7's rule: 2060 with the
temperature watch, 3060 when the gateway is idle), always as a new file beside the original. A face restorer runs
on the 512-px aligned crop of each face (from 9a's five points) and is pasted back with a feathered mask
(optionally a face-parsing mask: BiSeNet, already on the PC for KFC), with a strength slider that blends with the
original, as KFC's `enhancer.FaceEnhancer` does for GPEN-BFR-512 (`blend_ratio`).

App: a "Face" panel in the editor (one row per detected face, the touch-ups with sliders, before / after), and
the upscalers as choices in the existing super-resolution menu.

### 10. Later (low priority) — added Sun, 13 Dec 2026

The operator's words (Sun, 13 Dec 2026):

> TODO later as low priority in the plan:
> Port some of the HLSL shaders from these repos: https://github.com/dinfinity/mpc-pixel-shaders and
> https://github.com/butterw/bShaders
> Then in an alternative view we can generate 3D assets: FLAME2023 fitting for 3D assets generation (like in
> colonel-kfc's GUI), albedo texture generation, trellis2.4B, etc.

- **Shaders:** port to WebGL2 (GLSL ES 3.0) fragment shaders in the renderer: live preview on the GPU, and a save
  renders the same shader at full size into an offscreen canvas (WebGL's texture limit on the 3060 is 16384 px a
  side; larger pictures go in tiles). Check each repo's licence before porting; keep its notice in the file.
- **3D view:** reuse ColONEL-KFC rather than rebuild: `flame_fit.fit_to_landmarks` (FLAME 2023 from antelopev2's
  68 3D points), `texture_builder.py` (albedo in FLAME UV space), `identity_assets.run_trellis` /
  `Start-Trellis.ps1` (TRELLIS). FLAME's licence is non-commercial (registration with MPI); TRELLIS.2 4B needs
  more VRAM than the gateway can spare while it serves, so it runs only when the operator starts it, as in KFC.

## Order

0 → 1 → 2 → 6 (info panel) → 3 → 4 → 5 → 7 → 9 → 8 → 10. Phase 0 blocks everything; phase 1 is the read path every
later route is added to; 2 and 6 are cheap and visible; 3-5 need data jobs in raggae; 9 builds on the editor (7)
and waits on the operator's answer about where face vectors are kept; 8 waits on the operator; 10 is low priority.
9b's model-free touch-ups could move ahead of 4-5 if the operator wants them sooner (they need only 9a).

## Appendix A. Face restorers and upscalers (Hugging Face, checked Sun, 13 Dec 2026)

Against this PC: RTX 3060 12 GB (the gateway's models live there) and RTX 2060 6 GB (helpers). VRAM figures are
for one 512-px face (restorers, from the fastforks model cards, fp16) or for tiled upscaling of a photo
(upscalers: estimates for 512-px tiles in fp16; DAT and HAT need smaller tiles). **Measure on the PC before
choosing defaults.** All licences allow private use; "non-commercial" only matters if the app is ever distributed
with the weights, which it won't be (weights stay on the PC). CC BY 4.0 needs the author credited: list the models
used in the app's About box.

**Runtimes.** ONNX Runtime (already in the gateway for antelopev2) for the `.onnx` files; spandrel (MIT, PyTorch)
for the `.safetensors` super-resolution models (it knows ESRGAN, SPAN, RealPLKSR, DAT, HAT), on KFC's torch that the
gateway already borrows. Avoid the `basicsr` / `gfpgan` pip packages: they pin old torchvision and break on current
ones (`torchvision.transforms.functional_tensor` was removed), and the gateway must not get a second CUDA torch.

Face restorers (512 x 512 aligned crop, pasted back):

| Model | Hugging Face | File, size | Licence | VRAM, speed (512 px) | Notes |
| --- | --- | --- | --- | --- | --- |
| GFPGAN 1.4 | `facefusion/models-3.0.0` (`gfpgan_1.4.onnx`); weights card `fastforks/gfpgan` | 340 MB | Apache-2.0 | ~0.5 GB, ~20 ms | Recommended default: permissive, fast; smooths skin, blend 0.5-0.8 |
| CodeFormer | `facefusion/models-3.0.0` (`codeformer.onnx`); card `fastforks/codeformer` | 377 MB | S-Lab 1.0, non-commercial | ~0.5-1 GB, ~50-90 ms | Best on very damaged faces; fidelity weight w (0 = strong, 1 = faithful) |
| GPEN-BFR-512 ("PEN") | `facefusion/models-3.0.0` (`gpen_bfr_512.onnx`); `akhaliq/GPEN-BFR-512` (.pth) | 284 MB | Authors' repo: non-commercial (verify) | ~0.5-1 GB | **Already on the PC** for KFC (`E:\Models\comfyui\facerestore_models\GPEN-BFR-512.onnx`, `enhancer.FaceEnhancer`); 1024 / 2048 variants (285 MB) for large faces |
| RestoreFormer++ | `facefusion/models-3.0.0` (`restoreformer_plus_plus.onnx`) | 294 MB | Not stated on the Hub (check the authors' repo) | ~1 GB | Optional fourth choice |
| 4xFaceUpDAT | `Phips/4xFaceUpDAT` | 154 MB | CC BY 4.0 | 2-4 GB | A face *upscaler* (less invention than GFPGAN); for small faces |

Upscalers and cleaners (whole photo, tiled):

| Model | Hugging Face | File, size | Licence | VRAM (est.), speed | Use |
| --- | --- | --- | --- | --- | --- |
| Real-ESRGAN x4plus | `Comfy-Org/Real-ESRGAN`; ONNX x2 / x4 / x8 (+ fp16, 36 MB) in `facefusion/models-3.0.0` | 67 MB | BSD-3-Clause | 1.5-2.5 GB, fast | What the editor has today (Vault Commander's binary) |
| 4xNomos8kSC | `facefusion/models-3.0.0` (`nomos8k_sc_x4.onnx`) | 67 MB | CC BY 4.0 (Phips) | as Real-ESRGAN | **Recommended first add:** same ESRGAN size and speed, trained on photos, ONNX ready |
| 2xNomosUni_span_multijpg_ldl | `Phips/2xNomosUni_span_multijpg_ldl` | 9 MB | CC BY 4.0 | < 1 GB, very fast | Quick 2x that keeps depth of field and handles JPEG; fits the 2060 easily |
| 4xNomosWebPhoto_RealPLKSR | `Phips/4xNomosWebPhoto_RealPLKSR` | 30 MB | CC BY 4.0 | 1.5-3 GB, medium | Phone and web photos (noise, lens blur, JPEG / WebP); good fit for the iCloud album |
| 1xDeJPG_realplksr_otf | `Phips/1xDeJPG_realplksr_otf` | 30 MB | CC BY 4.0 | 1.5-3 GB | JPEG clean-up at the same size (no upscale) |
| 4xRealWebPhoto_v4_dat2 | `Phips/4xRealWebPhoto_v4_dat2` (ONNX fp32 49 MB included) | 140 MB | CC BY 4.0 | 3-6 GB, slow | Best quality on degraded web photos; 3060 only, gateway idle |
| 4xNomos8kDAT | `Phips/4xNomos8kDAT` | 154 MB | CC BY 4.0 | 3-6 GB, slow | Clean photos, realistic detail; 3060 only |
| 4xNomos8kSCHAT-L | `Phips/4xNomos8kSCHAT-L` | 165 MB | CC BY 4.0 | 6-10 GB, very slow | Skip unless DAT falls short: too heavy next to the gateway's models |

Suggested first set: GFPGAN 1.4 + CodeFormer + the GPEN already on disk (restorers), 4xNomos8kSC +
2xNomosUni_span + 4xNomosWebPhoto_RealPLKSR (upscalers). About 1.2 GB on disk; everything but DAT / HAT runs on
the 2060.
