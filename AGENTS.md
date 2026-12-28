# Agent notes — vault-photos

Read `docs/STATE.md` first (Owner: agents) and update it before you stop. How agents work: vaultwares-docs
`instructions/HOW_WE_WORK.md` (open a PR for every change; on this repo, merge your own after the 5-minute wait).

- **Public repo:** neutral words only in commits, PRs, branch and file names, comments and docs (HOW_WE_WORK §7).
- **Face data lives in the gateway's stores, never in this repo:** face vectors and landmarks are saved through
  vault-raggae (operator, Sun 13 Dec 2026; the old "the app never stores face data" line was outdated), tailnet only.
  Naming people (face recognition against the galleries) runs in vault-raggae when the user asks for it. Galleries
  other than `celebrities` are the operator's gateway setting (`RAGGAE_FACES_GALLERIES`), never switched silently.
- **Tests** use the mock gateway and a temporary Electron profile (`npm test`), never the operator's real profile.
- **Never start the iOS build workflow:** michael runs it himself. It stays `workflow_dispatch` only (a test checks it).
- Workstation sessions: ROUTER and the ledger as in vaultwares-docs; cloud sessions can't reach them, STATE.md is
  enough.
