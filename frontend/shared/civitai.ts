/**
 * Browse Civitai's pages, as paths: `/models`, `/images` and `/videos` with their search and
 * filters, and `/models/<id>` for one model. The browser's link (`?civitai=`), bookmarks and Studio's API
 * (`/api/civitai<path>`) share them, so each is checked once here.
 */
/** Civitai's sites: civitai.com, and civitai.red for mature content. Links from either work. */
export const civitaiHosts = ["civitai.com", "civitai.red"];

export const isCivitaiHost = (host: string) => civitaiHosts.includes(host);

/** A host of Civitai's or under one, such as its media host image.civitai.com. */
export const isCivitaiDomain = (host: string) =>
  civitaiHosts.some((site) => host === site || host.endsWith(`.${site}`));

/** Civitai's page for a model or image (`/models/1`), on civitai.red where it is mature. */
export const civitaiSiteUrl = (path: string, mature = false) =>
  `https://${civitaiHosts[mature ? 1 : 0]}${path}`;

export const civitaiModelTypes = [
  { value: "Checkpoint", label: "Checkpoints" },
  { value: "LoCon", label: "LoCons" },
  { value: "LORA", label: "LoRAs" },
  { value: "VAE", label: "VAEs" },
];
export const civitaiModelSorts = ["Highest Rated", "Most Downloaded", "Most Liked", "Newest"];
export const civitaiImageSorts = ["Most Comments", "Most Reactions", "Newest"];
export const maxCivitaiBaseModels = 10;
export const civitaiRatings = [
  { value: "1", label: "PG" },
  { value: "2", label: "PG-13" },
  { value: "4", label: "R" },
  { value: "8", label: "X" },
  { value: "16", label: "XXX" },
];
export const civitaiRating = (level?: number) =>
  level
    ? civitaiRatings
        .filter(({ value }) => (Number(value) & level) > 0)
        .map(({ label }) => label)
        .join(", ")
    : undefined;

export const civitaiRatingMask = (uncensored: boolean) =>
  civitaiRatings
    .slice(0, uncensored ? civitaiRatings.length : 2)
    .reduce((mask, { value }) => mask | Number(value), 0);

export const civitaiPeriods = [
  { value: "Day", label: "Today" },
  { value: "Week", label: "This Week" },
  { value: "Month", label: "This Month" },
  { value: "Year", label: "This Year" },
  { value: "AllTime", label: "All Time" },
];

export const civitaiViews = [
  { value: "models", label: "Models" },
  { value: "images", label: "Images" },
  { value: "videos", label: "Videos" },
] as const;

export interface CivitaiSearch {
  view: (typeof civitaiViews)[number]["value"];
  /** Words a model's name or description has; images and videos can't be searched by text. */
  query: string;
  /** A tag the models carry, or the name of a selected media tag. */
  tag: string;
  /** Media tags are identified by Civitai's numeric IDs. */
  tagId?: number;
  /** A search of prompts and tags on the media pages already loaded. */
  prompt: string;
  ratings: string[];
  types: string[];
  baseModels: string[];
  sort: string;
  period: string;
  /** A creator's models, images or videos. */
  username: string;
  /** Images or videos made with one model version. */
  modelVersionId?: number;
}
export type CivitaiModelPage = { view: "model"; id: number; ratings: string[] };
export type CivitaiPage = CivitaiSearch | CivitaiModelPage;

/** A saved creator or search: its name and the page it opens. */
export interface CivitaiBookmark {
  id: string;
  name: string;
  path: string;
}
export const maxCivitaiBookmarks = 100;

/** What a path leaves out: the sort and period it shows unless it says otherwise. */
const defaults = {
  models: { sort: "Highest Rated", period: "Month" },
  images: { sort: "Most Reactions", period: "Week" },
  videos: { sort: "Most Reactions", period: "Week" },
};

/**
 * The views each kind of listing opens in until an account chooses its own: the three listings,
 * and models found by a search.
 */
export const civitaiDefaultViews = {
  ...defaults,
  search: { sort: "Highest Rated", period: "AllTime" },
};
export type CivitaiViewKind = keyof typeof civitaiDefaultViews;

/** The kind of listing a search is, whose view it opens in; a creator's page has its own. */
export const civitaiViewKind = (page: CivitaiSearch): CivitaiViewKind | undefined =>
  page.username || page.modelVersionId ? undefined : page.query ? "search" : page.view;
const username = /^[\w.-]{1,50}$/;
const id = (value: string | null) =>
  value && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : undefined;

export function civitaiSearch(
  view: CivitaiSearch["view"],
  patch: Partial<CivitaiSearch> = {},
): CivitaiSearch {
  return {
    view,
    query: "",
    tag: "",
    prompt: "",
    ratings: [],
    types: [],
    baseModels: [],
    username: "",
    ...defaults[view],
    ...patch,
  };
}

/** A creator's page: everything they posted, newest first. */
export const civitaiCreator = (view: CivitaiSearch["view"], username: string) =>
  civitaiSearch(view, { username, sort: "Newest", period: "AllTime" });

/** The page a path names, or nothing for a path the browser doesn't show. */
export function civitaiPage(value: unknown): CivitaiPage | undefined {
  if (typeof value !== "string" || value.length > 2000 || !/^\/[^/]/.test(value)) return;
  if (!URL.canParse(value, "https://civitai.invalid")) return;
  const url = new URL(value, "https://civitai.invalid");
  const params = url.searchParams;
  const ratings = [...new Set(params.getAll("rating"))];
  if (ratings.some((rating) => !civitaiRatings.some(({ value }) => value === rating))) return;
  const model = /^\/models\/(\d+)$/.exec(url.pathname);
  if (model) {
    const modelId = id(model[1]);
    if (modelId && [...params.keys()].every((key) => key === "rating"))
      return { view: "model", id: modelId, ratings };
    return;
  }
  const view = civitaiViews.find(({ value }) => `/${value}` === url.pathname)?.value;
  if (!view) return;
  const allowed =
    view === "models"
      ? ["baseModels", "period", "query", "rating", "sort", "tag", "types", "username"]
      : [
          "baseModels",
          "modelVersionId",
          "period",
          "prompt",
          "rating",
          "sort",
          "tag",
          "tagId",
          "username",
        ];
  if ([...params.keys()].some((key) => !allowed.includes(key))) return;
  const search = civitaiSearch(view, {
    query: params.get("query")?.trim() ?? "",
    tag: params.get("tag")?.trim() ?? "",
    prompt: params.get("prompt")?.trim() ?? "",
    ratings,
    ...(params.has("tagId") && { tagId: id(params.get("tagId")) }),
    types: params.getAll("types"),
    baseModels: params.getAll("baseModels"),
    sort: params.get("sort") ?? defaults[view].sort,
    period: params.get("period") ?? defaults[view].period,
    username: params.get("username") ?? "",
    ...(params.has("modelVersionId") && { modelVersionId: id(params.get("modelVersionId")) }),
  });
  if (
    search.query.length > 200 ||
    search.prompt.length > 200 ||
    search.tag.length > 60 ||
    (params.has("tagId") && !search.tagId) ||
    (view !== "models" && search.tag && !search.tagId) ||
    search.types.length > civitaiModelTypes.length ||
    !search.types.every((type) => civitaiModelTypes.some(({ value }) => value === type)) ||
    search.baseModels.length > maxCivitaiBaseModels ||
    !search.baseModels.every((name) => /^[\w .+-]{1,60}$/.test(name)) ||
    !(view === "models" ? civitaiModelSorts : civitaiImageSorts).includes(search.sort) ||
    !civitaiPeriods.some(({ value }) => value === search.period) ||
    (search.username && !username.test(search.username)) ||
    (params.has("modelVersionId") && !search.modelVersionId)
  )
    return;
  return search;
}

/** A page's path, leaving out what it doesn't change. */
export function civitaiPath(page: CivitaiPage) {
  const params = new URLSearchParams();
  if (page.view !== "model") {
    if (page.query) params.set("query", page.query);
    if (page.tag) params.set("tag", page.tag);
    if (page.tagId) params.set("tagId", String(page.tagId));
    if (page.prompt) params.set("prompt", page.prompt);
  }
  for (const { value } of civitaiRatings)
    if (page.ratings.includes(value)) params.append("rating", value);
  if (page.view !== "model") {
    for (const type of page.types) params.append("types", type);
    for (const name of page.baseModels) params.append("baseModels", name);
    if (page.sort !== defaults[page.view].sort) params.set("sort", page.sort);
    if (page.period !== defaults[page.view].period) params.set("period", page.period);
    if (page.username) params.set("username", page.username);
    if (page.modelVersionId) params.set("modelVersionId", String(page.modelVersionId));
  }
  const search = params.toString();
  const path = page.view === "model" ? `/models/${page.id}` : `/${page.view}`;
  return search ? `${path}?${search}` : path;
}

/** How many filters a search has on. */
export const civitaiFilterCount = (page: CivitaiSearch) =>
  page.types.length +
  page.baseModels.length +
  Number(Boolean(page.tag || page.tagId)) +
  Number(Boolean(page.prompt)) +
  Number(Boolean(page.ratings.length)) +
  Number(Boolean(page.modelVersionId));

export const isCivitaiSort = (page: CivitaiSearch) => page.sort === defaults[page.view].sort;

/**
 * What the page shown can be saved as: a creator's models or images, or a search that narrows the
 * listing. A listing with nothing chosen has nothing to save.
 */
export function civitaiBookmarkTarget(page: CivitaiSearch) {
  const view = civitaiViews.find(({ value }) => value === page.view)!.label;
  if (page.username)
    return {
      name: `${page.username}'s ${view}`,
      path: civitaiPath(civitaiCreator(page.view, page.username)),
      creator: true,
    };
  const path = civitaiPath(page);
  if (path === `/${page.view}`) return;
  const type = (value: string) => civitaiModelTypes.find((entry) => entry.value === value)?.label;
  const period = civitaiPeriods.find(({ value }) => value === page.period)?.label;
  const name = [
    view,
    page.query && `"${page.query}"`,
    page.tag && `#${page.tag}`,
    page.prompt && `"${page.prompt}"`,
    ...civitaiRatings.filter(({ value }) => page.ratings.includes(value)).map(({ label }) => label),
    ...page.types.map(type),
    ...page.baseModels,
    page.modelVersionId && `Version ${page.modelVersionId}`,
    !isCivitaiSort(page) && page.sort,
    page.period !== defaults[page.view].period && period,
  ]
    .filter(Boolean)
    .join(" · ");
  return { name: name.slice(0, 80), path, creator: false };
}

export function isCivitaiBookmark(value: unknown): value is CivitaiBookmark {
  const bookmark = value as CivitaiBookmark;
  if (
    !bookmark ||
    typeof bookmark !== "object" ||
    Object.keys(bookmark).length !== 3 ||
    typeof bookmark.id !== "string" ||
    !bookmark.id ||
    bookmark.id.length > 64 ||
    typeof bookmark.name !== "string" ||
    !bookmark.name.trim() ||
    bookmark.name.length > 80
  )
    return false;
  const page = civitaiPage(bookmark.path);
  return Boolean(page && page.view !== "model" && civitaiPath(page) === bookmark.path);
}
