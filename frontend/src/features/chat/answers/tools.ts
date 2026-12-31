import type { StoreMedia } from "../../../api/types.gen";
import { type ToolResolvers, toolTitle } from "../../../app/tools/words";
import { onAccountReset } from "../../../lib/saved/account-reset";
import { isRecord } from "../../../lib/values/is-record";

/**
 * What a tool's reply holds for the person: its error, the media it returned, whether more match
 * than it returned, the jobs it queued, and whether the person ran the call themselves.
 */
type ToolOutcome = {
  error?: string;
  media: StoreMedia[];
  more: boolean;
  jobs: number[];
  person?: boolean;
};

const isMedia = (value: unknown): value is StoreMedia =>
  isRecord(value) && typeof value.id === "number" && typeof value.kind === "string";

/** Tools whose results list work already queued rather than work of their own. */
export const NON_GENERATION = new Set(["queue", "control_queue"]);

const EMPTY_OUTCOME: ToolOutcome = { media: [], more: false, jobs: [] };
// Bounded cache so Messages, Tools and Tool never JSON.parse the same tool payload repeatedly.
const outcomeCache = new Map<string, ToolOutcome>();
onAccountReset(() => outcomeCache.clear());

/**
 * Reads a tool message's JSON: Studio's tools return media as `{ media, file, thumbnail }` links
 * (search, result, queue), a search's `nextCursor` when more match, and queued work as `jobs`
 * (generate, edit, animate and the rest) or as a list of only jobs (More Like This). A record deeper
 * in a result with an ID and a status, such as a comparison or a Dream card, is no job of the call's.
 */
export function toolOutcome(content: string | undefined): ToolOutcome {
  if (!content) return EMPTY_OUTCOME;
  const cached = outcomeCache.get(content);
  if (cached) return cached;
  const outcome: ToolOutcome = { media: [], more: false, jobs: [] };
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return outcome;
  }
  outcome.person = isRecord(value) && typeof value.person === "string";
  if (isRecord(value) && typeof value.error === "string") {
    const failed = { ...outcome, error: value.error };
    if (outcomeCache.size >= 500) outcomeCache.clear();
    outcomeCache.set(content, failed);
    return failed;
  }
  outcome.more = isRecord(value) && !!value.nextCursor;
  const seen = new Set<number>();
  const isJob = (job: unknown): job is { id: number } =>
    isRecord(job) && typeof job.id === "number" && typeof job.status === "string";
  const jobs = isRecord(value) ? value.jobs : value;
  if (Array.isArray(jobs) && jobs.every(isJob)) outcome.jobs = jobs.map((job) => job.id);
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!isRecord(node)) return;
    if (isMedia(node.media)) {
      if (!seen.has(node.media.id)) outcome.media.push(node.media);
      seen.add(node.media.id);
      return;
    }
    Object.entries(node).forEach(([key, child]) => key !== "jobs" && visit(child));
  };
  visit(value);
  if (outcomeCache.size >= 500) outcomeCache.clear();
  outcomeCache.set(content, outcome);
  return outcome;
}

/**
 * What a call asked for as one plain line of its values: `{"limit":50,"sort":"newest"}` is
 * 50 · Newest. A switch that is on shows as its name, a model as `modelName` has it; nested values are left out.
 */
export function toolLine(json: string | undefined, modelName: ToolResolvers["model"]): string {
  let value: unknown;
  try {
    value = JSON.parse(json || "{}");
  } catch {
    return json ?? "";
  }
  if (!isRecord(value)) return "";
  const word = (key: string, v: unknown) => {
    if (typeof v !== "string") return v;
    const named = /(^|_)models?$/.test(key) ? modelName(v) : v;
    return named === v && /^[a-z_]+$/.test(v) ? toolTitle(v) : named;
  };
  return Object.entries(value)
    .flatMap(([key, v]) => {
      if (v === true) return [toolTitle(key)];
      if (typeof v === "string" || typeof v === "number") return v === "" ? [] : [word(key, v)];
      if (Array.isArray(v))
        return [v.filter((x) => !isRecord(x) && !Array.isArray(x)).map((x) => word(key, x))];
      return [];
    })
    .map((v) => (Array.isArray(v) ? v.join(", ") : String(v)))
    .filter(Boolean)
    .join(" · ");
}
