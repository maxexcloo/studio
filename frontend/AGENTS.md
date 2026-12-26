# Frontend Guidance

## Stack & Structure

- Solid 2 (`solid-js`, `@solidjs/web`), `@solidjs/router` 2, `@tanstack/solid-query`, Tailwind 4, Kobalte for behaviour/accessibility, `src/theme/` for styling, and `lucide` icons. Add no other primitive or styling framework. Only custom media tools (masking, zoom, comparison, virtualised layouts) bypass `src/ui/`.
- `src/ui/` holds shared controls (one component per job, added when a second screen needs it) and never imports `src/features/`. Screens compose `src/ui/` and `src/theme/tokens.css` rather than restyling Kobalte directly.
- Server data flows through `src/api/` (`types.gen.ts` is generated, never hand-edited), `src/data/` (framework-free query keys, options and SSE cache sync) and `src/queries/` (Solid hooks and mutations). Account events patch the query cache — handle updates in `src/data/` rather than refetching or polling from screens.
- Use `lib/persisted.ts` for persisted UI state, `lib/viewport.ts` (`!desktop()` or `[data-phone]`) instead of width media queries in components, and `lib/document-scroll.ts` for phone window scrolling (`pane` utility for self-scrolling regions).
- `npm run check` runs `oxlint --deny-warnings` (`studio/keyed-derived-for`, `studio/icon-button-name`, no `setInterval` polling, `src/ui` vs `src/features` import boundaries, `studio/plugin-imports` (one plugin's screens never import another's) and a 600-line file cap) plus `tsc --noEmit`; `npm run build` enforces the gzip entry budget (`scripts/budget.ts`); `npm test` runs unit tests.

## Solid 2 Quirks

- Writes apply on flush: call `flush()` before reading immediately after a write.
- `npm run dev` throws for what a production build lets through, so browse a changed screen there:
  - Give a signal `{ ownedWrite: true }` only where it is written while a component, memo or effect's compute runs, or in `onCleanup`. Writes from events, observers, timers, refs, `onSettled` and an effect's callback don't need it.
  - A ref can't call `onCleanup` or make signals or effects: use `ref={attached((el) => …)}` (`lib/ref.ts`), called as the component builds.
  - An effect's callback returns its cleanup or nothing, so `void` a call that may return something else.
  - A query's options never wait on another query: read that one through `ready()` or behind its `isSuccess`, and join two queries' data in a memo, not in `select`. A component that starts one from its props goes inside `<Show when={data}>`.
- Solid Query's hooks hold updates to shared data until a fetch under way lands. Listings that page as they scroll read through `queries/observed.ts` instead.
- An uncaught throw in a computation without an `Errored` boundary halts reactivity (`[REACTIVITY_HALTED]`).
- Never destructure props; read through `props`.
- Key `<For>` over derived arrays (`keyed={(x) => x.id}` or `keyed={false}`) to avoid remounting every row.
- Keep gestures (swipes, drags, scrolling, pinch) at 120 fps: one transform/style write per frame, read layout before writing, defer heavy mounts until after the gesture or next paint.
- Hide pages and what a layer covers without restyling them: no `inert` on a page or the shell (it inherits, so the whole subtree restyles, and every hidden page again when shown), and no `:has()` without a subject class.

## State & Security

- Typing must not rerender unchanged media or history.
- Keep credentials and private account records out of browser storage and query caches. Generated passwords show once; MCP tokens show only to their own account and stay hidden until revealed.
- Persist UI state per account (including action menu settings shared across surfaces). Never persist open popups, selection or search queries. Switching output modes preserves unsent drafts.
- Administration (`/administration`, administrators only) holds Studio-wide settings and Library's records; Settings holds account-specific settings and records only (never per-account copies of Studio-wide settings). Both lists live in `features/settings/sections.ts`; `features/settings/moved.ts` redirects addresses that have gone.
- [`DESIGN.md`](DESIGN.md) holds the cross-app UI conventions and starts with the Owner's Rules, which every UI change is checked against first; code in `src/ui/` and `src/theme/tokens.css` is the source of truth for implementation details.
