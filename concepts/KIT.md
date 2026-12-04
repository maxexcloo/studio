# Studio Kit

The rules every concept and the real app follow. Lint enforces what it can (see [Lint](#lint)); the rest is review.

## Layers

- `src/kit/`: components on React Aria Components and CSS modules. Import from `@/kit` only.
- `src/gesture/`: framework-free input (scroll sensor, snap dismiss, zoom, keys) with one hook each in `hooks.ts`.
- `src/platform/`: router, environment (standalone, keyboard inset, online, debug) and the service worker.
- `src/core/`: the plugin contract, registry, Spaces pager, composer, item actions, Settings and Library sheets.
- `src/media/`: sample media (`catalogue`) and a simulated generation queue (`useJobs`, `useQueue`, `submitJob`, `retryJob`, `cancelJob` and the rest of `jobs.ts`) that concepts share: up to three runs work at once, each with its own progress, Cancel and Retry. Sample data only.
- `src/plugins/<id>/`: features. `src/flows/<flow>/<concept>/`: concepts.
- Concepts and plugins compose `@/kit`, `@/core`, `@/media` and plugin manifests. They never copy or fork a kit or gesture file; a missing capability is added to the kit once.

## Tokens

Raw values live only in `src/kit/tokens.css`.

- **Spacing**: 4 px scale, `--space-1` (4) to `--space-16` (64). `Stack` lays out with steps of that scale.
- **Type**: iOS text styles: `--text-caption` 12, `footnote` 13, `subhead` 15, `body` 17, `title3` 20, `title2` 22, `title1` 28, `large` 34. With a fine pointer, body and subhead drop to 15 and 13. Inputs never go below 16 px (iOS zoom).
- **Colour**: `light-dark()` pairs that follow the system scheme. Edge-to-edge media surfaces and the Viewer force dark with `data-scheme="dark"`, which also sets the text colour; overlays they open (sheets, menus, dialogs) keep that scheme through `useScheme`. Never override colours per component. Settings › Appearance (`setAppearance`) forces light or dark on the whole document, or follows the system.
- **Grouped rows**: rows and fields use `--color-row`, one step above what they sit on; sheets (`--color-sheet`) raise it again.
- **Surfaces**: glass (`--color-glass` + `--glass-filter`) only for bars, menus and controls floating over content; solid (`--color-bg`, `--color-surface`) for everything else.
- **Radii**: `s` 8, `m` 12, `l` 20, `sheet` 28, `full`.
- **Motion**: `instant` 90 ms (press), `fast` 180, `base` 280, `slow` 420; `--ease-standard`, `--ease-exit`, `--ease-spring`. Reduced motion zeroes durations; loading indicators keep turning, slower.
- **Layers**: `--layer-bar`, `sheet`, `popover`, `toast`, `debug`. The debug overlay sits bottom left, clear of bars and toasts.

## Layout

- The document never scrolls. Each `Surface` has exactly one vertical scroll owner: its body, or the `Stage` on an edge-to-edge media surface. Reach it with `useScrollOwner()`, never by querying the DOM. Horizontal scrolling exists only in `Pager`, a full-screen `Stage` and contained rows (`Table`, `ThumbnailStrip`, composer options).
- One `TopBar` and at most one `BottomBar` per surface. Bars overlay content; content pads under them. Tapping a title scrolls to the top (standing in for the status-bar tap). A pushed page sets `onBack` for the standard Back button.
- `SplitView` shows a sidebar and detail side by side from 900 px and one at a time below; the detail's Back hides when both show.
- Zero layout shift is the target: nothing appears, grows or loads in a way that moves content the user did not touch.
- Safe areas come from `--safe-*`; the bottom bar rises with `--keyboard-inset`.
- Touch targets are at least 44 px (`--touch`), even when the visible face is smaller.

## Spaces

Studio's top level is one horizontal native scroll-snap `Pager` of spaces, in plugin order: Chats, Chat, Imagine, Gallery, then Dream (its placement is under comparison). Spaces are edge to edge, rubber-band at the ends and show a quiet dot indicator that tracks the finger. On desktop the arrow keys (and `[` `]`), horizontal wheel or trackpad swipes and mouse drags step one space; every dot is a full-height hit target. One flick moves one space, never two. On a pushed page the Pager stops paging and a swipe right goes Back.

- The Pager owns horizontal swipes. Media inside a space steps vertically (`Stage axis="y"`); the full-screen `Viewer`, which covers the Pager, steps horizontally.
- On phones the indicator replaces each space's top bar title; a pushed page (`onBack`) keeps its title and the indicator steps aside. Desktop keeps the same pager; whether it should show spaces as panes is open.
- Spaces mount when first approached and stay mounted, keeping their scroll and state. The current space is kept by id, so spaces added or removed never move you.
- `useCurrentPane()` says whether a space is the current one. Keyboard shortcuts in `Stage` and `SwipeCard` and video playback in `Stage` act only in the current space.
- A Pager with one space shows no indicator and keeps its title.

## Plugins

A plugin is `src/plugins/<id>/plugin.ts`, default-exporting `definePlugin({ id, title, ... })` with any of:

| Contribution    | Fields                                               | Appears in                                                            |
| --------------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| `spaces`        | `id`, `title`, `order`, `icon`, `component`          | The Spaces pager                                                      |
| `itemActions`   | `id`, `title`, `order`, `icon`, `destructive`, `run` | Item menus (`ItemActions`)                                            |
| `library`       | `id`, `title`, `order`, `icon`, `component`          | The Library (`LibrarySheet`)                                          |
| `settings`      | `id`, `title`, `order`, `icon`, `group`, `component` | Settings (`SettingsSheet`), by group: Personal, Administration, About |
| `composerTools` | `id`, `title`, `order`, `icon`, `run`                | The composer's tools menu                                             |

- `component` and `run` are `() => import(...)`, so code loads on first use; `renderSection` renders any section. `run` and `useHost()` give the `Host`: `go`, `prompt`, `setPrompt`, `focusComposer`, `plugins` and `setPluginEnabled`. A plugin's `description` is its line on the Plugins page; settings groups come from `SETTINGS_GROUPS`.
- Only plugins imported in `src/plugins/enabled.ts` enter the bundle. A concept passes its own plugin list to `Spaces`. Turning a plugin off or on (Settings › Plugins) removes or restores its contributions at once; `Spaces off={[...]}` starts plugins switched off.

## Names & Icons

- Every action takes its label and icon from `ACTIONS` in `src/kit/actions.ts` (`actionProps`, `menuAction`): one name per action everywhere (Upscale, never Enlarge; More for every ⋯ button) and one meaning per icon. A new action is added there first, never relabelled locally.
- Navigation rows and sections use their own icons, never an action's: no icon stands for two things.
- Labels are Title Case; sentences (descriptions, toasts, hints) are sentence case.
- Each space keeps its own composer draft (`useDraft`); `setPrompt(text, spaceId)` hands text to another space on purpose.

## Components

- **Buttons**: one filled `primary` per state; others `secondary` or `plain`. Labels never wrap. Icon-only buttons always carry a `label`; `IconToggle` holds an on/off state. Press feedback is immediate (`--duration-instant`), release eases back.
- **Sheets**: bottom sheets on a native scroll-snap container with detents (fractions of full height, or `"fit"`). Swipe down or tap above to dismiss; content scrolls only at the largest detent. `onBack` and `actions` navigate inside a sheet, and section pages (`Frame`, via `useSectionPages`) put their title, actions and one-level Back in the sheet header; Close is the same filled circle in either scheme; `size="wide"` for tables. On desktop a sheet is a centred panel with no drag handle. Opening and closing in quick succession always ends in the requested state.
- **Menus**: pull-down `Menu` anchored to its trigger on every screen size; destructive items last, after a separator. Menus are solid, so nothing shows through them; composer menus open upwards. `RadialMenu` is the long-press shortcut over media, never the only way to an action: every action is labelled outside the ring, the one under the finger is named in its centre, and it offers the same actions as a More menu to keyboards and assistive tech. `Toolbar` keeps its actions in a compact centred group.
- **Dialogs and toasts**: `ConfirmDialog` asks once before anything irreversible; what can be undone is not confirmed but offered Undo. `toast()` reports a result below the top bar with at most one action (Undo, Retry); one shows at a time, a new one replacing the last. A screen offering Undo inline does not toast it too.
- **States**: `State` for empty, loading, paused, failed and offline, page or inline. Every non-ready state is visible, says what happened and what happens next, and offers at most one action. Nothing is blank or silent.
- **Forms**: `Field` (single or `multiline`), `SearchField`, `Segmented`, `Slider`, `FormGroup`, `FormRow` (leading icon or thumbnail, selection check), `Switch` (with description). `Table` for tabular data.
- **Composer**: `PromptBar` is always present where creation happens; focus or text shows its options floating above it, so expanding never moves content. Enter sends with a hardware keyboard.

## Media

- Every media box reserves its size from the item's dimensions before anything loads; nothing shifts.
- The thumbnail paints first on a tinted box; full resolution replaces it only once decoded. A swap keeps the old frame until the new one has decoded.
- `Stage` renders two slides either side of the current one, so neighbours decode before they arrive; `renderSlide` customises a slide. Removing or restoring items keeps the index on its own item. Video plays only while active, muted unless `sound`.
- `Tile` is the one pressable media tile (Grid, ThumbnailStrip, cards); `label` names what pressing does and `active` plays it at full resolution. `Grid`'s `reveal(index)` scrolls an item into view and returns its rect.
- `Viewer` grows from and shrinks back into its `origin` tile, hides its bars on tap and zooms images on pinch or double-tap; a pinch that lands on the media carries straight into the zoom, which then owns every touch until it settles back to fit. Its `panel` sits beside the media on desktop and phone landscape and below it on portrait phones (swipe up, or `showPanel()` through its `ref`); `title` replaces the position.
- Animate `transform`, `translate`, `scale`, `rotate` and `opacity` only (colour transitions on controls are allowed). `Grid` virtualises and re-renders only when the viewport crosses half-screen bands.

## Gestures

- Gestures ride native scrolling wherever possible: Pager, Stage, Sheet and Viewer dismissal are scroll-snap containers, so tracking, momentum and rubber-banding are the platform's.
- Free-form drag uses the scroll sensor (`useDragSensor`): an invisible, DPR-scaled scroll controller sampled up to 120 Hz on a `MessageChannel` loop phase-locked to frames, with a background smooth-scroller holding ProMotion at 120 Hz only while input or animation runs. Mouse and pen use coalesced pointer events.
- `SwipeCard` throws on the same sensor and captures only its own axis, so nothing behind it moves mid-throw. Inside a Pager space use `axis="y"` (up keeps, down passes); horizontal swipes on the card still reach the Pager. Buttons and arrow keys throw it too, `stamps` names each side, and taps pass through to the controls on the card.
- Pinch and pan zoom render on an `OffscreenCanvas` in a worker (`ZoomView`), optionally opening zoomed at a point and reporting its scale.
- `useKey` is the only keyboard shortcut API.
- Handlers write styles directly during gestures; React renders only on discrete changes (index, open, closed).
- Turn on the performance overlay (Settings › Prototype, the Kit page, or `?debug`) to read input Hz, frame rate, canvas rate and long tasks.

## Navigation & PWA

- Routes go through `navigate` and `back`; `useRoute` reads the path and query, so a section or record lives in the URL (`navigate(to, { replace: true })` for selection). Installed or framed, the app never pushes history; back is the app's own stack. The current space (`?space=`), an open record and the Gallery viewer item (`?item=`) live there too (`setParams`), so a reload resumes where you were; the installed app launching at its start URL resumes the last location on this device. First run opens on Imagine.
- The service worker loads pages from the network (the cached shell when offline or after 3 s), keeps hashed assets and media cache-first and leaves video to the network, so every load runs the newest build. It checks for a new build on start and on returning to the foreground and takes over at once; an open page swaps to it on its next navigation (not a query update), never mid-gesture or mid-edit. The previous build's shell stays cached so a running page can still load its chunks; a chunk that is gone anyway reloads the page once, and a page that still fails shows a failed State with Retry. The app is never blank.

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
