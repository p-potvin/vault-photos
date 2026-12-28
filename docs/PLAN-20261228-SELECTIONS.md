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
| By Color | Wand with Contiguous off; the Color Range dialog in phase 2 | part |
| From Paths, To Path | Pen tool and paths | phase 3 |
| Selection Editor | Quick mask (Q); Select and Mask in phase 2 | part |
| Feather, Sharpen, Shrink, Grow, Border | Feather (Shift+F6), Harden edge, Contract, Expand, Border | done |
| Remove Holes, Rounded Rectangle | same names | done |
| Distort | Not in Photoshop; Transform Selection (phase 2) covers the useful part | phase 2 |
| Toggle Quick Mask | Q | done |
| Save to Channel | Save / Load Selection | phase 2 |

## Phase 2: precise selections

1. **Select and Mask:** one workspace with a live preview (on black, on white, overlay) and Smooth, Feather, Contrast,
   Shift Edge; hair edges through Vision's `matte.refine`. `SelectionMask.refineEdge` holds the arithmetic.
2. **Free Transform (Ctrl+T)** for layers and selected pixels, and Transform Selection for the outline.
   `freeTransformLayer` in `transform-annotate.js` exists, without handles on the canvas.
3. **Color Range** with fuzziness and a preview.
4. **Save / Load Selection** as named channels, kept in the project file.
5. **Object selection:** click or box an object (SAM). Vision answers a second click in about 0.1 s; only the text
   prompt is in the interface today. Detected objects (`detectObjects`, no caller yet) as one-click selections.

## Phase 3: paths

Pen tool, path to selection and back, stroke a path. A project-format change, so it comes last.

## Speed

A 12 MP document redraws in about 50 ms per opaque layer on the CPU. If phase 2's live previews need more, draw the
layers with WebGL2 rather than tuning the loop further.
