// The features, and the other folders of `src` beneath them, divided into folders, each with the
// one job it does. An area's folders go from lowest to highest: each imports only from those before
// it, and `.`, the files beside them, puts them together. `open` is a folder's front door, the
// modules the rest of Studio may import, and `events` the plugin catalogue
// (`src/data/plugins/catalogue.ts`); all else in it is its own. They are the modules themselves
// rather than files re-exporting them, so importing one loads nothing more. `studio/feature-parts`
// (`lint.js`) holds imports to this, and `src/parts.test.ts` this to the folders.
export type Part = { job: string; open: string[] };

export const PARTS: Record<string, Record<string, Part>> = {
  lib: {
    values: {
      job: "What a value reads as: dates, sizes, counts, lengths of time and a device's name; and whether parsed JSON is a record.",
      open: ["device", "format", "is-record", "seed"],
    },
    lists: {
      job: "A list in order, searched, picked from and ticked.",
      open: ["pick", "search", "sort", "ticked"],
    },
    screen: {
      job: "The screen: its width and columns, what waits for a paint, refs that clean up, and animation.",
      open: ["after-paint", "columns", "motion", "ref", "reveal", "viewport"],
    },
    history: {
      job: "Studio's place in the browser's history: going back, links, and what an entry or a reload finds again.",
      open: ["back", "entry", "left", "link", "navigate"],
    },
    saved: {
      job: "What this device holds for the account signed in: whose it is, saved settings, and forgetting them for another.",
      open: ["account", "account-reset", "persisted"],
    },
    gestures: {
      job: "Fingers and pointers: drags, taps, pinches, swiping pages and dragging into order.",
      open: ["drag", "page-pan", "pinch", "reorder", "strip", "taps"],
    },
    scroll: {
      job: "Scrolling: the page as its own scroller, one read a frame, rows drawn only in view, and the status-bar tap.",
      open: [
        "above",
        "document-scroll",
        "pressing",
        "scroll-frame",
        "scrolling",
        "status-tap",
        "status-tap-ios",
        "virtual",
      ],
    },
    playback: {
      job: "Playing videos: whether one can be seen, starting and stopping it, and its sound.",
      open: ["play", "seen", "sound"],
    },
    keys: {
      job: "Keyboard shortcuts: each surface's keys and labels, and which one a press goes to.",
      open: ["shortcut-keys", "shortcuts"],
    },
  },
  ui: {
    marks: {
      job: "What is only looked at: icons, spinners, progress, ticks, empty and failed states, a stored name and text cut to fit.",
      open: [
        "clamped-text",
        "empty",
        "error-message",
        "icon",
        "loading-sign",
        "progress",
        "selection-marks",
        "stored-id",
        "studio-mark",
      ],
    },
    buttons: {
      job: "What is pressed: buttons, links, chips and a segmented choice, with the indicator that slides between tabs.",
      open: ["button", "chips", "segmented", "tab-indicator", "text-link"],
    },
    notices: {
      job: "Tells the person something: toasts with Undo, the place they show, copying, and notices that wait for an answer.",
      open: [
        "clipboard",
        "copy-button",
        "env-callout",
        "new-pill",
        "notice-slot",
        "toast",
        "undo",
        "update-notice",
      ],
    },
    layers: {
      job: "What opens over the page: dialogs, sheets, popups and full screens, how each closes and what it covers.",
      open: ["backdrop", "modal", "opening", "overlay", "popup", "screen", "sheet"],
    },
    // `menu-rows.fixture` is open to other areas' tests alone.
    menus: {
      job: "Menus of every kind and the one order their rows keep, from a button, a right click or a Sort.",
      open: ["context-menu", "menu", "menu-items", "menu-rows.fixture", "sort-menu"],
    },
    rows: {
      job: "What a page lists: sections, setting and record rows, facts, tables, tags, folds and dragging rows into order.",
      open: [
        "detail-section",
        "fold",
        "group",
        "reorder",
        "row",
        "section",
        "stat-table",
        "tag-list",
      ],
    },
    fields: {
      job: "What a form takes: text, a choice, a switch, a number and a colour.",
      open: [
        "checkbox",
        "select",
        "slider",
        "stepper",
        "swatches",
        "switch",
        "text-field",
        "written-area",
      ],
    },
    text: {
      job: "Longer words: Markdown with its code, a long text cut short, and the words a change replaced.",
      open: ["long-text", "markdown", "markdown-code"],
    },
    pickers: {
      job: "Choosing from a long list: its chip, its popup's two parts, and picking one or many by group.",
      open: ["grouped-picker", "many-picker", "picker-chip", "picker-columns"],
    },
    filters: {
      job: "A list's filters: the popup, its facets and the chips of those in use.",
      open: ["active-filters", "filter-facets", "filter-popup"],
    },
    dialogs: {
      job: "Dialogs opened by a call rather than kept by a screen: confirming, naming, picking.",
      open: ["confirm", "dialogs", "dialogs-view"],
    },
    bars: {
      job: "The bars over a list or an item: search and sort, actions, a selection's, and tile size.",
      open: ["action-bar", "selection-bar", "toolbar", "zoom"],
    },
    pages: {
      job: "A page's frame: its scroller, sidebar, layers of sections, pulling to refresh and reading more.",
      open: ["load-more", "page", "pull-to-refresh", "settings-frame", "sidebar"],
    },
    media: {
      job: "Media as tiles and players: what a tile draws and its corners, one still being made, playing a video and its controls.",
      open: ["generating-preview", "tile-corners", "tile-media", "tile-view", "video-controls"],
    },
    deck: {
      job: "The swipe deck Dream, Review, Storyboard and Browse share: its cards, gestures, keys and bar.",
      open: ["deck-actions", "deck-card", "deck-clip", "deck-frame", "deck-stack", "deck-swipe"],
    },
  },
  data: {
    cache: {
      job: "How Studio's answers are kept: their keys and reads, Settings' own among them, edits to paged lists, and sharing what a new answer leaves the same.",
      open: ["client", "lists", "options", "queries", "settings"],
    },
    // The rule for cache keys and the reads that fill them. Each key has one home. Core ones are in
    // `src/data`, and so are a plugin's, in this folder, once something that can't import its
    // feature needs them: `src/queries`, another plugin or a feature below it. The Library's are in
    // `library`, beside its records. Any other plugin keeps its own in its feature's one `cache.ts`,
    // in whichever of its folders, which features above it may read too, as the Library does
    // Civitai's; a core feature has none. A read sits with its key, unless one feature alone makes
    // it, which then keeps it beside its hooks. A home loads no hooks and nothing from
    // `src/queries`, so a plugin's event handlers use it too. `studio/cache-keys` (`lint.js`) keeps
    // every key it can see in its home.
    "plugin-cache": {
      job: "The keys of the plugins that `src/queries`, another plugin or a lower feature needs, and the reads they share.",
      open: ["cloud", "compare", "dream", "hides", "mcp", "shares", "taste"],
    },
    models: {
      job: "A model as Studio reads it: its name and state, whether it can run, and how long a prompt waits for one to load.",
      open: ["model-wait", "models"],
    },
    // `fixtures` is open to other areas' tests alone.
    items: {
      job: "Jobs and gallery items as the cache holds them, each change reaching every list that shows it.",
      open: ["fixtures", "jobs", "media"],
    },
    prompts: {
      job: "What the assistant and the composer read: text models, what is written in the background, recent prompts and work defaults.",
      open: ["assistant", "composer"],
    },
    library: {
      job: "The Library's records, files and downloads, and the events that change them.",
      open: ["library", "library-keys"],
    },
    plugins: {
      job: "What a web plugin gives Studio, and loading the events of those that run.",
      open: ["catalogue", "define", "registry"],
    },
    // `stream` is open to the server's test alone.
    changes: {
      job: "What changes the cache: the account's event stream, what finished while away, and a person's own changes shown at once.",
      open: ["away", "mutations", "stream", "sync"],
    },
  },
  queries: {
    // The fixtures are open to other areas' tests alone.
    client: {
      job: "The one query client, and how a screen reads through it: one reader for all, by ID in batches, and reporting what failed.",
      open: ["client", "gate", "observed", "sent.fixture", "within.fixture"],
    },
    account: {
      job: "The account signed in: who it is, its settings and what it may use, its event stream, and what administrators read for all.",
      open: ["admin", "events", "locked", "mcp", "settings"],
    },
    models: {
      job: "Models as screens list them, what new work starts with, and the text models the assistant writes with.",
      open: ["assistant", "credits", "models", "work"],
    },
    jobs: {
      job: "The queue and its jobs, by ID or by run, and what this browser is uploading.",
      open: ["job-batch", "jobs", "references", "runs", "uploads"],
    },
    media: {
      job: "Gallery items and every change to them, their collections, and the saved characters in them.",
      open: ["characters", "collections", "media"],
    },
    plugins: {
      job: "What more than one feature needs of Dream, Taste and Compare; the rest is each plugin's own.",
      open: ["compare", "projects", "suggestions", "taste"],
    },
    library: {
      job: "The Library's records, files and downloads.",
      open: ["library"],
    },
  },
  app: {
    pages: {
      job: "Studio's pages as every feature knows them: their order and tabs, the slots the shell fills, reading ahead, recovering when one fails to load, and the account's theme.",
      open: [
        "away-notice",
        "guard",
        "moved",
        "pages",
        "plugins",
        "sheets",
        "slots",
        "theme-sync",
        "warm",
        "warm-images",
      ],
    },
    gallery: {
      job: "What the gallery is set to show and what is selected in it, for whatever opens, narrows or acts on it.",
      open: ["gallery-link", "gallery-state", "selected"],
    },
    browse: {
      job: "Which outside site is open over a page, the addresses that open one, and a browsed prompt made ready for Studio.",
      open: ["browse-entries", "browse-prompt", "browsing", "civitai-link", "site-marks"],
    },
    viewer: {
      job: "Opening the viewer and the composer over a page, and the strip of thumbnails under one.",
      open: ["over", "strip-row", "viewer-link"],
    },
    items: {
      job: "What an item's menus act with: the counts, models and sizes chosen for it, and how long a job has left.",
      open: ["item-choices", "item-models", "job-time", "review-first", "upscale-sizes"],
    },
    // The slot and the words alone: how one tool's answer reads stays with the plugin that has it.
    tools: {
      job: "How a chat reads a tool's answer: what a card holds, the words one is made of, and the readers each plugin gives.",
      open: ["readers", "words"],
    },
    // What a record is, and the rows menus show templates in; never the list, form or requests of a
    // page, which the Library keeps. A module only one feature uses belongs in that feature.
    library: {
      job: "What a Library record holds and how a list words it, and templates in the folders every menu shows them under.",
      open: ["library-data", "record-line", "template-menu"],
    },
    enhance: {
      job: "Enhance as the composer, a chat and the account choose it: its levels and add-ons, what the account starts with, and their rows.",
      open: ["enhance", "enhance-fields", "enhance-rows"],
    },
    // A module here says what is open or handed over, and opens it. The screen, its form and its
    // requests stay with the feature that owns them, and so does an opener no other feature calls.
    openers: {
      job: "Opening something that belongs to a feature higher up: a character, New Project, a record, Report, a storyboard, an Iterate session, a chat or Suggestions.",
      open: [
        "characters",
        "handover",
        "new-project",
        "project-downloads",
        "record-editor",
        "report",
        "storyboard-draft",
        "suggestions-button",
        "trails",
      ],
    },
  },
  models: {
    ".": {
      job: "Media and chat models as every screen lists and picks them, and what a model's card allows.",
      open: [
        "chat-model-list",
        "chat-model-options",
        "chat-prefs",
        "chat-presets",
        "lora-base",
        "model-list",
        "model-select",
        "profile",
        "thinking",
        "unreviewed",
      ],
    },
  },
  config: {
    ".": {
      job: "Studio's own settings as rows on whichever page shows them: each one's label, page, choices and editor.",
      open: ["config-choices", "key-title", "placed"],
    },
  },
  composer: {
    draft: {
      job: "Each output's draft: what it holds, the model it runs on, how it is saved, cleared and undone, and Studio's request for it.",
      open: ["character-prompt", "current", "draft", "library-record", "prompt-steps"],
    },
    voices: {
      job: "The Voice chip, and saving, changing and forgetting a voice to clone again.",
      open: ["voice", "voice-form"],
    },
    references: {
      job: "The References chip and strip, and the picker of gallery items and uploads that Chat and characters share.",
      open: ["reference-filters", "reference-grid"],
    },
    characters: {
      job: "The Characters chip and picker, and Character's row in every item's menu.",
      open: ["character-chip", "character-row", "reference-characters"],
    },
    mask: {
      job: "The Mask chip and the editor that paints one.",
      open: ["mask-ask", "mask-editor"],
    },
    settings: {
      job: "The chips for what else a run takes: its model, recipe, size, count, length, voice, seed, sampling, Speed and upscale.",
      open: ["recipes", "size-chip", "speeds"],
    },
    loras: {
      job: "The LoRAs chip: the LoRAs to choose from, their ratings and the stack of those chosen.",
      open: ["lora-rating", "suggested-loras"],
    },
    prompt: {
      job: "How the prompt comes to be: Enhance, the assistant's proposals, recent prompts, Recreate With AI and Iterate's trail.",
      open: ["trail", "write-recreation"],
    },
    compare: {
      job: "The Compare chip and the runs a comparison makes.",
      open: ["compare"],
    },
    submit: {
      job: "Turns the draft into a run: why Generate is blocked, its label, estimate and sending it.",
      open: ["submit"],
    },
    assistant: {
      job: "The AI tools beside the prompt, their status line and the review of what they propose.",
      open: ["prompt-tools"],
    },
    ".": {
      job: "The composer itself: docked, over a viewer or as a phone's sheet, with every chip in its panel.",
      open: ["dock", "panel"],
    },
  },
  items: {
    facts: {
      job: "What an item's settings, sizes and times read as, and what its tile stands for.",
      open: ["facts", "origins", "stands-for"],
    },
    send: {
      job: "Takes an item elsewhere: a copy, file or link, a Dream project, Iterate, or the gallery narrowed to it.",
      open: ["add-to-project", "iterate-row", "share", "show-results"],
    },
    dialogs: {
      job: "The dialogs an item's menus open: Title & Notes, Check Prompt, Fix This, Join Clips, Moodboard and Delete.",
      open: ["dialogs", "item-dialogs"],
    },
    runs: {
      job: "The requests an item's actions make of Studio, and the suggestions they start from.",
      open: ["item-jobs", "suggestions"],
    },
    menus: {
      job: "An item's menus and actions, in one order with one label everywhere, for one item or a selection.",
      open: ["about", "action-menus", "actions", "recreate-menu", "selection-menus", "upscales"],
    },
  },
  gallery: {
    layout: {
      job: "Where every tile goes, across how many columns, and how the grid holds its place and deals a pile as that changes.",
      open: ["columns", "layout", "pile"],
    },
    tile: {
      job: "One tile: its picture, stack, buttons and details, what sets it apart from those beside it, and bringing it into view.",
      open: ["contrast", "reveal", "tile-actions"],
    },
    grid: {
      job: "The virtualised grid of tiles: its input and date scrubber, and what stands in its place while it loads or is empty.",
      open: ["grid", "nothing-yet"],
    },
    filters: {
      job: "The filters: the list query they make, their panel and the chips of those in use.",
      open: ["defaults", "filter-chips", "filter-preload", "filters", "typed-search"],
    },
    review: {
      job: "What the gallery adds to Review's deck: its Undo, Mark Viewed and reading ahead.",
      open: ["deck-undo", "image-ahead"],
    },
    views: {
      job: "What the gallery shows and how: its views, saved views and collections, and its tiles' layout.",
      open: ["display-rows", "view-menu"],
    },
    selection: {
      job: "The selection bar, what it does to many items at once, and the gallery's keys.",
      open: [],
    },
    ".": {
      job: "Images, Videos and Audio themselves: the toolbar, importing, the results and where each list was left.",
      open: ["gallery"],
    },
  },
  viewer: {
    stage: {
      job: "What media shows on, in the viewer and Browse's alike: the slides, their zoom, an audio clip's panel, and the bars and Details panel around them.",
      open: ["audio", "layout", "shell", "slides", "zoom"],
    },
    paging: {
      job: "What an open viewer pages through, its place in that list, and the open item as Studio holds it now.",
      open: [],
    },
    details: {
      job: "Details: an item's facts, prompt and its history, LoRAs, where it came from and what it was made from.",
      open: [
        "detail-parts",
        "details",
        "lora-section",
        "origin",
        "prompt-history",
        "review-details",
      ],
    },
    bars: {
      job: "What the bars hold for an item: its heading, actions, thumbnail strip and Upscales.",
      open: ["strip"],
    },
    compare: {
      job: "A comparison's sides: what each is called, and showing them side by side or split.",
      open: ["compare-sides", "compare-split"],
    },
    dialogs: {
      job: "What an item's menus open over any page: Report, and an upscale against its original.",
      open: ["report"],
    },
    ".": {
      job: "The viewer itself: its route, keys and paging, and its bars around the item shown.",
      open: ["viewer"],
    },
  },
  chat: {
    // A chat itself, as every part of Chat reads and changes it. What one part alone asks of Studio or
    // shows stays with that part: a call's requests with the calls, presets with a chat's setup, how
    // far a chat was read with `unread`. Nothing here draws, and nothing is here for want of a place.
    conversation: {
      job: "A chat as the browser holds it: its cache and reads, each change shown at once and put back if refused, messages being sent, how long a reply thought, which chat is open, and what one part of Chat asks of another.",
      open: ["current"],
    },
    answers: {
      job: "What a tool's answer reads as: the items and jobs in it, its links and its rows, a plugin's as `src/app/tools` has them. No components.",
      open: [],
    },
    unread: {
      job: "How far each chat was read, on any of the account's devices, and saving it.",
      open: [],
    },
    unsent: {
      job: "What is written and not yet sent: each chat's text, from the first key until it is sent or the account has it, and a message's attachments.",
      open: [],
    },
    setup: {
      job: "What a chat answers with: its model, thinking, presets, tools, characters, variety, Enhance and Standing Instructions, and a new chat's own until it is made.",
      open: [],
    },
    settings: {
      job: "Chat's pages in Settings and Administration: presets, an account's and everyone's, what new chats start with, and the outside MCP servers they may call.",
      open: ["chat", "chat-presets"],
    },
    box: {
      job: "The message box: writing, attaching and sending, and Attach Files.",
      open: [],
    },
    results: {
      job: "What a call made or found, as tiles: how they lie, what is still to come, their run's controls and the actions under them.",
      open: [],
    },
    calls: {
      job: "A reply's tool calls as cards: what each made or read, running one again or changed, a question, plan or call that waits for the person, and who wrote its prompts.",
      open: [],
    },
    message: {
      job: "One message or reply: its words, reasoning, sent files, actions, versions and the runs it made.",
      open: [],
    },
    menu: {
      job: "A chat's menu, the same on its row and over it: opening, renaming and pinning it, its Dream project, sharing it by a public link, copying and exporting it. Which chats are ticked is kept here too, as its Select starts that and the list is above it.",
      open: [],
    },
    list: {
      job: "The list of chats and Iterate sessions: which it shows, its search, sort, filters and rows, and New.",
      open: [],
    },
    thread: {
      job: "The open chat: its messages and how they load and scroll, and the items a viewer over it pages through.",
      open: [],
    },
    ".": {
      job: "Chat itself: the list beside the open chat or Iterate session, its keys, what it loads ahead and what it does with its events.",
      open: ["events", "plugin"],
    },
  },
  dream: {
    queries: {
      job: "What Dream's pages ask of Studio: the deck's cards, counts, verdicts and discards, Dream's state and settings, and its projects.",
      open: ["deck", "projects"],
    },
    settings: {
      job: "Dream's settings, a page for an account's own and one for all of Studio, and what its hours come to.",
      open: ["dream", "studio-dream"],
    },
    deck: {
      job: "Judging one result at a time, as gallery Review does and Dream's cards build on: the deck's card, bar and menus, and what each verdict means.",
      open: ["review"],
    },
    cards: {
      job: "Dream's own cards: which are dealt and in what order, what each reads as, judging and undoing them, the deck's filters and Morning Picks.",
      open: [],
    },
    projects: {
      job: "Dream's projects: their list, sheet, form and limits, and the projects and changes Dream suggests.",
      open: ["new-project", "projects", "waiting"],
    },
    ".": {
      job: "Dream's pages: the deck's with Dream's status and menu, Discards and Quality; and what it loads ahead and does with its events.",
      open: ["discards", "events", "plugin", "quality", "tool-cards"],
    },
  },
  library: {
    list: {
      job: "What every Library list shares: ticking rows and the bar that acts on them, what waits for review, and boxes by type and family.",
      open: [],
    },
    record: {
      job: "One record of any kind: its editor, with a form for each kind, its menu, and reading it back from a file.",
      open: ["editor"],
    },
    files: {
      job: "Administration › Files, New File and its search of Civitai and Hugging Face, and Radiance's own file of the models it serves.",
      open: ["files", "fleet-queries", "project-downloads", "radiance-config"],
    },
    loras: {
      job: "Administration › LoRAs, and what it does to them: filling in details, checking each not reviewed, testing strengths and bulk actions.",
      open: ["loras"],
    },
    models: {
      job: "Administration › Models, Radiance's and the cloud's: their list, filters, duplicates and bulk actions.",
      open: ["models"],
    },
    templates: {
      job: "Administration › Templates.",
      open: ["templates"],
    },
  },
  settings: {
    monitoring: {
      job: "Administration's Monitoring pages: Performance and its benchmarks, Usage, Workers and Radiance within it, and the figures they share.",
      open: [],
    },
    models: {
      job: "What new work starts with: an account's own models, counts and lengths, Studio's for everyone, and its model for each role.",
      open: [],
    },
    dream: {
      job: "The suggestions Dream and Taste have waiting, on one page as neither may import the other.",
      open: [],
    },
    people: {
      job: "Users and Groups: who has an account, what each may use, and what an administrator sets for one of them.",
      open: [],
    },
    account: {
      job: "The rest of an account's own Settings, a page each: its sign-in, sessions, look and stats.",
      open: [],
    },
    studio: {
      job: "Studio itself: its plugins, the services it reaches, its upkeep, its release and the notice that it needs a restart.",
      open: ["queries", "restart", "restart-banner", "update"],
    },
    shortcuts: {
      job: "Every surface's keyboard shortcuts, as Settings and the ? sheet list them.",
      open: ["shortcut-list"],
    },
    ".": {
      job: "Settings, Administration and Dream's pages as layers: the frame they share, each one's sections and where old addresses lead.",
      open: ["administration", "dream-screen", "settings"],
    },
  },
};

/** Where a file under `src/` sits: its feature, or its folder beneath them, the folder in that and its module. */
export const placeOf = (path: string) => {
  const [, area = "", folder = ".", module = ""] =
    /\/frontend\/src\/(?:features\/)?([^/]+)\/(?:([^/]+)\/)?(.+?)(?:\.tsx?)?$/.exec(path) ?? [];
  return { area, folder, module };
};

/** What is wrong with a file importing another, by the folders PARTS divides their areas into; undefined when nothing is. */
export const inward = (from: string, to: string) => {
  const { area, folder, module } = placeOf(to),
    { area: source, folder: own } = placeOf(from);
  const parts = PARTS[area];
  if (!parts) return undefined;
  const where = folder === "." ? area : `${area}/${folder}`;
  for (const name of source === area ? [own, folder] : [folder])
    if (!parts[name]) return `Give ${area}/${name} its place in PARTS (scripts/parts.ts).`;
  if (source !== area)
    return parts[folder].open.includes(module)
      ? undefined
      : `${where}/${module} is ${area}'s own: import what PARTS (scripts/parts.ts) opens, or open it there.`;
  const order = Object.keys(parts);
  return order.indexOf(folder) > order.indexOf(own)
    ? `${area}/${own} sits below ${folder === "." ? `${area}'s own files` : where}, so it can't import from it (scripts/parts.ts).`
    : undefined;
};
