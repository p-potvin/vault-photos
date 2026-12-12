# vault-photos — state

Read this first every session; update it before you stop. Keep it under about 200 lines: history goes to
`docs/state/SESSIONS.md` (newest first) or a dated file under `docs/state/`. Hard rules are in `AGENTS.md`.

Owner: agents
Last updated: Sat, 12 Dec 2026 15:20 (Claude, cloud session, docs tidy)

## Mandate

A Windows photo library and editor, migrated out of vault-explorer's Photos section (PR #1). It reads the library
and People through the vault-raggae gateway and works on local folders when the gateway is down (README).

## Live now

- **0.1.0** on `main`: Electron app; library, albums, favorites, image viewer (zoom, pan, slideshow), editor
  (saves a new PNG beside the original), denoise (ImageMagick) and super-resolution (Real-ESRGAN from Vault
  Commander), People through the gateway's `/v1/faces/who`.
- Not packaged or verified on the PC from this session (cloud).

## In flight

- None.

## Next actions

- None planned. The repo has no plan or TODO docs and no TODOs in the code (survey, Sat, 12 Dec 2026).

## Operator asks

- None open.

## Decisions on record

- Sat, 12 Dec 2026, Claude: STATE.md started; Owner: agents (a desktop app, not a public site).

## Ideas

- From vault-explorer's old roadmap: an editing view with the picture in the middle and the neighbouring pictures
  on each side for quick switching and batch edits.
