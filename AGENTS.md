# Project Guidance

## Ownership

- This is Studio, a hard fork of HEISS UI. It no longer syncs upstream: Studio owns all of its code and may restructure any of it, including the core (model and family detection, graphs, composer, gallery, viewer).
- User-facing text, documentation, settings (`STUDIO_*`), headers, cookies, browser storage and internal identifiers say Studio. Every Studio setting starts with `STUDIO_` and old names are not read as aliases; third-party credentials keep their standard names (`HF_TOKEN`, `CIVITAI_API_TOKEN`), as do the platform's `HOST` and `PORT` and the worker's `RADIANCE_*` variables.
- Text written for generation models (prompts and the styles, themes and guides that shape them) uses American English, as `americanEnglish` in `backend/domain/writing-standard.ts` tells every prompt writer; everything else stays Australian English.
- Runtime state is authoritative. Studio reads and writes only Studio names on disk (`studio` media folder, the `studio` profile block); no legacy names or fallbacks. Runtime files are moved or renamed only by `migrate-runtime` ([Data & Migrations](CONFIGURATION.md#data--migrations)), never implicitly.
- User-facing text calls generation profiles models; code, APIs and stored data keep `profile`.
- Keep externally used names stable: MCP tool names (lowercase snake_case with lowercase titles, such as `generate` and `upload_link`), `/api` routes, the profile file format and result links, including the `heiss-mcp-result-link-v2` sealing label.
- Studio owns live generation profiles, prompting guides, prompt styles and model/LoRA catalogue definitions in its runtime data folder, including uncensored content. Administrators edit and approve them in Studio. Live data is the only source: the samples in `config/profiles/`, the built-in prompt styles and the writer instructions in `backend/prompt-instruction-defaults.js` seed only a data folder that has never held them, so a changed seed reaches production only once saved in Library, and the seeds stay censored-only with an uncensored style as a flag on administrator data.
- The whole repository is AGPL-3.0 (`LICENSE`). Keep the MIT notices for HEISS UI, J-AI Studio and MantineHub in `NOTICE`, shipped in both images, and their credits in Settings › About and `README.md`.
- Read [UI Patterns](#ui-patterns) before UI work. Keep that section to cross-cutting interaction rules and apply each rule everywhere it occurs.

## Delivery

- The container image on GHCR, built and verified by CI, is the only delivery. There is no `docs/` website, desktop launcher, packaged download, self-updater or release signing; do not add them.
- Studio builds the app, `studio-worker` and `studio-upscale-worker` GPU images. Deployment configuration belongs to kubelab (`apps/base/studio`). Radiance on both GPUs is the default placement and switches its own models. Starting a parked ComfyUI workload requires approval of a placement in Settings › Workers or MCP. Other on-demand workloads can still swap in after accepted work and higher-priority Radiance work finish, then return to the administrator's placement once idle. While only Dream work waits on both sides, the side whose waiting job ranks first, then has waited longest, takes the GPUs once accepted work finishes, and keeps them until the work that waited there when its turn began has started. After Radiance fails to pin host memory, Studio restarts it when idle and runs the failed job once more.
- Every green `main` commit publishes images and deploys through kubelab. CI owns versioning and releases: a `main` commit whose tree a pull request run already verified releases that run's image without rebuilding or retesting it, and Release opens kubelab's `studio-release` pull request to bump the Studio and worker tags. Deploy tracks it until Kubelab's Check passes and the pull request merges. If Deploy fails or `KUBELAB_TOKEN` is missing, tick the manual-run box on kubelab's Dependency Dashboard (issue 23) so the hosted Renovate app deploys the release instead.
- Open a pull request for large changes. Merge only what is ready for production, including any real-model verification it needs.
- Single-user mode keeps working for local development.
- When coordinating Orca workers here, answer their questions and approvals, close finished workers, and review and merge their PRs, including large ones, without waiting for the user. Product direction, secrets and other people's accounts stay the user's decisions.
- Restore live service (rollout restarts, GPU workload restores, unwedging a runtime change) without asking, back to its previous intended state, then report. GPU workloads may be swapped or parked while testing; restore GPU 1 and GPU 2 afterwards.

## Verification

- Browser specs run only in CI. They cover meaningful desktop, Chromium phone and WebKit phone flows through accessible roles and event-driven fixtures, with shared mocks in `fixtures.ts` and cross-feature journeys in `workflows.spec.ts`. Tag device- and engine-independent cases `@shared` to run them only on desktop. Avoid exact animation timing and cosmetic-only assertions; fixtures never become production fallbacks.
- Keep runtime data out of Git and test output.
- Tests never generate media or call cloud providers. Verify real behaviour on the live deployment, never on a local copy of production data.
- Report measured conditions for performance claims.
- To use live Studio or LibreChat in agent-browser, sign in as the user: run `mise run browser-sign-in` then `agent-browser --session <name> state load <file>` with the file it names (`--state` is ignored on the shared browser). Audits may read other Studio accounts' data, but nothing an agent does may write to, generate in or carry data between accounts.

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
- Each server resource has one exported TanStack `queryOptions` beside its
  owner. Consumers import its key, fetcher and response type. Shared types
  belong in `types.ts` or `shared/`.
- TanStack Query owns server data, polling and invalidation; drafts stay within
  their editor. Derive repeated permission, breakpoint and submission checks
  once rather than repeating them in consumers.
- Reuse the shared generation editor, item actions, pickers, tables, setting
  rows, text boxes, confirmation, empty/loading states and clipboard helpers.
- `ui/icons.ts` owns the icons of actions, modes and records by meaning; one
  meaning keeps one icon. Plain glyphs (chevrons, checks, arrows, search,
  close) may come from `lucide-react` directly.
- `theme.ts` owns tokens, component defaults, control densities, breakpoints
  and motion. Use Mantine props and theme defaults before co-located CSS
  modules; avoid global class rules and per-call values that restate defaults.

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
- Preferences follow the account rather than the device, Appearance included;
  the browser keeps a copy of Appearance only for the moments before sign-in.
  Appearance controls live in the header's Appearance popover.
- Library and Settings use the shared route-backed modal and
  `WorkspaceSections` navigation, with scrolling inside a stable body. Mount
  sections on first visit, preserve visited forms and edits, and render a
  section failure inline without taking down the workspace.
- Browse Reddit and Browse Civitai share `BrowserFrame`: a top bar of title,
  where it is, search and Close, whose bare stretches scroll the page to its
  top; Refresh floating at the bottom left and the page's actions in a pill at
  the bottom right, with room to scroll the content past both. Each kind of
  listing opens in the account's remembered view (sort and period), which the
  pill's View and the view menu beside search change. Saved places live in the
  pill's Lists (`BrowserLists`): a list opens to its entries with Remove and
  Back to Lists, and Open shows a whole list in its default view.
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
  Clear and Generate. Consequential actions sit in
  a final Danger Zone or row menu and use `ConfirmDialog`, titled with the
  action and no question mark.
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
  the gallery's Import, small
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
  last; Installed leads a view selector it defaults), and rows put settings
  before actions, with the Danger Zone last.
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
- Like and Dislike rate an item and teach taste. A Dislike never deletes: it
  hides the item with Undo, and the gallery's Disliked filter shows it again.
  Dream's Accept keeps a result unrated. Like accepts and rates it. Animating
  your own image likes it, server-side, whatever its rating was.
- Dream is one view, with its own look as dating apps have it: the card on a
  black stage, dark in either scheme, the gallery viewer's title and metadata
  panel over the media's top left (title up to two lines, metadata wrapping),
  its caption row under the media (what the card is and why Dream made it,
  side thumbnails, video controls), and one floating verdict pill:
  Undo and Report, large round Pass (✕), Like (👍) and Accept (✓), then Animate
  ▾ and AI, the four side controls one size and never folded into a menu at any
  width; video cards keep Report, and their Animate continues the clip. Verdict
  names say what they will do (Pass Both, Accept A, Like 1 & 3). Swipes on the
  media are verdicts that tilt the card and stamp its answer while the next
  card waits behind: left Pass, right Accept, up Like; down opens Details. A
  tap or C shows the media alone, where left and right still Pass and Accept,
  up opens Details and down brings the card back. Nothing in the view moves
  from side to side or card to card. Undo steps back through the session's
  judgements. Dream shows one card per unseen idea, set or comparison. Gallery
  Review rates existing results in the same view, and Dream's Review opens it
  rather than repeating it.
- A comparison or set shows its sides side by side on desktop, as does the
  gallery viewer's Side by Side for a comparison, each side sized to its media
  with its name on the corner: a click, 1–3 or Space picks one, Select All
  in the caption row or ⌘/Ctrl+A picks every side of a set or three-way
  comparison (Select None once all are picked), ←/→ move
  between them, and a double click or Z shows one alone; the viewer's actions
  and Details follow its picked side. Phones show one side at a time,
  switched on the thumbnails, and pick on the media or the shown thumbnail.
  Pass passes the whole card. Accept keeps the picks and
  passes the rest, or keeps every side when nothing is picked. Like keeps and
  rates the picks, passing the rest; with nothing picked it rates the side
  shown, keeping only that side of a comparison and the whole of a set.
  Each side's own Like, under its Pick and marked on its thumbnail, likes
  that side without ending the card; liked sides stay kept and liked
  whatever the verdict, so Pass becomes Pass Rest, and Undo takes the last
  side Like back first. They are sent with the card's verdict.
- Passing a Dream result dislikes it and keeps it in Discards for reference.
  Holding Pass or opening its context menu opens the reason menu at the press
  point. Too Similar and Glitch pass without a rating and stay out of Dream's
  preference keep rates.
- An action nothing available can run (no model animates images, none takes
  references, none edits) is greyed out, whole menu included, without a message
  saying why; an existing tooltip may stay. The gallery selection bar and its
  menu instead show only the actions that apply. Real failures still report.
- A finished selection action ends the selection, keeping selected only the
  items it failed for; opening a menu does not. Quick selects take every
  match, not only loaded pages, and deletion confirms.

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
  counts while it fades out. In the viewer, Escape first leaves a text box,
  keeping its edit, then leaves media alone, then closes the docked Details,
  then returns from one side to a comparison's sides, then closes the viewer.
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
  subtle record actions (Remove). Their footer holds at most one
  leading action that adds content (Add), then Clear and the primary; choices
  apply as made, so the footer ends with Done where there is no other primary.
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
- Use the shared `TextBox`. Fields with tools expose one menu button
  with each tool's options under its name. On desktop, Copy and
  Clear are left to the browser, and a box starting from its own text shows
  Reset, then Undo, as one icon beside it while it can act. The button is ⋯,
  or the AI icon when the box has an AI tool; the AI icon (`icons.assistant`)
  marks prompt assistance. An AI tool with a single option runs it on
  click, named by that option, and is a menu only while a proposal adds
  Undo. The viewer keeps its prompt send beside the text, never in its editor.
  Composer fields edit in place: at rest the phone Generate sheet's prompt,
  and its Negative Prompt when shown, share the room between its heading and
  the chips, which wrap onto as many rows as they need; each box shows only
  its AI menu in its corner, if it has one. Typing shows a Prompt or Negative Prompt heading above the field
  and one action bar: the box's menu,
  Copy and Clear/Reset/Undo as icons, then Done, which returns to the sheet,
  in place of the output, Clear and Generate. Other phone text boxes open the
  shared full-screen editor, and AI tools stay beside the text before it
  opens. That editor shares the same heading, tools row and Done, and keeps its
  close button. In both, Reset returns to the text the box had when typing
  began. The viewer offers suggestions and templates beside the prompt and in
  its editor. The tools menu stays
  an anchored menu on phones, fitted to the visual viewport. A box without
  tools has no ⋯, Copy or Clear.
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
  Settings › About shows. Right-click, the Menu key and Shift+F10 open the same
  context menu. Holds cancel on movement and their release opens nothing.

### Generation & Media

- Preserve exact profile IDs and account-owned asset IDs. Display readable
  profile, family and reference-role names rather than backend filenames.
  Reference order, explicit slot IDs and source-result lineage survive edits
  and reordering.
- Preserve actual model/provider metadata. Studio routes work to a worker
  itself; there is no worker choice. Trigger words apply when submitting,
  without altering the typed prompt.
- Replacing unsaved work with a preset asks first. Assistant proposals replace
  text in place, leaving the box's look unchanged, and show the action below
  the field with a quiet sentence or two on what changed and why, from the
  writer's `summary` (the changed words where it gave none), never a copy of
  the field. Proposal Undo uses Clear in the composer
  and comes first in the viewer's AI menu. Suggestions
  never act on their own, and nothing floats over the text. They preload for
  the viewer and for upcoming Gallery Review cards, with the current card's
  secondary menus warmed after upcoming cards' Suggestions. Result menus read
  prepared suggestions on open and offer Get Suggestions on a cold result. An
  empty composer prompt's ideas load once the page is idle and again after one
  is picked, so its menu opens ready.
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
- The gallery viewer fits media between its header and bottom controls.
  The header keeps its title and metadata to one line each, leaving the full
  text to Details, so media stays put between items. Desktop controls float
  on the viewer backdrop, and phone controls use a separate bottom dock. A
  touch tap cycles through actions, actions with thumbnails and media alone;
  on desktop C shows the media alone or brings the controls back.
  Hiding the chrome gives its space back to
  the media. Swipe up opens Details, except on Dream's card, where up is Like
  and down opens Details. A video's play/pause and sound share `VideoControls`,
  shown over a media corner or at the trailing end of Dream's caption row.
- The gallery defaults to newest first, with a tile per result. Sets and
  versions have separate thumbnail strips in the viewer. Version grouping
  has one owner in `gallery/versions.ts`. Viewing and upscale
  comparison share `MediaZoom`. Display, thumbnails, sharing and downloads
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
- Account groups own grants. Runtime definition edits retain administrator
  approval and conflict handling; read back saved changes.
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
