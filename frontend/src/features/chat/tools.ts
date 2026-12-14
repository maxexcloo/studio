import type { StoreMedia } from "../../api/types.gen";

/**
 * What a tool's reply holds for the person: its error, the media it returned, whether more match
 * than it returned, and the jobs it queued.
 */
type ToolOutcome = { error?: string; media: StoreMedia[]; more: boolean; jobs: number[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const isMedia = (value: unknown): value is StoreMedia =>
  isRecord(value) && typeof value.id === "number" && typeof value.kind === "string";

/**
 * Reads a tool message's JSON: Studio's tools return media as `{ media, file, thumbnail }` links
 * (search, result, queue), a search's `nextCursor` when more match, and queued work as `jobs`
 * (generate, edit_image, animate and the rest).
 */
export function toolOutcome(content: string | undefined): ToolOutcome {
  const outcome: ToolOutcome = { media: [], more: false, jobs: [] };
  let value: unknown;
  try {
    value = JSON.parse(content ?? "");
  } catch {
    return outcome;
  }
  if (isRecord(value) && typeof value.error === "string") return { ...outcome, error: value.error };
  outcome.more = isRecord(value) && !!value.nextCursor;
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
        if (isRecord(job) && typeof job.id === "number") outcome.jobs.push(job.id);
    Object.entries(node).forEach(([key, child]) => key !== "jobs" && visit(child));
  };
  visit(value);
  return outcome;
}

/** A call's arguments as named lines: `{"sort":"newest","tags":["a","b"]}` is Sort newest, Tags a, b. */
export function toolArguments(json: string | undefined): [string, string][] {
  let value: unknown;
  try {
    value = JSON.parse(json || "{}");
  } catch {
    return json ? [["Arguments", json]] : [];
  }
  if (!isRecord(value)) return [];
  return Object.entries(value).map(([key, v]) => [
    toolTitle(key),
    typeof v === "string"
      ? v
      : Array.isArray(v) && v.every((x) => !isRecord(x) && !Array.isArray(x))
        ? v.join(", ")
        : JSON.stringify(v),
  ]);
}

/** A tool's name as people read it: `edit_image` is Edit Image. */
export const toolTitle = (name: string) =>
  name
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
