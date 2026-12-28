# vault-photos: selections plan (Mon, 28 Dec 2026)

Selections existed since 0.10.0 but led nowhere: no cut, copy, paste, layer from selection or edge editing. The
operator asked for these, with GIMP's Select menu as the checklist and **Photoshop as the target**: names, shortcuts
and behaviour follow Photoshop wherever the two differ. Continues phase 3 of `PLAN-20261219-EDITOR.md`.

## Phase 1: use and edit a selection (0.11.0, done)

- **Edit menu:** Cut, Copy, Copy merged, Paste, Paste in place, Paste into selection, Clear, Fill (brush or background
  color, or AI fill), Stroke, Layer via copy / via cut, Crop to selection. Pictures go to and come from other programs.
- **Select menu:** All, Deselect, Reselect, Inverse, Layer pixels, Feather, Harden edge, Smooth, Expand, Contract,
  Border, Remove holes, Rounded rectangle, Quick mask, Layer mask from selection.
- **Tools:** Move (V) for layers and selected pixels, Alt copies, Shift keeps to one axis, arrows nudge (Shift = 10 px).
  Shift / Alt / both while selecting add, subtract, intersect; a drag inside a selection moves its outline.
- Selections are undo steps, but do not count as unsaved work. They follow crop, resize, rotate and flip.

## GIMP's Select menu, one by one

| GIMP | Here | When |
|---|---|---|
| All, None, Invert | All (Ctrl+A), Deselect (Ctrl+D), Inverse (Ctrl+Shift+I) | done |
| Float | Move tool: selected pixels stay afloat until the next action; or Layer via cut (Ctrl+Shift+J) | done |
| By Color | Wand with Contiguous off; Color Range | done |
| From Paths, To Path | Pen tool (P); Selection from path (Ctrl+Enter), Path from selection | done |
| Selection Editor | Quick mask (Q); Select and Mask (Ctrl+Alt+R) | done |
| Feather, Sharpen, Shrink, Grow, Border | Feather (Shift+F6), Harden edge, Contract, Expand, Border | done |
| Remove Holes, Rounded Rectangle | same names | done |
| Distort | Not in Photoshop; Transform Selection covers the useful part | done |
| Toggle Quick Mask | Q | done |
| Save to Channel | Save / Load Selection | done |

## Phase 2: precise selections (0.12.0, done)

1. **Select and Mask (Ctrl+Alt+R):** live preview (overlay, outline, on black, on white, black and white) with Edge
   radius, Smooth, Feather, Contrast and Shift edge; Refine hair through Vision's `matte.refine`; result to a
   selection, a layer mask or a new layer. `SelectionMask.refineMask` holds the arithmetic.
2. **Free Transform (Ctrl+T)** for layers and selected pixels, **Transform Selection** for the outline: handles on the
   canvas or exact numbers, flip and rotate. Enter applies, Esc cancels. Groups are refused. No skew or perspective.
3. **Color Range:** sampled colors with fuzziness, or highlights, midtones, shadows.
4. **Save / Load Selection:** named, listed at the right, kept in the project file and following crop, resize, rotate, flip.
5. **Object selection:** click an object or box it (SAM), or Find objects and pick one. Vision keeps one large model
   loaded, so the first click after another AI tool takes 15 to 20 s, the next ones about 0.1 s. A found object uses the
   detector's own outline, brought to the edge in the photo, and so needs no second model.

## Phase 3: paths (0.12.0, done)

Pen tool (P), Photoshop's way: click for corners, drag for curves, click the first point to close, Ctrl moves, Alt
converts. Path to selection and back, stroke and fill a path. Paths are listed with the saved selections.

Only a project (`.vpdoc`) keeps saved selections and paths; PSD and ORA files do not carry them.

## Speed

A 12 MP document redraws in about 50 ms per opaque layer on the CPU. On a 12 MP photo (Mon 28 Dec): dragging a
transform or a Select and Mask slider about 32 ms a frame, applying Select and Mask 0.9 s, Color Range 0.4 s. The
WebGL2 redraw was not needed.
