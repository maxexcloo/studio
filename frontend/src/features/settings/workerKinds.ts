import type { JSONValue } from "studio-web/types";

import { object } from "../generation/composer/models";

/** Settings › Workers names each kind of model Radiance serves. */
const kindLabels: Record<string, string> = {
  chat: "Text",
  embedding: "Embeddings",
  image: "Images",
  upscale: "Upscalers",
  video: "Videos",
};

/**
 * A model's kind as its card states it; an upscaler's card says `image_upscale`. A model whose
 * card states none until it has loaded once is Other.
 */
export function kindOf(model: { card: JSONValue; capabilities: { kind?: string } }) {
  if (object(object(model.card).capabilities).image_upscale === true) return kindLabels.upscale!;
  return kindLabels[model.capabilities.kind ?? ""] ?? "Other";
}
