# Frontend Guidance

## Stack & Structure

- Solid 2 (`solid-js`, `@solidjs/web`), `@solidjs/router` 2, `@tanstack/solid-query`, Tailwind 4, Kobalte for behaviour/accessibility, `@heroui/styles` + `src/theme/` for styling, and `lucide` icons. Add no other primitive or styling framework. Only custom media tools (masking, zoom, comparison, virtualised layouts) bypass `src/ui/`.
- `src/ui/` holds shared controls (one component per job, added when a second screen needs it) and never imports `src/features/`. Screens compose `src/ui/` and `src/theme/tokens.css` rather than restyling Kobalte or HeroUI.
- Server data flows through `src/api/` (`types.gen.ts` is generated, never hand-edited), `src/data/` (framework-free query keys, options, mutations and SSE cache sync) and `src/queries/` (Solid hooks). Account events patch the query cache — handle updates in `src/data/` rather than refetching or polling from screens.
- Use `lib/persisted.ts` for persisted UI state, `lib/viewport.ts` (`!desktop()` or `[data-phone]`) instead of width media queries in components, and `lib/document-scroll.ts` for phone window scrolling (`pane` utility for self-scrolling regions).
- `npm run check` runs `oxlint --deny-warnings` (including custom rules in `scripts/lint.js`, no `setInterval` polling and 300-line file cap) plus `tsc --noEmit`; `npm run build` enforces the gzip entry budget (`scripts/budget.ts`); `npm test` runs unit tests. Remove files from `.oxlintrc.json` overrides once compliant and never add new file overrides; use a commented `oxlint-disable-next-line` for justified exceptions.

## Solid 2 Quirks

- Writes apply on flush: call `flush()` before reading immediately after a write.
- Signals written from virtualiser or other foreign callbacks need `{ ownedWrite: true }`.
- Kobalte's tab list swallows Escape.
- An uncaught throw in a computation without an `Errored` boundary halts reactivity (`[REACTIVITY_HALTED]`).
- Never destructure props; read through `props`.
- Key `<For>` over derived arrays (`keyed={(x) => x.id}` or `keyed={false}`) to avoid remounting every row.
- Keep gestures (swipes, drags, scrolling, pinch) at 120 fps: one transform/style write per frame, read layout before writing, defer heavy mounts until after the gesture or next paint.

## State & Security

- Typing must not rerender unchanged media or history.
- Keep credentials and private account records out of browser storage and query caches. Generated passwords show once; MCP tokens show only to their own account and stay hidden until revealed.
- Persist UI state per account (including action menu settings shared across surfaces). Never persist open popups, selection or search queries. Switching output modes preserves unsent drafts.
- Settings › Studio holds Studio-wide settings; You holds account-specific settings only (never per-account copies of Studio-wide settings).
- [`DESIGN.md`](DESIGN.md) holds the cross-app UI conventions; code in `src/ui/` and `src/theme/tokens.css` is the source of truth for implementation details.
