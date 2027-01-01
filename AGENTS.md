# Project Guidance

## Scope

- Studio is a Go binary (`cmd/`, `internal/`) embedding a Solid 2 web app (`frontend/`) and compiled-in plugins, for media made with [Radiance](https://codeberg.org/StillDeadcode/radiance).
- Start from [`docs/architecture.md`](docs/architecture.md).
- Before web work, read `frontend/AGENTS.md` and the Owner's Rules in `frontend/DESIGN.md`.
- Opening comments hold the owner's decisions; read before editing `internal/assistant`, `internal/config`, `internal/llm`, `internal/plugin` (plugins, routes, tools), `internal/queue` (limits, retries, fallbacks), `internal/safety`, `internal/plugins/chat`, `internal/plugins/mcp`, `.github/workflows/`.

## Invariants

- Follow Radiance's cards and APIs; never duplicate or infer them.
- Studio's parts work as one app: an item, prompt, person, LoRA, project or chat opens, sends to and is found from every part it makes sense in, through the same menus, components and words. Back returns to where one was. A new feature links to its neighbours or its PR says why not.
- What a person can do, Chat and MCP tools can too, where sensible.
- Studio starts on defaults without `studio.yaml`; single-user mode keeps working for local development.
- Generation prompts, styles and guides use American English, all else Australian.
- Describe explicit content neutrally in Git, PRs and issues.
- Keep the AGPL-3.0 `LICENSE`, `NOTICE` (shipped in every image) and `README.md`'s credits.
- No website, installer or signing.
- Review prompting, Dream, Taste and model changes against `docs/review-rubric.md`.

## Verification

- Run only changed Go packages' tests, changed frontend unit tests and `cd frontend && npm run check`. Run browser specs only to reproduce a CI failure, one at a time between agents.
- After changing a Go handler or event payload: `go generate ./cmd/studiocontract`.
- A schema change is a new numbered migration; `baseline.sql` and `history.sql` are frozen.
- Tests never generate real media or call cloud providers. Keep runtime data out of Git and tests.
- List screens and states to check in the PR.
- Verify live behaviour on live, never a copy of production data: load the file `mise run browser-sign-in [email]` prints, then `mise run browser-sign-out <file>`. Use the owner's accounts, the second (Dream's) first for Dream, Taste and gallery; others need the owner's approval.

## Delivery

- PRs merge once `Verified` passes. Fix a failing `main` first.
- Releases are pre-approved: dispatch `Release` on `main` for merged work.
- Roll back by reverting on `main`, but keep any released migration file and undo it with a new one. Restoring the pre-migration copy loses later work: last resort.
