import {
  loraCompatibility,
  loraRejection,
  loraRoles,
  loraStrengthIssue,
  loraTypes,
} from "../../shared/profiles.ts";
import type { LoraConstraints } from "../../shared/profiles.ts";
import { strengthRange } from "./policy.ts";

type FamilySpec = { label?: string; kind?: string; refines?: { family: string } };
type Families = Record<string, FamilySpec>;
type Metadata = Record<string, unknown>;
type ReadFamilies = (metadata: Metadata) => string[];
type ModelProfile = NonNullable<Parameters<typeof loraRejection>[1]> & {
  displayName?: string;
  label?: string;
  loraStack?: { adapter?: string } | null;
};

export type LoraInfo = NonNullable<Parameters<typeof loraStrengthIssue>[0]> & {
  about?: string;
  base?: string;
  compatibility?: LoraConstraints;
  description?: string;
  families?: string[];
  guidance?: string;
  hidden?: boolean;
  negative?: string;
  note?: string;
  rank?: number;
  role?: (typeof loraRoles)[number];
  sourceUrl?: string;
  tags?: string[];
  triggers?: string[];
  type?: (typeof loraTypes)[number];
  unavailableReason?: string;
};

type CatalogueEntry = LoraInfo & { baseModel?: unknown; trainedWords?: unknown };
type ProviderEntry = CatalogueEntry & {
  id?: string;
  file?: string;
  folder?: string;
  label?: string;
  version?: string;
};

/** Name-refined models of the same kind share their parent family's adapter layout. */
export function withFamilyRefinements(ids: readonly string[], families: Families) {
  const all = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, spec] of Object.entries(families)) {
      const parentId = spec.refines?.family;
      const parent = parentId ? families[parentId] : undefined;
      if (parentId && parent && spec.kind === parent.kind && all.has(parentId) && !all.has(id)) {
        all.add(id);
        grew = true;
      }
    }
  }
  return [...all];
}

// Local catalogue entries describe installed files; they never become download records.
export function enrichLocalLoraInfo(
  info: LoraInfo,
  name: string,
  catalogue: Record<string, CatalogueEntry> | null | undefined,
  familiesFromMetadata: ReadFamilies,
  families: Families,
): LoraInfo {
  const entry = catalogue && Object.hasOwn(catalogue, name) ? catalogue[name] : null;
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return info;
  const explicit = Array.isArray(entry.families) ? entry.families : null;
  const requested = explicit ?? familiesFromMetadata({ base_model: String(entry.baseModel || "") });
  const detected = info?.families || [];
  // Qwen-Image 2.1 LoRAs read as Qwen-Image from their weights alone; the catalogue says which.
  const compatible =
    !detected.length ||
    requested.some((id) => detected.includes(id)) ||
    (detected.includes("qwen_image") && requested.includes("qwen_image_21"));
  const ids = withFamilyRefinements(
    explicit || (requested.length && compatible) ? requested : detected,
    families,
  );
  const title = typeof entry.title === "string" ? entry.title.trim().slice(0, 300) : "";
  return {
    ...info,
    ...(title ? { title, about: title } : {}),
    families: ids,
    base: ids.length
      ? [...new Set(ids.map((id) => families[id]?.label).filter(Boolean))].join(" / ")
      : info?.base || "",
    ...loraDescriptionMetadata(entry),
    ...loraRoleMetadata(entry),
    ...loraPolicyMetadata(entry),
    ...(Array.isArray(entry.triggers) ? { triggers: cleanTriggers(entry.triggers) } : {}),
    ...(typeof entry.guidance === "string" && entry.guidance.trim()
      ? { guidance: entry.guidance.trim().slice(0, 1000) }
      : {}),
    ...loraPromptMetadata(entry),
    ...(entry.unavailableReason ? { unavailableReason: entry.unavailableReason } : {}),
  };
}

/** Up to 10 tags (LoRA matching, assistant.js) and a negative of its own (lora/prompts.ts). */
export function loraPromptMetadata(
  entry: { tags?: unknown; negative?: unknown } | null | undefined,
) {
  const tags = (Array.isArray(entry?.tags) ? entry.tags : [])
    .filter((tag) => typeof tag === "string" && tag.trim())
    .map((tag) => tag.trim().slice(0, 80))
    .slice(0, 10);
  return {
    ...(tags.length ? { tags } : {}),
    ...(typeof entry?.negative === "string" && entry.negative.trim()
      ? { negative: entry.negative.trim().slice(0, 500) }
      : {}),
  };
}

/** Trigger words, without blanks or a literal "[]" some providers list for "none". */
export function cleanTriggers(values: unknown): string[] {
  return (Array.isArray(values) ? values : [])
    .filter((value) => typeof value === "string" && value.trim() && value.trim() !== "[]")
    .map((value) => value.trim())
    .slice(0, 30);
}

function loraDescriptionMetadata(entry: CatalogueEntry) {
  return {
    ...(typeof entry.description === "string"
      ? { description: entry.description.trim().slice(0, 10000) }
      : {}),
    ...(typeof entry.sourceUrl === "string" && /^https?:\/\//i.test(entry.sourceUrl)
      ? { sourceUrl: entry.sourceUrl }
      : {}),
  };
}

function loraRoleMetadata(entry: CatalogueEntry) {
  return {
    ...(entry.type && loraTypes.includes(entry.type) ? { type: entry.type } : {}),
    ...(entry.role && loraRoles.includes(entry.role) ? { role: entry.role } : {}),
    ...(entry.hidden === true ? { hidden: true } : {}),
    ...(typeof entry.note === "string" ? { note: entry.note.trim().slice(0, 500) } : {}),
  };
}

// Provider metadata refines architecture detection without changing model filenames.
export function enrichLoraInfo(
  info: LoraInfo,
  name: string,
  sources: Record<string, ProviderEntry> | null | undefined,
  familiesFromMetadata: ReadFamilies,
  families: Families,
): LoraInfo {
  const matches = Object.values(sources || {}).filter(
    (source) =>
      /^(?:civitai:\d+:\d+|hf:[^:/\s]+\/[^:/\s]+:[a-f0-9]{40}:[^\r\n]+)$/i.test(source?.id || "") &&
      source.folder === "loras" &&
      source.file === name,
  );
  if (matches.length !== 1) return info;
  const source = matches[0];
  const title = [source.label, source.version]
    .filter((value) => typeof value === "string" && value.trim())
    .join(" · ");
  const baseModel = String(source.baseModel || "").replace(/^qwen\s+2\.1$/i, "Qwen-Image 2.1");
  const providerFamilies = familiesFromMetadata({ base_model: baseModel });
  const detected = info?.families || [];
  const sameArchitecture =
    !detected.length ||
    providerFamilies.some((id) => detected.includes(id)) ||
    (detected.includes("qwen_image") && providerFamilies.includes("qwen_image_21"));
  const ids = withFamilyRefinements(
    providerFamilies.length && sameArchitecture ? providerFamilies : detected,
    families,
  );
  const triggers = cleanTriggers(source.trainedWords);
  return {
    ...info,
    ...loraDescriptionMetadata(source),
    ...loraRoleMetadata(source),
    ...loraPolicyMetadata(source),
    ...(title ? { title, about: title } : {}),
    families: ids,
    base: ids.length
      ? [...new Set(ids.map((id) => families[id]?.label).filter(Boolean))].join(" / ")
      : info?.base || "",
    triggers: triggers.length ? triggers : cleanTriggers(info?.triggers),
  };
}

/** Saved stacks remain intact, but infrastructure weights must not enter the optional effect stack. */
export function optionalLoraIssue(
  loras: readonly { name: string; enabled?: boolean }[] | null | undefined,
  infos: Record<string, LoraInfo>,
) {
  const item = (loras || []).find((lora) => {
    const role = infos[lora.name]?.role;
    return lora.enabled !== false && (role === "acceleration" || role === "supporting");
  });
  if (!item) return "";
  return `${infos[item.name].title || item.name} is ${infos[item.name].role === "acceleration" ? "an acceleration adapter; choose its prepared recipe" : "a supporting file"} and cannot be used as an optional LoRA. Remove it from this stack to generate. Saved stacks have not been changed.`;
}

function loraPolicyMetadata(entry: CatalogueEntry): Partial<LoraInfo> {
  const compatibility = entry.compatibility;
  const constraints =
    compatibility && typeof compatibility === "object" && !Array.isArray(compatibility)
      ? Object.fromEntries(
          (["baseModels", "conditionings", "profileIds"] as const)
            .filter((key) => Object.hasOwn(compatibility, key))
            .map((key) => [
              key,
              Array.isArray(compatibility[key])
                ? compatibility[key]
                    .filter((value) => typeof value === "string" && value.trim())
                    .slice(0, 100)
                : [],
            ]),
        )
      : null;
  const range = strengthRange(entry);
  const recommendedStrength = entry.recommendedStrength ?? entry.strengthRange?.default;
  return {
    ...(constraints && Object.keys(constraints).length
      ? {
          compatibility: {
            ...constraints,
            unlisted: compatibility?.unlisted === "other" ? "other" : "unknown",
          },
        }
      : {}),
    ...(range ? { strengthRange: range } : {}),
    ...(Number.isFinite(recommendedStrength) ? { recommendedStrength } : {}),
  };
}

/** Applies only to user-added effects, with the server's resolved profile context. */
export function optionalLoraPolicyIssue(
  item: { name?: unknown; strength?: unknown },
  info: LoraInfo | null | undefined,
  profile: ModelProfile | null | undefined,
) {
  if (profile?.loraBase?.accepts === false)
    return `${profile.displayName || profile.label || "This model"} takes no LoRAs on ${profile.loraBase.model || "this base"}. Remove them from the stack to generate.`;
  // Deferrals cover Radiance's composed adapter; ComfyUI loads the same file exactly.
  const loraAdapter = profile?.loraStack?.adapter ?? profile?.loraAdapter;
  const unavailable = loraAdapter === "radiance-tags-v1" && info?.unavailableReason;
  if (unavailable) return `${info?.title || item.name}: ${unavailable}`;
  const rejection = loraRejection(info, { ...profile, loraAdapter });
  if (rejection === "unknown")
    return `${info?.title || item.name} has no known model family, so Radiance can't tell whether it fits. Set its family in Library › LoRAs, or remove it from the optional LoRA stack to generate.`;
  if (rejection === "other") {
    // Another family entirely, or a variant the publisher excludes within this family.
    const family =
      loraCompatibility({ families: info?.families }, profile) === "other"
        ? info?.base || info?.families?.join(" / ")
        : "";
    return family
      ? `${info?.title || item.name} is for ${family}, not ${profile?.displayName || profile?.label || "this model"}. Remove it from the optional LoRA stack to generate.`
      : `${info?.title || item.name} does not support this model or conditioning variant. Remove it from the optional LoRA stack to generate.`;
  }
  return loraStrengthIssue(info ?? undefined, item.strength, item.name);
}
