# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Wed, 30 Dec 2026 (desktop 0.13.0)

## Mandate

A Windows photo library and editor, migrated out of vault-explorer's Photos section (PR #1). It reads the library
and People through the vault-raggae gateway and works on local folders when the gateway is down (README).

## Live now

- **iPhone app 0.4.0** (Wed 30 Dec, michael; not built yet): it shows the device's own photos only. The PC's library, people, places,
  search and the SFW switch appear with Settings > Show the PC's library, off at first, also after an update from 0.3.0. Kept PC
  photos in favourites and albums stay in the file and show again with it. The gateway (vault-raggae 0.87.0) answers 403 on
  `/v1/photos/*` and on pictures of the photo folders to devices whose tailnet name is not `clopeux-*`.
- **0.13.0** (Wed 30 Dec), michael's feedback on the desktop app, then the iPhone editor's tools on the desktop, then the
  first Photoshop features. Recognize writes names on the faces and remembers the gallery; Settings closes on a click
  outside; the SFW pill left the rail (the switch is in Settings); `renderer/tooltips.js` replaces every Windows tooltip;
  the options column shows only for tools that have options. Editor: `adjust.js` (Adjust and Effects, also for adjustment
  layers), `ai-panel.js`, `crop.js`, `objects.js` (text and shapes stay editable), fill and shape tools, 16 retouch tools.
  **Layers**: `layers-panel.js` (groups, drag to reorder, rename, lock, clip) and the Layer menu in `commands.js`; new
  groups are `pass-through`. **Layer styles**: `layer-styles.js` (drop and inner shadow, glow, overlay, outline), kept in
  `layer.styles`, an object replaced as a whole and never changed in place; saved in `.vpdoc` and as Photoshop effects in PSD.
  The rail's 4x, Denoise and Edge detect buttons are now in the AI and Effects panels. Not on the desktop yet: text
  recognition in pictures. Next towards Photoshop: smart objects, gradient and pattern overlays, bevel, an Image menu,
  autosaved projects.
  Pictures that showed as 404 were files moved into subfolders after they were indexed: vault-raggae#302.
- **iPhone app 0.3.0** (Tue 29 Dec), michael's first feedback: bars scroll sideways only, projects save themselves, a saved
  mark and messages that leave by themselves, Reset in every tool with sliders, working buttons on the album screen and in
  the viewer, a long press no longer crashes, and nothing closes the editor but its own button. **`.refreshable` goes on
  the list itself, before `.fullScreenCover` or `.sheet`**: a screen opened from under it inherits it, so every bar in
  the editor bounced, and a pull there reloaded the list, emptied it and closed viewer and editor. Menus and long-press
  previews get the app's model handed over. AI > Describe needs `image.edit` in Vision 0.5.0 (Flux.2 Klein 4B).
- **0.12.0** (Mon 28 Dec), phases 2 and 3 of `docs/PLAN-20261228-SELECTIONS.md`, which is now complete: Free Transform,
  Transform Selection, Select and Mask, Color Range, saved selections, object selection, pen tool and paths.
  `modes.js` holds the canvas modes (Enter applies, Esc cancels, any other action applies first), `tools/transform.js`
  and `paths.js` the arithmetic, `pen.js` the pen, `panel.js` the panel controls.
  Fixed: a saved project (`.vpdoc`) lost layer masks, clipping and the settings of adjustment, text and shape layers.
  Projects saved before 0.12.0 do not have them in the file, so they cannot be recovered.
  UI tests run in a window placed off the screen (`VAULT_PHOTOS_TEST_SHOW=1` shows it); `tests/helpers/editor-app.js`
  opens the editor for a test.
- **0.11.0** (Mon 28 Dec), phase 1 of `docs/PLAN-20261228-SELECTIONS.md`: Edit and Select menus, clipboard, Move tool,
  quick mask, Photoshop shortcuts. `commands.js` is the one table behind menus and keys, `clipboard.js` the pixel work,
  `menu.js` the menus. Undo steps hold document and selection and share unchanged pixels (1 GB budget).
  Fixed after a review of 0.10.0: Enhance details and AI denoise never reached Vision (it refused `fidelity`) and quietly
  fell back to ImageMagick; that stand-in is now used only when the service is offline, and the editor says so. AI
  results no longer land on another photo, and Cancel works. Save with Compare on saved the original. Gradient,
  dodge / burn strength, gamut warning and painting on moved masks work. The installer icon was a file outside git.
- **Vision must be running** for the AI panel and the iPhone app: runnable "Vision Server" on the PC, port 7717 on
  127.0.0.1 and, for pictures only, on the tailnet address (vault-commander#49). After 10 minutes
  without work it frees all its graphics memory and stays on the port as an empty process; the next job wakes it and takes
  a few seconds longer (vault-commander#50).
- **0.10.0** (Sun 27 Dec): modular Photoshop Express+ editor (`renderer/editor/**`,
  `src/editor/**`) with layered documents, 16 blend modes, WebGL2/CPU filters, selections/retouch/transform tools, AI vision
  bridge (`birefnet-lite` default for `background.remove`, `rmbg-2.0` selectable via `#pe-ai-bg-model`), and multi-format
  import/export including live PDF raster re-import via Ghostscript 10.08.1 (auto-detected under `C:\Program Files\gs\gs*\bin`).
- **0.9.0** (Sat 26 Dec, michael): the app wears **vaultnoir, light**, with the violet accent. `renderer/app.css` loads
  the theme in its own CSS layer, so any rule of the app wins over it; every colour, font, radius and duration is a
  `--vwnr-*` token (the old `--ui-*`, `--vault-*` and `--vt-*` names are gone). Exceptions: `--ui-canvas`, the neutral
  grey behind a photo, and the window-button strip in `main.js`, which cannot read CSS. Inter Tight for words,
  Geist Mono for numbers, paths and keys; labels in sentence case; vaultnoir's icons where it has one. Sizes stay
  compact. The accent is `data-accent` on `<html>` in `index.html`. The installer takes the theme's css and fonts
  (`build.files`; a test checks that nothing the stylesheet loads is missing from it).
- **0.8.0** (Thu 24 Dec, phase 4 of the catalogue plan): an Ask bar in the library ("beach at sunset", Enter), "More like
  this" on a selected photo and in the viewer's More menu, and the people whose name matches the question (the gallery
  picked in People). It searches the iCloud album only, through vault-raggae's `/v1/photos/search` and `/similar`
  (v0.74.0, on 8750; raggae-read has neither), under the Content switch. **Hide** (H) takes photos out of the library and
  the search; Hidden in the sidebar shows them again. **Taste** (`src/taste.js`): favourites, photos looked at for 2 s
  (`views.json` in the profile folder) and hidden photos, sent as `vault-photos/default` over loopback only, 5 minutes
  after a change. Only album photos tagged safe count; no path, name, place, face or body tag is sent.
- **0.7.0** (#14, Sat 19 Dec, phase 1 of `docs/PLAN-20261219-EDITOR.md`): light neutral theme (replaced in 0.9.0);
  the photo sits on `--ui-canvas` grey; the window-button strip switches colour with the viewer (`window:overlay` IPC).
  Editor: the active tool's name, hint and options in a 240 px dock beside the tool column; a 220 px right column
  with Layers (one Photo layer with thumbnail and size until phase 2) and a clickable, named History; `\` or the
  rail's panels button hides both (saved as `editorPanelsHidden`). Tests: history jump, layer size, panels toggle,
  axe contrast on the light set.
- **0.6.2** (#12, Sat 19 Dec, michael): compact controls (rail 40 px, 32x30 rail buttons with 16 px icons, 24-26 px
  buttons, chips and inputs, no enlarged hit areas) and the closest zoom capped at 3000 % (`MAX_ZOOM` in `src/framing.js`,
  used by the viewer, the editor slider and face framing).
- **0.6.0** (#10, Tue 15 Dec, michael's feedback of the same day): more room for the photo. No Windows title or menu
  bar (`titleBarStyle: 'hidden'` with the native window buttons kept over the top-right corner); a 48 px rail on the
  left (menu, SFW / NSFW chip, Settings). **Settings** (gear or Ctrl+,) holds what the old header did: photo folders,
  content, language, and the viewer / editor pointer-marker sizes. The window drags by the rail and the library
  toolbar. Viewer: full-window photo that fits by default, the whole stage drags the picture, a slim floating rail
  that hides after 1.8 s without the mouse, rarer actions (gallery, Recognize, AI) under More, double-click = fit / 100 %.
  Editor: slim tool rail on the left, options float top right only when a tool has some, photo strip opt-in (F),
  **Esc never closes the editor**, undo / redo (50 steps, Ctrl+Z / Ctrl+Y, one step per slider drag), "Unsaved"
  mark, and a Keep editing / Discard / Save copy question before closing, changing photo or quitting the app with
  unsaved edits. Tests: `npm test` (UI test covers drag from the stage edge, More, undo / redo, Esc, the question,
  Settings); font list falls back to `fc-list` off Windows so the suite runs on Linux.
- **0.5.0** (#9, merged Mon 14 Dec): Places in the sidebar with the offline world map (details in git history).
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

- **iPhone app 0.2.0** (`ios/`, Mon 28 Dec): SwiftUI for iOS 26; library, people, places, search, albums, viewer, layered
  editor, heavy AI through Vision on the PC. Setup, limits and what runs where: `ios/README.md`.
  0.2.0 fixes the 25 problems a review of 0.1.0 found: looks did nothing, retouching could land on an empty layer, a
  locked iPhone could wipe favourites and albums, going to the background overwrote the project (it now keeps a separate
  recovery copy), exports lost date, place and camera, AI turned see-through areas white, and long lists stopped loading.
  Every pull request that touches `ios` builds and tests the core on Linux (`ios-core-tests.yml`) and checks the syntax
  of the rest; the app build itself has no tests, to keep it short (michael, Mon 28 Dec). michael built it that day.
  Owed by michael: allow port 7717 in the tailnet's access rules.

- **vaultwares-themes#31 (michael merges)** holds the vaultnoir this app uses (Geist Mono): the submodule points at a
  commit of its branch, which stays valid after a merge commit. Merge it first.
- **vault-raggae#243 (v0.67.1, michael merges):** places' mean positions rounded to 2 decimals (~1 km). The app
  needs no change for it.

## Next actions

0. **Editor redesign: `docs/PLAN-20261219-EDITOR.md`** (interview with michael, Sat 19 Dec): light neutral theme,
   tools left with their options docked beside them, layers + history on the right, AI as local services through
   vault-commander's conductor (new `vision` service), selections first. Phase 1 (0.7.0, light theme + layout) shipped Sat 19 Dec, phase 2 (layer document) in 0.10.0; the version numbers in the plan are taken.

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> 2 -> 6 -> 3 -> **4** -> 5 -> 7 -> 9 -> 8 -> 10
(9 face-aware retouching and 10 shaders / 3D added Sun 13 Dec; model shortlist in the plan's Appendix A).

1. On the PC: pull `main` and restart the app (`npm start`) for 0.6.0; nothing to build. Not checked on Windows yet:
   the native window buttons over the dark corner, and window drag from the rail.
2. Phase 4 is done (0.8.0); phase 5 (duplicates, for review only) is next in the plan's order. Phase 6 (viewer) still owes people boxes in
   the Info panel (the place name is done in 0.5.0).
3. A camera filter walks the `taken` index (33-45 ms): an index on `photo_meta(model, taken)` in vault-raggae if it
   matters. Timeline under 20 ms still needs the covering index (26-44 ms).
4. `G:\Photos` holds a partial copy of the album (628 files, all also on F:): delete it (the agent's delete was
   refused as a protected path).
## Operator asks

- None open.

## Decisions on record

- Thu, 24 Dec 2026, Claude: a photo's date goes out as `photo_year`, which nothing blends, not as the shared `decade`:
  nearly every photo is recent, and that would have pushed films of the 2020s. People are left out (face data), and the
  tagger's tags too, except three plain words (portrait, group photo, text). The taste is therefore thin.
- Sat, 19 Dec 2026, michael: the 44 px touch targets were too big; controls are compact now (mouse-first desktop
  app). Supersedes the Sat 12 Dec "kept the 44px hit areas" line. Closest zoom 3000 % (was 10000 %). Direction: a
  compact, professional, lighter-coloured editor in the spirit of Photoshop Express with AI tools (background
  removal, SAM3 selections, face detailing, YOLO-targeted touch-ups); the layout and colours are being settled in an
  interview with him (task thread of the 0.6 redesign).
- Tue, 15 Dec 2026, Claude (michael's feedback): native window buttons kept (snap layouts) instead of drawing our
  own; the SFW / NSFW chip stays on the rail as a visible safety cue; the viewer has no window-drag area because drag
  areas swallow the mouse and the whole stage is for panning; small photos fit without upscaling; the editor's tool
  rail stays visible (tools are the editor), only the viewer's hides.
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

- Taste words from the album's vectors (beach, mountains, concert, food) instead of the tagger's: a fixed word list scored
  in vault-raggae.
- From vault-explorer's old roadmap: batch edits across the editor's filmstrip (the filmstrip itself exists).
