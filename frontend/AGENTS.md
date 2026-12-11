# Next Guidance

## UI Patterns

`next/` is the Solid 2 app that replaces `frontend/`, served at `/next/` until it takes over `/`. [Frontend UI Patterns](../frontend/AGENTS.md#ui-patterns) govern its behaviour, layout, labels, order, menus, dialogs, phones, layers, focus, generation and feedback rules: read them and follow them here, mapping Mantine's parts to the ones below. The Mantine-, React- and Motion-specific rules (stock Mantine, `theme/tokens.ts`, `useRemembered`, `usePhone()`, the spacing test) do not apply.

### Stack

- Solid 2 (`solid-js`, `@solidjs/web`) with `@solidjs/router` 2, `@tanstack/solid-query` and Tailwind 4. Kobalte gives behaviour and accessibility, `@heroui/styles` classes give the look. Add no other primitive or styling framework. Icons are `lucide`.
- `src/ui/` holds the shared controls, one component per job with no one-off variants, and never imports `src/features/`. A new control goes there only when a second screen needs it; screens consume it rather than restyling Kobalte or HeroUI.
- Tokens live in `theme/tokens.css`; screens use them, not literal colours, sizes, radii or durations. Animate transform and opacity only, through `theme/motion.ts`.
- The API client, event stream and types come from `studio-web`; never copy `types.gen.ts`. Account events patch the query cache.
- Persisted UI state uses `lib/persisted.ts`; a phone is `!desktop()` from `lib/viewport.ts`, not a width query in a component.
- The app is mounted under Vite's `base`: paths in code are router paths (`/images`), never prefixed with `/next`. Read the location from the router; use `import.meta.env.BASE_URL` only before the router exists.
- Lint enforces no polling, 300 lines per file and Solid's rules; `cd next && npm run check` runs it with `tsc`.

### Pages & History

- Script drags (deck cards, sheet handles) use `lib/drag.ts` on an element whose `touch-action` leaves them the axes they take; the pager stays native scroll-snap and the viewer stays PhotoSwipe's.
- Phones swipe between the header's pages through the native scroll-snap pager. A page or view whose content swipes sideways (Dream, gallery Review) calls `holdSwipes` while it shows; horizontal scrollers inside pages use `overscroll-x-contain`.
- On iOS, in Safari or installed, every route change replaces the history entry, so the edge swipe has nothing in Studio to go back into; elsewhere routes push and browser Back steps through pages, the viewer and narrowing. Studio's own Back and Close buttons navigate to their destination, never through history. This replaces the frontend's iOS edge-swipe rule.

### Tiles

- A tap on a gallery tile opens the viewer at once and nothing on a tile waits for a second tap, so a tile has no double-tap; liking there is the thumbs buttons. A phone hold opens the item menu after 400 ms.

### Dismissing

- Every sheet, modal and layer closes on a tap or click on its backdrop, which never reaches the page beneath. A backdrop needs `cursor-pointer` and its own native tap listener (`ui/backdrop.ts`), because iOS sends no click for a tap on a non-interactive element.

### Solid 2 Quirks

- Writes apply on flush: call `flush()` where you read right after a write.
- Signals written from virtualiser or other foreign callbacks need `{ ownedWrite: true }`.
- Kobalte's tab list swallows Escape.
- A throw in a computation without an `Errored` boundary halts reactivity (`[REACTIVITY_HALTED]` in the console), so a failing query is caught by a boundary or handled.
- Never destructure props; read them through `props`.
