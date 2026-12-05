# Project Guidance

## Ownership

- This is Studio Next on `main`: a Go single binary (`cmd/`, `internal/`) that embeds the installable web app (`frontend/`, ported screen by screen from `legacy`); `web/` is the app's data layer. Read [UI Patterns](frontend/AGENTS.md#ui-patterns) before UI work. The parked Expo app lives on the `expo` branch. It uses Radiance only, and features beyond the core are compiled-in plugins enabled per plugin in `studio.yaml`.
- The app at studio.excloo.com lives on the `legacy` branch, frozen to fixes until Studio Next replaces it. Its own `AGENTS.md` governs work there. Legacy fixes don't flow to `main`; port any that Studio Next needs.
- User-facing text, documentation and internal identifiers say Studio. Deployment settings live in one `studio.yaml` (`config/studio.example.yaml`); secrets are named there by environment variable, never written in it. Models, styles, guides and preferences live in SQLite and are edited in the app.
- Text written for generation models (prompts and the styles and guides that shape them) uses American English; everything else stays Australian English.
- The whole repository is AGPL-3.0 (`LICENSE`). Keep `NOTICE`, shipped in every image, and the credits in `README.md`.

## Delivery

- The container image on GHCR (`ghcr.io/maxexcloo/studio-next`), built and verified by CI, is the only delivery. There is no website, packaged download, self-updater or release signing; do not add them.
- Every green `main` commit publishes `studio-next:<YYYY.M.D.run>` and, unless kubelab already runs a newer release, opens kubelab's `studio-next-release` pull request, which deploys it to next.studio.excloo.com once kubelab's Check passes. A `main` commit whose tree a pull request run already verified (`studio-next:tree-<tree>`) is retagged without rebuilding or retesting. Radiance's model and LoRA downloader (`studio-next-downloader`, `cmd/studio-downloader`) gets the same version only when `cmd/studio-downloader`, `internal/downloader`, `go.mod` or the `Dockerfile` changed since the deployed one, and the same pull request bumps it in `apps/base/radiance`. Deployment configuration belongs to kubelab (`apps/base/studio-next`). If Release fails or `KUBELAB_TOKEN` is missing, kubelab's Renovate deploys the release instead.
- Open a pull request for large changes. Merge only what is ready for production. Production rollout and account permissions stay separate decisions. Product direction, secrets and other people's accounts stay the user's decisions.
- Orca workers and every worktree they create nest under the `studio` workspace, except Radiance work, which lives in its own Orca project (`~/Projects/radiance`); none is top-level. Each worker removes its own branches, worktrees, scratch files and test resources once its work merges.
- Single-user mode keeps working for local development.

## Verification

- Run `go generate ./cmd/studiocontract` after changing a Go handler or event payload; CI fails when `web/src/api/types.gen.ts` drifts from the Go source.
- Browser specs (`frontend/e2e`) run only in CI. Functional specs cover meaningful desktop, Chromium phone and WebKit phone flows through accessible roles against Studio and the fake Radiance, with shared helpers in `fixtures.ts` and cross-feature journeys in `workflows.spec.ts`. Tag device- and engine-independent cases `@shared` to run them only on desktop. Specs create their own uniquely named data and never change the seed; mock only what the fake Radiance can't produce, and avoid exact animation timing and cosmetic-only assertions.
- Keep runtime data out of Git and test output.
- Tests never generate media or call cloud providers; they use a stub Radiance. Verify real behaviour on the live deployment, never on a local copy of production data.
- Report measured conditions for performance claims.
- To use live Studio in agent-browser, sign in as the user: run `mise run browser-sign-in` then `agent-browser --session <name> state load <file>` with the file it names.
