# How Studio's Code Is Laid Out

For whoever changes Studio, person or agent: what lives where, which way imports go, and where to start. [`features.md`](features.md) says what Studio does.

Each subject has one place, holding its code, wording, defaults and tests. Every Go package opens with a comment saying what it is for and what its owner has decided, so read that before the code: `go doc ./internal/<package>`. `internal/comments_test.go` fails for a package without one, and `internal/architecture_test.go` for a path here that has moved. Tests keep the import orders below. When one fails, the code is usually in the wrong place, and the list is right.

## Where to Start

Each row names the place a change is made, then what else it reaches.

| To change                                                             | Start at                                                                                                                                                                       | Then                                                                                                                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| What a text model is told                                             | The job's package in `internal/llm` ([below](#language-model-work))                                                                                                            | `docs/review-rubric.md`                                                                                                                             |
| What an Enhance level, an Animate approach or a recreation asks for   | `internal/library/templates/builtins.go`                                                                                                                                       | They are templates an administrator can edit; `internal/llm` wraps their words                                                                      |
| How a reply is asked for, checked or retried                          | `internal/llm/asking`                                                                                                                                                          | What counts as a refusal: `internal/llm/asking/refusal.go`                                                                                          |
| Which text model writes, and what stands in when it is out or refuses | `internal/llm/choosing`: `assistant.go` for Studio's own choice and its stand-ins, `writers.go` and `reply.go` for an account's, `preset.go` for a preset and its own fallback | A chat's own reply: `internal/plugins/chat/turn/stream.go`                                                                                          |
| Which model makes an image or video                                   | `internal/generation/resolve.go`                                                                                                                                               | The model chosen for each role: `internal/store/models/roles.go`                                                                                    |
| What a cloud job falls back to                                        | `internal/queue/fallback.go`                                                                                                                                                   | When it does: `internal/plugins/cloud/fallback.go`. The model a record names: `internal/library/modelrecords/modelrecords.go` (`Fallback`)          |
| Retries, limits and the order jobs run in                             | `internal/queue`                                                                                                                                                               | The model's own retries: `internal/queue/fleet/wait.go` (`LoadFailLimit`)                                                                           |
| What a person reads when a job fails                                  | `internal/queue/failures`                                                                                                                                                      | A model that wouldn't load: `internal/radiance/client.go` (`loadFailures`, `LoadRefusal`). One that waited too long: `internal/queue/fleet/wait.go` |
| What a model's card allows                                            | `internal/queue/capability`                                                                                                                                                    | On screen: `frontend/src/features/models/profile.ts`                                                                                                |
| A gallery filter                                                      | `internal/store/listing/filter.go` (`GalleryFilter`, `Valid`, `filterWhere`)                                                                                                   | [Every step](#a-gallery-filter)                                                                                                                     |
| How much Dream makes in a day                                         | `internal/plugins/dream/core/policy.go` (`Allowance`, `OwnAllowance`, `TodaysJobs`)                                                                                            | [Every step](#a-dream-limit)                                                                                                                        |
| What Dream decides to make                                            | `internal/plugins/dream/worker/choose.go`                                                                                                                                      | Its words: `internal/plugins/dream/writer`, which asks `internal/llm`                                                                               |
| What a chat's model may call                                          | `internal/plugins/chat/calls`                                                                                                                                                  | Every tool is offered by itself; `internal/plugins/chat/calls/offer.go` (`coreTools`) lists those always sent whole                                 |
| A tool for Chat and MCP                                               | `tools.go` beside the subject's routes, in a part of `internal/httpapi` or the plugin                                                                                          | `internal/httpapi/mcp_coverage_test.go`                                                                                                             |
| A route or an event's payload                                         | The subject's part of `internal/httpapi`, or its plugin                                                                                                                        | `go generate ./cmd/studiocontract`                                                                                                                  |
| A setting                                                             | The field's tags in `internal/config`, or the plugin's settings type; `app:"true"` puts it in Administration                                                                   | `go test ./cmd/studio -run Example -update`, `docs/configuration.md`                                                                                |
| A page of Settings                                                    | Its feature's `settings.tsx` or `settings` folder, or `frontend/src/features/settings` for Studio's own                                                                        | Its place in the list: `frontend/src/features/settings/sections.ts`. Studio's settings as rows: `frontend/src/features/config`                      |
| A table                                                               | A new numbered file in the `migrations` folder of whoever owns it                                                                                                              | The one part that writes the table                                                                                                                  |
| A menu's rows for an item                                             | `frontend/src/features/items/menus`                                                                                                                                            | The same menu serves every screen; a selection's is `selection-menus.tsx`                                                                           |
| What a gallery tile or its details show                               | `frontend/src/features/gallery/tile`                                                                                                                                           | The viewer's: `frontend/src/features/viewer/details`. How a fact reads: `frontend/src/features/items/facts`                                         |
| Any other screen                                                      | Its folder in `frontend/src/features`                                                                                                                                          | `frontend/scripts/parts.ts` says what each folder in one does                                                                                       |
| Moving between pages, swipes included                                 | `frontend/src/features/shell/page-swipe.ts`                                                                                                                                    | A chat's panes on a phone: `frontend/src/features/chat/pane-swipe.ts`                                                                               |
| A component                                                           | `frontend/src/ui`                                                                                                                                                              | `frontend/DESIGN.md`                                                                                                                                |

## The Server

`cmd/studio` starts everything. Each group below uses those under it, and a part is handed what it needs from above. One import goes up: the store reads prompts written in sections with `internal/llm/h3`.

| Group                 | Packages                                                                                                                                                                                                                      |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commands              | `cmd/studio` (the server), `cmd/studio-agent` (files beside Radiance), `cmd/studiocontract` (the web app's types), `cmd/fake-radiance` (for browser specs), `cmd/releasenotes`, `cmd/testreport` (CI's race tests)            |
| Routes                | `internal/httpapi`, a part for each subject, with Studio's own tools                                                                                                                                                          |
| Plugins               | `internal/plugins`: `chat`, `civitai`, `cloud`, `compare`, `dream`, `mcp`, `push`, `reddit`, `shares`, `storyboard`, `taste`                                                                                                  |
| What every Studio has | `internal/assistant` (writing for screens, tools and jobs), `internal/generation` (from a request to its jobs), `internal/library` (models, LoRAs, templates, guides), `internal/tools` (what tools share)                    |
| The contract          | `internal/plugin` (what a plugin gives and is given), `internal/domains` (what the parts ask of each other)                                                                                                                   |
| Work                  | `internal/queue` (jobs), `internal/gallery` (finding, marking and collecting items, describing and embedding them), `internal/upkeep` (when background work may run), `internal/benchmark`                                    |
| Language models       | `internal/llm`                                                                                                                                                                                                                |
| Kept & fetched        | `internal/store` (the database), `internal/media` (files), `internal/radiance` and `internal/remote` (other servers), `internal/modelnames` (what a model's name says), `internal/auth`, `internal/agent`, `internal/updater` |
| Plain rules           | `internal/config`, `internal/events`, `internal/safety`, `internal/wording`, `internal/disk`                                                                                                                                  |
| Tests                 | `internal/radiancefake`, `internal/testsqlite`, and packages whose names end in `test`                                                                                                                                        |

A tree of packages lists its parts in the order they may import one another, in the test that holds it:

| Tree                                  | Its order                                           |
| ------------------------------------- | --------------------------------------------------- |
| `internal/llm`                        | `internal/llm/order_test.go`                        |
| `internal/store`                      | `internal/store/boundaries_test.go`                 |
| `internal/queue`                      | `internal/queue/boundaries_test.go`                 |
| `internal/library`                    | `internal/library/order_test.go`                    |
| `internal/httpapi`                    | `internal/httpapi/order_test.go`                    |
| `internal/plugins/chat`               | `internal/plugins/chat/order_test.go`               |
| `internal/plugins/civitai`            | `internal/plugins/civitai/order_test.go`            |
| `internal/plugins/taste`              | `internal/plugins/taste/order_test.go`              |
| `internal/plugins/dream`              | `internal/plugins/dream/service.go`, in its comment |
| The packages much of Studio stands on | `internal/order_test.go`                            |

### Language-Model Work

Every prompt Studio writes, and every call to a text or vision model, is in `internal/llm`. Callers hand it what they know and store what comes back. It knows no plugin, route, tool or queue. Choose the package by the job:

| Package                                     | Its job                                                                            |
| ------------------------------------------- | ---------------------------------------------------------------------------------- |
| `internal/llm/asking`                       | One question and its answer: sampling, reasoning, reading the reply, refusals      |
| `internal/llm/choosing`                     | Which model is asked, and which stands in                                          |
| `internal/llm/prompts`, `internal/llm/h3`   | Blocks several prompts share, and prompts written in sections                      |
| `internal/llm/target`, `internal/llm/taste` | What a writer is told of the model and of the person                               |
| `internal/llm/ideas`                        | What to make: prompt ideas, characters, Dream's ideas                              |
| `internal/llm/motion`                       | How a clip moves: motion prompts, a long clip's parts, a storyboard's shots        |
| `internal/llm/rewriting`                    | Changing a prompt: how Enhance is asked, a change asked for, variations, negatives |
| `internal/llm/seeing`                       | Reading pictures: descriptions, faults, scores                                     |
| `internal/llm/suggesting`                   | What to do next: menus, next messages, templates, LoRAs                            |
| `internal/llm/naming`                       | Short names: a chat's title, a run, a theme                                        |
| `internal/llm/conversing`                   | A chat's reply: its instructions, and what of the thread fits                      |

Three kinds of text a model reads sit elsewhere: a tool's description is with the tool, the built-in templates, Enhance's levels among them, are in `internal/library/templates/builtins.go`, and how each family of models takes its prompts is in `internal/store/models/prompting.json`.

### The Database

`internal/store` opens the database, and each part under it keeps one subject. Its package comment lists them. A plugin owns its tables and their migrations, and no other part reads them. A table has one part that writes it.

### Plugins

A plugin never imports another. It gives Studio its routes, tools, events, tasks and settings through `internal/plugin`, and asks for another part's work through `internal/domains`, which answers for one that is off. Only what an optional plugin adds (`cloud`, `civitai`, `reddit`, `mcp`) is a slot in `plugin.Services`.

## The Web App

Paths here are under `frontend/src`. `frontend/scripts/lint.js` holds the order of the layers (`BENEATH`) and of the features (`LAYERS`), and `frontend/scripts/parts.ts` the folders in each, the job each does and what others may import from it.

| Layer                   | What it holds                                                              |
| ----------------------- | -------------------------------------------------------------------------- |
| `frontend/src/features` | Screens, a folder for each, in order: one imports only from those below it |
| `frontend/src/app`      | What features share that neither can import from the other                 |
| `frontend/src/queries`  | The hooks and changes screens call                                         |
| `frontend/src/data`     | The cache: its keys and reads, and how events change it                    |
| `frontend/src/pwa`      | The service worker, updates and push                                       |
| `frontend/src/ui`       | Components, knowing nothing of features, data or routes                    |
| `frontend/src/theme`    | The look an account chose                                                  |
| `frontend/src/lib`      | What a browser does: history, gestures, scrolling, keys, saved state       |
| `frontend/src/api`      | Studio's API, with the types `cmd/studiocontract` writes                   |

### Where New Code Goes

1. Does one feature use it? It goes in that feature, in the folder whose job it is.
2. Does a higher feature use it too? It stays in the lower one, and `frontend/scripts/parts.ts` opens it.
3. Do two use it that can't import each other? By what it is:
   - a component: `ui`
   - something a browser does: `lib`
   - a request: `queries`
   - a cache key, or what an event does to it: `data`
   - anything else, such as what is selected or open: `app`
4. Does a lower feature show a screen a higher one owns? It says what to open through `app/openers`, and `features/shell/app.tsx` mounts the screen; or the shell fills a slot for it (`app/pages/slots.ts`, `features/shell/slots.tsx`).

Requests are the hardest to place:

- **`data`** holds keys and reads without hooks, so events can use them.
- **`queries`** holds the hooks more than one feature calls.
- **A feature's `queries.ts`** holds what it alone asks. A feature, or any folder in one, may have its own.
- **A plugin's `events.ts`** says what its events do to the cache. `data/plugins/catalogue.ts` lists them, and its keys are in its feature's `cache.ts`, or `data/plugin-cache` once something lower needs them.

### The Path of One Change

1. A press calls a change from `queries` or the feature's `queries.ts`. Most show their result at once (`data/changes/mutations.ts`) and put it back if the request fails.
2. The request goes to a route in `internal/httpapi` or a plugin, which saves it and sends an event. An event is declared beside what it is about (`events.Of`), often in an `events.go`, and `internal/events` carries it.
3. Every open screen of the account hears it (`data/changes/stream.ts`), and `data/changes/events.ts`, or the plugin's `events.ts`, changes the cache.
4. What reads the cache draws again. Screens don't ask again or poll, but for what changes without an event, such as Radiance's own state.

### Subjects in Several Places

| Subject     | Where, and for what                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models      | `data/models` (name and state), `queries/models` (lists, and what new work starts with), `app/items/item-models.ts` (which one edits an item), `features/models` (picking one, and its card), `features/library/models` (records), `features/settings/models` (Studio's defaults)                                                                                               |
| Characters  | `internal/store/characters` (what is kept), `internal/httpapi/generate/characters.go` and `internal/httpapi/generate/characters_tools.go` (routes and tools), `queries/media/characters.ts` (the list), `app/openers/characters.ts` (opening the wizard), `features/characters` (the page, wizard and saving), `features/composer/characters` (the chip and an item's menu row) |
| Suggestions | `features/items/runs/suggestions.tsx` (changes offered for an item), `queries/plugins/suggestions.ts` (what waits for a decision), `app/openers/suggestions-button.tsx` (its button), `features/settings/dream/suggestions.tsx` (the page), with each plugin's in `features/dream/projects/suggestions.tsx` and `features/taste/suggestions.tsx`                                |
| Templates   | `data/library` (records), `app/library/template-menu.ts` (the folders menus show), `features/library/templates` (the page), `features/library/record/template-fields.tsx` (the form)                                                                                                                                                                                            |

## Changes That Cross Both

### A Gallery Filter

1. `internal/store/listing/filter.go`: the field on `GalleryFilter`, its check in `Valid` and its SQL in `filterWhere`. One that lists values with counts also goes in `internal/store/listing/facets.go` (`GalleryFacets`, `readFacets`).
2. `internal/httpapi/gallery/filter.go`: how an address gives it (`FilterQuery`, `parse`).
3. `internal/httpapi/gallery/search_tools.go`: the same filter for Chat and MCP.
4. `go generate ./cmd/studiocontract`. Bands or choices the web app shares go in `limits` in `cmd/studiocontract/main.go` first.
5. `frontend/src/app/gallery/gallery-state.ts`: the choice, where it starts, and its place in `FILTERS` or `FACETS`.
6. `frontend/src/features/gallery/filters`: as a request and in saved views, both ways (`filters.ts`), in the panel (`filter-body.tsx`) and among the chips (`filter-chips.tsx`).
7. `frontend/src/data/items/media.ts`: a check in `matches`, or a place in `SERVER_ONLY` if the page can't judge it. Without either, a live event puts items in lists they don't belong to.

### A Dream Limit

- **How it counts:** `internal/plugins/dream/core/policy.go`, which every caller asks.
- **Its default and range for everyone:** the field's tags in `internal/plugins/dream/wire/dream/settings.go` (`ImageLimit`, `VideoLimit`). Administration reads them from there. An account's own may go no higher than 10,000 (`validLimit` in `internal/plugins/dream/core/policy.go`), and counts only up to the administrator's (`Allocation.Of`).
- **Each account's own:** saved by `internal/plugins/dream/core/policy.go`, set in `frontend/src/features/dream/settings/dream.tsx` or with Dream's tool (`internal/plugins/dream/tools.go`).
- **What a project keeps to**, such as its models and sizes: `internal/plugins/dream/requests`, and `frontend/src/features/dream/projects/project-limits.tsx`.

## Checks

`AGENTS.md` says what to run. The `changes` job in `.github/workflows/studio.yaml` chooses a pull request's browser specs by the folders it touches: a feature or plugin runs its own and the main screens', shared layers and most of the server's core run them all, and other Go runs a few. A new feature or plugin needs its place in that list, or every spec runs.
