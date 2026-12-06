# Frontend Guidance

## UI Patterns

Studio has one responsive React interface. Compose recurring layouts and
interactions from shared components across pages and breakpoints. Use Mantine
for standard controls, forms, dialogs, drawers, menus, notifications and focus
management. Media tools such as masking, zoom, comparison and virtualised media
layouts may use custom components. Do not add another primitive or styling
framework. Use [Mantine’s documentation index](https://mantine.dev/llms.txt) as
the primary component reference and verify APIs against the installed version.
Feature behaviour belongs to its code; this section holds only the rules that
recur across features.

### Code Structure

- `frontend/src/features/<area>/` owns each area's components, hooks and server
  access; `features/shell/` owns navigation and status. `ui/` holds
  feature-independent primitives and never imports features.
- Server data comes from `studio-web` (`web/`): its typed client, `queries`,
  `keys` and hooks over the generated contract. Account events patch the
  query cache, so nothing polls or refetches on a timer; add an event handler
  in `web/` rather than invalidating from a screen. Drafts stay within their
  editor. Derive repeated permission, breakpoint and submission checks once
  rather than repeating them in consumers.
- No file exceeds 300 lines, and nothing polls. Legacy files still over the
  limit are listed in `.oxlintrc.json`'s `max-lines` override; split each as
  its screen is ported and drop it from the list.
- `shared/` keeps the legacy helpers ported screens still use; prefer
  `studio-web`'s generated types and delete what that leaves unused.
- Reuse the shared generation editor, item actions, pickers, tables, setting
  rows, text boxes, confirmation, empty/loading states and clipboard helpers.
- `ui/icons.ts` owns the icons of actions, modes and records by meaning; one
  meaning keeps one icon. Plain glyphs (chevrons, checks, arrows, search,
  close) may come from `lucide-react` directly.
- `theme/` owns tokens, component defaults, control densities, breakpoints
  and motion (see Tokens & Themes). Use Mantine props and theme defaults
  before co-located CSS modules; avoid global class rules and per-call values
  that restate defaults.

### Tokens & Themes

- `theme/tokens.ts` is the one token layer: colours for light and dark, the
  accent palettes, radii, spacing, type, control densities, shadows, glass
  and motion. Mantine's theme (`theme/index.ts`, with component defaults in
  `controls.ts` and `overlays.ts`) and the CSS variables its resolver writes
  (`--mantine-*`, `--studio-*`) carry them; `theme/global.css` adds only the
  tokens that depend on the device (safe areas, header height, phone
  spacing). Screens and components consume tokens, never literal colours,
  sizes, radii or durations.
- The Appearance knobs choose between token sets: Theme (the surface each
  scheme mixes glass from), Accent, Corners, Density, Motion, Colour Scheme
  and Layout. A new theme is one more entry in `themes`; a new knob is one
  more `appearanceChoices` entry that `studioTheme` or the resolver reads.
- Reduced motion turns Motion off and reduced transparency turns glass
  solid, whatever the knobs say. Touch screens keep 44 px targets at every
  density.

### Theme & Layout

- Keep the theme independent of app features: tokens and component defaults
  only. Follow the system colour scheme by default. Chrome (header, toolbars,
  docks, viewer controls), small chip popups, popovers and tooltips are glass;
  menus, wide chip popups and centred dialogs take the solid raised surface,
  since a blur under content that scrolls or animates costs frames. Glass
  must remain readable over media in both schemes.
- Follow the theme's size and emphasis scale. Give each view one filled
  primary action; use secondary and subtle treatments for other actions.
  A per-call size may step down a tier but must not restate a default.
- Use Mantine spacing, typography, colours and breakpoints in custom CSS too.
  Give Paper padding and borders explicitly where needed; avoid defaults that
  leak into dialogs and navigation.
- Appearance controls live in the header's Appearance popover and
  Settings › Appearance. They follow the account's preferences; the browser
  keeps a copy under `studio-appearance` for the moments before they load.
- Library and Settings use the shared route-backed modal and
  `WorkspaceSections` navigation, with scrolling inside a stable body. Mount
  sections on first visit, preserve visited forms and edits, and render a
  section failure inline without taking down the workspace.
- Embedded browsers share `BrowserFrame` and `BrowserLists`. Keep lists, search,
  view controls, Close and tap-to-top in the header. Back and Forward stay
  visible with Refresh in the bottom-left glass bar. Content scrolls past the
  floating controls. Listings use the account's remembered view.
- Use one section heading and toolbar; group further parts with `SettingGroup`.
  Use compact `DataTable` rows for dense records and cards for visual content.
  Phone tables fold secondary information into the main cell. A record's flags
  (AI, Failing, Default, Disabled) sit right after its name, outside the name's
  link, through `NameWithFlags` (`TableRecord`'s `flags`), never in their own
  column or line; status columns hold values, not flags. A list's filter options are
  columns, never flags, and a filter shows only where its choices would narrow
  the list. Use headings
  rather than accordions, and popups to create or configure records.
- Settings use `SettingGroup` and `SettingRow`. Switches apply on/off settings
  immediately and optimistically, rolling back or refetching after failure;
  checkboxes select records or form options. Number fields commit on blur or
  Enter. Free text, passwords and record editing use a dialog with Save.
  Selects and segmented choices sit in `wide` rows (segmented ones
  `fullWidth`): one width on desktop, the full row under the label on phones,
  where a picker and its row's buttons share that row, the picker filling it.
  Model choices use the composer's picker (`ProfileSelect`) as a field. A row's actions are plain compact buttons named by their verb, never
  a dropdown.
- Every dialog, sheet and chip popup ends with one right-aligned
  `DialogFooter` of real buttons: any default secondary actions, Cancel, then
  one filled primary, which follows the secondaries alone (Done, Close) where
  there is nothing to cancel. An action that adds content (Add, Upload) or restores a
  default (Use Default) is the footer's `leading` action instead, alone at its
  left edge. A footer stays on
  one row, phones included: there two or more secondaries fold into one ⋯
  menu. An anchored chip popup (desktop, or `floating`)
  whose only button would be Done has no footer and closes on outside click
  or Escape; phone sheets keep Done. A primary is its bare verb (Save,
  Compare, Create), adding a noun only where the verb alone is ambiguous. A
  record's toolbar action is New X, opening a dialog titled New X whose primary
  is Create; editing it is Edit X with Save. Clearing a
  form or popup is the shared `ClearButton` ✕ immediately before the primary,
  never a text action in a heading. The composer's Recent sits between
  Clear and Generate. Actions over a dialog's whole list (Clear All, Retry All,
  Stop All) sit in its header beside Close. Consequential actions for settings
  pages and individual records sit in a final Danger Zone or row menu. All
  consequential actions use `ConfirmDialog`, titled with the action and no
  question mark.
- A dialog with a single field lets its title name it: the field keeps an
  accessible name and any description, but no visible label.
- Choose controls by selection semantics: a SegmentedControl or radio group
  selects exactly one choice, a Switch changes one setting, and toggle chips
  or MultiSelect combine options. All and Any are choices, not deselection.
- Empty views use `EmptyState`: one short, subdued line and at most the action
  that fills the view. `LoadingState` centres within the content while the
  shell stays mounted. Empty, loading and failure remain distinct states.
  Loading greys a control out (`disabled`) rather than spinning or changing its
  text. Popups and dialogs share a minimum height, with empty text centred.

### Actions & Menus

- Search clears only its query; filters preserve it. Every Library section's
  toolbar has search, even while the section is empty. Toolbars show search as a
  field when there is room, otherwise open it from an icon. A Library or Settings list's Filter
  popover shows each filter's choices inline as chips (`FilterChoices`), All
  first, never a dropdown; its sections sort alphabetically.
- Named controls that open a picker or menu show ▾ (Animate ▾, Copy ▾), except
  the gallery's Filter and Import; the indicator is small
  beside an action bar's icon; ⋯ already means more, so it never carries one.
  Icon-only controls use accessible names and tooltips.
- Every menu has one shape: settings (segmented choices, switches, checked
  options) first, then its choices, then after a divider the action that runs
  or leaves it. Menus group related actions with the usual action first and
  Delete last, and share their sizing and item style. An action's settings sit
  in its menu, not a separate dialog. An option whose label alone is ambiguous
  carries a one-line `description`, except in item action menus; assistant
  menus show each suggestion's brief and template's description.
  A chosen option shows a check after its name, in every list (`ChosenMark`;
  the theme's Select, MultiSelect and ComboboxPopover defaults).
- Media categories use Images, Videos, Text, with Cloud after Videos where it
  is their peer. Sized choices (resolutions, sizes, lengths) run small to large. Other unordered peers sort alphabetically, except settings
  first, Like before Dislike, Name A–Z and Name Z–A last in sort menus,
  Refresh and Custom… last and Delete last. Settings and Library pages and
  groups sort A–Z (Settings › Where Work Runs keeps Images, Videos, Dream, Text; About is
  last; Settings puts Insights above Personal; Installed leads a view selector
  it defaults), and rows put settings before actions, with the Danger Zone last.
- Labels name the verb alone where the menu or box already says what it acts
  on (Upscale, Share, Clear; not Clear Prompt), adding a word only where the
  verb alone is ambiguous (Stop Upscale, Edit in Composer). One action keeps
  one label everywhere. Clear and Reset turn into Undo until the text next
  changes. A menu item that opens a dialog asking for more ends with …
  (Duplicate…, Rename…, Versions…); Edit, confirmations and toolbar buttons
  don't.
- Item actions are the same, in the same groups and order, on tiles, context
  menus, the viewer and the selection bar. `MediaActions.tsx` owns their availability and
  `itemActions.ts` their labels, icons, groups and order; there is no ⋯ More.
  Title & Notes is available in the tile menu and in the viewer's Details.
  The context menu shows Discover and Share options in unlabelled sections.
  Desktop menus that fit open options in side submenus on hover or by keyboard.
  Scrollable and phone menus move into their options and provide Back. Assistant menus share `assistMenu`:
  after any settings, one section lists the templates, each inside a group
  submenu (General for ungrouped ones) with the groups A–Z, followed directly
  by the suggestions as plain items; Custom… and Refresh follow the divider.
  An empty prompt offers only its ideas. They open, apply, Undo
  and close the same on every surface, the phone editor included.
  Desktop bars name Retry, Stop and the menus and show the rest as icons;
  phone media item bars use icons with accessible names and menu indicators. When they
  outgrow their row the last names drop, then phones narrow the controls, and
  only then do they wrap, never scrolling. On phones the gallery selection bar
  instead keeps its count, quick selects and actions on one row that scrolls
  sideways.
- Animate's templates are themes, and a few are modifiers: ticked settings that apply on top of
  the chosen theme, kept per account, at most three, listed before the themes. A modifier alone
  does nothing until a theme runs.
- Like and Dislike teach taste. Dislike hides an item with Undo, and the
  gallery's Disliked filter shows it again. Keep verdicts shared between
  Dream and Gallery Review. Comparisons and sets support side selection;
  the viewer's actions and Details follow the selected side.
- An action nothing available can run (no model animates images, none takes
  references, none edits) is greyed out, whole menu included, without a message
  saying why; an existing tooltip may stay. The gallery selection bar and its
  menu instead show only the actions that apply. Real failures still report.
- A finished selection action ends the selection, keeping selected only the
  items it failed for; opening a menu does not. Select All is an icon with a
  tooltip. Gallery quick selects cover every matching result. Provider quick
  selects cover loaded matches. Deletion confirms.

### Layers, Focus & Phones

- Suppress iOS edge history swipes once at the document, preserving native control touches and Back navigation. The installed iOS app adds no browser history entries, so its back swipe has nothing to go back to; Studio's own Back still works (`singleEntry.ts`).
- The phone layout covers screens below Mantine's `sm` breakpoint and phones
  held sideways (short touch screens up to 1000 px wide); iPads in landscape
  keep the tablet layout. `ui/usePhone.ts` owns phone detection: components use
  `usePhone()` and `useSideways()`, and CSS the root's `data-phone` attribute
  (`sideways` for a phone held sideways), never their own width queries,
  `visibleFrom` or `hiddenFrom` to tell a phone.
- Outside click and Escape close only the topmost layer; nothing beneath
  reacts. On phones the first outside tap consumes the pointer and click,
  leaving the control beneath for the next tap. A closing layer no longer
  counts while it fades out. Escape preserves active text edits.
  `ui/popupClicks.ts` owns this: custom handlers defer to `layerAbove(owner)`,
  and dialogs that can have another dialog above use `closeWhenTop`.
- A trigger's tooltip is a `PopupTooltip` wrapping `Popover.Target` or
  `Menu.Target`, so the trigger retains `aria-expanded` and toggles its popup
  and the tooltip hides while the popup is open. Nested Select/MultiSelect
  dropdowns stay inside their owning Popover with
  `comboboxProps.withinPortal: false` and preserve focus when selected.
- Shared chip popups (`ChipPopup`) anchor on desktop and open full-screen
  sheets on phones where the content needs the room; small forms stay
  `floating`. Their heading (`PopupHeading`, or the sheet's header beside
  Close) is one row: the title and any count, then any saved record's
  `SavedName` combobox filling the row with its Save and ⋯ menu, then compact
  subtle record actions (Remove). Choices apply as made.
- On phones, overlays keep their actions at the bottom and always in sight:
  full-screen dialogs and sheets take the page's solid surface and pin their
  `DialogFooter` above the safe area while the content between scrolls, with
  one scroll owner per form. That surface reaches past the screen's edges, so
  the page behind never shows or scrolls, even as the keyboard moves it or iOS
  bounces; the shared theme owns this. On touch screens, popups and option lists open
  with the keyboard down; their search waits for a tap.
- Preserve drafts and focus through expansion. The positive and negative
  prompts share the same borderless layout. Actions staging a gallery draft
  use `useOpenComposer`. A composer opened from a result returns to its
  source on explicit close or successful generation.
- Use the shared `TextBox`. Fields with tools expose one anchored menu,
  marked by the AI icon when it offers assistance. A single AI tool runs on
  click. On desktop, leave Copy and Clear to the browser. The phone composer
  edits in place; other phone fields use the shared full-screen editor.
  Preserve the starting text for Reset and keep the tools reachable when the
  keyboard is open.
- Respect safe areas and the phone keyboard. The viewport uses
  `interactive-widget=resizes-visual`; only the surface being typed into follows
  the visual viewport through `useKeyboard`, centred dialogs and the floating
  composer included. Keep unrelated layout stationary.
- Use semantic buttons and links with accessible names. Phone actions need
  visible names where their icons alone are ambiguous. Preserve focus trapping,
  Escape and return focus in dialogs and viewers.
- Scope shortcuts to the active surface; do not capture typing, composition or
  another overlay. On desktop, Dream and the gallery viewer list their keys in
  a Shortcuts popover that ? also opens (`ShortcutsPopover`), from the lists
  Settings › Keyboard Shortcuts shows. Right-click, the Menu key and Shift+F10 open the same
  context menu. Holds cancel on movement and their release opens nothing.

### Generation & Media

- Preserve exact profile IDs and account-owned asset IDs. Display readable
  profile, family and reference-role names rather than backend filenames.
  Reference order, explicit slot IDs and source-result lineage survive edits
  and reordering.
- Preserve actual model/provider metadata. Studio routes work to a worker
  itself; there is no worker choice. Trigger words apply when submitting,
  without altering the typed prompt.
- Confirm before replacing unsaved work with a preset. Assistant proposals
  replace text in place, show a short summary of what changed and support
  Undo. Suggestions require a choice. Prepare them ahead of opening a menu
  when the next surface is known.
- Report actual endpoint health: configuration alone does not prove readiness.
  A deliberately parked worker reads Stopped, not failing; an unexpectedly
  unavailable one remains a failure. Runtime controls belong in
  Settings › Workers.
- Keep recorded provider work and saving visible. Stop requests cancellation,
  but accepted work may remain active until the provider confirms or results
  are saved. Clear Failed removes queue entries without deleting their
  records.
- The viewer is the iteration hub for finished and unfinished work. Viewers
  fill the viewport, keep the current image visible until the next loads,
  stop navigation at the first and last item, and on closing reveal and focus
  the current tile.
- Keep viewer media stable between items. Hiding chrome gives its space
  back to the media. Use the shared `VideoControls` for play/pause and sound.
- The gallery defaults to newest first, with a tile per result. Runs and
  versions have separate thumbnail strips in the viewer. Version grouping
  has one owner, `useVersions` in `gallery/MediaViewerDock.tsx`. Viewing and
  upscale comparison share `MediaZoom`. Display, thumbnails, sharing and downloads
  respect the saved original/upscale choice through `mediaSource`.
- Reserve media dimensions, virtualise large galleries, lazy-load images and
  avoid autoplaying tile videos. Only Dream's top card plays its
  videos, in step, with sound on by default and the viewer's explicit mute
  choice remembered. A comparison plays audio from only the selected side.
  Dream and the viewer retry silently if sound blocks autoplay. Offer Play if playback still
  needs a tap. Release closed players and pause playback
  when the tab hides. Heavy tools load only when opened. Paging keeps loaded
  results and offers retry on failure.

### Data & Feedback

- Switching modes preserves unsent prompts, references and settings. Use
  `useRemembered` for settled UI state per account, including every setting in
  an action menu, shared by every surface showing that menu. Settings hold
  how Studio runs for everyone under Administration (Where Work Runs starts new
  work; a menu's remembered choice still wins for its person), and under
  Personal only what is about the person (account, taste, their own Dream and
  preferences), never a per-account copy of a Studio-wide setting. Do not
  persist open popups, selection or search queries.
- Keep credentials and private account records out of browser storage and
  query caches. A generated password shows once, in the view that issued it;
  an MCP token shows only to its own account, hidden until Show.
- Typing must not rerender unchanged media or history; shared provider
  commands retain their identity.
- Account groups own grants. Runtime definition edits retain conflict handling.
  Read back saved changes.
- Failed forms show their mutation error inline. Other failures, including a
  view's background load (`useFailureBanner`), use the `MutationCache` default
  notification; avoid duplicate error surfaces. Alerts are quiet and timed.
- Routine success appears where it happened: a saved row, a copy check or a
  brief action label (`useFlash`), never status text after an action.
  Notifications serve failures, Undo and
  outcomes with nowhere else to show. Action errors and Undo use compact,
  timed banners below the header. Banners can be dismissed with an upward
  swipe. Generation submission
  and completion appear in their gallery or strip as soon as the queue reports
  them.

### Motion

- Use shared motion tokens for short transitions without layout jumps, flashes
  or blocked input. Page, tab and section navigation is immediate; animation
  must not delay content.
- Animate transform and opacity, allowing Mantine indicators to size themselves.
  Avoid decorative hover movement and layout animation in hot paths. Respect
  reduced motion in CSS and Mantine, and retain colour and focus feedback.
