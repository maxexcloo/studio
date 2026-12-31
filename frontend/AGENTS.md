# Frontend Guidance

## Structure

- Check UI changes against the Owner's Rules in [`DESIGN.md`](DESIGN.md) first.
- Beside Solid 2, Tailwind 4, Kobalte and `lucide`, add no primitive or styling framework. Only custom media tools (masking, zoom, comparison, virtualised layouts) bypass `src/ui/`.
- `src/ui/` holds one component per job, added when two screens need it; `src/app/` what features share; `scripts/parts.ts` folders and doors, `scripts/lint.js` import order.
- Account events patch the query cache (`src/data/`, `features/*/events.ts`); screens never refetch or poll, except Administration's Models, Upkeep, Radiance and running Benchmarks.
- Use `lib/saved/persisted.ts` for saved UI state, `lib/screen/viewport.ts` not width media queries, `lib/scroll/document-scroll.ts` for phone scrolling.
- Tag device- and engine-independent browser specs `@shared`.
- After visibly changing the gallery, viewer, composer or Dream, copy those four from `mise run tour` into `docs/screenshots`.

## Solid 2

- Call `flush()` before reading a value just written.
- Browse changed screens under `npm run dev`, which throws where production doesn't:
  - Give a signal `{ ownedWrite: true }` only where a component, memo or effect's compute, or `onCleanup`, writes it.
  - In a ref, use `attached` (`lib/screen/ref.ts`) for cleanup, signals or effects.
  - An effect's callback returns its cleanup or nothing; `void` other calls.
  - A query's options never wait on another query: use `ready()` or `isSuccess`, and join data in a memo, not `select`. A component starting one from its props goes inside `<Show when={data}>`.
- Listings paged by scrolling read through `queries/client/observed.ts`.
- An uncaught throw outside `Errored` halts reactivity.
- Gestures hold 120 fps: one transform write per frame, layout read first, heavy mounts deferred.
- Hide pages and covered content without `inert` on a page or the shell, or `:has()` without a subject class: both restyle whole subtrees.

## State & Security

- Only admin views show file variants, model IDs, provider slugs, worker lanes, fleet or gateway metrics, raw provider errors or paths.
- Show nothing that needs an off plugin, neither greyed nor explained; only Administration › Plugins shows its switch and `required` settings.
- Typing never rerenders unchanged media or history.
- Keep credentials and private account records out of browser storage and query caches. Generated passwords show once; MCP tokens only to their own account, hidden until revealed.
- Persist UI state per account, never open popups, selection or searches. Switching output modes keeps unsent drafts.
- Settings never copies Studio-wide settings per account.
