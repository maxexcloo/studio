import type { LibraryEntry, MediaAIResource } from "../../api/types.gen";
import { count } from "../../lib/values/format";

/** Whether a resource's type, as Civitai or a file's metadata names it, is a LoRA. */
export const isLora = (type?: string) => /^(lora|locon|dora|lyco)/i.test(type ?? "");

/** What recreating an item leaves out: its LoRAs not installed here, and those its model here doesn't take. */
export const leftText = (missing: number, unfit = 0) =>
  [
    missing && `${count(missing, "LoRA")} ${missing === 1 ? "isn't" : "aren't"} installed`,
    unfit && `${count(unfit, "LoRA")} won't run here`,
  ]
    .filter(Boolean)
    .join(", ");

/** Strips A1111/LyCORIS inline tags (`<lora:name:0.8>`) from a prompt for Radiance. */
export function stripLoraTags(prompt: string): string {
  return prompt
    .replace(/<(?:lora|lyco):[^<>]+>/gi, " ")
    .replace(/\s*,\s*(?:,\s*)+/g, ", ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();
}

const norm = (s: string) =>
  s
    .trim()
    .replace(/\.safetensors$/i, "")
    .toLowerCase();

/** Finds an installed Library LoRA matching a file stem, display name or alias. */
export function matchInstalledLora(
  name: string | undefined,
  loras: LibraryEntry[] | undefined,
): LibraryEntry | undefined {
  if (!name || !loras?.length) return undefined;
  const want = norm(name);
  if (!want) return undefined;
  return loras.find((l) => {
    if (!l.installed) return false;
    if (norm(l.id) === want || norm(l.name) === want) return true;
    const aliases = (l.data as { aliases?: string[] } | undefined)?.aliases;
    return !!aliases?.some((a) => norm(a) === want);
  });
}

/** Maps extracted metadata LoRA resources onto installed Library LoRAs with their weights. */
export function matchMetadataLoras(
  resources: MediaAIResource[] | undefined,
  loras: LibraryEntry[] | undefined,
): { name: string; strength: number; enabled: boolean; family?: string; base?: string }[] {
  if (!resources?.length || !loras?.length) return [];
  const seen = new Set<string>();
  const out: {
    name: string;
    strength: number;
    enabled: boolean;
    family?: string;
    base?: string;
  }[] = [];
  for (const r of resources) {
    const matched = matchInstalledLora(r.name, loras);
    if (!matched || seen.has(matched.id)) continue;
    seen.add(matched.id);
    const data = matched.data as { family?: string; base?: string } | undefined;
    out.push({
      name: matched.id,
      strength: r.weight || 1,
      enabled: true,
      family: data?.family,
      base: data?.base ?? matched.source?.baseModel,
    });
  }
  return out;
}
