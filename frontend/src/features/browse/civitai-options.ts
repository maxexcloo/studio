export const MODEL_SORTS = ["Highest Rated", "Most Downloaded", "Newest"];
export const MEDIA_SORTS = ["Most Reactions", "Most Comments", "Newest"];
export const PERIODS: Record<string, string> = {
  "All Time": "AllTime",
  "This Year": "Year",
  "This Month": "Month",
  "This Week": "Week",
  Today: "Day",
};
export const KINDS: Record<string, string | undefined> = {
  "All Types": undefined,
  Checkpoints: "model",
  LoRAs: "lora",
  LoCons: "locon",
  VAEs: "vae",
};
export const ALL = "All Bases";

export type Filters = {
  period: string;
  type: string;
  base: string;
  /** A rating level, empty for every level the account may see. */
  rating: string;
  creator: string;
  tag: string;
  /** The model version whose images the media tabs list. */
  version?: { id: number; name: string };
};
export const noFilters = (type = "All Types"): Filters => ({
  period: "All Time",
  type,
  base: ALL,
  rating: "",
  creator: "",
  tag: "",
});

export const named = (map: Record<string, string | undefined>, value: string) =>
  Object.keys(map).find((k) => map[k] === value);

/** A saved page's path read back into the listing's tab, search and filters. */
export function readPage(saved: string) {
  const url = new URL(saved, "https://studio.invalid");
  const p = url.searchParams;
  return {
    tab: url.pathname.slice(1),
    q: p.get("query") ?? p.get("prompt") ?? "",
    sort: p.get("sort"),
    filters: {
      ...noFilters(named(KINDS, p.get("types") ?? "")),
      base: p.get("baseModels") ?? ALL,
      period: named(PERIODS, p.get("period") ?? "") ?? "All Time",
      rating: p.get("browsingLevel") ?? "",
      creator: p.get("username") ?? "",
      tag: p.get("tag") ?? "",
      ...(p.get("modelVersionId")
        ? {
            version: {
              id: Number(p.get("modelVersionId")),
              name: `Version ${p.get("modelVersionId")}`,
            },
          }
        : {}),
    },
  };
}

export type Tab = "models" | "images" | "videos" | "saved";
export const TABS: { value: Tab; label: string }[] = [
  { value: "models", label: "Models" },
  { value: "images", label: "Images" },
  { value: "videos", label: "Videos" },
  { value: "saved", label: "Saved" },
];

// Civitai's model types in plain words; the rest read as Civitai names them.
const TYPE_NAMES: Record<string, string> = {
  Controlnet: "ControlNet",
  LORA: "LoRA",
  MotionModule: "Motion Module",
  TextualInversion: "Embedding",
};
export const typeName = (type: string) => TYPE_NAMES[type] ?? type;
