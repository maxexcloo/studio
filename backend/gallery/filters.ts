/**
 * Structured gallery filters. `lora`, `model`, `size`, `aspect`, `origin` and `tag` each take
 * one value or several: any of a filter's values matches, and every filter
 * that is on must match. `workflow` is a single value.
 */
import { galleryOrigin } from "../../shared/gallery-origin.ts";
import { activeLora } from "../../shared/profiles.ts";

type Dimensions = { width?: unknown; height?: unknown };
type Captioned = { caption?: { tags?: unknown } };
type FilterItem = Dimensions &
  Captioned &
  Parameters<typeof galleryOrigin>[0] & {
    model?: unknown;
    settings?: FilterSettings;
    status?: string;
  };
type FilterSettings = {
  loras?: unknown;
  modelName?: unknown;
  profileId?: unknown;
  workflow?: unknown;
};
const textFields = {
  lora: (settings: FilterSettings) => galleryLoraNames(settings.loras),
  model: (settings: FilterSettings, item: FilterItem) => [item.model, settings.modelName],
  workflow: (settings: FilterSettings) => [settings.workflow, settings.profileId],
};
type TextFilter = keyof typeof textFields;
type Filters = Partial<Record<TextFilter | "size" | "aspect" | "tag" | "origin", unknown>>;

export function galleryLoraNames(loras: unknown): string[] {
  return (Array.isArray(loras) ? loras : [])
    .filter((lora) => lora?.name && activeLora(lora))
    .map((lora) => lora.name);
}

/** Long-edge size bands, without overlap: each upper bound is inclusive, the next band starts one pixel above. */
export const gallerySizeBands = [
  { id: "up-to-1k", label: "Up to 1K", detail: "1024 px or less", min: 0, max: 1024 },
  { id: "1k-1.5k", label: "1K–1.5K", detail: "1025–1536 px", min: 1025, max: 1536 },
  { id: "1.5k-2k", label: "1.5K–2K", detail: "1537–2048 px", min: 1537, max: 2048 },
  { id: "over-2k", label: "Over 2K", detail: "More than 2048 px", min: 2049, max: Infinity },
];

/** Orientations, A–Z; within 3% of 1:1 counts as square. */
export const galleryAspects = [
  { id: "landscape", label: "Landscape" },
  { id: "portrait", label: "Portrait" },
  { id: "square", label: "Square" },
];

function dimensions(item: Dimensions | null | undefined) {
  const width = Number(item?.width);
  const height = Number(item?.height);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function sizeBandOf(item: Dimensions | null | undefined) {
  const size = dimensions(item);
  if (!size) return "";
  const longEdge = Math.max(size.width, size.height);
  return gallerySizeBands.find((band) => longEdge >= band.min && longEdge <= band.max)?.id || "";
}

export function aspectOf(item: Dimensions | null | undefined) {
  const size = dimensions(item);
  if (!size) return "";
  const ratio = size.width / size.height;
  return Math.abs(Math.log(ratio)) <= Math.log(1.03)
    ? "square"
    : ratio > 1
      ? "landscape"
      : "portrait";
}

/** A filter's values as a list: a string, an array of them, or nothing; blanks dropped. */
export function filterValues(value: unknown) {
  return (Array.isArray(value) ? value : [value])
    .map((item) => String(item ?? "").trim())
    .filter(Boolean);
}

/** A test for the structured filters, or null when none is on. */
export function galleryFiltersTest(filters: Filters = {}) {
  const terms = (Object.keys(textFields) as TextFilter[])
    .map((key) => ({ key, values: filterValues(filters[key]).map((term) => term.toLowerCase()) }))
    .filter(({ values }) => values.length);
  const sizes = filterValues(filters.size);
  const aspects = filterValues(filters.aspect);
  const tags = filterValues(filters.tag);
  const origins = filterValues(filters.origin);
  if (!terms.length && !sizes.length && !aspects.length && !tags.length && !origins.length)
    return null;
  return (item: FilterItem) => {
    if (origins.length && !origins.includes(galleryOrigin(item))) return false;
    // Matching pending jobs show regardless of their unfinished settings and dimensions.
    if (item.status === "pending") return true;
    const settings = item.settings || {};
    for (const { key, values } of terms) {
      const fields = textFields[key](settings, item);
      if (
        !values.some((term) =>
          fields.some((value) => typeof value === "string" && value.toLowerCase().includes(term)),
        )
      )
        return false;
    }
    // Unknown dimensions only drop out while a size or aspect filter is on.
    if (sizes.length && !sizes.includes(sizeBandOf(item))) return false;
    if (aspects.length && !aspects.includes(aspectOf(item))) return false;
    // Caption tags (domain/captions.ts) match whole.
    if (tags.length && !captionTags(item).some((tag) => tags.includes(tag))) return false;
    return true;
  };
}

/** An item's caption tags, lowercase as the captioner writes them. */
const captionTags = (item: Captioned | null | undefined): string[] =>
  Array.isArray(item?.caption?.tags)
    ? item.caption.tags.filter((tag) => typeof tag === "string")
    : [];

/** The most used caption tags among `items` with their counts, most first, then A–Z. */
export function topCaptionTags(items: Iterable<Captioned>, limit = 30) {
  const counts = new Map<string, number>();
  for (const item of items)
    for (const tag of new Set(captionTags(item))) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, limit)
    .map(([tag, count]) => ({ value: tag, label: tag, count }));
}
