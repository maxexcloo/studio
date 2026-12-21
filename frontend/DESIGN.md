# Design

Cross-app interface conventions. Implementation details live in `src/ui/`, `src/theme/tokens.css` and `src/features/`; this file records only the shared rules that keep screens consistent.

## Tokens, Surfaces & Motion

- Consume semantic tokens from `src/theme/tokens.css` (never literal colours, sizes, radii, z-indexes or durations).
- Translucent surfaces (the top bar, page toolbars, composer dock, popovers and menus) use `--surface-translucent` / `--overlay-translucent` with a frosted backdrop (`--blur-surface`, saturated). Sheets, dialogs and layers are solid `--overlay`, as blurring that much of the screen drops frames on iOS. Bars over media use `--color-chrome`; scrims and modal backdrops are translucent. Two elevation tiers: `--raised-shadow` (bars, composer, banners) and `--overlay-shadow` (menus, popovers, dialogs).
- Concentric radii: controls inside a rounded container take the container's radius minus its inset (`.nest`). `rounded-full` is for standalone round elements only (Like/Dislike pills, avatars, badges, dots, switches), never chips.
- Touch targets stay at least 44 px at every density; icons are 16 px with mouse and 20 px on touch. Reduced motion, or `Animations` set to `Off` in Appearance, disables animations, but for the loading spinner, which slows; `Fast` halves them.
- Pressing a control shades it at once and never moves or shrinks it.
- Motion goes through `src/theme/motion.ts` and is short and subtle (a fade, at most a few pixels or a 2% scale) and animates only `transform` and `opacity`, but for a tab indicator's width, the composer's corners and a `<details>` body's height (`interpolate-size`). Whatever opens also closes with motion, about 120–180 ms in and a little faster out, never over 200 ms: popups, dialogs, sheets and layers fade out, the viewer zooms back to its tile (or fades), and what Solid unmounts at once, such as the selection bar, fades out as a copy (`fadeOutCopy`). Reuse `animate-step-in` for what newly arrives (never history mounting on scroll), `animate-view-enter` for a view taking another's place (`fadeIn` where it stays mounted) and `ui/generating-preview.tsx` for a picture still being made. Selecting a page, tab or section shows it at once, settling in as it does; on touch screens a sideways swipe or a tap on a tab slides the page, the one beside it and the tab indicator along (`features/shell/page-swipe.ts`), as Chat's list and thread slide on phones. They follow the finger, then settle on a spring (`lib/strip.ts`) a finger can catch, with a gap and a hairline between pages. The screen's edges, sideways scrollers, fields, overlays and anything that drags itself keep their own gestures.
- Typography uses self-hosted Mona Sans: wordmark 112% width, page titles 118% bold (`.page-title`), body 100%.
- `Density` sets `--spacing` (gaps, padding, rows and gallery tile gaps) and `Size` the root font size (text and controls) on every device; the top bar's controls stay fixed and touch fields never drop below 16 px.

## Layout, Toolbars & Forms

- One filled primary action per view, named by its bare verb (`Save`, `Create`, `Compare`); add a noun only when ambiguous. Consequential actions sit in a Danger Zone or row menu and confirm via `ui/confirm.tsx` (no question mark in the title).
- Optional features (plugins, `studio-agent`, cloud, multi-user) hide completely when inactive rather than showing disabled or empty states.
- Controls for what the chosen model or context can't do (references, negative prompt, seed, LoRAs, voice and the like) hide rather than explaining why; what the draft already holds stays in it, unsent, for a model that can. Limits within a feature show only as compact counts.
- Pages and Library sections share one toolbar structure: context/view on the left, ghost icon controls (`Search`, `Sort`, `Filters`, view/select, tools, `Import & Export`, or `Import` in the gallery, which exports through selection and Settings › Account) and `New X` on the right. Settings has no toolbar.
- Civitai and Reddit open over the current page in one shared frame (`features/browse/frame.tsx`): a header of two lines at most, holding Studio's mark (which switches between Studio, Civitai and Reddit), search and `Back to Studio`, then the tabs or place. The controls end the second line on desktop and float in a bar at the foot on phones, where the selection bar takes their place. Both open as a feed. Leaving returns to the same page and place.
- Group subsections with headings, never accordions. Short inline lists show 3 rows with `Show More (N)` / `Show Less` (sessions show the 3 most recent + `Sign Out Others`). Flags (`AI`, `Failing`, `Default`, `Disabled`, `Uncensored`) follow record names inline rather than taking their own column.
- Every setting has one home in Settings, grouped by topic, and model choices live only in Settings › Models. Elsewhere a setting shows only as its effective value, read-only with a link to its home; per-item overrides (one chat's model, one Dream project's style) and quick controls for the current draft are not settings. An unset setting shows what Studio uses in its place (`Default: …`, `Automatic`, `None`), never `Not Set`.
- Setting controls: switches apply immediately and optimistically (rolling back on failure); number fields commit on blur/Enter; free text, passwords and record edits use a dialog with `Save` (except Taste's Likes/Dislikes).
- Dialogs and sheets with actions end with one right-aligned footer row: secondary actions (folding into `⋯` on phones when 2+), `Cancel`, then one filled primary (or `Close` alone). Choice-only popups have no footer. Single-field dialogs use the title as the field label.
- Empty, loading and error states stay distinct: centred empty states with a short title, at most one subdued line and an optional action; loading fades in after 150 ms; submitting disables controls rather than relabelling them.

## Actions, Menus & Ratings

- Menus group rows logically, each group after a divider and A–Z within it: settings and choices, then what the item makes or opens, then organising it, then copying, exporting and help, with `Delete` and destructive actions last in their own group. Scales keep their natural order. Dividers go only between groups, never inside one; a row without an icon keeps no room for one, and a lone icon in a group is dropped. Show a check after the active option; open dialog items end with `…` (except `Edit`, confirmations and toolbar buttons).
- Actions and single choices (Sort, View, composer chips) close their menu; toggles (`toggle` rows) keep it open, as do choices worth previewing (colour scheme, theme) or set before an action below (`choice` submenus).
- Peer ordering: `Images`, `Videos`, `Text` (with `Cloud` after `Videos`), sized options small-to-large, other peers A–Z unless semantically ordered (`Like` before `Dislike`; `Settings`: `You`, `Admin`, then `About` and `Keyboard Shortcuts`). Sections, filter groups and picker groups also go A–Z by their shown label, and model lists group by family (A–Z, then `Other` and `Cloud`, as `ui/menu-items.ts` `byFamily`).
- Item actions share one definition of availability, labels, icons, groups and order across tiles, context menus, the viewer and the selection bar (built from `ui/action-bar.tsx`). Desktop opens submenus to the side; phone/scrollable menus drill in with `Back`.
- Ratings are `Like` (star) and `Dislike` (hide). `Dislike` hides immediately without a toast, offering `Undo Dislike` (or `Undo` for bulk selection). Shortcuts: `D` dislikes, `F` likes everywhere; decks add `A` (Accept) and `S` (Skip).
- A sort by name or title always offers both A–Z and Z–A (`Name A–Z`, `Name Z–A`), A–Z first.
- A picker with a few single-choice filters lists them in a Filters menu (`ui/filter-popup.tsx` `FilterMenu`: a section per group, a check on each choice); segmented controls stay in toolbars, never in menus. Sort is never inside Filters: a list with both has separate Sort and Filters buttons.
- Unavailable actions grey out in menus; the gallery selection bar shows only applicable actions. Finishing a selection action clears selection except for failed items.

## Layers, Focus & Phones

- Phones are narrow viewports plus short touch screens up to 1000 px wide in landscape (`lib/viewport.ts`); landscape iPads keep tablet layout.
- Escape and outside tap/click close only the topmost layer (first outside tap consumed on phones; Escape preserves active text edits). Every backdrop uses `cursor-pointer` and `ui/backdrop.ts` for iOS tap handling. Overlays manage focus, Escape and Back via `ui/overlay.ts` and `lib/back.ts`.
- On desktop, chip popups anchor to their trigger and large views open as centred dialogs (no side sheets). On phones, full-screen sheets use the solid page surface, pin their footer above the safe area, keep the keyboard down on open, and move only the actively edited surface with the visual viewport.
- Composer chip popups have no heading unless their setting has a default: then the title row holds `Use Default`, always there and greyed while the setting is its default (`PickerChip` `useDefault`). Groups get labels only when there are several; a free entry follows the list after a divider, labelled by its placeholder (`ui/picker-chip.tsx` `CHOICES` insets the list).
- Popups and sheets pin their header and footer around one scrolling body. A sheet drags closed from its header only, so its body always scrolls natively. Pickers with something chosen (LoRAs, references) are wide and of fixed height on desktop, the choices and what is chosen scrolling side by side; phones show one at a time, starting on the choices when nothing is chosen. `Use Default` sits in the title row, greyed while nothing differs from the default.
- No sideways scrolling on phones except media paging, the viewer thumbnail strip and chat code/formula blocks.
- In installed iOS standalone mode, route changes replace history so iOS edge-swipe doesn't trap users; in browsers, routes push and Back unwinds overlays before pages.
- Shortcuts scope to the active surface and never capture typing, IME composition or background layers.

## Media, Tiles & Feedback

- Reserve media dimensions, virtualise large galleries, lazy-load images, and never autoplay tile videos (only Dream's top card plays). Share one mute setting per account across viewer, Dream and comparisons; pause hidden tabs and release closed players.
- Gallery tiles open the viewer on single tap (no double-tap; phone hold after 400 ms opens the item menu; no hover states on touch). Keep controls in tile corners on `--tile-inset`.
- Form mutation failures display inline; all other errors surface once through the query client's default notification.
- Notifications appear one at a time in the topmost header slot (`ui/notice-slot.tsx`) rather than floating over content, reserved for errors, `Undo` and actions with nowhere else to confirm. Routine success confirms in place.
