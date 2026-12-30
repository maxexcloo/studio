// The features divided into folders, each folder with the one job it does. A feature's folders go
// from lowest to highest: each imports only from those before it, and `.`, the files beside them,
// puts them together. `open` is a folder's front door, the modules other features may import, and
// `events` the plugin catalogue (`src/data/plugins/catalogue.ts`); all else in it is its own. They
// are the modules themselves rather than files re-exporting them, so importing one loads nothing
// more. `studio/feature-parts` (`lint.js`) holds imports to this, and `src/parts.test.ts` this to
// the folders.
export type Part = { job: string; open: string[] };

export const PARTS: Record<string, Record<string, Part>> = {
  models: {
    ".": {
      job: "Media and chat models as every screen lists and picks them, and what a model's card allows.",
      open: ["chat-model-list", "model-list", "model-select", "profile"],
    },
  },
  composer: {
    draft: {
      job: "Each output's draft: what it holds, the model it runs on, how it is saved, cleared and undone, and Studio's request for it.",
      open: ["character-prompt", "current", "draft", "library-record", "prompt-steps"],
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
      job: "The chips for what else a run takes: its model, recipe, size, count, length, voice, seed, sampling and upscale.",
      open: ["recipes", "size-chip"],
    },
    loras: {
      job: "The LoRAs chip: the LoRAs to choose from, their ratings and the stack of those chosen.",
      open: ["lora-rating"],
    },
    prompt: {
      job: "How the prompt comes to be: Enhance, the assistant's proposals, recent prompts, Recreate With AI and Iterate's trail.",
      open: ["enhance", "trail", "write-recreation"],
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
      open: ["facts", "stands-for"],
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
      job: "Where every tile goes, and how the grid holds its place and deals a pile as that changes.",
      open: ["layout"],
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
      open: ["filter-chips", "filter-preload", "filters"],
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
  dream: {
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
      open: ["discards", "events", "plugin", "quality"],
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
      open: ["files", "radiance-config"],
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
    config: {
      job: "Studio's own settings as rows on whichever page shows them: each one's label, page, choices and editor.",
      open: ["config-choices", "placed"],
    },
    monitoring: {
      job: "Administration's Monitoring pages: Performance and its benchmarks, Radiance, Usage and Workers, and the figures they share.",
      open: [],
    },
    models: {
      job: "What new work starts with: an account's own models, counts and lengths, Studio's for everyone, and its model for each role.",
      open: [],
    },
    chat: {
      job: "Chat's presets, an account's and everyone's, what its chats start with, and the outside MCP servers they may call.",
      open: [],
    },
    dream: {
      job: "Dream's settings, an account's and Studio's, what its hours come to, and the suggestions it and Taste have waiting.",
      open: [],
    },
    people: {
      job: "Users and Groups: who has an account, what each may use, and what an administrator sets for one of them.",
      open: [],
    },
    account: {
      job: "The rest of an account's own Settings, a page each: its sign-in, look, notices, connections, MCP tokens and stats.",
      open: [],
    },
    studio: {
      job: "Studio itself: its plugins, the services it reaches, its upkeep, its release and the notice that it needs a restart.",
      open: ["restart-banner"],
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

/** What is wrong with a file importing another, by the folders PARTS divides their features into; undefined when nothing is. */
export const inward = (from: string, to: string) => {
  const of = (path: string) =>
    /\/src\/features\/([^/]+)\/(?:([^/]+)\/)?(.+?)(?:\.tsx?)?$/.exec(path)?.slice(1) ?? [];
  const [feature, folder = ".", module] = of(to),
    [source, own = "."] = of(from);
  const parts = PARTS[feature];
  if (!parts) return undefined;
  const where = folder === "." ? feature : `${feature}/${folder}`;
  for (const name of source === feature ? [own, folder] : [folder])
    if (!parts[name]) return `Give ${feature}/${name} its place in PARTS (scripts/parts.ts).`;
  if (source !== feature)
    return parts[folder].open.includes(module)
      ? undefined
      : `${where}/${module} is ${feature}'s own: import what PARTS (scripts/parts.ts) opens, or open it there.`;
  const order = Object.keys(parts);
  return order.indexOf(folder) > order.indexOf(own)
    ? `${feature}/${own} sits below ${folder === "." ? `${feature}'s own files` : where}, so it can't import from it (scripts/parts.ts).`
    : undefined;
};
