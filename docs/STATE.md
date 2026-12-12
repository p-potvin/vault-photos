# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 16:10 (Claude, cloud session, Explorer look port)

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

- None.

## Next actions

- None planned. The repo has no plan or TODO docs and no TODOs in the code (survey, Sat, 12 Dec 2026).

## Operator asks

- Whether vault-explorer's Photos tab can now be removed (asked through the plans-watchdog channel, Sat, 12 Dec
  2026). He asked that it stay until vault-photos looks at least as good.

## Decisions on record

- Sat, 12 Dec 2026, Claude: STATE.md started; Owner: agents (a desktop app, not a public site).
- Sat, 12 Dec 2026, Claude: took vault-explorer's console look (violet accent) over the earlier cream header and
  sidebar, at the operator's request that vault-photos look as good as Explorer's Photos tab. Kept the 44px hit
  areas (drawn smaller with ::before/::after) and the accessibility work from PR #1.

## Ideas

- From vault-explorer's old roadmap: batch edits across the editor's filmstrip (the filmstrip itself exists).
