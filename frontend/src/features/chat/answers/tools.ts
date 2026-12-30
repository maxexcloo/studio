import type { StoreMedia } from "../../../api/types.gen";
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

/** The page of the kind a collection holds most of, Images where none leads. */
const mostly = (kinds: unknown) => {
  const n = (kind: string) => Number(isRecord(kinds) && kinds[kind]) || 0;
  const [first] = ["image", "video", "audio"].sort((a, b) => n(b) - n(a));
  return first === "video" ? "/videos" : first === "audio" ? "/audio" : "/images";
};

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
 * 50 · Newest. A switch that is on shows as its name; nested values are left out.
 */
export function toolLine(json: string | undefined): string {
  let value: unknown;
  try {
    value = JSON.parse(json || "{}");
  } catch {
    return json ?? "";
  }
  if (!isRecord(value)) return "";
  const word = (v: unknown) => (typeof v === "string" && /^[a-z_]+$/.test(v) ? toolTitle(v) : v);
  return Object.entries(value)
    .flatMap(([key, v]) => {
      if (v === true) return [toolTitle(key)];
      if (typeof v === "string" || typeof v === "number") return v === "" ? [] : [word(v)];
      if (Array.isArray(v)) return [v.filter((x) => !isRecord(x) && !Array.isArray(x)).map(word)];
      return [];
    })
    .map((v) => (Array.isArray(v) ? v.join(", ") : String(v)))
    .filter(Boolean)
    .join(" · ");
}

/**
 * A tool's name as people read it: `edit_library` is Edit Library, and an outside server's
 * `home_assistant__turn_on` is Home Assistant · Turn On.
 */
export const toolTitle = (name: string) =>
  name
    .split("__")
    .map((part) =>
      part
        .split("_")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" "),
    )
    .join(" · ");

type Link = { label: string; href: string };

/** The most records one call opens; more are the model's to name. */
const MOST = 6;

/**
 * What a call's result opens in Studio: a comparison it ran or read, a storyboard, a Dream project, a character it
 * saved or a collection it filled or renamed, each by its name, as Studio's own screens show them.
 */
export function toolLinks(name: string, content: string | undefined): Link[] {
  let value: unknown;
  try {
    value = JSON.parse(content ?? "");
  } catch {
    return [];
  }
  if (!isRecord(value) || typeof value.error === "string") return [];
  const records = (list: unknown, one: Record<string, unknown>) =>
    (Array.isArray(list) ? list : [one]).filter(
      (r): r is { id: number; name?: string; title?: string } =>
        isRecord(r) && typeof r.id === "number",
    );
  if (name === "variants" || name === "comparisons")
    return records(value.comparisons, value)
      .slice(0, MOST)
      .map((c) => ({
        label: Array.isArray(value.comparisons) && c.title ? c.title : "Open Comparison",
        href: `/compare/${c.id}`,
      }));
  if (name === "storyboard")
    return records(value.storyboards, value)
      .slice(0, MOST)
      .map((b) => ({ label: b.title || "Open Storyboard", href: `/storyboard/${b.id}` }));
  if (name === "project" || name === "edit_project")
    return records(value.projects, value)
      .filter((p) => p.name)
      .slice(0, MOST)
      .map((p) => ({ label: p.name!, href: `/dream-settings/projects?project=${p.id}` }));
  if (name === "characters" && typeof value.id === "number" && typeof value.name === "string")
    return [
      { label: value.name, href: `/settings/characters?q=${encodeURIComponent(value.name)}` },
    ];
  if (
    name === "gallery" &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.count === "number"
  )
    return [{ label: value.name, href: `${mostly(value.kinds)}?view=collection:${value.id}` }];
  if (name === "civitai") {
    const models = (Array.isArray(value.items) ? value.items : [value]).filter(
      (r): r is { id: number; name: string; type: string } =>
        isRecord(r) &&
        typeof r.id === "number" &&
        typeof r.name === "string" &&
        typeof r.type === "string",
    );
    if (models.length)
      return models
        .slice(0, MOST)
        .map((m) => ({ label: m.name, href: `/browse/civitai/models/${m.id}` }));
  }
  if (name === "reddit" || name === "reddit_look") {
    const raw =
      name === "reddit_look" && Array.isArray(value.posts)
        ? value.posts
        : isRecord(value.post)
          ? [value.post]
          : [value];
    const posts = raw.filter(
      (r): r is { id: string; title: string; subreddit: string } =>
        isRecord(r) &&
        typeof r.id === "string" &&
        typeof r.title === "string" &&
        typeof r.subreddit === "string" &&
        !!r.subreddit,
    );
    if (posts.length)
      return posts.slice(0, MOST).map((p) => ({
        label: p.title,
        href: `/browse/reddit/r/${p.subreddit}/comments/${p.id}`,
      }));
  }
  if (name === "chat_presets") return [{ label: "Chat Settings", href: "/settings/chat" }];
  if (name === "taste" || name === "edit_taste" || name === "tidy_taste")
    return [{ label: "Taste", href: "/dream-settings/taste" }];
  if (name === "dream") {
    if (Array.isArray(value.proposals))
      return [{ label: "Suggestions", href: "/dream-settings/suggestions" }];
    if (Array.isArray(value.cards) || isRecord(value.image) || isRecord(value.video))
      return [{ label: "Open Dream", href: "/dream" }];
  }
  return [];
}
