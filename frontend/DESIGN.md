# Design

Cross-app interface conventions. Implementation details live in `src/ui/`, `src/theme/tokens.css` and `src/features/`; this file records only the shared rules that keep screens consistent.

## Owner's Rules

What the owner asks for again and again, one line each with an example. Check every change against these first; the sections after hold the detail, and #3896 the don'ts. A rule here wins over an older habit in the code.

### Labels & Text

- Labels are Title Case with `&`, and the shortest plain name: `Dream`, not `Dream Policy`; `Civitai`, not `Browse Civitai`.
- One name per thing and per action everywhere: `Iterate` never `Trails`, `Activity` never `Queue`, a job is stopped by `Stop`, never `Cancel`.
- A label, button, chip, tab or status stays on one line; where text must split, each line holds one thing (`Default` over the value it comes to).
- Nothing is said twice: no title over a dropdown that names the same thing, no model named twice in a row, no group name repeated on its rows.
- `Default` and `Automatic` show what they come to: `Automatic · Flux 2`, never `Not Set`, and bare only while it depends on the work at hand.
- Menu subtitles and hints are one short line, only where the label doesn't explain itself; hints for a field go in its placeholder.
- A time beside a title is the title's size, faded, and apart from any icon.
- No raw text on everyday screens: models by name, never an ID, slug, path, provider or raw error (`Flux 2`, not `flux-2-dev`).

### Menus & Pickers

- Groups, sections and options go A–Z unless an order is natural (sizes small to large, `Images`, `Videos`, `Text`); the default group comes first.
- Special choices end a list after a divider: `Original Model`, then `Choose…`; `Custom…` last. A list without `Original Model` (Upscale) ends with `Choose…` undivided.
- No menu, submenu, group or extra level for a single item: the lone action is its own button (a lone choice or place keeps its menu).
- A few actions are action-bar buttons, not a menu; a desktop menu that fits shows flat, without scrolling.
- The chosen option carries a check after its name, everywhere.
- The same picker everywhere for the same choice: one model picker with the same family headings, one Filters panel.
- Menus hold no filler icon space, no dividers inside a group, no headings for small groups and no dropdown arrow on `⋯` or icon action buttons.
- On desktop `Animate`, `Edit`, `Recreate` and `Upscale` show their name and a small dropdown arrow in every action bar (viewer, selection, Dream, Review, Chat's results); `Like`, `Dislike` and `⋯` stay icons, and a phone's bar is icons only. The viewer of Browse's sources names every action beside its icon on desktop (`Import`, `Reference`, `Save`), with no Comments action: comments show in Details.
- Browse's item menus share one shape: `Import` (`Show in Gallery` once imported); `Select`; `Reference` and `Save to Collection`; `Animate`, `Recreate` and `Use Prompt`; where it leads (Reddit's `Go To`); then the rest.
- Saving is one control: a bookmark that saves at once on a tile or in a viewer, and one `Save to Collection` in a menu, holding `Saved`, each collection and `New Collection…`. Reddit and Civitai both say Collection.
- Entering Select or choosing the first item never changes a bar's height: a selection bar is as tall as the bar it replaces.
- Browse's Details follow the main viewer's order: description, tags and creator (Reddit: flair, author and post text) first, then prompt and generation, version and models, file, stats, and comments under their heading. Their actions (`Use Prompt`, `Install`, `Save`) stay pinned under the panel while the info scrolls.
- A control that switches what is shown (the viewer's strip, its Upscales) names or shows the current choice with a small dropdown arrow, never a highlight alone.

### Toolbars, Sort & Filters

- One order app-wide: what the page is, search, `Sort`, `Filters`, Zoom, a gap, then `Select`, actions and `New X` last.
- `Sort`, `Filters` and other obvious controls are icon-only with a tooltip, never text beside the icon (Usage's Sort is the icon). The one exception is Browse's sources (Reddit, Civitai), whose Sort is its current choice as text, without an icon (`Hot`, `Top · This Week`).
- Browse's sources keep their own order: Filters on the left with the place and search; on the right the sort as text first, then Zoom, View and the tools, and `Select` always last. A phone's bar runs Filters, the sort, the rest, then `Select`.
- Sort is its own control, never inside Filters or View; a name sort offers `Name A–Z` and `Name Z–A`.
- `Use Default` always shows in a Filters panel, greyed at the default; no badge on Filters at its default.
- Every Library section has search and the same controls as its siblings.

### Layout & Space

- Use the space: a desktop dialog grows wide before tall, containers fit their content and nothing leaves a large empty box.
- Save vertical space: one row instead of two, an action in line with its heading or row, on the right.
- No needless borders, boxes or cards around media, empty states or lone rows, and no double titles.
- Like things match in size, radius and spacing; nothing round sits on square media, and nothing is cut off or misaligned.
- Nothing jumps, flickers or resizes on load, on a click, when text changes or when new items arrive.
- Dense figures go in a table, and it is plain which control a table belongs to.

### Settings & Admin

- Every setting has one home; model defaults live in the Models sections, and other screens link there.
- Fewer settings: one control per thing, a dropdown where the choices are known, none added for its own sake.
- You holds only an account's own choices; Studio-wide ones are Admin.
- Nothing shows for a plugin that is off: no control, row, menu item or hint, neither greyed nor explained.
- What the model or context can't do is hidden, never explained (`Negative Prompt` goes; its text stays in the draft).
- Admin and fleet internals stay in Admin: file variants, model IDs, workers, quota counters.
- Short lists show three rows, then `Show More (N)`; Activity's jobs always sit under a heading.

### Actions, Hover & Navigation

- The same item offers the same actions, icons and order on every surface: tile, menu, viewer, selection bar, Civitai and Reddit.
- Item actions start `Animate`, `Edit`, `Recreate` and end with `Delete`; `New X` and the main action are right-most.
- Every action whose icon isn't obvious has a tooltip, on every icon button app-wide.
- Icon and plain buttons are highlighted only under the pointer, with focus or a press: a fill stays only on a toggle that is on (`Select`) and on a trigger while its menu is open, never for a changed `Sort` or `Filters`, whose badge says so.
- What shows on hover stays while it is pressed or its menu is open, and nothing depends on hover on touch.
- Back always returns to where you were: closing the viewer lands on its item, leaving Civitai or Reddit on the same page and place.
- One menu or layer closes at a time; an outside tap closes it without passing through.
- Ratings are thumbs up and down everywhere, and update at once on every surface.

### Components & Phones

- Standard components before custom ones: `src/ui/` and Kobalte, no one-off layout, CSS or reinvented list where a shared one does the job.
- One component per job, reused: one viewer (cut down for previews), one set of video controls, one comparison view, one Details.
- Sub-apps (Chat, Civitai, Reddit) follow Studio's own patterns, with nothing that feels like a frame.
- One UI for phone and desktop that looks right on both; phones run edge to edge, with bars and the composer at the foot.
- No sideways scrolling (but for the exceptions under Layers, Focus & Phones), page zoom or swipe-back on phones, and a screen fits without scrolling where it can.
- Gestures and scrolling stay smooth, at 120 frames a second where the device allows.

### Feedback & Media

- Notices are rare: errors, `Undo` and what has nowhere else to confirm; no `Done`, `Cleared` or `Up to Date`.
- A click always shows something happened, in place (the row's state changes; an Upkeep run says what it found).
- Empty and loading states are one short Title Case line, centred both ways (`No Projects`), with no box or button.
- Errors are short and prevented where possible; failed work retries and switches model by itself, shown only in Activity.
- Media is as large as it can be, between the bars and never covered or cropped; opening it is instant.
- Motion is quick and subtle: whatever opens also closes with motion, never slowly.
- A video stops when you leave it, and its controls are the same in the viewer and Dream.

### How to Work

- When one inconsistency is reported, sweep the whole app for the same pattern and fix every case.
- Look at each change in the running app on phone and desktop before merging; specs alone are not enough.
- Keep it simple: no hacks, special cases or behaviour changes nobody asked for, and no regression without a reason.
- Add a rule here when the owner states one, and a cheap check where it can be tested (`e2e/rules.spec.ts`, `src/rules.test.ts`).

## Tokens, Surfaces & Motion

- Consume semantic tokens from `src/theme/tokens.css` (never literal colours, sizes, radii, z-indexes or durations).
- Translucent surfaces (the top bar, page toolbars, composer dock, popovers and menus) use `--surface-translucent` / `--overlay-translucent` with a frosted backdrop (`--blur-surface`, saturated). Sheets, dialogs and layers are solid `--overlay`, as blurring that much of the screen drops frames on iOS. The device's Reduce Transparency makes the translucent surfaces solid too. Bars over media use `--color-chrome`; scrims and modal backdrops are translucent. Two elevation tiers: `--raised-shadow` (bars, composer, banners) and `--overlay-shadow` (menus, popovers, dialogs).
- Concentric radii: controls inside a rounded container take the container's radius minus its inset (`.nest`). `rounded-full` is for standalone round elements only (Like/Dislike pills, avatars, badges, dots, switches), never chips.
- Touch targets stay at least 44 px at every density. Filled controls stay compact on touch screens (buttons, selects and toggle chips 36 px; small buttons, segments and chips that act 32 px) and their tap target reaches past them to 44 px (`touch-target`), so rows of them sit 8 px apart, 12 px for the 32 px ones, rather than stacking 44 px slabs. Rows, fields, bare icons and the top bar's cells are 44 px themselves. Icons are 16 px with mouse and 20 px on touch. Reduced motion, or `Animations` set to `Off` in Appearance, disables animations, but for the loading spinner, which slows; `Fast` halves them.
- Pressing a control shades it at once and never moves or shrinks it.
- Windows High Contrast (`forced-colors`) is handled once in `src/theme/overrides.css`: system-colour edges for controls and surfaces, and the system highlight for what is on, chosen or current. Only colour swatches opt out (`forced-color-adjust-none`).
- Motion goes through `src/theme/motion.ts` and is short and subtle (a fade, at most a few pixels or a 2% scale) and animates only `transform` and `opacity`, but for a tab indicator's width, the composer's corners the Activity ring's fill and the height of a `<details>` body, what Show More reveals (`.expand`) and an Iterate step's prompt (`interpolate-size`). Whatever opens also closes with motion, about 120–180 ms in and a little faster out, never over 200 ms: popups, dialogs, sheets, layers and full-screen views fade out, the viewer zooms back to its tile (or fades), and what Solid unmounts at once, such as the selection bar, fades out as a copy (`fadeOutCopy`). Reuse `animate-step-in` for what newly arrives (never history mounting on scroll), `animate-view-enter` for a view taking another's place (`fadeIn` where it stays mounted) and `ui/generating-preview.tsx` for a picture still being made. Selecting a page, tab or section shows it at once, settling in as it does; on touch screens a sideways swipe or a tap on a tab slides the page, the one beside it and the tab indicator along (`features/shell/page-swipe.ts`), as Chat's list and thread slide on phones. They follow the finger, then settle on a spring (`lib/strip.ts`) a finger can catch, with a gap and a hairline between pages. The screen's edges, sideways scrollers, fields, overlays and anything that drags itself keep their own gestures.
- Typography uses self-hosted Mona Sans: wordmark 112% width, page titles 118% bold (`.page-title`), body 100%.
- `Density` sets `--spacing` (gaps, padding, rows and gallery tile gaps) and `Size` the root font size (text and controls) on every device; the top bar's controls stay fixed and touch fields never drop below 16 px.

## Layout, Toolbars & Forms

- Labels are Title Case with `&`: articles, conjunctions and prepositions of three letters or fewer stay lower case inside a label (`Save to List`, `Recreate in Composer`) and longer ones are capitalised (`Remove From Saved`, `Made With This`). One thing keeps one word everywhere: a job is `Waiting`, then `Stopped` by `Stop` (never Queued or Cancelled; `Cancel` only closes a dialog), a cap is a `Limit`, and every `⋯` button is named `More`, or `More for X` on a row.
- One filled primary action per view, named by its bare verb (`Save`, `Create`, `Compare`); add a noun only when ambiguous. Consequential actions sit in a Danger Zone or row menu and confirm via `ui/confirm.tsx` (no question mark in the title).
- Optional features (plugins, `studio-agent`, cloud, multi-user) hide completely when inactive, neither greyed, empty nor with a note that they need the plugin: gate a control with `hasPlugin`, and a setting by its `needs` tag.
- Controls for what the chosen model or context can't do (references, negative prompt, seed, LoRAs, voice and the like) hide rather than explaining why; what the draft already holds stays in it, unsent, for a model that can. Limits within a feature show only as compact counts.
- Every toolbar keeps one order (`ui/toolbar.tsx`): on the left, what the page or section is (the gallery's View menu), then search (a field, or on phones an icon that opens it over the row with `Cancel`), `Sort`, `Filters` and Zoom or View; after a gap on the right, `Select`, then the screen's actions and `New X` last. A few actions are each an icon button named by its tooltip (`Duplicates`, `Export LoRAs`, `Check for Updates`, as `ui/menu.tsx` `ItemButtons`), only those the tab has; more share one menu (the gallery's `Import`). Rows without room for the gap (Chat's and Iterate's lists, pickers) keep the same order. Settings has no toolbar, but a data page (Usage, Performance, Accounts) starts with one row of controls (`ui/group.tsx` `PageControls`): its period, account and other filters, then `Sort`, with `Refresh` at the end only where the data isn't live. In any bar or row of controls, `Sort`, `Filters`, `Refresh`, `More`, Zoom, View, Close and copying a value shown beside it are each an icon alone, named by its tooltip; `Search` is a field, or an icon on a phone's toolbar; `New X` shows its name, except beside the search of Chat's and Iterate's lists, which have no room; `Edit` and `Copy` as a row's own action are the bare verb. It wraps on phones.
- Civitai and Reddit open over the current page in one shared frame (`features/browse/frame.tsx`): a header of two lines at most, holding Studio's mark (which switches between Studio, Civitai and Reddit), search and `Back to Studio`, then the tabs or place. The controls end the second line on desktop and float in a bar at the foot on phones, where the selection bar takes their place. Both open as a feed. Each has its own address (`/browse/reddit/r/pics/top?t=week`, `/browse/civitai/models/123`) naming the place or tab, its sort and search, and the post, model, image or video open, so a reload, a link or the address bar lands on the same view. Leaving returns to the same page and place.
- Group subsections with headings, never accordions. Short inline lists show 3 rows with `Show More (N)` / `Show Less` (sessions show the 3 most recent). An action on the rows a list shows (`Sign Out Others`, `Clear All`, `New X`, Taste's `Refresh`) ends its last row, right of `Show More`. A group's heading holds no buttons, switches or filters, only what describes the list (a count, a note) and the `⋯` menu of what it names: filters go in the page's controls (the one exception: where a switch chooses which of one group's lists shows, as Workers' `Running & Waiting` / `Failed & Stopped`, it is that group's heading, with Refresh at its row's end, `Group` `head`), and an action that isn't about a list's rows is a row of its own, named for it with a button of its bare verb (`Catch Up` · `Run`), destructive ones last in a `Danger Zone`. No loose button rows end a page. Flags (`Default`, `Disabled`, `Uncensored`, `Pinned`, `Available`) follow record names inline rather than taking their own column.
- Lists of jobs (Activity, Settings › Workers) hold every job in a group under a heading, even a single one, so no row sits loose: a run under what it is, and a job of its own under who asked for it (`Composer`, `Iterate`, `Chat`, `MCP`, `Dream`).
- Every setting has one home in Settings, grouped by topic, and model choices live only in the two Models sections (You › Models for the account's, Admin › Models for Studio's). Elsewhere a setting shows only as its effective value, read-only with a link to its home; per-item overrides (one chat's model, one Dream project's style) and quick controls for the current draft are not settings. An unset setting shows what Studio uses in its place, never `Not Set`: an inherited choice (`Automatic`, `Default` and the like) names what it comes to after a middle dot (`Automatic · Flux 2`, `Default · 30 Seconds`), alone only while that depends on the work at hand, and `None` where nothing stands in.
- Every control says what it does: a setting row carries a one-line `hint`, a named option or a menu row whose label doesn't say what happens a one-line `description`, and a button without text, or with a bare verb outside a dialog's footer, a tooltip (`label` or `title`), which is its name and, where a shortcut presses it and doesn't just open its menu, the key after it (`Like (F)`, from `Button` `keys`), unless it sits in a row whose hint already explains it. Self-evident rows (`Delete`, `Rename…`, `Copy Link`) and model names take none. Explanations are sentence case, in the third person (`Returns…`, `Frees…`) unless they tell the reader what to do (`Leave blank to clear.`), and end with a full stop (a bare value such as `Default`, a count or a name doesn't), say what happens and when to use it, and never say why something is unavailable. A `description` is two to five words and at most 32 characters (`Saves this view.`, `One tile per chat.`), so it shows whole in a phone's menu, and one that only restates its label is dropped.
- Setting controls: switches apply immediately and optimistically (rolling back on failure); number fields commit on blur/Enter; free text, passwords and record edits use a dialog with `Save` (except Taste's Likes/Dislikes).
- Dialogs and sheets with actions end with one footer row: `Cancel` then one filled primary on the right (or `Done` or `Close` alone), and any other action (`Use Default`, `Remove`, `Report Only`) on the left (`DialogFooter` `leading`). Choice-only popups have no footer. Single-field dialogs use the title as the field label. A dialog that ticks several choices (`chooseMany`) lists them as a picker does, under their headings with a check after each one ticked, and holds `Select All` in its title row, which reads `Select None` once all are ticked; each heading over two or more choices ends in its own `Select All` for that section.
- Figures show as labelled values, never as one line joined by dots (`ui/stat-table.tsx`): a table with a header row naming each column over its unit, figures right-aligned, sortable by a column where cheap; one too wide for its card scrolls sideways within it, the names staying put. Models show by name, and a zero or unmeasured figure is left out, as is a row of nothing but zeros. A record row's one detail line (`RecordRow` `meta`) describes it and may join its parts with middle dots; a few figures outside a table use the same labelled values (`Stats`).
- Empty, loading and error states stay distinct: an empty state is one short Title Case line, centred both ways, with no second line, button or full stop (`No Projects`; `No Matches` for a search or filters that find nothing), never boxed in an empty card (`Group` `empty`); a failure is a short sentence with `Try Again`; loading fades in after 150 ms; submitting disables controls rather than relabelling them.

## Actions, Menus & Ratings

- Menus group rows logically, each group after a divider and A–Z within it: settings and choices, then what the item makes or opens, then organising it, then copying, exporting and help, with `Delete` and destructive actions last in their own group. Scales keep their natural order. Dividers go only between groups, never inside one; a row without an icon keeps no room for one, and a lone icon in a group is dropped. A menu never holds one action: its trigger becomes that action's own button, with its icon and its name as the tooltip (`ui/menu.tsx` `loneAction`); a lone choice or place to put something (a list, a feed) keeps its menu. Show a check after the active option; open dialog items end with `…` (except `Edit`, confirmations and toolbar buttons).
- A check, checkbox or selection tick on a text row, chip or button follows its label, before a hint or count and otherwise at the row's end (as in menus); only ticks over media sit in tile corners.
- Actions and single choices (Sort, View, composer chips) close their menu; toggles (`toggle` rows) keep it open, as do choices worth previewing (colour scheme, theme) or set before an action below (`choice` submenus).
- Peer ordering: `Images`, `Videos`, `Text` (with `Cloud` after `Videos`), sized options small-to-large, other peers A–Z unless semantically ordered (`Like` before `Dislike`; `Settings`: `You`, `Admin`, then `About` and `Keyboard Shortcuts`). Sections, filter groups and picker groups also go A–Z by their shown label, and every model list or menu, context and action menus included, heads its models by family, even a lone one (A–Z, then `Other` and `Cloud`, as `ui/menu-items.ts` `byFamily`); a model menu ends, after a divider, with `Original Model` then `Choose…`, which lists them in the same order with `Original Model` in its own group.
- Item actions share one definition of availability, labels, icons, groups and order across tiles, context menus, the viewer and the selection bar (built from `ui/action-bar.tsx`). Desktop opens submenus to the side; phone/scrollable menus drill in with `Back`.
- Ratings are `Like` (thumbs up) and `Dislike` (hide). `Dislike` hides immediately without a toast, offering `Undo Dislike` (or `Undo` for bulk selection). Shortcuts: `D` dislikes, `F` likes everywhere; decks add `A` (Accept) and `S` (Skip), and the viewer adds `A` on a Dream discard, where `Accept` takes `Dislike`'s place.
- A sort by name or title always offers both A–Z and Z–A (`Name A–Z`, `Name Z–A`), A–Z first. A Sort menu's first group holds its default (`SortMenu` `fallback`), and it lists only the sorts people use.
- Every Filters button opens one panel (`ui/filter-popup.tsx` `FilterPopup`, also inside picker popups): a titled section of chips per filter, A–Z, a single choice starting with `Any` unless one is always chosen; segmented controls stay in toolbars, never in menus. Sort is never inside Filters: a list with both has separate Sort and Filters buttons. A Sort menu has no `Use Default`; every Filters panel holds it in its title row, always there and greyed while nothing differs from the default; it stands in for any Clear, Reset or Clear All.
- Unavailable actions grey out in menus; the gallery selection bar shows only applicable actions. Finishing a selection action clears selection except for failed items.

## Layers, Focus & Phones

- Phones are narrow viewports plus short touch screens up to 1000 px wide in landscape (`lib/viewport.ts`); landscape iPads keep tablet layout.
- Escape and outside tap/click close only the topmost layer (first outside tap consumed on phones; Escape preserves active text edits). Every backdrop uses `cursor-pointer` and `ui/backdrop.ts` for iOS tap handling. Overlays manage focus, Escape and Back via `ui/overlay.ts` and `lib/back.ts`.
- Close and exit buttons keep one side by what they close. What opens over the page (dialogs, sheets, layers, the viewer and other full-screen views) closes with `×` at the top right, ending its header. A mode's bar (the selection bar) leads with `×` on the left, before its count, so the actions on its right never sit beside it. Phones swipe down or go back from the viewer instead.
- On desktop, chip popups anchor to their trigger and large views open as centred dialogs (no side sheets). On phones, full-screen sheets use the solid page surface, pin their footer above the safe area, keep the keyboard down on open, and move only the actively edited surface with the visual viewport.
- Composer chips keep one order in every mode, leaving out what a mode lacks: Model, LoRA, References, Size, Count, AI Tools, Settings, Compare. Composer chip popups have no heading unless their setting has a default: then the title row holds `Use Default`, always there and greyed while the setting is its default (`PickerChip` `useDefault`). A plain list of choices that includes the default (Length) marks that row `Default` instead and has no heading. Groups get labels only when there are several; a free entry follows the list after a divider, labelled by its placeholder (`ui/picker-chip.tsx` `CHOICES` insets the list).
- Popups and sheets pin their header and footer around one scrolling body. A sheet drags closed from its header only, so its body always scrolls natively. Pickers with something chosen (LoRAs, references, Compare) are wide and of fixed height on desktop, the choices and what is chosen scrolling side by side (LoRAs and Compare's LoRAs halve the width); phones show one at a time, starting on the choices when nothing is chosen. A picker tile's tick shows once it is picked or hovered, and always on a touch screen.
- No sideways scrolling on phones except media paging, the viewer thumbnail strip, chat code/formula blocks and a table too wide for its card.
- Whatever takes you out of where you are returns there (`lib/back.ts`): Back, a phone's back gesture and the layer's own Close or Back all return to the place it was opened from, with its scroll, filters and selection as left. Each dialog, sheet and full-screen layer takes one history entry, on desktop too, so Back closes exactly one and closing it any other way takes the entry back; menus, popups and modes take none on desktop, leaving Forward alone. A link out of a layer steps off its entry first, so its page lies straight beneath the new one, and a layer marked `reopens` (Activity, Dream's Details and Discards, Civitai and Reddit) opens again on the way back. A gallery narrowed from elsewhere (`openNarrowed`, or a link's address) shares that navigation's entry, and stepping back past it drops the narrowing. A close built on `leave` steps back when Studio opened the place and swaps a linked one for its home. The router never scrolls: each page keeps its own place. What a screen that unmounts must find again (Library's searches, a layer section's scroll) rides its history entry (`lib/entry.ts`), so a fresh visit starts clean. A phone's drilled-in submenu takes an entry of its own. An action that opens another place leaves the selection it acted on. On iOS a gallery narrowed from elsewhere leads its chips with `Back`.
- On iOS and iPadOS, in Safari or installed, route changes replace history so the edge swipe doesn't trap users; its one entry carries the trail of places left, which Close steps back along. In other browsers, routes push and Back unwinds overlays before pages.
- Shortcuts scope to the active surface and never capture typing, IME composition or background layers.

## Media, Tiles & Feedback

- Reserve media dimensions, virtualise large galleries, lazy-load images, and never autoplay tile videos (only Dream's top card plays). Share one mute setting per account across viewer, Dream and comparisons; release closed players. A video plays only while seen: at least half in view on a visible tab, with no viewer, dialog, sheet, screen or other page over it; it pauses otherwise and plays on when seen again (`lib/seen.ts`, which `ui/video-controls.tsx` `usePlayback` and `playWhileSeen` apply, so a new video takes one of them). A video's controls are one component everywhere (`ui/video-controls.tsx`): a thin progress bar along the media's foot to seek by, with round Mute and Play buttons over the media, bottom right, in Dream too, whose card holds Full Screen top right. Compare's sides are the one exception: they loop without controls, and each side's actions hold Mute.
- A tile that stands for a folded run or chat (View › Runs, View › Chats) deals it out on a tap or click instead of opening the viewer (a comparison's tile opens the comparison), and a mouse moved along its lower edge skims its items.
- Gallery tiles open the viewer on single tap (no double-tap; phone hold after 400 ms opens the item menu; no hover states on touch). Every gallery tile, whatever its kind, keeps the same corners on `--tile-inset`: info pills top left (a clip's length, then the time, then the origin icon, then a folded run's item count, shown on phones too, each its own pill; a folded run, chat or comparison is a pile, the edges of two cards showing below its tile), `⋯` top right, Like and Dislike bottom right with a sound's Play above them, and the caption bottom left. On desktop the pills, `⋯`, Like and Dislike always show and the caption shows on hover or focus unless `Tile Captions` pins it; a phone tile stays quiet, with only a clip's length, a given verdict, its badge and a pinned caption (a sound always keeps its caption there, having no hover).
- On phones, pure picture grids (the gallery and its views, Iterate's steps, and Civitai's and Reddit's bare grids) run edge to edge as even squares without gaps, corners or hairlines, and show selection as a tick over a dimmed picture (`Ring` `flat`). Anything else that meets a phone's screen edge (Dream's card, Civitai's and Reddit's cards) is square there; only inset elements keep their corners.
- Form mutation failures display inline; all other errors surface once through the query client's default notification.
- Notifications appear one at a time, reserved for errors, `Undo` and actions with nowhere else to confirm (`ui/notice-slot.tsx`), in sentence case with names as written (`Removed from Saved`). On desktop each is a snackbar in the bottom right corner, over whatever is open, with its action and Dismiss (`Toaster`); nothing there is an inline bar that pushes the page down, and a prompt that stays, as an update ready to load, stacks in the same corner. On phones it takes the topmost header's title for a moment rather than floating over content, and the update prompt is a bar under the top bar. The one notice that floats on both is the new-arrivals pill below. Routine success confirms in place: a button at work shows `pending` (a spinner, and no more presses) and what it found replaces its row's hint, any list behind Show More.
- Something new arriving (results since the last visit, a reply below, what finished while away) is told by one floating pill, `ui/new-pill.tsx`, never in a header or nav row: it hides while anything scrolls and returns once that stops, shows only while what it tells of is still unseen, and a press goes to the start of what is new. Chat's Newest waits until the thread is more than half a screen from its end, so it never covers the last message being read.
- A list that loads as it scrolls does so through `ui/load-more.tsx` `More`: the next page loads as its end nears, with a spinner while it does and `Try Again` once it failed. The gallery's wall is the exception: its virtualised grid asks for the next page as its last row comes into reach, so the first screen loads one page, and ends with its own `Loading More` and `Try Again` rows.
- A chip for what the gallery is narrowed to (`ui/active-filters.tsx`) removes it with its ×; one whose narrowing has a setting opens a menu from its label (Similar's strength, a chat's runs and Whole Chat).
