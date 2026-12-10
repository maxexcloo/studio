# Frontend Guidance

## UI Patterns

Use Mantine for standard controls, forms, dialogs, menus, notifications and focus, checking APIs against the installed version ([index](https://mantine.dev/llms.txt)); only media tools such as masking, zoom, comparison and virtualised layouts are custom. Add no other primitive or styling framework. These rules recur across features; feature behaviour belongs to its code.

Use stock Mantine components with theme defaults; one component per job; no one-off variants. Custom parts stay only where Mantine can't do the job: gestures and layer order (`popupClicks`, `useSwipe`), the measured action bar, `TextBox`'s tools and phone editor, the Popover-or-Drawer `ChipPopup`, `@` mentions, drag ordering, scrolling segments and media layout.

### Code & Data

- `ui/` never imports `features/`. Server data comes from `studio-web` (`web/`); account events patch the query cache, so add an event handler in `web/` rather than invalidating or refetching from a screen.
- Lint and the build enforce no polling, 300 lines per file and the gzip entry budget (`web/scripts/budget.ts`); split files or lazy-load rather than raising them.
- `ui/icons.ts` gives each meaning one icon; plain glyphs (chevrons, checks, arrows, search, close) may come from `lucide-react` directly.
- Typing must not rerender unchanged media or history; shared provider commands keep their identity.
- Keep credentials and private account records out of browser storage and query caches. A generated password shows once, in the view that issued it; an MCP token shows only to its own account, hidden until Show.
- `useRemembered` keeps settled UI state per account, including every setting in an action menu, shared by every surface showing that menu. Never persist open popups, selection or search queries. Switching modes preserves unsent prompts, references and settings.
- Settings › Studio holds how Studio runs for everyone (a menu's remembered choice still wins for its person); You holds only what is about the person, never a per-account copy of a Studio-wide setting.

### Tokens & Themes

- `theme/tokens.ts` is the one token layer. Mantine's theme and the CSS variables its resolver writes carry it; `theme/global.css` adds only device-dependent tokens (safe areas, header height, phone spacing). Screens consume tokens, never literal colours, sizes, radii or durations. A new theme is one `themes` entry; a new Appearance knob is one `appearanceChoices` entry.
- The theme holds tokens and component defaults only, never app features. Prefer Mantine props and theme defaults to co-located CSS modules; add no global class rules or per-call values that restate a default (a per-call size may step down a tier).
- Reduced motion turns Motion off and reduced transparency makes glass solid, whatever the knobs say. Touch screens keep 44 px targets at every density.
- Chrome (header, toolbars, docks, viewer controls), small chip popups, popovers and tooltips are glass; menus, wide chip popups and centred dialogs take the solid raised surface, since blur under scrolling or animating content costs frames. Glass stays readable over media in both schemes.
- Motion uses the shared tokens and animates only transform and opacity: no layout jumps, flashes, blocked input or decorative hover movement. Page, tab and section navigation is immediate.

### Spacing & Alignment

- Spacing is the 4 px scale in `tokens.ts` (`3xs` 2 px for nudges, `2xs` 4, `xs` 8, `sm` 12, `md` 16, `lg` 20, `xl` 24); icons take `iconSizes`, thumbnails `thumbSizes`, corners the radius steps. `theme/spacing.test.ts` holds the most raw values each file outside `theme/` may keep; a change that adds one fails, and one that removes some lowers its count.
- A page, section or dialog has one left edge: headings, toolbars, rows and footers share its inset, and nested content indents by a scale step, never a nudge.
- Icons centre on the text beside them; a row's icon, label and actions align on one centre line.
- Bars (toolbars, action rows, dialog headers) are the bar height; list rows are at least the form height with the same block padding throughout a list. Touch raises both to 44 px.
- Repeated layouts (rows, section headers, toolbars, card bodies, dialog footers) come from one shared component, so a spacing fix lands once.

### Theme & Layout

- Each view has one filled primary action; other actions are secondary or subtle.
- Library and Settings use the route-backed modal with `WorkspaceSections`: sections mount on first visit, keep visited edits and fail inline. A section, group or action for an optional part (a plugin, studio-agent, cloud, several accounts) hides while Studio doesn't run it, never showing disabled or empty. On phones the modal title is the page's name alone and each section's heading is its picker, with the section's toolbar beside it on one row, held at the top as it scrolls.
- Embedded browsers share `BrowserFrame`: lists, search, view controls, Close and tap-to-top in the header; Back, Forward and Refresh in the bottom-left glass bar; content scrolls under the floating controls.
- One section heading and toolbar; group further parts with `SettingGroup` and headings, never accordions. Records are created and configured in popups. Dense records use compact `DataTable` rows, visual content uses cards, and phone tables fold secondary information into the main cell, keep its name and detail to one line each, and move identifiers and inline edits into the row menu.
- A short list within a Settings or Library section shows three rows, then Show More (N) expands it in place and Show Less collapses it (`PreviewList`, `DataTable`'s `preview`). Browsing lists with search, the gallery and chat history page or virtualise instead.
- A record's flags (AI, Failing, Default, Disabled) follow its name, outside its link, through `NameWithFlags`, never in their own column or line; status columns hold values. Filter options are columns, never flags, and a filter shows only where its choices would narrow the list.
- Setting rows: Switches apply immediately and optimistically, rolling back on failure; checkboxes select records or options; number fields commit on blur or Enter; free text, passwords and record edits use a dialog with Save, except Taste's Likes and Dislikes, which save as typed. Selects and segmented choices sit in `wide` rows (segmented ones `fullWidth`), taking the full row under the label on phones. Model choices use `ProfileSelect`. Row actions are plain compact buttons named by their verb, never a dropdown.
- Every dialog, sheet and chip popup ends with one right-aligned `DialogFooter`: secondaries, Cancel, then one filled primary (Done or Close alone when there is nothing to cancel). Adding content (Add, Upload) or restoring a default (Use Default) is the `leading` action at the left edge. The footer stays one row; on phones two or more secondaries fold into ⋯. An anchored chip popup whose only button would be Done has no footer and closes on outside click or Escape; phone sheets keep Done.
- A primary is its bare verb (Save, Compare, Create), adding a noun only where ambiguous. A record's toolbar action New X opens a dialog titled New X with Create; editing is Edit X with Save. Clearing a form is `ClearButton` ✕ just before the primary (the composer's Recent sits between Clear and Generate). Whole-list actions (Clear All, Retry All, Stop All) sit in the dialog header beside Close. Consequential actions sit in a final Danger Zone or row menu and confirm through `ConfirmDialog`, titled with the action, no question mark.
- A single-field dialog's title names the field; the field keeps its accessible name and description but no visible label.
- A segmented control or radio group picks exactly one choice, a Switch changes one setting, and toggle chips or MultiSelect combine options. All and Any are choices, not deselection.
- `EmptyState` is one short subdued line and at most the action that fills the view; `LoadingState` centres in the content with the shell mounted. Empty, loading and failure stay distinct. Loading disables a control rather than spinning or relabelling it; an item action whose work takes seconds also swaps its icon for a spinner and names the work (`working`). Popups and dialogs share a minimum height with empty text centred.

### Actions & Menus

- Search clears only its query; filters keep it. Every Library section's toolbar has search, even while empty: a field where there is room, otherwise an icon. Library and Settings Filter popovers show choices inline as `FilterChoices` chips, All first, sections A–Z.
- Named controls that open a picker or menu show a small ▾ (Animate ▾, Copy ▾), except the gallery's Filter and Import and ⋯. Icon-only controls have accessible names and tooltips.
- Menus run settings (segmented choices, switches, checked options), then choices, then after a divider the action that runs or leaves the menu. The usual action comes first, Delete last. An action's settings sit in its menu, not a dialog. Ambiguous options carry a one-line `description`, except in item action menus. A chosen option shows a check after its name in every list (`ChosenMark`).
- Order: Images, Videos, Text, with Cloud after Videos where it is their peer; sized choices small to large; other peers A–Z, except settings first, Like before Dislike, and Name A–Z, Name Z–A, Refresh, Custom… and Delete last. Settings and Library pages and groups sort A–Z, except You before Studio, Defaults (Images, Videos, Dream, Text), Taste (Likes, Dislikes, Use My Taste In, then what was learnt), About last with its usage statistics after its own groups, and Installed leading the view selector it defaults. Rows put settings before actions, with the Danger Zone last.
- Labels are the verb alone where the context names the target (Upscale, Clear), adding a word only where ambiguous (Stop Upscale, Edit in Composer). One action keeps one label everywhere. Clear and Reset become Undo until the text next changes. A menu item opening a dialog that asks for more ends in … (Rename…), but not Edit, confirmations or toolbar buttons.
- Item actions keep the same groups and order on tiles, context menus, the viewer and the selection bar: `MediaActions.tsx` owns availability, `itemActions.ts` labels, icons, groups and order; there is no ⋯ More. Context menus show Discover and Share in unlabelled sections. Desktop menus open options in side submenus on hover or keyboard; scrollable and phone menus move into options with Back.
- Assistant menus share `assistMenu`: settings, then templates in group submenus (General for ungrouped, groups A–Z), then suggestions as plain items, with Custom… and Refresh after the divider. An empty prompt offers only ideas. They open, apply, Undo and close the same on every surface, phone editor included.
- Action bars name Retry, Stop and menus on desktop and show the rest as icons; phones use icons with accessible names, except the phone viewer, which names them in a row of their own above its touch-sized icons. When a bar outgrows its row, names drop from the end, then phone controls narrow, then it wraps, never scrolls; only the phone gallery selection bar keeps one sideways-scrolling row.
- Animate's modifiers (at most three, ticked per account, listed before the themes) apply on top of the chosen theme and do nothing alone.
- Like (Studio's star) and Dislike (its hide) are the only ratings. They teach taste: Dislike hides an item with Undo and the Disliked filter shows it again, and Dislike ▾ (held in a deck) gives the reason, which Studio also reports. Dream and Gallery Review share the deck's Dislike, Like and third answer: Accept keeps a Dream result unrated, Skip leaves a gallery item unrated. D dislikes and F likes everywhere; a deck answers A for Accept and S for Skip. Comparisons have no rating of their own: picking a winner changes no rating, and Like and Dislike apply to the variants. Comparisons and sets support side selection, and the viewer's actions and Details follow the selected side.
- An action nothing available can run is greyed out, whole menu included, with no message saying why; the gallery selection bar instead shows only applicable actions. Real failures still report.
- A finished selection action ends the selection, keeping selected only the items it failed for; opening a menu does not. Gallery quick selects cover every matching result, provider quick selects only loaded matches.

### Layers, Focus & Phones

- Phones are screens below Mantine's `sm` plus short touch screens up to 1000 px wide held sideways; landscape iPads keep the tablet layout. Detect them only with `usePhone()`, `useSideways()` or the root's `data-phone`, never width queries, `visibleFrom` or `hiddenFrom`.
- Outside click and Escape close only the topmost layer; on phones the first outside tap is consumed. A closing layer stops counting while it fades. Escape keeps active text edits. Custom handlers defer to `layerAbove(owner)` and stackable dialogs use `closeWhenTop` (`ui/popupClicks.ts`).
- A trigger's tooltip is a `PopupTooltip` around `Popover.Target` or `Menu.Target`, so it keeps `aria-expanded` and hides while open. Select dropdowns nested in a Popover use `comboboxProps.withinPortal: false` and keep focus.
- `ChipPopup` anchors on desktop and becomes a full-screen sheet on phones where content needs room; small forms stay `floating`. Its heading is one row: title and count, any `SavedName` combobox with Save and ⋯, then compact subtle record actions. Choices apply as made.
- On phones, full-screen dialogs and sheets take the solid page surface and pin `DialogFooter` above the safe area, with one scroll owner per form; the page behind never shows or scrolls, even as the keyboard moves or iOS bounces. On touch screens popups and option lists open with the keyboard down; their search waits for a tap.
- Only the surface being typed into follows the visual viewport (`useKeyboard`), centred dialogs and the floating composer included; the rest stays still.
- Text fields use `TextBox`: one anchored tools menu, marked with the AI icon when it offers assistance; a single AI tool runs on click. Desktop edits in place and leaves Copy and Clear to the browser. A phone box only shows its text; tapping it opens one full-screen editor with Done and the tools menu, and a caller's `primary` (Send, Generate) beside Done. A dialog's main text field takes `fill`, so on phones it reaches down to the footer. Keep the starting text for Reset.
- Preserve drafts and focus through expansion. Staging a gallery draft uses `useOpenComposer`; a composer opened from a result returns to it on explicit close or successful generation.
- iOS edge history swipes are suppressed once, at the document, keeping native control touches and Back. The installed iOS app adds no history entries (`singleEntry.ts`), so only Studio's own Back goes back.
- Phone actions show names where icons are ambiguous. Dialogs and viewers keep focus trapping, Escape and return focus.
- Shortcuts are scoped to the active surface and never capture typing, composition or another overlay. Desktop Dream and viewer list their keys in `ShortcutsPopover`, which ? also opens. Right-click, the Menu key and Shift+F10 open the same context menu. Holds cancel on movement and their release opens nothing.

### Generation & Media

- Preserve exact profile and asset IDs, reference order, slot IDs and source lineage through edits and reordering, showing readable names rather than filenames. Show actual model and provider metadata; Studio picks workers, so there is no worker choice. Trigger words apply on submit without changing the typed prompt.
- Confirm before a preset replaces unsaved work. Assistant proposals replace text in place with a short summary of the change and Undo; suggestions need a choice and are prepared before the menu opens when the next surface is known.
- Report actual endpoint health, not configuration; a parked worker reads Stopped, an unexpectedly unavailable one fails.
- Stop requests cancellation, but accepted work stays visible until the provider confirms or results save. Clear Failed removes queue entries, not records.
- Decks, cards and judging views put the title and metadata in a fixed-height row above the media and side names below it, never over it.
- The viewer fills the viewport, keeps the current image until the next loads, stops at the first and last item, and on close reveals and focuses the current tile; hiding chrome gives its space to the media. `useVersions` alone groups versions. Display, thumbnails, sharing and downloads respect the saved original or upscale through `shownId`.
- Reserve media dimensions, virtualise large galleries, lazy-load images and never autoplay tile videos. Only Dream's top card plays, in step, sound on by default, with the viewer's mute choice remembered; a comparison plays audio from the selected side only. Retry silently when sound blocks autoplay, then offer Play. Release closed players and pause when the tab hides. Heavy tools load when opened. Paging keeps loaded results and retries on failure.

### Feedback

- Failed forms show their mutation error inline; other failures, background loads included (`useFailureBanner`), use the `MutationCache` default notification, never a second surface.
- Routine success shows where it happened (a saved row, a copy check, a `useFlash` label), never status text. Notifications serve failures, Undo and outcomes with nowhere else to show, as compact timed banners below the header that swipe sideways to dismiss. Generation submission and completion appear in their gallery or strip as soon as the queue reports them.
- Account groups own grants. Runtime definition edits keep conflict handling. Read back saved changes.
