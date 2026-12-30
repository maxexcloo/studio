import { Box, Film, Image } from "lucide";
import { createSignal } from "solid-js";

import type { CivitaiMediaStats } from "../../api/types.gen";
import { places } from "../../app/browse/browsing";
import { persisted } from "../../lib/saved/persisted";
import type { Columns } from "../../lib/screen/columns";
import { desktop } from "../../lib/screen/viewport";
import { tileShown, type Layout, type TileShow } from "../../ui/media/tile-view";
import { MEDIA_ORDER, MODEL_ORDER } from "./following";

export const NEWEST = "Newest";
export const OLDEST = "Oldest";
/** Civitai's sorts for each kind of listing in pairs of the most alike, the usual pair first. */
export const SORTS = {
  models: [
    ["Highest Rated", "Most Liked"],
    ["Most Downloaded", "Most Collected"],
    [NEWEST, OLDEST],
  ],
  images: [["Most Reactions", "Most Comments"], ["Most Collected"], [NEWEST, OLDEST]],
  videos: [["Most Reactions", "Most Comments"], ["Most Collected"], [NEWEST, OLDEST]],
};
/** Whether a sort ranks over a period: dates list from all time. */
export const ranked = (sort: string) => sort !== NEWEST && sort !== OLDEST;
/** The kinds of listing, each of which keeps a sort of its own. */
export type Kind = keyof typeof SORTS;
type Sorting = { sort: string; period: string };
/** Each kind's usual sort. */
export const USUAL: Record<Kind, Sorting> = {
  models: { sort: "Highest Rated", period: "AllTime" },
  images: { sort: "Most Reactions", period: "Month" },
  videos: { sort: "Most Reactions", period: "Month" },
};
/** How Following opens: the newest first. */
const NEWEST_FIRST = { sort: NEWEST, period: "AllTime" };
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
  DoRA: "DoRA",
  LORA: "LoRA",
  LoCon: "LyCORIS",
  MotionModule: "Motion Module",
  TextualInversion: "Embedding",
  Workflows: "Workflow",
  checkpoint: "Checkpoint",
  controlnet: "ControlNet",
  dora: "DoRA",
  embed: "Embedding",
  locon: "LyCORIS",
  lora: "LoRA",
  lycoris: "LyCORIS",
  model: "Checkpoint",
  upscaler: "Upscaler",
  vae: "VAE",
};
export const typeName = (type: string) => TYPE_NAMES[type] ?? type;
/** A picture's likes and hearts, as its tile counts them. */
export const reactions = (stats?: CivitaiMediaStats) =>
  (stats?.likeCount ?? 0) + (stats?.heartCount ?? 0);
/** Studio installs LoRAs from Civitai; Radiance serves its own converted checkpoints. */
export const installable = (type: string) => type === "LORA" || type === "LoCon" || type === "DoRA";
/**
 * The copy the viewer and feed show. Originals run to many megabytes: a picture requests Civitai's
 * optimised rendition up to 1600 px and a video plays transcoded to the screen's size. Import keeps
 * the original.
 */
export const shownUrl = (m: { url: string; width: number }, video: boolean) =>
  video
    ? m.url.replace("/original=true/", `/transcode=true,width=${desktop() ? 1080 : 720}/`)
    : m.url.replace("/original=true/", `/width=${Math.min(m.width || 1600, 1600)},optimized=true/`);

export type Tab = Kind;
export const TABS = [
  { value: "models", label: "Models", icon: Box },
  { value: "images", label: "Images", icon: Image },
  { value: "videos", label: "Videos", icon: Film },
] satisfies { value: Tab; label: string; icon: typeof Box }[];

/** A filter by something of Civitai's own, shown by its name. */
type Named = { id: number; name: string };
export type View = {
  tab: Tab;
  sorts: Record<Kind, Sorting>;
  /** Following's own sorts, apart from All's. */
  followed: Record<Kind, Sorting>;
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
  /** What tiles show, as the View menu's Show chooses. */
  show: Partial<TileShow>;
  display: Layout;
  columns: Columns;
  savedSort: "newest" | "oldest" | "name" | "nameReverse" | "popular" | "popularReverse";
  // The rest last until the page reloads.
  q: string;
  creator: string;
  /** The newest from every creator followed, in place of Civitai's own listing. */
  following: boolean;
  /** What the account saved of the tab's kind, in place of Civitai's own listing; `list` narrows it to one collection. */
  saved: boolean;
  /** Models filter by a tag's name, media by its ID. */
  tag: string;
  mediaTag?: Named;
  /** The model, or one version of it, whose images show; Models shows the model itself. */
  model?: Named;
  version?: Named;
  /** The post whose images and videos show together. */
  post?: Named;
  /** The time one creator's or model's listing covers. */
  within: string;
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
  post: undefined,
  within: "AllTime",
};
/** The browser's tab, sorts, filters and display, kept per account; searches and links only until a reload. */
export const [view, setView] = persisted<View>(
  "civitai",
  {
    tab: "models",
    installed: false,
    sorts: USUAL,
    followed: { models: NEWEST_FIRST, images: NEWEST_FIRST, videos: NEWEST_FIRST },
    hideOwned: false,
    show: {},
    display: "masonry",
    columns: [2, 5],
    savedSort: "newest",
    q: "",
    following: false,
    saved: false,
    list: undefined,
    ...FILTERS,
  },
  false,
  [
    "q",
    "creator",
    "following",
    "saved",
    "tag",
    "mediaTag",
    "model",
    "version",
    "post",
    "within",
    "list",
  ],
);
// Saved was a tab once.
if (!(view.tab in SORTS)) setView({ tab: "models" });

/** What tiles show: everything, until chosen. */
export const shown = () => tileShown(view.show);

/** Whether the models listed are only those this Studio has. */
export const installedOnly = () => view.tab === "models" && view.installed;
export const isMedia = () => view.tab === "images" || view.tab === "videos";
/** A phone's grid of pictures runs edge to edge as a photo grid: no gaps, corners or rings. */
export const flush = () => !desktop() && view.display === "grid" && isMedia();
const NO_FILTERS = { ...FILTERS, hideOwned: false, installed: false };
export type Filter = keyof typeof NO_FILTERS;
/** Use Default: no filters, or none of those named. */
export const clearFilters = (keys = Object.keys(NO_FILTERS) as Filter[]) =>
  setView(Object.fromEntries(keys.map((k) => [k, NO_FILTERS[k]])) as Partial<View>);
/** Whether the listing is one creator's or model's, or those followed, which shows whole rather than narrowed by base model. */
export const scoped = () =>
  view.following || !!(view.creator || view.model || (isMedia() && (view.version || view.post)));
/** The kind of listing on screen. */
export const kind = (): Kind => view.tab;
/** Which sorts the listing keeps its own in: Following's are apart from All's. */
const sorting = () => (view.following ? "followed" : "sorts");
/** Whether Studio puts the listing in order itself, which takes a sort whose figure Civitai gives. */
const ordered = () => view.following || installedOnly();
const offered = (sort: string) => !ordered() || sort in (isMedia() ? MEDIA_ORDER : MODEL_ORDER);
/** The listing's sorts, in pairs of the most alike. */
export const sorts = () =>
  SORTS[kind()].map((pair) => pair.filter(offered)).filter((pair) => pair.length);
/** The listing's sort. */
export const sort = () => {
  const { sort } = view[sorting()][kind()];
  return offered(sort) ? sort : USUAL[kind()].sort;
};
/** Whether the listing's ranked sorts look over a time: not a post or what is installed, which show whole. */
export const spans = () => !(isMedia() && view.post) && !installedOnly();
/** Whether the listing's time is its own, not its kind's: one creator's or model's. */
const own = () => scoped() && !view.following;
/** The listing's period: Newest and Oldest show from all time, as a creator's or model's do until one is chosen. */
export const period = () =>
  !spans() || !ranked(sort()) ? "AllTime" : own() ? view.within : view[sorting()][kind()].period;
export const setSort = (sort: string, period?: string) => {
  const key = sorting();
  const usual = view[key][kind()].period;
  setView({
    ...(own() && period && { within: period }),
    [key]: { ...view[key], [kind()]: { sort, period: own() ? usual : (period ?? usual) } },
  });
};
/** One trail step: full view snapshot (including non-URL filters) plus the address (for open model/media). */
export type TrailStep = {
  address: string;
  view: Pick<
    View,
    | "tab"
    | "installed"
    | "hideOwned"
    | "q"
    | "following"
    | "saved"
    | "list"
    | "types"
    | "bases"
    | "ratings"
    | "prompted"
    | "lengths"
    | "creator"
    | "tag"
    | "mediaTag"
    | "model"
    | "version"
    | "post"
    | "within"
    | "sorts"
    | "followed"
  >;
};
const snapshot = (): TrailStep["view"] => ({
  tab: view.tab,
  installed: view.installed,
  hideOwned: view.hideOwned,
  q: view.q,
  following: view.following,
  saved: view.saved,
  list: view.list,
  types: [...view.types],
  bases: [...view.bases],
  ratings: [...view.ratings],
  prompted: view.prompted,
  lengths: [...view.lengths],
  creator: view.creator,
  tag: view.tag,
  mediaTag: view.mediaTag,
  model: view.model,
  version: view.version,
  post: view.post,
  within: view.within,
  sorts: {
    models: { ...view.sorts.models },
    images: { ...view.sorts.images },
    videos: { ...view.sorts.videos },
  },
  followed: {
    models: { ...view.followed.models },
    images: { ...view.followed.images },
    videos: { ...view.followed.videos },
  },
});
/** The steps gone through, newest last: Back returns to each with its filters intact. */
export const [trail, setTrail] = createSignal<TrailStep[]>([], { ownedWrite: true });
/** Notes where the browser is as it moves elsewhere: to another listing or item. */
export function step() {
  const from = places().civitai;
  if (from) setTrail((t) => [...t.slice(-19), { address: from, view: snapshot() }]);
}
/** Restores a saved trail step's full view state (including filters not carried in the URL). */
export function restoreStep(saved: TrailStep) {
  setView(saved.view);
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
    saved: false,
    list: undefined,
    tag: "",
    mediaTag: undefined,
    model: undefined,
    version: undefined,
    post: undefined,
    within: "AllTime",
    ...patch,
  });

/** The model whose own page Models lists alone, where one is the place open. */
export const oneModel = () => (view.tab === "models" ? view.model : undefined);
/** Opens a saved place under the kind shown, its sort, time and filters staying as they are. */
export const openSaved = (patch: Partial<View>) =>
  showOnly({ tab: view.tab, within: period(), ...patch });

/** The words or tag on screen as a search to save, with whose or which model's they look through. */
export function searchToSave() {
  const tag = isMedia() ? view.mediaTag?.name : view.tag;
  if (view.saved || view.following || !(view.q || tag)) return undefined;
  const id = tag === view.mediaTag?.name && view.mediaTag?.id;
  const p = new URLSearchParams({
    ...(view.q && { q: view.q }),
    ...(tag && { tag }),
    ...(id && { tagId: String(id) }),
    ...(view.creator && { username: view.creator }),
    ...(view.model && { modelId: String(view.model.id) }),
    ...(isMedia() && view.version && { modelVersionId: String(view.version.id) }),
    ...(isMedia() && view.post && { postId: String(view.post.id) }),
  });
  const name = [view.creator, view.q && `"${view.q}"`, view.model?.name, tag]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 80);
  return { key: p.toString(), name };
}

/** The filters a search saved long ago may hold, each a list. */
const HOLDS = { types: "types", baseModels: "bases", rating: "ratings" } as const;

/**
 * Whether a saved search is the listing on screen. Images and videos filter by a tag's ID, so `tag`
 * is the name of the one that place was opened with where they have none.
 */
const isSearch = (key: string, tag: string | undefined) => {
  const p = new URLSearchParams(key);
  const now = {
    q: view.q,
    tag,
    username: view.creator,
    modelId: view.model?.id,
    modelVersionId: view.version?.id,
    postId: view.post?.id,
  };
  return (
    Object.entries(now).every(
      ([field, value]) => (p.get(field) ?? "").toLowerCase() === String(value ?? "").toLowerCase(),
    ) &&
    Object.entries(HOLDS).every(
      ([field, list]) =>
        !p.has(field) || p.getAll(field).sort().join() === view[list].toSorted().join(),
    )
  );
};
/** Whether a saved search holds a filter: always its creator and tag, the rest where it kept them. */
export const searchHolds = (key: string, filter: Filter) =>
  ["creator", "mediaTag", "tag"].includes(filter) ||
  Object.entries(HOLDS).some(
    ([field, list]) => list === filter && new URLSearchParams(key).has(field),
  );
/** The saved search open, under any kind; the one that also holds its filters before one that doesn't. */
export function openSearchOf<T extends { key: string }>(searches: T[]) {
  if (view.saved || view.following) return undefined;
  const byLength = searches.toSorted((a, b) => b.key.length - a.key.length);
  const own = isMedia() ? view.mediaTag?.name : view.tag;
  return (
    byLength.find((s) => isSearch(s.key, own || view.tag)) ??
    byLength.find((s) => isSearch(s.key, own))
  );
}

/** Opens a saved search under the kind shown. */
export function openSearch(key: string) {
  const p = new URLSearchParams(key);
  const named = (key: string, noun: string) =>
    p.has(key) ? { id: Number(p.get(key)), name: `${noun} ${p.get(key)}` } : undefined;
  const tag = p.get("tag") ?? "";
  openSaved({
    q: p.get("q") ?? "",
    creator: p.get("username") ?? "",
    tag,
    mediaTag: p.has("tagId") ? { id: Number(p.get("tagId")), name: tag } : undefined,
    model: named("modelId", "Model"),
    version: named("modelVersionId", "Version"),
    post: named("postId", "Post"),
    ...Object.fromEntries(
      Object.entries(HOLDS).flatMap(([field, list]) =>
        p.has(field) ? [[list, p.getAll(field)]] : [],
      ),
    ),
  });
}

/** What the address carries beside the tab and its sort: what would otherwise go with a reload. */
const HELD = ["q", "creator"] as const;
const NAMED = ["mediaTag", "model", "version", "post"] as const;
/** A version the listing is of goes by `modelVersion`, as `version` is the open model's. */
const param = (key: (typeof NAMED)[number]) => (key === "version" ? "modelVersion" : key);

/** What is open over the listing: a model, at one of its versions and samples, or an image or video. */
export type Open = {
  model?: { id: number; version?: number; sample?: number };
  media?: { id: number; kind: string };
};

/**
 * The listing as Browse's address holds it, with what is open over it: "/models?sort=Newest",
 * "/models/7?version=70" or "/images/42".
 */
export function place(open: Open = {}, tagged = false) {
  const p = new URLSearchParams();
  for (const key of HELD) if (view[key]) p.set(key, view[key]);
  // A tag's name belongs to Models, or to a saved search open under Images or Videos.
  if ((view.tab === "models" || tagged) && view.tag) p.set("tag", view.tag);
  if (view.following) p.set("following", "1");
  if (view.saved) p.set("saved", view.list ? String(view.list) : "");
  // A version's, post's or tag ID's scope is of images and videos, so Models' address leaves it out.
  for (const key of NAMED)
    if ((isMedia() || key === "model") && view[key])
      p.set(param(key), `${view[key].id} ${view[key].name}`);
  if (!view.saved) {
    p.set("sort", sort());
    if (ranked(sort()) && spans()) p.set("period", period());
  }
  const { model, media } = open;
  const here = view.tab;
  const shown = model ? "models" : media ? (media.kind === "video" ? "videos" : "images") : here;
  if (model?.version) p.set("version", String(model.version));
  if (model?.sample) p.set("sample", String(model.sample));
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
  const listed = tab;
  // One creator's or model's time is its own, not its kind's.
  const whole = ["creator", "model", "modelVersion"].some((key) => p.has(key));
  const key = p.has("following") ? "followed" : "sorts";
  const asked = listed && SORTS[listed].flat().find((s) => s === p.get("sort"));
  only({
    ...(tab && { tab }),
    // My Models was a view of its own once; its address opens Models narrowed to what is installed.
    ...(name === "mine" && { installed: true }),
    q: p.get("q") ?? "",
    creator: p.get("creator") ?? "",
    following: p.has("following"),
    saved: p.has("saved"),
    list: Number(p.get("saved")) || undefined,
    tag: p.get("tag") ?? "",
    mediaTag: named("mediaTag"),
    model: named("model"),
    version: named("modelVersion"),
    post: named("post"),
    ...(PERIODS[p.get("period") ?? ""] && whole && { within: p.get("period")! }),
    // A sort it gives becomes that kind of listing's; one it leaves out stays.
    ...(asked && {
      [key]: {
        ...view[key],
        [listed]: {
          sort: asked,
          period:
            !whole && PERIODS[p.get("period") ?? ""] ? p.get("period")! : view[key][listed].period,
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
  return { model: { id, version, sample: Number(p.get("sample")) || undefined } };
}

/** A screenful: a listing with fewer keeps reading Civitai's pages by itself. */
export const SCREENFUL = 12;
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
