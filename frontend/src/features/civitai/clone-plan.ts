// What cloning a Civitai item runs here: which of its LoRAs its model takes, and Studio's request.
import type {
  CivitaiGeneration,
  CivitaiUsedResource,
  LibraryEntry,
  StoreCharacter,
  StoreJobInputInput,
} from "../../api/types.gen";
import { isLora, matchInstalledLora, stripLoraTags } from "../../app/browse/browse-prompt";
import { OFF } from "../../app/enhance/enhance";
import { seedOf } from "../../lib/values/seed";
import { askAssistant } from "../../queries/models/assistant";
import type { MediaModel } from "../../queries/models/models";
import { referencesOf, withCharacter } from "../composer/draft/character-prompt";
import { aspectOf, dimensions, slots, usualPixels } from "../models/profile";

/** A LoRA an item used: its installed record here, else the Civitai version to install. */
export type CloneLora = {
  key: string;
  name: string;
  base: string;
  strength: number;
  installed?: string;
  version?: number;
  triggers?: string[];
};

/** The LoRAs an item used, matched to those installed here by Civitai version, else by name. */
export function cloneLoras(
  made: CivitaiGeneration | undefined,
  named: CivitaiUsedResource[],
  library: LibraryEntry[],
): CloneLora[] {
  return (made?.resources ?? []).flatMap((r, i) => {
    const ref = String(r.versionId ?? r.hash ?? "");
    const model = ref ? named.find((n) => n.ref === ref) : undefined;
    if (!isLora(model?.type ?? r.type)) return [];
    const own = model
      ? library.find((l) => l.installed && l.id === model.libraryId)
      : matchInstalledLora(r.name, library);
    return {
      key: `${i}:${ref || r.name}`,
      name: model?.name || own?.name || r.name || "Not Listed by Civitai",
      base:
        model?.baseModel ||
        (own?.data as { base?: string } | undefined)?.base ||
        own?.source?.baseModel ||
        "",
      strength: r.weight || 1,
      installed: own?.id,
      version: model?.versionId,
      triggers: model?.triggers?.length ? model.triggers : undefined,
    };
  });
}

/** The prompt with a character in place of whoever it shows, as `writer` rewrites it for the model. */
export async function recast(
  c: StoreCharacter,
  prompt: string,
  generationModel: string,
  writer: string,
  signal?: AbortSignal,
) {
  const out = await askAssistant(
    {
      action: "ask-change",
      change: `Replace the main subject with the character below, leaving nothing of the original subject's identity, face, hair or body. Keep the pose, action, setting, framing, style, any clothing the character's description doesn't mention and any trigger words. The character: ${c.appearance.trim()}`,
      generationModel,
      mode: "recreate",
      model: writer,
      prompt,
    },
    signal,
  );
  const next = out.patch?.prompt;
  if (typeof next !== "string" || !next.trim())
    throw new Error(`Couldn't put ${c.name} in this prompt. Try again.`);
  return next;
}

/** Studio's request for an item on a model: its prompt and shape, and its steps and guidance where `same` model made it. */
export function cloneRequest(
  item: { width: number; height: number; generation?: CivitaiGeneration },
  model: MediaModel,
  loras: CloneLora[],
  same: boolean,
  character?: StoreCharacter,
): StoreJobInputInput {
  const made = item.generation,
    { caps } = model;
  const kind = caps.kind === "video" ? "video" : "image";
  const number = (text?: string) => {
    const n = Number(text);
    return text && Number.isFinite(n) ? n : undefined;
  };
  // Any whole number a seed may be, up to 64 bits.
  const digits = made?.seed ?? "",
    seed = /^\d+$/.test(digits) && BigInt(digits) < 2n ** 64n ? seedOf(digits) : undefined;
  const prompt = stripLoraTags(made?.prompt ?? "");
  const shape =
    item.width && item.height
      ? dimensions(aspectOf(item.width, item.height), usualPixels(kind, caps), caps)
      : undefined;
  // A character's pictures go where the model takes them; a video's frames aren't references.
  const pictures =
    character && kind === "image" ? referencesOf(character).slice(0, slots(caps).length) : [];
  const own = loras.filter((l) => l.installed);
  return {
    prompt: character ? withCharacter(character, prompt) : prompt,
    ...(character && { characters: [character.id] }),
    ...(caps.negative && made?.negative && { negative: made.negative }),
    ...(shape && { size: `${shape.w}x${shape.h}` }),
    ...(seed !== undefined && { seed }),
    ...(same && !caps.fixedSteps && number(made?.steps) && { steps: number(made?.steps) }),
    ...(same && number(made?.guidance) && { guidance: number(made?.guidance) }),
    ...(kind === "image" && { count: 1 }),
    ...(own.length && { loras: own.map((l) => ({ name: l.installed!, strength: l.strength })) }),
    ...(pictures.length && { references: pictures.map((id) => ({ id, role: "reference" })) }),
    // The post's prompt runs as its creator wrote it.
    enhance: OFF,
    enhanceAddOns: [],
  };
}
