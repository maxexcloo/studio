# Project Guidance

## Ownership

- Goal: Studio is a clean, user-friendly and fast app for using Radiance, integrated as closely as possible. It follows Radiance's cards and APIs rather than inferring or duplicating them, and keeps behaviour simple and logical.
- This is Studio on `main`: a Go single binary (`cmd/`, `internal/`) that embeds the installable web app (`frontend/`, React, ported screen by screen from the previous app) and its Solid replacement (`next/`, served at `/next/`); `web/` is their shared data layer. Read the UI Patterns of [`frontend/`](frontend/AGENTS.md#ui-patterns) or [`next/`](next/AGENTS.md#ui-patterns) before UI work. It uses Radiance only, and features beyond the core are compiled-in plugins enabled per plugin in `studio.yaml`.
- The previous app is archived, read-only, on the `archive/pre-rewrite` branch; port anything Studio still needs from there.
- User-facing text, documentation and internal identifiers say Studio. Each setting is defined once, on the field that holds it in `internal/config` or a plugin's settings type, whose tags give its doc, default or example and whether the app may set it; `config/studio.example.yaml` is generated from them (`go test ./cmd/studio -run Example -update`). Studio starts with defaults when there is no `studio.yaml` (the owner's direction, overriding the global rule against defaults here); a missing required value in a provided file still fails, naming its key. Administrators edit app settings in Settings › Configuration, stored in SQLite, and a value in the file wins and shows locked there; Studio stores it too, so taking it out of the file keeps it. Deployments keep the file to listening, data, sign-in, Radiance and secrets; secrets are named by environment variable, never written in it. Library records (models, styles, guides) and preferences live in SQLite and are edited in the app.
- Text written for generation models (prompts and the styles and guides that shape them) uses American English; everything else stays Australian English.
- The whole repository is AGPL-3.0 (`LICENSE`). Keep `NOTICE`, shipped in every image, and the credits in `README.md`.

## Delivery

- CI builds and verifies the only deliveries: the container image on GHCR (`ghcr.io/maxexcloo/studio`) and, as each version's GitHub Release, static `studio` binaries for Linux and macOS on amd64 and arm64 and for Windows on amd64, with checksums (`mise run dist`). There is no website, installer, self-updater or release signing; do not add them.
- Merge a PR once Verified passes; main's full run gates release.
- Each green main run (race-enabled Go tests, every browser project, the images) releases: it publishes `studio:<YYYY.M.D.run>` and `studio:latest` and, unless kubelab already runs a newer release, opens kubelab's `studio-release` pull request, which deploys it to studio.excloo.com once kubelab's Check passes. studio-agent (`cmd/studio-agent`), which manages Radiance's files and fleet file beside it, gets the same version only when `cmd/studio-agent`, `internal/agent`, `go.mod` or the `Dockerfile` changed since the deployed one, and the same pull request bumps it in `apps/base/radiance`. Deployment configuration belongs to kubelab (`apps/base/studio`). A red main does not release and is fixed forward. Roll back by reverting on `main`, since Release deploys only versions newer than kubelab's.
- Open a pull request for large changes. Merge only what is ready for production. Production rollout and account permissions stay separate decisions. Product direction, secrets and other people's accounts stay the user's decisions.
- Orca workers and every worktree they create nest under the `studio` workspace, except Radiance work, which lives in its own Orca project (`~/Projects/radiance`); none is top-level. Each worker removes its own branches, worktrees, scratch files and test resources once its work merges.
- Single-user mode keeps working for local development.

## Verification

- Run `go generate ./cmd/studiocontract` after changing a Go handler or event payload; CI fails when `web/src/api/types.gen.ts` drifts from the Go source.
- `next/` is checked with `cd next && npm run check`. Browser specs (`frontend/e2e`) run only in CI. Functional specs cover meaningful desktop, Chromium phone and WebKit phone flows through accessible roles against Studio and the fake Radiance, with shared helpers in `fixtures.ts` and cross-feature journeys in `workflows.spec.ts`. Tag device- and engine-independent cases `@shared` to run them only on desktop. Specs create their own uniquely named data and never change the seed; mock only what the fake Radiance can't produce, and avoid exact animation timing and cosmetic-only assertions.
- Keep runtime data out of Git and test output.
- Tests never generate media or call cloud providers; they use a stub Radiance. Verify real behaviour on the live deployment, never on a local copy of production data.
- Report measured conditions for performance claims.
- To use live Studio in agent-browser, sign in as the user: run `mise run browser-sign-in` then `agent-browser --session <name> state load <file>` with the file it names.
