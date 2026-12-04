# Studio Kit

The rules every concept and the real app follow. Lint enforces what it can (see [Lint](#lint)); the rest is review.

## Layers

- `src/kit/`: components on React Aria Components and CSS modules. Import from `@/kit` only.
- `src/gesture/`: framework-free input (scroll sensor, snap dismiss, zoom, keys) with one hook each in `hooks.ts`.
- `src/platform/`: router, environment (standalone, keyboard inset, online, debug) and the service worker.
- `src/core/`: the plugin contract, registry, Spaces pager, composer, item actions and settings.
- `src/plugins/<id>/`: features. `src/flows/<flow>/<concept>/`: concepts.
- Concepts and plugins compose `@/kit`, `@/core`, `@/media` and plugin manifests. They never copy or fork a kit or gesture file; a missing capability is added to the kit once.

## Tokens

Raw values live only in `src/kit/tokens.css`.

- **Spacing**: 4 px scale, `--space-1` (4) to `--space-16` (64). `Stack` lays out with steps of that scale.
- **Type**: iOS text styles: `--text-caption` 12, `footnote` 13, `subhead` 15, `body` 17, `title3` 20, `title2` 22, `title1` 28, `large` 34. With a fine pointer, body and subhead drop to 15 and 13. Inputs never go below 16 px (iOS zoom).
- **Colour**: `light-dark()` pairs that follow the system scheme. Edge-to-edge media surfaces and the Viewer force dark with `data-scheme="dark"`; use that attribute, never per-component overrides.
- **Surfaces**: glass (`--color-glass` + `--glass-filter`) only for bars, menus and controls floating over content; solid (`--color-bg`, `--color-surface`) for everything else.
- **Radii**: `s` 8, `m` 12, `l` 20, `sheet` 28, `full`.
- **Motion**: `instant` 90 ms (press), `fast` 180, `base` 280, `slow` 420; `--ease-standard`, `--ease-exit`, `--ease-spring`. Reduced motion zeroes durations; loading indicators keep turning, slower.
- **Layers**: `--layer-bar`, `sheet`, `popover`, `debug`.

## Layout

- The document never scrolls. Each `Surface` has exactly one vertical scroll owner: its body, or the `Stage` on an edge-to-edge media surface. Horizontal scrolling exists only in `Pager`, a full-screen `Stage` and contained rows (`Table`, composer options).
- One `TopBar` and at most one `BottomBar` per surface. Bars overlay content; content pads under them. Tapping a title scrolls to the top (standing in for the status-bar tap).
- Safe areas come from `--safe-*`; the bottom bar rises with `--keyboard-inset`.
- Touch targets are at least 44 px (`--touch`), even when the visible face is smaller.

## Spaces

Studio's top level is one horizontal native scroll-snap `Pager` of spaces, in plugin order: Chats, Chat, Imagine, Gallery, then Dream (its placement is under comparison). Spaces are edge to edge, rubber-band at the ends and show a quiet dot indicator that tracks the finger. `[` and `]` step on desktop, as do trackpad swipes.

- The Pager owns horizontal swipes. Media inside a space steps vertically (`Stage axis="y"`); the full-screen `Viewer`, which covers the Pager, steps horizontally.
- On phones the indicator replaces each space's top bar title. Desktop keeps the same pager; whether it should show spaces as panes is open.
- Spaces mount when first approached and stay mounted, keeping their scroll and state.

## Plugins

A plugin is `src/plugins/<id>/plugin.ts`, default-exporting `definePlugin({ id, title, ... })` with any of:

| Contribution    | Fields                                               | Appears in                 |
| --------------- | ---------------------------------------------------- | -------------------------- |
| `spaces`        | `id`, `title`, `order`, `icon`, `component`          | The Spaces pager           |
| `itemActions`   | `id`, `title`, `order`, `icon`, `destructive`, `run` | Item menus (`ItemActions`) |
| `settings`      | `id`, `title`, `order`, `component`                  | Settings (`SettingsSheet`) |
| `composerTools` | `id`, `title`, `order`, `icon`, `run`                | The composer's tools menu  |

- `component` and `run` are `() => import(...)`, so code loads on first use. `run` receives the `Host` (`go`, `prompt`, `setPrompt`).
- Only plugins imported in `src/plugins/enabled.ts` enter the bundle. A concept passes its own plugin list to `Spaces`.

## Components

- **Buttons**: one filled `primary` per state; others `secondary` or `plain`. Icon-only buttons always carry a `label`. Press feedback is immediate (`--duration-instant`), release eases back.
- **Sheets**: bottom sheets on a native scroll-snap container with detents (fractions of full height, or `"fit"`). Swipe down or tap above to dismiss; content scrolls only at the largest detent.
- **Menus**: pull-down `Menu` anchored to its trigger on every screen size; destructive items last, after a separator.
- **States**: `State` for empty, loading, paused, failed and offline, page or inline. Every non-ready state is visible, says what happened and what happens next, and offers at most one action. Nothing is blank or silent.
- **Forms**: `Field`, `FormGroup`, `FormRow`, `Switch`. `Table` for tabular data.
- **Composer**: `PromptBar` is always present where creation happens; focus or text expands it to show its options. Enter sends with a hardware keyboard.

## Media

- Every media box reserves its size from the item's dimensions before anything loads; nothing shifts.
- The thumbnail paints first on a tinted box; full resolution replaces it only once decoded. A swap keeps the old frame until the new one has decoded.
- `Stage` renders two slides either side of the current one, so neighbours decode before they arrive. Video plays only while active.
- Animate `transform`, `translate`, `scale`, `rotate` and `opacity` only (colour transitions on controls are allowed). `Grid` virtualises and re-renders only when the viewport crosses half-screen bands.

## Gestures

- Gestures ride native scrolling wherever possible: Pager, Stage, Sheet and Viewer dismissal are scroll-snap containers, so tracking, momentum and rubber-banding are the platform's.
- Free-form drag uses the scroll sensor (`useDragSensor`): an invisible, DPR-scaled scroll controller sampled up to 120 Hz on a `MessageChannel` loop phase-locked to frames, with a background smooth-scroller holding ProMotion at 120 Hz only while input or animation runs. Mouse and pen use coalesced pointer events.
- Pinch and pan zoom render on an `OffscreenCanvas` in a worker (`ZoomView`).
- Handlers write styles directly during gestures; React renders only on discrete changes (index, open, closed).
- Turn on the performance overlay (Settings › Prototype, the Kit page, or `?debug`) to read input Hz, frame rate, canvas rate and long tasks.

## Navigation & PWA

- Routes go through `navigate` and `back`. Installed or framed, the app never pushes history; back is the app's own stack.
- The service worker serves the app shell cache-first for instant start, caches media on first use and leaves video to the network. A new build takes over on the next navigation; the previous build's shell stays cached so a running page can still load its chunks.

## Lint

`npm run check` runs these:

- No `setInterval`: subscribe to events or schedule one-shot work.
- No `window` or `document` listeners outside `src/gesture/` and `src/platform/`.
- No `history.pushState` outside the router.
- No raw colours, lengths, durations or z-index outside `tokens.css`; no `transition` shorthand; transitions only on transform, opacity and colour properties.
- Concepts and plugins import only `@/kit`, `@/core`, `@/media` and plugin manifests; no other UI framework anywhere.
- Files stay under 300 lines; no `console`, no `dangerouslySetInnerHTML`.

Review catches the rest: inline styles only for per-item geometry inside the kit, one scroll owner, one primary per state.

## Adding a Concept

Create `src/flows/<flow>/<a|b|c>/index.tsx` (default export: the concept's root) and `meta.ts` (default export: `{ title, summary }`). It appears on the Concepts page and in Compare. Build it from kit components and plugins; render `Spaces` with a plugin list to try a different top level.
