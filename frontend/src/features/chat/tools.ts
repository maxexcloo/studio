import type { StoreMedia } from "../../api/types.gen";

/** What a tool's reply holds for the person: its error, the media it returned, the jobs it queued and their models. */
type ToolOutcome = { error?: string; media: StoreMedia[]; jobs: number[]; models: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isMedia = (value: unknown): value is StoreMedia =>
  isRecord(value) && typeof value.id === "number" && typeof value.kind === "string";

/**
 * Reads a tool message's JSON: Studio's tools return media as `{ media, file, thumbnail }` links
 * (search, result, queue) and queued work as `jobs` (generate, edit_image, animate and the rest).
 */
export function toolOutcome(content: string | undefined): ToolOutcome {
  const outcome: ToolOutcome = { media: [], jobs: [], models: [] };
  let value: unknown;
  try {
    value = JSON.parse(content ?? "");
  } catch {
    return outcome;
  }
  if (isRecord(value) && typeof value.error === "string") return { ...outcome, error: value.error };
  const seen = new Set<number>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isRecord(node)) return;
    if (isMedia(node.media)) {
      if (!seen.has(node.media.id)) outcome.media.push(node.media);
      seen.add(node.media.id);
      return;
    }
    if (Array.isArray(node.jobs))
      for (const job of node.jobs)
        if (isRecord(job) && typeof job.id === "number") {
          outcome.jobs.push(job.id);
          if (typeof job.model === "string" && !outcome.models.includes(job.model))
            outcome.models.push(job.model);
        }
    Object.entries(node).forEach(([key, child]) => key !== "jobs" && visit(child));
  };
  visit(value);
  return outcome;
}

/** A tool's name as people read it: `edit_image` is Edit Image. */
export const toolTitle = (name: string) =>
  name
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
