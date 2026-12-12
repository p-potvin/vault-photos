# Agent notes — vault-photos

Read `docs/STATE.md` first (Owner: agents) and update it before you stop. How agents work: vaultwares-docs
`instructions/HOW_WE_WORK.md` (open a PR for every change; on this repo, merge your own after the 5-minute wait).

- **Public repo:** neutral words only in commits, PRs, branch and file names, comments and docs (HOW_WE_WORK §7).
- **Identity data stays on the gateway:** face recognition runs in vault-raggae and only when the user asks for it;
  the app never stores face data. Galleries other than `celebrities` are the operator's gateway setting
  (`RAGGAE_FACES_GALLERIES`), never switched silently.
- **Tests** use the mock gateway and a temporary Electron profile (`npm test`), never the operator's real profile.
- Workstation sessions: ROUTER and the ledger as in vaultwares-docs; cloud sessions can't reach them, STATE.md is
  enough.
