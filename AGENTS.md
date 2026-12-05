# Project Guidance

## Ownership

- This is Studio, a hard fork of HEISS UI. It no longer syncs upstream: Studio owns all of its code and may restructure any of it, including the core (model and family detection, graphs, composer, gallery, viewer).
- User-facing text, documentation, settings (`STUDIO_*`), headers, cookies, browser storage and internal identifiers say Studio. Every Studio setting starts with `STUDIO_` and old names are not read as aliases; third-party credentials keep their standard names (`HF_TOKEN`, `CIVITAI_API_TOKEN`), as do the platform's `HOST` and `PORT` and the worker's `RADIANCE_*` variables.
- Text written for generation models (prompts and the styles, themes and guides that shape them) uses American English, as `americanEnglish` in `backend/domain/writing-standard.ts` tells every prompt writer; everything else stays Australian English.
- Runtime state is authoritative. Studio reads and writes only Studio names on disk (`studio` media folder, the `studio` profile block); no legacy names or fallbacks. Runtime files are moved or renamed only by `migrate-runtime` ([Data & Migrations](CONFIGURATION.md#data--migrations)), never implicitly.
- User-facing text calls generation profiles models; code, APIs and stored data keep `profile`.
- Keep externally used names stable: MCP tool names (lowercase snake_case with lowercase titles, such as `generate` and `upload_link`), `/api` routes, the profile file format and result links, including the `heiss-mcp-result-link-v2` sealing label.
- Studio owns live generation profiles, prompting guides, prompt styles and model/LoRA catalogue definitions in its runtime data folder, including uncensored content. Administrators edit and approve them in Studio. Live data is the only source: the samples in `config/profiles/`, the built-in prompt styles and the writer instructions in `backend/prompting/prompt-instruction-defaults.ts` seed only a data folder that has never held them, so a changed seed reaches production only once saved in Library, and the seeds stay censored-only with an uncensored style as a flag on administrator data.
- The whole repository is AGPL-3.0 (`LICENSE`). Keep the MIT notices for HEISS UI, J-AI Studio and MantineHub in `NOTICE`, shipped in every image, and their credits in Settings › About and `README.md`.
- Read [UI Patterns](frontend/AGENTS.md#ui-patterns) before UI work. Keep that section to cross-cutting interaction rules and apply each rule everywhere it occurs.

## Delivery

- The container image on GHCR, built and verified by CI, is the only delivery. There is no `docs/` website, desktop launcher, packaged download, self-updater or release signing; do not add them.
- Deployment configuration belongs to kubelab (`apps/base/studio`). Radiance is the default on both GPUs. Starting a parked ComfyUI workload requires placement approval in Settings › Workers or MCP. Preserve accepted jobs and the administrator's intended placement when workloads swap.
- This `legacy` branch is the production app, frozen to fixes until Studio Next on `main` replaces it. Every green `legacy` commit publishes images and deploys through kubelab. CI owns versioning and releases: a `legacy` commit whose tree a pull request run already verified releases that run's image without rebuilding or retesting it, and Release opens kubelab's `studio-release` pull request to bump the Studio, worker and Radiance upscale sidecar tags. Release versions the sidecar only when its runtime image changes. Deploy tracks it until Kubelab's Check passes and the pull request merges. If Deploy fails or `KUBELAB_TOKEN` is missing, tick the manual-run box on kubelab's Dependency Dashboard (issue 23) so the hosted Renovate app deploys the release instead.
- Open a pull request for large changes. Merge only what is ready for production, including any real-model verification it needs. An authorised Studio worker PR may merge on coordinator review once required checks pass. Coordinators respond to worker questions and approval requests. Production rollout and account permissions stay separate decisions. Product direction, secrets and other people's accounts stay the user's decisions.
- Orca workers and every worktree they create nest under the `studio` workspace, except Radiance work, which lives in its own Orca project (`~/Projects/radiance`, the `maxexcloo/radiance` fork); none is top-level. Each worker removes its own branches, worktrees, scratch files and test resources once its work merges.
- Single-user mode keeps working for local development.
- Restore live service (rollout restarts, GPU workload restores, unwedging a runtime change) without asking, back to its previous intended state, then report. GPU workloads may be swapped or parked while testing; restore GPU 1 and GPU 2 afterwards.

## Verification

- Browser specs run only in CI. They cover meaningful desktop, Chromium phone and WebKit phone flows through accessible roles and event-driven fixtures, with shared mocks in `fixtures.ts` and cross-feature journeys in `workflows.spec.ts`. Tag device- and engine-independent cases `@shared` to run them only on desktop. Avoid exact animation timing and cosmetic-only assertions; fixtures never become production fallbacks.
- Keep runtime data out of Git and test output.
- Tests never generate media or call cloud providers. Verify real behaviour on the live deployment, never on a local copy of production data.
- Report measured conditions for performance claims.
- To use live Studio or LibreChat in agent-browser, sign in as the user: run `mise run browser-sign-in` then `agent-browser --session <name> state load <file>` with the file it names (`--state` is ignored on the shared browser). Audits may read other Studio accounts' data, but nothing an agent does may write to, generate in or carry data between accounts.
