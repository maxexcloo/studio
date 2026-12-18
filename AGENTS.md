# Project Guidance

## Ownership

- Goal: Studio is a clean, user-friendly and fast app for using Radiance, integrated as closely as possible. It follows Radiance's cards and APIs rather than inferring or duplicating them, and keeps behaviour simple and logical.
- This is Studio on `main`: a Go single binary (`cmd/`, `internal/`) that embeds the installable Solid web app (`frontend/`, one npm package). Read [`frontend/AGENTS.md`](frontend/AGENTS.md) before UI work. It generates with Radiance and, through the Cloud plugin, cloud models, which share its pickers, queue and gallery; features beyond the core are compiled-in plugins enabled per plugin in `studio.yaml`.
- The previous apps are archived, read-only: the original on `archive/pre-rewrite` and the React app on `archive/react`; port anything Studio still needs from there.
- Keep explicit-content terms out of Git, PRs and issues; describe such content neutrally.
- User-facing text, documentation and internal identifiers say Studio. Each setting is defined once, on the field that holds it in `internal/config` or a plugin's settings type, whose tags give its doc, default or example and whether the app may set it; `config/studio.example.yaml` is generated from them (`go test ./cmd/studio -run Example -update`). Studio starts with defaults when there is no `studio.yaml` (the owner's direction, overriding the global rule against defaults here); a missing required value in a provided file still fails, naming its key. Administrators edit app settings in Settings › Configuration, stored in SQLite, and a value in the file wins and shows locked there; Studio stores it too, so taking it out of the file keeps it. Deployments keep the file to listening, data, sign-in, Radiance and secrets; secrets are named by environment variable, never written in it. Library records (models, styles, guides) and preferences live in SQLite and are edited in the app.
- Chat and MCP put no cap on how many generations a reply or session queues; only the admin's daily cloud limit applies. The limit and the cloud fallbacks apply only to work Chat, MCP and Dream start; what a person starts from the composer or an item runs on the cloud model chosen, uncounted, or fails with the provider's reason.
- Text written for generation models (prompts and the styles and guides that shape them) uses American English; everything else stays Australian English.
- The whole repository is AGPL-3.0 (`LICENSE`). Keep `NOTICE`, shipped in every image, and the credits in `README.md`.

## Delivery

- CI builds and verifies the only deliveries: the container image on GHCR (`ghcr.io/maxexcloo/studio`) and, as each version's GitHub Release, static `studio` binaries for Linux and macOS on amd64 and arm64 and for Windows on amd64, with checksums (`mise run dist`). There is no website, installer, self-updater or release signing; do not add them.
- Merge a PR once Verified passes; main's full run gates release. PRs that change the same code rebase on `origin/main` and rerun their checks before merging.
- Every push to main runs the full verification (race-enabled Go tests, every browser project, the images), but only a scheduled run (every 3 hours, 08:00-23:00 Sydney) or a manual `workflow_dispatch` of Studio releases, and only when main has a commit newer than the latest release: it publishes `studio:<YYYY.M.D.run>` and `studio:latest` and, unless kubelab already runs a newer release, opens kubelab's `studio-release` pull request, which deploys it to studio.excloo.com once kubelab's Check passes. studio-agent (`cmd/studio-agent`), which manages Radiance's files and fleet file beside it, gets the same version only when `cmd/studio-agent`, `internal/agent`, `go.mod` or the `Dockerfile` changed since the deployed one, and the same pull request bumps it in `apps/base/radiance`. Deployment configuration belongs to kubelab (`apps/base/studio`). A red main does not release and is fixed forward. Roll back by reverting on `main`, since Release deploys only versions newer than kubelab's.
- Releases are pre-approved: an agent dispatches Studio on main for merged work without asking.
- Open a pull request for large changes. Merge only what is ready for production. Production rollout and account permissions stay separate decisions. Product direction, secrets and other people's accounts stay the user's decisions.
- Single-user mode keeps working for local development.

## Agent Work

- Features are frozen (owner, 18 Dec): work goes one screen at a time (phone composer, gallery, viewer, Library, Settings) against the 24–29 Nov app. Each screen gets a mockup the owner approves before any code, then one PR that deletes more than it adds, and the owner checks it on the iPhone before the next screen starts. No fix-forward waves or critique rounds; a fix outside the current screen needs a bug the owner reported.
- Everyday screens show no admin or fleet detail (file variants, model IDs, provider slugs, worker lanes, raw provider errors, paths); it sits in one admin area.
- Open work is in `todo.md` and what waits on Radiance in `todo-radiance.md`, both at the root and ignored by Git; there are no other todo files. At most four workers at once, one owner per area (gallery, viewer, composer, Dream, Chat, Library, Settings, backend core, CI). Shared generated files such as `types.gen.ts` are regenerated, never hand-merged. A lead session leaves `todo.md` current and ends; the next starts fresh from it.
- A brief is about 15 lines: the outcome a user sees, the files the worker owns, what must stay as it is, what is ruled out and the checks to run. It points to findings by path rather than pasting them and carries no history or other workers' status.
- Workers run only `npm run check`, `npm test -- --maxWorkers=2`, `go vet ./...` and focused `go test -p 2` packages, and at most one browser run happens on the machine at a time. They push, enable auto-merge (`gh pr merge --auto --squash`), report the PR number in one line and exit. A failed Verified becomes a new brief from `gh run view --log-failed`, not a worker left watching CI.
- A spec that fails main without a code cause gets `test.fixme` and a `todo.md` line in the fix-forward PR, and is fixed in its own brief.
- Orca workers and every worktree they create nest under the `studio` workspace, except Radiance work, which lives in its own Orca project (`~/Projects/radiance`); none is top-level. Each worker removes its own branches, worktrees, scratch files and test resources once its work merges.

## Verification

- Run `go generate ./cmd/studiocontract` after changing a Go handler or event payload; CI fails when `frontend/src/api/types.gen.ts` drifts from the Go source.
- `frontend/` is checked with `cd frontend && npm run check && npm test`. Browser specs (`frontend/e2e`) run only in CI. Functional specs cover meaningful desktop, Chromium phone and WebKit phone flows through accessible roles against Studio and the fake Radiance, with shared helpers in `fixtures.ts` and cross-feature journeys in `workflows.spec.ts`. Tag device- and engine-independent cases `@shared` to run them only on desktop. Specs create their own uniquely named data and never change the seed; mock only what the fake Radiance can't produce, and avoid exact animation timing and cosmetic-only assertions.
- Keep runtime data out of Git and test output.
- Tests never generate media or call cloud providers; they use a stub Radiance. Verify real behaviour on the live deployment, never on a local copy of production data.
- Report measured conditions for performance claims.
- To use live Studio in agent-browser, sign in as the user: run `mise run browser-sign-in` then `agent-browser --session <name> state load <file>` with the file it names, and `mise run browser-sign-out <file>` when done. The owner authorises agents to read and write on live as the owner's own accounts, the second one they use for Dream included; anyone else's account stays the owner's decision.
