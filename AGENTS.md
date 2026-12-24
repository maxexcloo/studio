# Project Guidance

## Scope & Invariants

- Studio is a single Go binary (`cmd/`, `internal/`) embedding a Solid 2 web app (`frontend/`, one npm package) for generating and managing media with [Radiance](https://codeberg.org/StillDeadcode/radiance) and optional compiled-in plugins turned on in `studio.yaml` or Administration › Plugins (including the Cloud plugin). Read [`frontend/AGENTS.md`](frontend/AGENTS.md) and the Owner's Rules in [`frontend/DESIGN.md`](frontend/DESIGN.md) before UI work.
- Follow Radiance's cards and APIs directly rather than duplicating or inferring them.
- Keep everyday screens free of admin and fleet internals (file variants, model IDs, provider slugs, worker lanes, fleet and gateway metrics, raw provider errors, paths); those belong in admin views only.
- Archived previous apps (`archive/pre-rewrite`, `archive/react`) are read-only references.
- Show nothing that needs a plugin that is off: no control, setting, menu item or hint, neither greyed nor explained. A setting names the plugin it needs with a `needs` tag. Only Administration › Plugins shows an off plugin: its switch and the settings it can't start without (`required`).
- Define each setting once on its struct field in `internal/config` or a plugin's settings type; regenerate `config/studio.example.yaml` with `go test ./cmd/studio -run Example -update`. Studio starts with defaults when no `studio.yaml` is given (overriding the global default rule), while a provided file still fails on missing required keys. File values override and lock SQLite settings; secrets are named by environment variable only, never written to YAML.
- Studio's parts work together as one app: an item, prompt, person, LoRA, project or chat opens, sends to and is found from every part it makes sense in, through the same menus, components and words, and going back returns to where one was. A new feature links to its neighbours or its PR says why not.
- Everything a person can do in Studio, Chat and MCP can do too, with the same access checks, unless it makes no sense there (view-only state, passwords and keys). A feature ships with its tool, or its PR says why not.
- Chat and MCP do not cap generations per reply or session. The daily cloud limit applies only to Chat, MCP and Dream; direct composer and item runs use the chosen cloud model uncounted. Every origin's failed work retries by itself, then switches to the closest working model, a cloud job to its local fallback. A cloud job its moderation refuses switches to a local model automatically, whatever its origin, except a comparison's side, which keeps its model (Dream withdraws the pair); a prompt a local model refuses, a missing source or an invalid request never retries.
- Everything a person can do in Studio is a Chat and MCP tool too, with the screen's access checks and wording, unless it makes no sense (credentials, view-only state, what one confirms in person). `internal/httpapi/mcp_coverage_test.go` names each changing route's tool or why it has none; a tool that deletes work for good is `Destructive`.
- Use American English for generation prompts, styles and guides, and Australian English everywhere else. Keep explicit-content terms out of Git, PRs and issues; describe such content neutrally.
- Licence is AGPL-3.0 (`LICENSE`). Keep `NOTICE` (shipped in every image) and the credits in `README.md`.
- Single-user mode must keep working for local development.

## Delivery

- CI builds (`.github/workflows/studio.yaml`) and publishes (`release.yaml`) the only deliveries: `ghcr.io/maxexcloo/studio` (and `ghcr.io/maxexcloo/studio-agent` when its inputs change) plus static release binaries and checksums (`mise run dist`). Do not add a website, installer, self-updater or release signing.
- PRs merge once `Verified` passes (checks, Go tests and the browser specs of the parts they change, in every browser project). Pushes to `main` run every browser spec and add the race-enabled Go tests; fix a failure there before anything else, as nothing releases until `main` passes. They also run the image builds and the screen tour, and leave an untagged candidate image. Nothing releases on a schedule: dispatching `Release` on `main` tags the newest passed candidate at or after the commit without rebuilding or retesting, waiting for its push run if it hasn't finished, publishes the binaries, and opens and merges `maxexcloo/kubelab`'s `studio-release` PR (`apps/base/studio`, and `apps/base/radiance` for `studio-agent`). If that push run failed, rerun its failed jobs first.
- Releases are pre-approved: agents may dispatch `Release` on `main` for merged work without asking. Roll back by reverting on `main`.

## Verification

- Run `go generate ./cmd/studiocontract` after changing a Go handler or event payload so `frontend/src/api/types.gen.ts` stays in sync.
- Run `mise run check` (or `cd frontend && npm run check && npm test` and `go vet ./... && go test -vet=off ./...`).
- `mise run tour` saves a screenshot of every screen on desktop, tablet and phone, light and dark, in `.studio-ci/tour`, with the fake Radiance answering from the CC0 pictures in `frontend/e2e/samples`; after a visible change to the gallery, viewer, composer or Dream, copy those four into `docs/screenshots`.
- Browser specs (`frontend/e2e`) run in CI or via `mise run browser` against Studio and `cmd/fake-radiance`; tag device- and engine-independent cases `@shared`. Keep runtime data out of Git and test output, and never generate real media or call cloud providers in tests.
- Verify live behaviour on the live deployment, never on a local copy of production data. Sign `agent-browser` in with `mise run browser-sign-in [email]` (the Git user without an email), load the state file it prints, and run `mise run browser-sign-out <file>` when done. Agents may read and write on live as the owner's own accounts (including the second account used for Dream); anyone else's account requires the owner's approval. Check Dream, Taste and gallery behaviour on that second account first, as the owner mostly uses it.
