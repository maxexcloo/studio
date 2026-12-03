/**
 * What Studio sends ComfyUI with each run (extra_data.studio_generation), read
 * back from its queue and history to recover jobs.
 */
export function generationRecord(extraData?: { studio_generation?: GenerationRecord }) {
  return extraData?.studio_generation || {};
}
import type { MediaItem } from "../../frontend/src/types.ts";

type GenerationRecord = Partial<
  Pick<
    MediaItem,
    | "jobId"
    | "prompt"
    | "negative"
    | "model"
    | "createdAt"
    | "width"
    | "height"
    | "settings"
    | "originalPrompt"
    | "writing"
    | "chat"
    | "resultSet"
    | "dream"
  >
> & { ownerId?: string; assistant?: unknown };
