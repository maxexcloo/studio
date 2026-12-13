# Frontend Guidance

## Stack

- Solid 2 (`solid-js`, `@solidjs/web`) with `@solidjs/router` 2, `@tanstack/solid-query` and Tailwind 4. Kobalte gives behaviour and accessibility, `@heroui/styles` classes give the look. Add no other primitive or styling framework. Icons are `lucide`. Only media tools such as masking, zoom, comparison and virtualised layouts are custom.
- `src/ui/` holds the shared controls, one component per job with no one-off variants, and never imports `src/features/`. A new control goes there only when a second screen needs it; screens consume it rather than restyling Kobalte or HeroUI.
- Server data comes from `src/api/` (the client and the generated `types.gen.ts`, never copied) and `src/data/` (query keys, options, mutations and the event sync over a query-core `QueryClient`). Account events patch the query cache, so add an event handler in `src/data/` rather than invalidating or refetching from a screen.
- `npm run check` lints `src/features` for Kobalte or HeroUI imports, raw controls (`<button>`, `<input>`), black or white, arbitrary values, `z-` and `duration-` literals and `!` overrides (`scripts/lint.js`), and `src/ui` for imports from `src/features`. The files listed under those rules in `.oxlintrc.json` predate them: take a file off once it complies and never add one; a needed exception is a commented `oxlint-disable-next-line`.
- Persisted UI state uses `lib/persisted.ts`; a phone is `!desktop()` from `lib/viewport.ts` (or the root's `data-phone`), never a width query in a component.
- Lint and the build enforce no polling, 300 lines per file, Solid's rules and the gzip entry budget (`scripts/budget.ts`); split files or lazy-load rather than raising them. `cd frontend && npm run check` runs lint with `tsc`, and `npm test` the unit tests.

### Solid 2 Quirks

- Writes apply on flush: call `flush()` where you read right after a write.
- Signals written from virtualiser or other foreign callbacks need `{ ownedWrite: true }`.
- Kobalte's tab list swallows Escape.
- A throw in a computation without an `Errored` boundary halts reactivity (`[REACTIVITY_HALTED]` in the console), so a failing query is caught by a boundary or handled.
- Never destructure props; read them through `props`.

## UI Patterns

These rules recur across features; feature behaviour belongs to its code.

### Code & Data

- Typing must not rerender unchanged media or history.
- Keep credentials and private account records out of browser storage and query caches. A generated password shows once, in the view that issued it; an MCP token shows only to its own account, hidden until Show.
- Persisted UI state is kept per account, including every setting in an action menu, shared by every surface showing that menu. Never persist open popups, selection or search queries. Switching modes preserves unsent prompts, references and settings.
- Settings › Studio holds how Studio runs for everyone (a menu's remembered choice still wins for its person); You holds only what is about the person, never a per-account copy of a Studio-wide setting.

### Tokens & Themes

- Tokens live in `theme/tokens.css`; screens consume them, never literal colours, sizes, radii or durations. Add no global class rules or per-call values that restate a default.
- Reduced motion turns motion off. Touch screens keep 44 px targets at every density and icons are 16 px with a mouse, 20 px on touch.
- Surfaces are solid and nothing blurs, which costs frames under scrolling or animating content: bars over media take `--color-chrome`, everything else the page, card or overlay surface; only the scrim and modal backdrop are translucent.
- Shape is one ladder: tiles 4, thumbnails 6, controls, fields, chips, tabs and menu rows 12, menus, popovers, cards, toasts and every bar 16, sheets, dialogs, the expanded dock and Layer 24. `rounded-full` is for lone round objects only (viewer Close, tile Like, avatars, badges, dots, switches); chips are not pills. Segmented controls and tab lists are control height with their segments 8 px less.
- The brand orange fills primary buttons, Generate, stars and progress.
- Motion goes through `theme/motion.ts` and animates only transform and opacity: no layout jumps, flashes, blocked input or decorative hover movement. Page, tab and section navigation is immediate.

### Spacing & Alignment

- Spacing follows the token scale. A page, section or dialog has one left edge: headings, toolbars, rows and footers share its inset, and nested content indents by a scale step, never a nudge.
- Controls nested in a rounded container are concentric: their radius is the container's less its inset, so inside a pill they are pills or circles. Buttons elsewhere take the field radius.
- Icons centre on the text beside them; a row's icon, label and actions align on one centre line.
- Bars (toolbars, action rows, dialog headers) are the bar height; list rows are at least the form height with the same block padding throughout a list. Touch raises both to 44 px.
- Repeated layouts (rows, section headers, toolbars, card bodies, dialog footers) come from one shared component, so a spacing fix lands once.

### Theme & Layout

- Each view has one filled primary action; other actions are secondary or subtle.
- Library and Settings are route-backed (`/library/:section`, `/settings/:section`): sections mount on first visit, keep visited edits and fail inline. A section, group or action for an optional part (a plugin, studio-agent, cloud, several accounts) hides while Studio doesn't run it, never showing disabled or empty. On phones the title is the page's name alone and each section's heading is its picker, with the section's toolbar beside it on one row where it fits (else on its own row), held at the top as it scrolls.
- Embedded browsers share one frame: lists, search, view controls, Close and tap-to-top in the header; Back, Forward and Refresh in the bottom-left bar; content scrolls under the floating controls.
- One section heading and toolbar; group further parts with headings, never accordions. Records are created and configured in popups. Dense records use compact table rows, visual content uses cards, and phone tables fold secondary information into the main cell, keep its name and detail to one line each, and move identifiers and inline edits into the row menu.
- A short list within a Settings or Library section shows three rows, then Show More (N) expands it in place and Show Less collapses it. Browsing lists with search, the gallery and chat history page or virtualise instead.
- A record's flags (AI, Failing, Default, Disabled) follow its name, outside its link, never in their own column or line; status columns hold values. Filter options are columns, never flags, and a filter shows only where its choices would narrow the list.
- Setting rows: switches apply immediately and optimistically, rolling back on failure; checkboxes select records or options; number fields commit on blur or Enter; free text, passwords and record edits use a dialog with Save, except Taste's Likes and Dislikes, which save as typed. Selects and segmented choices take the full row under the label on phones. Row actions are plain compact buttons named by their verb, never a dropdown.
- Every dialog and sheet or chip popup with actions ends with one right-aligned footer: secondaries, Cancel, then one filled primary (Close alone when there is nothing to cancel). Adding content (Add, Upload) or restoring a default (Use Default) is the leading action at the left edge. The footer stays one row; on phones two or more secondaries fold into ⋯. A popup that only offers choices has no footer: anchored it closes on outside click or Escape, and a phone sheet closes with its header ✕.
- A primary is its bare verb (Save, Compare, Create), adding a noun only where ambiguous. A record's toolbar action New X opens a dialog titled New X with Create; editing is Edit X with Save. Clearing a form is a ✕ just before the primary (the composer's Recent sits between Clear and Generate). Whole-list actions (Clear All, and the Queue's Retry All and Stop All) sit in the dialog header beside Close. Consequential actions sit in a final Danger Zone or row menu and confirm through `ui/confirm.tsx`, titled with the action, no question mark.
- A single-field dialog's title names the field; the field keeps its accessible name and description but no visible label.
- A segmented control or radio group picks exactly one choice, a switch changes one setting, and toggle chips or a multi-select combine options. All and Any are choices, not deselection.
- An empty state is one short subdued line and at most the action that fills the view, centred in the visible area; loading centres in the content with the shell mounted. Empty, loading and failure stay distinct. Loading disables a control rather than spinning or relabelling it; an item action whose work takes seconds also swaps its icon for a spinner and names the work. Popups and dialogs share a minimum height with empty text centred.

### Actions & Menus

- Search clears only its query; filters keep it. Every Library section's toolbar has search, even while empty: a field where there is room, otherwise an icon. Filters work one way in the gallery and Library: a Filters popup shows every filter with its choices in view, applied as picked with no footer, and active filters sit as chips under the toolbar, one tap each to remove, with Clear All. Chips show All first, sections A–Z.
- Named controls that open a picker or menu show a small ▾ (Animate ▾, Copy ▾), except the gallery's Filter and Import and ⋯. Icon-only controls have accessible names and tooltips.
- Menus run settings (segmented choices, switches, checked options), then choices, then after a divider the action that runs or leaves the menu. The usual action comes first, Delete last. An action's settings sit in its menu, not a dialog. Ambiguous options carry a one-line description, except in item action menus. A chosen option shows a check after its name in every list.
- Order: Images, Videos, Text, with Cloud after Videos where it is their peer; sized choices small to large; other peers, and menu items within each group, A–Z unless their order means something (sizes, durations, counts, time ranges, steps), except settings first, Like before Dislike, and Name A–Z, Name Z–A, Refresh, Custom… and Delete last. Settings and Library pages and groups sort A–Z, except You before Studio, Defaults (Images, Videos, Dream, Text), Taste (Likes, Dislikes, Use My Taste In, then what was learnt), About last with its usage statistics after its own groups, and Installed leading the view selector it defaults. Rows put settings before actions, with the Danger Zone last.
- Labels are the verb alone where the context names the target (Upscale, Clear), adding a word only where ambiguous (Stop Upscale, Edit in Composer). One action keeps one label everywhere. Clear and Reset become Undo until the text next changes. A menu item opening a dialog that asks for more ends in … (Rename…), but not Edit, confirmations or toolbar buttons.
- Item actions keep the same groups and order on tiles, context menus, the viewer and the selection bar, from one definition of their availability, labels, icons, groups and order; there is no ⋯ More, except the viewer's ⋯ for its overflow, whose items each carry an icon. Context menus show Discover and Share in unlabelled sections. Desktop menus open options in side submenus on hover or keyboard; scrollable and phone menus move into options with Back.
- Assistant menus share one shape: settings, then templates in group submenus (General for ungrouped, groups A–Z), then suggestions as plain items, with Custom… and Refresh after the divider. An empty prompt offers only ideas. They open, apply, Undo and close the same on every surface, phone editor included.
- Retry, Stop and Cancel for jobs live only in the Queue.
- Action bars name their menus where there is room and show the rest as icons; phones use icons with accessible names. The viewer's actions are one bar on every width; phones keep Animate, Edit, Recreate, Like and Dislike in it and fold the rest into ⋯. When a bar outgrows its row, names drop, then phone controls narrow, then it wraps, never scrolls; the phone gallery selection bar keeps Like, Dislike and Trash and folds the rest into ⋯.
- Animate's modifiers (at most three, ticked per account, listed before the themes) apply on top of the chosen theme and do nothing alone.
- Like (Studio's star) and Dislike (its hide) are the only ratings. They teach taste: Dislike hides an item with Undo and the Disliked filter shows it again, and Dislike ▾ (held in a deck) gives the reason, which Studio also reports. Dream and Gallery Review share the deck's Dislike, Like and third answer: Accept keeps a Dream result unrated, Skip leaves a gallery item unrated. D dislikes and F likes everywhere; a deck answers A for Accept and S for Skip. Comparisons have no rating of their own: picking a winner changes no rating, and Like and Dislike apply to the variants. Comparisons and sets support side selection, and the viewer's actions and Details follow the selected side.
- An action nothing available can run is greyed out, whole menu included, with no message saying why; the gallery selection bar instead shows only applicable actions. Real failures still report.
- A finished selection action ends the selection, keeping selected only the items it failed for; opening a menu does not. Gallery quick selects cover every matching result, provider quick selects only loaded matches.

### Layers, Focus & Phones

- Phones are narrow screens plus short touch screens up to 1000 px wide held sideways; landscape iPads keep the tablet layout.
- Outside click and Escape close only the topmost layer; on phones the first outside tap is consumed. A closing layer stops counting while it fades: overlays close at once and play their exit on their own nodes afterwards (`lib/leave.ts`), however they close. Escape keeps active text edits.
- A trigger's tooltip keeps the trigger's `aria-expanded` and hides while its popup is open. Selects nested in a popover keep focus.
- Chip popups anchor on desktop and become full-screen sheets on phones where content needs room; small forms stay floating. A chip popup's heading is one row: title and count, any saved-name picker with Save and ⋯, then compact subtle record actions. Choices apply as made.
- On phones, full-screen dialogs and sheets take the solid page surface and pin their footer above the safe area, with one scroll owner per form; the page behind never shows or scrolls, even as the keyboard moves or iOS bounces. On touch screens popups and option lists open with the keyboard down; their search waits for a tap.
- Only the surface being typed into follows the visual viewport, centred dialogs and the floating composer included; the rest stays still.
- Text fields offer one anchored tools menu, marked with the AI icon when it offers assistance; a single AI tool runs on click. Desktop edits in place and leaves Copy and Clear to the browser. A phone box only shows its text; tapping it opens one full-screen editor with Done and the tools menu, and the caller's primary (Send, Generate) beside Done. A dialog's main text field reaches down to the footer on phones. Keep the starting text for Reset.
- Preserve drafts and focus through expansion. A composer opened from a result returns to it on explicit close or successful generation.
- Phone actions show names where icons are ambiguous. Dialogs and viewers keep focus trapping, Escape and return focus.
- Shortcuts are scoped to the active surface and never capture typing, composition or another overlay. Desktop Dream and viewer list their keys in a shortcuts popover, which ? also opens. Right-click, the Menu key and Shift+F10 open the same context menu. Holds cancel on movement and their release opens nothing.

### Generation & Media

- Preserve exact profile and asset IDs, reference order, slot IDs and source lineage through edits and reordering, showing readable names rather than filenames. Show actual model and provider metadata; Studio picks workers, so there is no worker choice. Trigger words apply on submit without changing the typed prompt.
- Confirm before a preset replaces unsaved work. Assistant proposals replace text in place with a short summary of the change and Undo; suggestions need a choice and are prepared before the menu opens when the next surface is known.
- Report actual endpoint health, not configuration; a parked worker reads Stopped, an unexpectedly unavailable one fails.
- Stop requests cancellation, but accepted work stays visible until the provider confirms or results save. Clear Failed removes queue entries, not records.
- Text and actions over media sit in the media's corners, on one inset.
- Decks, cards and judging views put the title and metadata in a fixed-height row above the media and side names below it, never over it.
- The viewer fills the viewport, keeps the current image until the next loads, stops at the first and last item, and on close reveals and focuses the current tile; hiding chrome gives its space to the media. Display, thumbnails, sharing and downloads respect the saved original or upscale.
- Reserve media dimensions, virtualise large galleries, lazy-load images and never autoplay tile videos. Only Dream's top card plays, in step. Sound follows one mute choice per account, shared by the viewer, Dream and comparisons; a comparison plays audio from the selected side only. Retry silently when sound blocks autoplay, then offer Play. Release closed players and pause when the tab hides. Heavy tools load when opened. Paging keeps loaded results and retries on failure.

### Pages & History

- Script drags (deck cards, sheet handles) use `lib/drag.ts` on an element whose `touch-action` leaves them the axes they take; the pager stays native scroll-snap and the viewer stays PhotoSwipe's.
- Phones swipe between the header's pages through the native scroll-snap pager. A page or view whose content swipes sideways (Dream, gallery Review) calls `holdSwipes` while it shows. Apart from the pager, media paging and the viewer's thumbnail strip, one row scrolling within itself, nothing scrolls sideways on phones: bars wrap and lists fit.
- In the installed iOS app (standalone display mode) every route change replaces the history entry, so the edge swipe has nothing in Studio to go back into; elsewhere, Safari included, routes push and browser Back steps through pages, the viewer (paging within it replaces), narrowing and open sheets and dialogs, closing the top one first (`lib/back.ts`; route-backed ones are their route). Studio's own Back and Close buttons navigate to their destination, never through history.

### Tiles

- Tile overlays sit in the corners on `--tile-inset`: marks and the selection tick top-left, duration and ⋯ top-right, time bottom-left, Like and Dislike bottom-right.
- Unseen results off-screen raise `ui/new-pill.tsx` (N New ↑), which scrolls to them; the account's last-seen time advances when the newest results show at the top.
- A tap on a gallery tile opens the viewer at once and nothing on a tile waits for a second tap, so a tile has no double-tap; liking there is the thumbs buttons. A phone hold opens the item menu after 400 ms.

### Dismissing

- Every sheet, modal and layer closes on a tap or click on its backdrop, which never reaches the page beneath. A backdrop needs `cursor-pointer` and its own native tap listener (`ui/backdrop.ts`), because iOS sends no click for a tap on a non-interactive element.

### Feedback

- Failed forms show their mutation error inline; other failures, background loads included, use the query client's default notification, never a second surface.
- Routine success shows where it happened (a saved row, a copy check, a brief label), never status text. Notifications serve failures, Undo and outcomes with nowhere else to show, as compact timed banners on the overlay surface, below the header and page toolbar so they cover no control, that swipe sideways to dismiss. Submitted and running work shows in the Queue as soon as it reports it; the gallery shows finished work only.
- Account groups own grants. Runtime definition edits keep conflict handling. Read back saved changes.
