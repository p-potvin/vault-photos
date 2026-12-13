# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 21:30 (Claude Opus 5.5, Clopeux-Desktop: catalog plan written)

## Mandate

A Windows photo library and editor, migrated out of vault-explorer's Photos section (PR #1). It reads the library
and People through the vault-raggae gateway and works on local folders when the gateway is down (README).

## Live now

- **0.2.0** on `main`: Electron app; library, albums, favorites, image viewer (zoom, pan, slideshow), editor
  (saves a new PNG beside the original), denoise and edge detection (ImageMagick) and super-resolution
  (Real-ESRGAN from Vault Commander), People through the gateway's `/v1/faces/who`.
- 0.2.0 matches vault-explorer's Photos tab look: dark console shell (violet accent, gold V mark, mono uppercase
  controls, status bar), Explorer's editor layout (icon tool rail, bottom tool bar, options only for the active
  tool) and viewer toolbar, plus Edge detect. Checked by rendering both apps on the same test photos (cloud).
- Not packaged or verified on the PC from this session (cloud).

## In flight

- `docs/PLAN-20261212-CATALOG.md`: vault-photos on vault-raggae's catalogs, phases 0-8. Phase 0 (real album in
  the catalog, in vault-raggae) is next.

## Next actions

Follow `docs/PLAN-20261212-CATALOG.md` in its order: 0 -> 1 -> 2 -> 6 -> 3 -> 4 -> 5 -> 7 -> 8.

- **Data problem found (Sat, 12 Dec 2026):** every `photo_meta` row (20,848) is on `I:`;
  the real album `Pictures\iCloud Photos` (2,236 files) is not in the media index. The app's `photoRoots` setting on
  the PC is `I:\FDrive\gallery`. Phase 0 (copies in `F:\Photos`, vault-raggae#236) fixes this.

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
