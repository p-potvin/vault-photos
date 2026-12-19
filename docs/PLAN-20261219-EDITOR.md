# vault-photos: editor redesign plan (Sat 19 Dec 2026)

Where the app goes next, settled with michael in an interview on Sat 19 Dec 2026 (task thread of the 0.6 redesign).
Follows `docs/PLAN-20261212-CATALOG.md` for the library side; this plan is the editor, the viewer's look, and the
AI tools. Each phase ships as its own PR and version; michael keeps the veto on any of it.

## What michael asked for (his words, Sat 19 Dec)

- "the 44px targets are too big, buttons across the board need to be smaller" and "The 10000 zoom is a bit
  excessive, we can lower it to 3000". Done in 0.6.2 (#12).
- "a more sleek design overall ... a more photoshop express kind of direction (not fully fledged like photoshop but
  better than windows default editor and with more AI functionalities (rembg, SAM3 selects, FaceDetailers, precise
  targeting with specialized yolo models for touch ups, etc.) so the layout needs to be more compact, functional,
  lighter colors, more professional)".
- Interview answers: **light theme**; **options beside the tools** (tools in a slim left column, the active tool's
  options in a panel docked next to it, a slim layers + history panel on the right); **all AI as local services** on
  Clopeux-Desktop, no ComfyUI ("facedetailer was just an example, we can use other kind of enhancing models");
  **selections first**.

## Decisions taken by the agent (michael can overrule any)

- **Light, neutral, not warm.** The theme's warm cream (`--vault-warm-*`) tints how a photo's colours read, so the
  editor uses neutral light greys: panels `#F4F4F5`, raised `#FFFFFF`, borders `#E2E2E6`, text `#1D1B22`, muted
  `#6B6876`, and the photo sits on a mid-light neutral `#D9D9DC` (Lightroom/Photoshop light keep the canvas
  surround darker than the panels so the photo's edge stays visible). Violet stays the one accent, darkened to
  `#7C4DDB` so text on white passes contrast. Library, viewer chrome and Settings move to the same light set; the
  viewer's stage stays neutral grey, never white.
- **Compact sizes from 0.6.2 stay**: 32x30 rail buttons, 24-26 px controls, 12-13 px text, 16 px icons.
- **AI runs in vault-commander's conductor**, the hub that already owns the GPU on the PC (`http://127.0.0.1:7700`,
  governor, job queue, unload). Its `upscale` service already has `background.remove` (RMBG-2.0), `face.restore`
  (GPEN-BFR-512) and the spandrel upscalers, and the models below are already in `D:\comfyUI\resources\ComfyUI\models`
  (read without ComfyUI). One new service, `vision`, adds selections and detection. vault-photos stops shelling out to
  `realesrgan-ncnn-vulkan.exe` and ImageMagick for AI work once the conductor ops cover it.
- **Non-destructive document.** The editor moves from "bake each step into one image" to a small layer stack: the
  photo, adjustment layers, raster layers (cutouts, retouches, text, drawings), each with an optional mask. History
  records document states, so undo works across layers. Save copy flattens to PNG as today; a `.vpdoc` side file
  (JSON + PNG layers) can come later if michael wants to reopen layered work.

## Layout (all phases build toward this)

```
+----+----------------+----------------------------------------------+-------------+
| T  | Options of the | photo on neutral grey                        | Layers      |
| o  | active tool    | (full window height, fits by default)        |  photo      |
| o  | (240 px,       |                                              |  + cutout   |
| l  |  collapsible)  |                                              |  + adjust   |
| s  |                |                                              |-------------|
|40px|                | zoom / size chip, bottom left                | History     |
+----+----------------+----------------------------------------------+-------------+
```

- Left tool column (40 px), grouped: Move/Hand, Crop/Rotate, **Select** (rectangle, lasso, brush, AI click, AI
  subject, AI by text), **Retouch** (heal, clone, AI enhance), Adjust, Draw, Text, Eyedropper.
- Options panel (240 px) docked beside the column, shows the active tool's settings; the rail's panels button or \\ hides both panels.
- Right panel (220 px): Layers on top (visibility, opacity, mask thumbnail, blend mode later), History below.
  Collapsible to a 32 px strip.
- No top bar: the window buttons sit over the right panel's header; Save copy and Undo/Redo live at the top of the
  tool column as now.

## Phases

1. **0.7: light theme and the panel layout.** New tokens in `renderer/app.css`, the editor's options panel docked
   left and the layers/history panel on the right (history list clickable, layers show the single photo layer for
   now), library and viewer chrome in the light set. Tests and axe on the new layout; screenshots in the PR.
2. **0.8: the layer document.** Layer stack, masks, adjustment layers replace the baked adjustments; history over
   the document; Save copy flattens. Existing tools (crop, rotate, draw, arrow, text, sample) move onto layers.
3. **0.9: selections.** A selection is a mask: marching ants, add / subtract / intersect (Shift / Alt), feather,
   grow/shrink, invert, select none. Manual: rectangle, ellipse, lasso, brush. AI through the conductor:
   - `segment.points` (SAM 3.1, `sam3.1_multiplex`): click to add, Alt-click to remove; the image embedding is
     computed once per photo and kept warm, so each later click only runs the decoder. Target: first click under
     1.5 s, later clicks under 300 ms on the PC. If the hub's queue adds too much per click, the editor talks to the
     service's own interactive endpoint while the hub still governs load and unload.
   - `segment.text` (SAM 3.1 concept prompt: "hair", "shirt", "sky").
   - Select subject: `background.remove` (RMBG-2.0, exists), with BiRefNet-general as the alternative.
   - `matte.refine` (vitmatte-small) for hair and soft edges on any selection.
   - Selection to layer: copy / cut to a new layer, or use it as a layer mask (background removal = subject mask on
     the photo layer, non-destructive).
4. **0.10: targeted touch-ups.** `detect.objects` with the YOLO face / hand / person / skin set (ultralytics
   bbox + segm) lists what it found as one-click selections; enhancers run on a selection and land on a new layer:
   `face.restore` (GPEN, exists), CodeFormer / GFPGAN as choices, skin smoothing, upscale (exists).
5. **Later, by michael's call:** object removal / fill (LaMa, local), depth blur (Depth Anything V2), batch edits
   across the photo strip, `.vpdoc` layered save.

## Open points

- vault-commander is shared with other projects: the `vision` service goes in through its own PR there, with its
  measured VRAM in its README table, like the existing services.
- How the hub's per-job overhead compares with the 300 ms click target is measured in phase 3 before the
  interactive path is chosen.
