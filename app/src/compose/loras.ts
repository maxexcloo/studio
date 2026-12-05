// The LoRA chip's list: Radiance's adapters for the model, named and grouped by the base model
// their catalogue entry gives, liked ones first and disliked last. When the model's Library record
// names its family, only that family's LoRAs show. Picking one adds its trigger words to the prompt.
import type { LoraInfo } from "@/data/loras";
import { modelName, type Profile } from "@/data/models";
import { type Compose, setPrompt, toggleLora } from "@/state/compose";
import type { Action } from "@/ui/types";

const OTHER = "Other LoRAs";
const key = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
const fits = (family: string, base: string | undefined) =>
  !base || key(base).includes(key(family)) || key(family).includes(key(base));

/** Appends trigger words the prompt doesn't already say. */
function withTriggers(prompt: string, triggers: string[]) {
  const missing = triggers.filter((word) => !prompt.toLowerCase().includes(word.toLowerCase()));
  return missing.length ? [prompt.trim(), missing.join(", ")].filter(Boolean).join(", ") : prompt;
}

export function loraActions(
  state: Compose,
  profile: Profile,
  names: string[],
  catalogue: Map<string, LoraInfo>,
  ratings: Map<string, string>,
): Action[] {
  const on = new Set((state.settings.loras ?? []).map((lora) => lora.name));
  const rank = (name: string) => (ratings.get(name) === "like" ? 0 : ratings.get(name) ? 2 : 1);
  const shown = names
    .map((name) => ({ info: catalogue.get(name), name }))
    // Chosen LoRAs stay listed so they can be removed even when hidden or of another family.
    .filter(
      ({ info, name }) =>
        on.has(name) || (!info?.hidden && (!profile.family || fits(profile.family, info?.base))),
    )
    .map(({ info, name }) => ({
      group: info?.base ?? OTHER,
      info,
      name,
      title: info?.name ?? modelName(name),
    }))
    .toSorted(
      (a, b) =>
        Number(a.group === OTHER) - Number(b.group === OTHER) ||
        a.group.localeCompare(b.group) ||
        rank(a.name) - rank(b.name) ||
        a.title.localeCompare(b.title),
    );
  return shown.map(({ group, info, name, title }) => ({
    ...(ratings.get(name) ? { detail: ratings.get(name) === "like" ? "Liked" : "Disliked" } : {}),
    key: name,
    onPress: () => {
      if (!on.has(name) && info?.triggers.length)
        setPrompt(withTriggers(state.prompt, info.triggers));
      toggleLora(name);
    },
    section: group,
    selected: on.has(name),
    title,
  }));
}
