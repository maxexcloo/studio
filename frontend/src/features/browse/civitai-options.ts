import { createSignal } from "solid-js";

import type { CivitaiMediaStats } from "../../api/types.gen";
import type { Columns } from "../../lib/columns";
import { persisted } from "../../lib/persisted";
import { desktop } from "../../lib/viewport";
import { places } from "./open";

/** Civitai's sorts for each kind of listing, the usual one first, with Newest, which ranks no period. */
export const NEWEST = "Newest";
export const SORTS = {
  models: ["Highest Rated", "Most Downloaded", "Most Liked", NEWEST],
  images: ["Most Reactions", "Most Collected", "Most Comments", NEWEST],
  videos: ["Most Reactions", "Most Collected", "Most Comments", NEWEST],
};
/** The kinds of listing, each of which keeps a sort of its own. */
export type Kind = keyof typeof SORTS;
type Sorting = { sort: string; period: string };
/** Each kind's usual sort. */
export const USUAL: Record<Kind, Sorting> = {
  models: { sort: "Highest Rated", period: "AllTime" },
  images: { sort: "Most Reactions", period: "Month" },
  videos: { sort: "Most Reactions", period: "Month" },
};
/** Civitai's periods by the name each is shown with. */
export const PERIODS: Record<string, string> = {
  Day: "Today",
  Week: "This Week",
  Month: "This Month",
  Year: "This Year",
  AllTime: "All Time",
};
/** The kinds of model to filter by, as Studio's server names them. */
export const TYPES: Record<string, string> = {
  model: "Checkpoints",
  controlnet: "ControlNets",
  dora: "DoRAs",
  embedding: "Embeddings",
  lora: "LoRAs",
  locon: "LyCORIS",
  upscaler: "Upscalers",
  vae: "VAEs",
  workflow: "Workflows",
};
/** Civitai's rating levels; accounts without uncensored models see PG and PG-13 only. */
export const RATINGS: Record<string, string> = { 1: "PG", 2: "PG-13", 4: "R", 8: "X", 16: "XXX" };
/** An item's rating level: Civitai gives it, or on older records a name of its own. */
const ratingLevel = (level: string) =>
  ({ None: 1, Soft: 2, Mature: 4, X: 8 } as Record<string, number>)[level] ?? Number(level);
export const ratingName = (level: string) => RATINGS[ratingLevel(level)];
/** Whether an item is rated R or above. */
export const mature = (level: string) => ratingLevel(level) >= 4;

// Civitai's model types in plain words; the rest read as Civitai names them.
const TYPE_NAMES: Record<string, string> = {
  Controlnet: "ControlNet",
  LORA: "LoRA",
  LoCon: "LyCORIS",
  MotionModule: "Motion Module",
  TextualInversion: "Embedding",
  Workflows: "Workflow",
  checkpoint: "Checkpoint",
  locon: "LyCORIS",
  lora: "LoRA",
  lycoris: "LyCORIS",
  model: "Checkpoint",
};
export const typeName = (type: string) => TYPE_NAMES[type] ?? type;
/** A picture's likes and hearts, as its tile counts them. */
export const reactions = (stats?: CivitaiMediaStats) =>
  (stats?.likeCount ?? 0) + (stats?.heartCount ?? 0);
/** Studio installs LoRAs from Civitai; Radiance serves its own converted checkpoints. */
export const installable = (type: string) => type === "LORA" || type === "LoCon";

export type Tab = "models" | "images" | "videos" | "saved";
export const TABS: { value: Tab; label: string }[] = [
  { value: "models", label: "Models" },
  { value: "images", label: "Images" },
  { value: "videos", label: "Videos" },
  { value: "saved", label: "Saved" },
];
export const LAYOUTS = [
  { value: "feed", label: "Feed" },
  { value: "grid", label: "Grid" },
  { value: "masonry", label: "Masonry" },
] as const;
type Layout = (typeof LAYOUTS)[number]["value"];

/** A filter by something of Civitai's own, shown by its name. */
type Named = { id: number; name: string };
export type View = {
  tab: Tab;
  sorts: Record<Kind, Sorting>;
  types: string[];
  /** Base models chosen by name. */
  bases: string[];
  /** Only the models this Studio has: its installed LoRAs' and those Radiance serves. */
  installed: boolean;
  /** Rating levels, none for every level the account may see. */
  ratings: string[];
  /** Only images and videos that list their prompt. */
  prompted: boolean;
  /** Only videos of these lengths, none for any. */
  lengths: string[];
  /** Hides models in Library and media already imported, a filter. */
  hideOwned: boolean;
  badges: boolean;
  /** Pins each tile's caption; otherwise it shows on hover. */
  captions: boolean;
  display: Layout;
  columns: Columns;
  savedKind: "" | "models" | "images" | "videos";
  savedSort: "newest" | "oldest" | "name" | "nameReverse" | "popular";
  // The rest last until the page reloads.
  q: string;
  savedQ: string;
  creator: string;
  /** The newest from every creator followed, in place of Civitai's own listing. */
  following: boolean;
  /** Models filter by a tag's name, media by its ID. */
  tag: string;
  mediaTag?: Named;
  /** The model, or one version of it, whose images show. */
  model?: Named;
  version?: Named;
  list?: number;
};

const FILTERS = {
  types: [] as string[],
  bases: [] as string[],
  ratings: [] as string[],
  prompted: false,
  lengths: [] as string[],
  creator: "",
  tag: "",
  mediaTag: undefined,
  model: undefined,
  version: undefined,
};
/** The browser's tab, sorts, filters and display, kept per account; searches and links only until a reload. */
export const [view, setView] = persisted<View>(
  "civitai",
  {
    tab: "models",
    installed: false,
    sorts: USUAL,
    hideOwned: false,
    badges: true,
    captions: true,
    display: "feed",
    columns: [2, 5],
    savedKind: "",
    savedSort: "newest",
    q: "",
    savedQ: "",
    following: false,
    list: undefined,
    ...FILTERS,
  },
  false,
  ["q", "savedQ", "creator", "following", "tag", "mediaTag", "model", "version", "list"],
);

/** Whether the models listed are only those this Studio has. */
export const installedOnly = () => view.tab === "models" && view.installed;
export const isMedia = () => view.tab === "images" || view.tab === "videos";
/** A phone's grid of pictures runs edge to edge as a photo grid: no gaps, corners or rings. */
export const flush = () => !desktop() && view.display === "grid" && isMedia();
/** Use Default: no filters. */
export const clearFilters = () => setView({ ...FILTERS, hideOwned: false, installed: false });
/** Whether the listing is one creator's or model's, or those followed, which shows whole rather than narrowed by base model. */
export const scoped = () =>
  view.following || (isMedia() ? !!(view.creator || view.model || view.version) : !!view.creator);
/** The kind of listing on screen; Saved lists none, so it reads as models. */
export const kind = (): Kind => (view.tab === "saved" ? "models" : view.tab);
/** The listing's sort; those followed list newest first. */
export const sort = () => (view.following ? NEWEST : view.sorts[kind()].sort);
/** The listing's period: a creator's or model's, and Newest, show from all time. */
export const period = () => (scoped() || sort() === NEWEST ? "AllTime" : view.sorts[kind()].period);
export const setSort = (sort: string, period = view.sorts[kind()].period) =>
  setView({ sorts: { ...view.sorts, [kind()]: { sort, period } } });
/** The addresses gone through, newest last: Back returns to each before it leaves Civitai. */
export const [trail, setTrail] = createSignal<string[]>([]);
/** Notes where the browser is as it moves elsewhere: to another tab, listing or item. */
export function step() {
  const from = places().civitai;
  if (from) setTrail((t) => [...t.slice(-19), from]);
}
/** Opens a listing of one thing, such as a creator's models, over whatever was filtered before. */
export function showOnly(patch: Partial<View>) {
  step();
  only(patch);
}
const only = (patch: Partial<View>) =>
  setView({
    q: "",
    creator: "",
    following: false,
    tag: "",
    mediaTag: undefined,
    model: undefined,
    version: undefined,
    ...patch,
  });

/** The listing on screen as a saved search's path, as Studio's server takes it; Saved has none. */
export function listingPath(bases: string[]) {
  if (view.tab === "saved") return undefined;
  const p = new URLSearchParams();
  if (view.tab === "models") {
    if (view.q) p.set("query", view.q);
    for (const t of view.types) p.append("types", t);
    if (view.tag) p.set("tag", view.tag);
  } else {
    if (view.q) p.set("prompt", view.q);
    if (view.model) p.set("modelId", String(view.model.id));
    if (view.version) p.set("modelVersionId", String(view.version.id));
    if (view.mediaTag) {
      p.set("tag", view.mediaTag.name);
      p.set("tagId", String(view.mediaTag.id));
    }
  }
  for (const b of bases) p.append("baseModels", b);
  if (view.creator) p.set("username", view.creator);
  for (const r of view.ratings) p.append("rating", r);
  p.set("sort", sort());
  p.set("period", period());
  return `/${view.tab}?${p}`;
}

/** What a saved search of the listing on screen is called: whose or what it is, then what narrows it. */
export function listingName() {
  const tab = TABS.find((t) => t.value === view.tab)!.label;
  const media = isMedia();
  const usual = USUAL[kind()];
  return [
    view.creator ? `${view.creator}'s ${tab}` : tab,
    view.q && `"${view.q}"`,
    ...(media ? [view.model?.name, view.version?.name, view.mediaTag?.name] : [view.tag]),
    ...view.ratings.map((r) => RATINGS[r]),
    ...(media ? [] : view.types.map((t) => TYPES[t])),
    ...view.bases,
    sort() !== usual.sort && sort(),
    period() !== (scoped() || sort() === NEWEST ? "AllTime" : usual.period) && PERIODS[period()],
  ]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 80);
}

/** Opens a saved search's path in place of the current filters. */
export function openPath(path: string) {
  step();
  const url = new URL(path, "https://studio.invalid");
  const p = url.searchParams;
  const tab = url.pathname.slice(1) as Tab;
  const media = tab !== "models";
  const tagId = Number(p.get("tagId"));
  const named = (key: string, noun: string) =>
    p.get(key) ? { id: Number(p.get(key)), name: `${noun} ${p.get(key)}` } : undefined;
  setView({
    ...FILTERS,
    tab,
    q: p.get("query") ?? p.get("prompt") ?? "",
    types: p.getAll("types"),
    bases: p.getAll("baseModels"),
    ratings: p.getAll("rating"),
    creator: p.get("username") ?? "",
    sorts: {
      ...view.sorts,
      [tab]: {
        sort: p.get("sort") ?? USUAL[tab as Kind].sort,
        period: p.get("period") ?? "AllTime",
      },
    },
    ...(media
      ? {
          mediaTag: tagId ? { id: tagId, name: p.get("tag") ?? "Tag" } : undefined,
          model: named("modelId", "Model"),
          version: named("modelVersionId", "Version"),
        }
      : { tag: p.get("tag") ?? "" }),
  });
}

/** What the address carries beside the tab and its sort: what would otherwise go with a reload. */
const HELD = ["q", "creator", "tag"] as const;
const NAMED = ["mediaTag", "model", "version"] as const;
/** A version the listing is of goes by `modelVersion`, as `version` is the open model's. */
const param = (key: (typeof NAMED)[number]) => (key === "version" ? "modelVersion" : key);

/** What is open over the listing: a model, at one of its versions, or an image or video. */
export type Open = {
  model?: { id: number; version?: number };
  media?: { id: number; kind: string };
};

/**
 * The listing as Browse's address holds it, with what is open over it: "/models?sort=Newest",
 * "/models/7?version=70" or "/images/42".
 */
export function place(open: Open = {}) {
  const p = new URLSearchParams();
  for (const key of HELD) if (view[key]) p.set(key, view[key]);
  if (view.following) p.set("following", "1");
  for (const key of NAMED) if (view[key]) p.set(param(key), `${view[key].id} ${view[key].name}`);
  if (view.tab !== "saved") {
    p.set("sort", sort());
    if (sort() !== NEWEST && !scoped()) p.set("period", period());
  }
  const { model, media } = open;
  const here = view.tab;
  const shown = model ? "models" : media ? (media.kind === "video" ? "videos" : "images") : here;
  if (model?.version) p.set("version", String(model.version));
  // What is open names its own kind, so the tab it lies over goes beside it.
  if (shown !== here) p.set("tab", here);
  const id = model?.id ?? media?.id;
  return `/${shown}${id ? `/${id}` : ""}${p.size ? `?${p}` : ""}`;
}

/** Opens what an address holds, with or without its leading slash, and returns what it had open. */
export function openPlace(place: string) {
  const url = new URL(place.replace(/^\/?/, "/"), "https://studio.invalid");
  const [shown = "", item] = url.pathname.split("/").filter(Boolean);
  const p = url.searchParams;
  const name = p.get("tab") ?? shown;
  const tab = name === "mine" ? "models" : TABS.find((t) => t.value === name)?.value;
  const named = (key: string) => {
    const [id, ...name] = (p.get(key) ?? "").split(" ");
    return Number(id) > 0 ? { id: Number(id), name: name.join(" ") } : undefined;
  };
  const listed = tab && tab !== "saved" ? tab : undefined;
  const asked = listed && SORTS[listed].find((s) => s === p.get("sort"));
  only({
    ...(tab && { tab }),
    // My Models was a view of its own once; its address opens Models narrowed to what is installed.
    ...(name === "mine" && { installed: true }),
    q: p.get("q") ?? "",
    creator: p.get("creator") ?? "",
    following: p.has("following"),
    tag: p.get("tag") ?? "",
    mediaTag: named("mediaTag"),
    model: named("model"),
    version: named("modelVersion"),
    // A sort it gives becomes that kind of listing's; one it leaves out stays.
    ...(asked && {
      sorts: {
        ...view.sorts,
        [listed]: {
          sort: asked,
          period: PERIODS[p.get("period") ?? ""] ? p.get("period")! : view.sorts[listed].period,
        },
      },
    }),
  });
  // Older links name the model open as `open`, its version after a space.
  const [was, wasVersion] = (p.get("open") ?? "").split(" ").map(Number);
  const id = Number(item) || was || 0;
  if (id <= 0) return {};
  if (shown === "images" || shown === "videos") return { media: id };
  // And older ones still name its version as Civitai does.
  const version = Number(p.get("version") ?? p.get("modelVersionId")) || wasVersion || undefined;
  return { model: { id, version } };
}

/** A screenful: a listing with fewer keeps reading Civitai's pages by itself. */
export const SCREENFUL = 12;
/**
 * Whether reading on by itself stops, as what narrows a listing here does so after Civitai answers.
 * Short of a screenful it reads up to ten pages; past one, two pages running with next to nothing
 * that matches stop it, so a rare search never spends Civitai's rate limit.
 */
export function stalled<T>(pages: T[][], wanted: (item: T) => boolean, thin: boolean) {
  if (thin) return pages.length >= 10;
  const last = pages.slice(-2);
  return last.length === 2 && last.every((p) => p.filter(wanted).length < 4);
}

export const LENGTHS: Record<string, string> = {
  short: "Under 10 s",
  medium: "10–30 s",
  long: "Over 30 s",
};
const lengthOf = (seconds: number) => (seconds < 10 ? "short" : seconds <= 30 ? "medium" : "long");
/** Whether the videos shown are narrowed by length. */
export const timed = () => view.tab === "videos" && view.lengths.length > 0;
/** What narrows media here, after Civitai answers; a video Civitai gives no length for is of none. */
export const kept = (item: {
  duration?: number;
  generation?: { prompt?: string };
  mediaId?: number;
}) =>
  (!view.prompted || !!item.generation?.prompt) &&
  (!view.hideOwned || !item.mediaId) &&
  (!timed() || (!!item.duration && view.lengths.includes(lengthOf(item.duration))));
