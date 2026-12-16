# Frontend Guidance

## Stack

- Solid 2 (`solid-js`, `@solidjs/web`) with `@solidjs/router` 2, `@tanstack/solid-query` and Tailwind 4. Kobalte gives behaviour and accessibility; `@heroui/styles` and Studio's own classes in `theme/` give the look. Add no other primitive or styling framework. Icons are `lucide`. Only media tools such as masking, zoom, comparison and virtualised layouts are custom.
- `src/ui/` holds the shared controls, one component per job with no one-off variants, and never imports `src/features/`. A new control goes there only when a second screen needs it; screens consume it rather than restyling Kobalte or HeroUI.
- Server data comes from `src/api/` (the client and the generated `types.gen.ts`, never copied) and one data layer in two parts: `src/data/` (query keys, options, mutations and the event sync over a query-core `QueryClient`, free of Solid) and `src/queries/` (the Solid hooks screens call over it). Account events patch the query cache, so add an event handler in `src/data/` rather than invalidating or refetching from a screen.
- `npm run check` lints `src/features` for Kobalte or HeroUI imports, raw controls (`<button>`, `<input>`), black or white, arbitrary values, `z-` and `duration-` literals and `!` overrides (`scripts/lint.js`), and `src/ui` for imports from `src/features`. The files listed under those rules in `.oxlintrc.json` predate them: take a file off once it complies and never add one; a needed exception is a commented `oxlint-disable-next-line`.
- On phones a page that scrolls with the window, so iOS's status-bar tap reaches it, follows the contract in `lib/document-scroll.ts`; regions that scroll on their own use the `pane` utility.
- Persisted UI state uses `lib/persisted.ts`; a phone is `!desktop()` from `lib/viewport.ts` (or the root's `data-phone`), never a width query in a component.
- Lint and the build enforce no polling, 300 lines per file, Solid's rules and the gzip entry budget (`scripts/budget.ts`); split files or lazy-load rather than raising them. `cd frontend && npm run check` runs lint with `tsc`, and `npm test` the unit tests.

### Solid 2 Quirks

- Writes apply on flush: call `flush()` where you read right after a write.
- Signals written from virtualiser or other foreign callbacks need `{ ownedWrite: true }`.
- Kobalte's tab list swallows Escape.
- A throw in a computation without an `Errored` boundary halts reactivity (`[REACTIVITY_HALTED]` in the console), so a failing query is caught by a boundary or handled.
- Never destructure props; read them through `props`.
- Key any `<For>` over a derived array, by identity (`keyed={(x) => x.id}`) or by place (`keyed={false}`); otherwise each rebuild remounts every row. The `studio/keyed-derived-for` lint catches mapped lists.
- Gestures (swipes, drags, scrolling, pinch) hold 120 fps with no long task: move things with one transform or style write per frame, read layout before writing it, and mount or build anything heavy after the gesture ends or the next paint.

## Code & Data

- Typing must not rerender unchanged media or history.
- Keep credentials and private account records out of browser storage and query caches. A generated password shows once, in the view that issued it; an MCP token shows only to its own account, hidden until Show.
- Persisted UI state is kept per account, including every setting in an action menu, shared by every surface showing that menu. Never persist open popups, selection or search queries. Switching modes preserves unsent prompts, references and settings.
- Settings › Studio holds how Studio runs for everyone (a menu's remembered choice still wins for its person); You holds only what is about the person, never a per-account copy of a Studio-wide setting.

## Consistency

- Consistency lives in code: `src/ui`, `theme/tokens.css` and the lint. Feature work uses them as they are and never restyles or rebuilds a shared control.
- An inconsistency is fixed once, in the shared component or token, as its own change. Feature and bug-fix work leaves other screens alone and reports a drift it notices instead of fixing it.
- [`DESIGN.md`](DESIGN.md) records the interface decisions; read only the sections your change touches.
