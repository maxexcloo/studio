// What running an item again asks for, on its own model, another or a recipe.
import type {
  JSONValue,
  StoreJobInputInput,
  StoreMedia,
  StoreRecipe,
} from "../../../api/types.gen";
import { takesSource } from "../../../app/items/item-models";
import type { MediaModel } from "../../../queries/models/models";
import { customSize, lengths } from "../../models/profile";

export { takesSource };

/** Drops undefined fields, as the JSON request body would. */
export const plain = (v: StoreJobInputInput) =>
  JSON.parse(JSON.stringify(v) as string) as JSONValue as StoreJobInputInput;

/** What of an item's settings another model runs with: its shape and length within what that model makes. */
function moved(m: StoreMedia, to: MediaModel): StoreJobInputInput {
  const { size, seconds } = m.settings;
  const [w = 0, h = 0] = (size ?? "").split("x").map(Number);
  return {
    // These belong to the item's model, so another runs on its own defaults.
    feather: undefined,
    guidance: undefined,
    loras: undefined,
    rebalance: undefined,
    sampler: undefined,
    scheduler: undefined,
    steps: undefined,
    strength: undefined,
    voice: undefined,
    ...(!to.caps.instructions && { instructions: undefined }),
    ...(m.kind === "image" &&
      w > 0 &&
      h > 0 &&
      !to.cloud && { size: customSize(w, h, to.caps) ?? undefined }),
    ...(m.kind === "video" &&
      !!seconds &&
      to.caps.length &&
      !lengths(to.caps).choices.includes(seconds) && { seconds: undefined }),
  };
}

/**
 * An item's prompt, settings and source again, without its seed or the pool member that served it.
 * A clip is one a request, so audio has no count.
 */
export function rerunRequest(
  m: StoreMedia,
  count: number,
  extra: StoreJobInputInput = {},
  to?: MediaModel,
) {
  const { seed: _seed, served: _served, ...settings } = m.settings;
  return plain({
    ...settings,
    prompt: m.prompt,
    ...(to && to.id !== m.model && moved(m, to)),
    count: m.kind === "audio" ? undefined : count,
    ...extra,
  });
}

/** An item's prompt and source on a recipe's settings. */
export const recipeRequest = (
  m: StoreMedia,
  count: number,
  r: Pick<StoreRecipe, "settings">,
): StoreJobInputInput =>
  plain({
    ...r.settings,
    prompt: m.prompt,
    negative: m.settings.negative,
    instructions: m.settings.instructions,
    references: m.settings.references,
    count: m.kind === "audio" ? undefined : count,
  });
