import { workerReachable } from "../comfy/backends.ts";
import { comfy } from "../comfy/comfy.ts";
import { catalogueStore } from "../library/catalogue.ts";
import { families as modelFamilies } from "../model/family-catalogue.ts";
import { workerInventory } from "../model/worker-models.ts";
import { isRadianceWorker, workerById } from "../runtime/workers.ts";
import {
  type LoraInfo,
  enrichLocalLoraInfo,
  enrichLoraInfo,
  withFamilyRefinements,
} from "./catalogue.ts";

// Imported-only model families still need precise adapter compatibility labels.
const families: Record<string, { label?: string; kind?: string; refines?: { family: string } }> = {
  ...modelFamilies,
  boogu: { label: "Boogu" },
  moss_image: { label: "MOSS Image" },
};

/**
 * What a LoRA was trained for and how to trigger it, from its metadata
 * (kohya's ss_base_model_version, modelspec) through ComfyUI's /view_metadata,
 * and never the file name alone. Nothing is guessed: a LoRA that says nothing
 * clear stays "unknown" and is never marked as not fitting.
 *
 * families: the model families it fits (a Wan 14B LoRA fits Wan 2.1 and 2.2
 * 14B alike); empty when unknown. triggers: its trigger words. about: its own
 * title, for telling a speed LoRA from a style one.
 */

// name -> info, as the worker's metadata gave it.
const cache = new Map<string, LoraInfo>();

/* ------------------------------------------------------------ Metadata */

// Ordered: the more specific names first ("flux 2" before "flux", "wan 2.2 5b" before "wan").
const metadataFamilies: [RegExp, string[]][] = [
  [/flux[-_. ]?3(?:[-_. ]?klein)?(?:\b|[_/])/, ["flux3"]],
  [/moss[-_ ]?image/, ["moss_image"]],
  [/flux[-_. ]?2[-_. ]?klein[-_. ]?9b|klein[-_. ]?9b/, ["flux2_klein_9b"]],
  [/flux[-_. ]?2[-_. ]?klein|klein[-_. ]?4b/, ["flux2_klein_4b"]],
  [/flux[-_. ]?2/, ["flux2_dev", "flux2_klein_4b", "flux2_klein_9b"]],
  [/boogu/, ["boogu"]],
  [/chroma/, ["chroma"]],
  [/flux/, ["flux1"]],
  [/z[-_ ]?image/, ["zimage"]],
  [/qwen[-_ ]?image[-_ ]?2[._]?1/, ["qwen_image_21"]],
  [/qwen[-_ ]?image/, ["qwen_image"]],
  // P-H3-Image is H3's transformer: its LoRA (PrunaAI/P-H3-Image-Comfy) goes on H3's FL2VA.
  [/p[-_ ]?h3[-_ ]?image/, ["minimax_h3"]],
  [/minimax[-_ ]?h3[-_ ]?image/, ["minimax_h3_image"]],
  [/minimax[-_ ]?h3/, ["minimax_h3"]],
  [/wan[-_ ]?2[._]?2.*5b|ti2v/, ["wan22_5b"]],
  [/wan/, ["wan21", "wan22_14b"]],
  [/hunyuan[-_ ]?video[-_ ]?1[._]?5|hunyuan15/, ["hunyuan15"]],
  [/hidream/, ["hidream"]],
  [/lumina|neta/, ["lumina2"]],
  [/krea[-_ ]?2/, ["krea2"]],
  [/anima/, ["anima"]],
  [/auraflow|pony[-_ ]?v7/, ["auraflow"]],
  [/sd[-_ ]?3|stable-diffusion-v3|stable-diffusion-3/, ["sd3"]],
  [/sdxl|stable-diffusion-xl|xl[-_]base|pony|illustrious|noob/, ["sdxl"]],
  [/sd[-_ ]?v?2|stable-diffusion-v2/, ["sd2"]],
  [/sd[-_ ]?v?1|stable-diffusion-v1|sd[-_ ]?1\.5/, ["sd15"]],
];

/** Families from what a LoRA's metadata says it was trained on, or []. */
export function familiesFromMetadata(metadata: Record<string, unknown> | null = {}) {
  const text = [
    "modelspec.architecture",
    "ss_base_model_version",
    "ss_architecture",
    "base_model",
    "modelspec.base_model",
  ]
    .map((key) => metadata?.[key])
    .filter((value) => typeof value === "string")
    .join(" ")
    .toLowerCase();
  if (!text) return [];
  return metadataFamilies.find(([test]) => test.test(text))?.[1] || [];
}

const parseJson = (value: unknown): unknown => {
  if (typeof value !== "string") return value && typeof value === "object" ? value : null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

/**
 * Trigger words: what the trainer wrote down (modelspec's trigger phrase,
 * ai-toolkit's trigger word), else the tags kohya saw on every training image.
 */
export function triggersFromMetadata(metadata: Record<string, unknown> | null = {}) {
  const explicit = [
    metadata?.["modelspec.trigger_phrase"],
    metadata?.trigger_phrase,
    metadata?.trigger_word,
    metadata?.trigger_words,
    metadata?.["ss_trigger_words"],
  ].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
  if (explicit.length) {
    return [
      ...new Set(
        explicit
          .flatMap((value) => value.split(/[,\n]/))
          .map((word) => word.trim())
          .filter(Boolean),
      ),
    ].slice(0, 6);
  }
  const frequency = parseJson(metadata?.ss_tag_frequency);
  if (!frequency || typeof frequency !== "object") return [];
  const counts = new Map<string, number>();
  let images = 0;
  for (const tags of Object.values(frequency)) {
    if (!tags || typeof tags !== "object") continue;
    for (const [tag, count] of Object.entries(tags)) {
      const word = String(tag).trim();
      if (!word || !Number.isFinite(Number(count))) continue;
      counts.set(word, (counts.get(word) || 0) + Number(count));
    }
  }
  // Datasets that give their image count; otherwise the most frequent tag stands in for it.
  const datasets = parseJson(metadata?.ss_dataset_dirs);
  if (datasets && typeof datasets === "object")
    images = Object.values(datasets).reduce<number>(
      (sum, item: { img_count?: unknown } | null) => sum + (Number(item?.img_count) || 0),
      0,
    );
  const top = Math.max(0, ...counts.values());
  const every = images || top;
  if (!every) return [];
  return (
    [...counts.entries()]
      .filter(([, count]) => count >= every * 0.9)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag]) => tag)
      // A caption-long "tag" is a whole sentence, not something to type.
      .filter((tag) => tag.length <= 48)
      .slice(0, 5)
  );
}

/* ------------------------------------------------------------ Description */

const label = (ids: string[]) =>
  [...new Set(ids.map((id) => families[id]?.label).filter(Boolean))].join(" / ");

function describe(metadata: Record<string, unknown>): LoraInfo {
  const found = familiesFromMetadata(metadata);
  // The label names what it was made for; the list also holds the models that share its layout.
  const base = label(found);
  const ids = withFamilyRefinements(found, families);
  const about = ["modelspec.title", "ss_output_name", "name"]
    .map((key) => metadata?.[key])
    .filter((value) => typeof value === "string")
    .join(" ");
  const title = ["modelspec.title", "ss_output_name", "name"]
    .map((key) => metadata?.[key])
    .find((value): value is string => typeof value === "string" && Boolean(value.trim()))
    ?.trim()
    .slice(0, 200);
  const description = metadata?.["modelspec.description"];
  return {
    ...(typeof description === "string" ? { description: description.trim().slice(0, 10000) } : {}),
    ...(title ? { title } : {}),
    families: ids,
    base,
    triggers: triggersFromMetadata(metadata || {}),
    ...(about ? { about: about.slice(0, 200) } : {}),
  };
}

/** What one LoRA is, as far as its metadata has been read; null before that. */
function loraInfo(name: string) {
  return cache.get(name) || null;
}

/**
 * Every listed LoRA's info. `worker`'s ComfyUI hands out the metadata block (no tensor
 * names) through /view_metadata, so each is read a few at a time and remembered;
 * `remote: false` keeps to remembered metadata and the live catalogue definitions.
 */
export async function loraInfos(
  worker: string,
  names: readonly string[] = [],
  { concurrency = 6, remote: ask = true } = {},
) {
  // Only a ComfyUI that is answering is asked: Radiance and a parked ComfyUI use catalogue metadata.
  if (isRadianceWorker(workerById(worker)) || workerReachable(worker) !== true) ask = false;
  const result: Record<string, LoraInfo> = {};
  const remote: string[] = [];
  for (const name of names) {
    const info = loraInfo(name);
    if (info) result[name] = info;
    else if (ask && /\.safetensors$/i.test(name)) remote.push(name);
  }
  async function reader() {
    while (remote.length) {
      const name = remote.shift()!;
      try {
        const metadata = await comfy<Record<string, unknown> | null>(
          worker,
          `/view_metadata/loras?filename=${encodeURIComponent(name)}`,
          {
            timeout: 10_000,
          },
        );
        cache.set(name, describe(metadata && typeof metadata === "object" ? metadata : {}));
      } catch (error) {
        // No metadata block is an answer worth keeping; anything else is tried again next time.
        if (Number((error as { status?: unknown } | null)?.status) === 404)
          cache.set(name, describe({}));
      }
      const info = cache.get(name);
      if (info) result[name] = info;
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, reader));
  // One catalogue view for the whole list, rather than a manifest check per LoRA.
  const view = loraCatalogue().loraView();
  const ranks = new Map(
    workerInventory()
      .files.filter(({ rank }) => (rank ?? 0) > 0)
      .map(({ path, rank }) => [path, rank]),
  );
  for (const name of names) {
    const info = catalogueLoraInfo(name, result[name] || { families: [], triggers: [] }, view);
    const rank = ranks.get(`loras/${name}`);
    result[name] = rank ? { ...info, rank } : info;
  }
  return result;
}

/** The catalogue store (library/catalogue.ts), with entry families read the way LoRA metadata is. */
export const loraCatalogue = () => catalogueStore({ familiesFromMetadata });

/** Provider and local policy metadata can be checked before submitting an optional stack. */
export function catalogueLoraInfo(
  name: string,
  info: LoraInfo = loraInfo(name) || { families: [], triggers: [] },
  // One catalogue (library/catalogue.json) holds provider downloads, LoRA definitions and Studio's
  // edits; this view keeps the shapes the older catalogue files had.
  { sources, catalogue } = loraCatalogue().loraView(),
) {
  return enrichLocalLoraInfo(
    enrichLoraInfo(info, name, sources, familiesFromMetadata, families),
    name,
    catalogue,
    familiesFromMetadata,
    families,
  );
}

/** LoRAs the catalogue marks uncensored (an unknown marker is not); they need Uncensored Models. */
export function uncensoredLoraNames() {
  const entries = loraCatalogue().entries() as Record<
    string,
    { folder: string; file: string; uncensored?: boolean }
  >;
  return new Set(
    Object.values(entries)
      .filter((entry) => entry.folder === "loras" && entry.uncensored === true)
      .map((entry) => entry.file),
  );
}
