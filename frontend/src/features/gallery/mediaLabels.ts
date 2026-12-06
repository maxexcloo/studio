import { isComparisonSet } from "../../../../shared/compare";
import type { MediaItem } from "../../../../shared/media";
import type { Profile } from "../../../../shared/profiles";
import { resultDisplayTitle } from "../../../../shared/result-metadata";
import { dateFormat, formatDate, formatShortDate, formatTime } from "../../ui/dates";
import { isProfile, profileName, shownProfileName } from "../generation/payload";
import { enabledLoras } from "./editProfile";

/** The label of the compare variant an item is ("Seed 583061750"), which names what sets it apart. */
export const comparisonVariant = ({ resultSet }: Pick<MediaItem, "resultSet">) =>
  isComparisonSet(resultSet) ? resultSet?.variation : undefined;

export { resultDisplayTitle as mediaTitle } from "../../../../shared/result-metadata";

export function mediaTimestamp(item: Pick<MediaItem, "createdAt" | "galleryAt">, now = new Date()) {
  const value = item.galleryAt || item.createdAt;
  const date = value && new Date(value);
  if (!date || Number.isNaN(date.getTime())) return;
  const day =
    date.toDateString() === now.toDateString()
      ? "Today"
      : (date.getFullYear() === now.getFullYear() ? formatShortDate : formatDate)(date);
  const time = formatTime(date);
  return { value, time, day, label: `${time}, ${day}` };
}

export const modelFile = (value: unknown) =>
  String(value || "")
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, "");

/** The saved profile name or an unambiguous catalogue match for older generations. */
export function mediaProfileName(item: MediaItem, profiles: Profile[]) {
  const { profileName: saved, profileId, modelName, model } = item.settings ?? {};
  if (saved) return shownProfileName(String(saved));
  const exact = profiles.find((profile) => isProfile(profile, profileId || item.model));
  if (exact) return profileName(exact);
  const files = new Set([modelName, model, item.model].map(modelFile).filter(Boolean));
  if (!files.size) return "";
  const names = new Set(
    profiles
      .filter(
        (profile) =>
          profile.kind === item.type &&
          [
            profile,
            ...(profile.backendOptions?.flatMap(({ profile }) => (profile ? [profile] : [])) ?? []),
          ].some(
            ({ model, baseModel }) =>
              files.has(modelFile(model)) || files.has(modelFile(baseModel)),
          ),
      )
      .map(profileName),
  );
  return names.size === 1 ? [...names][0] : "";
}

/** "8 Steps", unless the model's name already says its steps (Turbo 8 Steps). */
const stepsLabel = (model: string, value: unknown) => {
  const steps = Number(value);
  return steps > 0 && !/\b\d+\s+steps?\b/i.test(model) ? `${steps} Steps` : "";
};

/** Its model and steps, as the viewer header and Details › Model name them. */
export function modelSummary(item: MediaItem, profiles: Profile[]) {
  const model = mediaProfileName(item, profiles);
  return [model, stepsLabel(model, item.settings?.steps)].filter(Boolean).join(" · ");
}

/** A recorded seed as digits, or "" when the run chose one it didn't record. */
export function actualSeed(value: unknown) {
  const seed = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  return /^\d+$/.test(seed) ? seed.replace(/^0+(?=\d)/, "") : "";
}

/** The settings a variant can differ in, labelled in the order the line lists them. */
function variantSettings(
  item: MediaItem,
  profiles: Profile[],
  loraTitle: (file: string) => string,
) {
  const settings = item.settings ?? {};
  const model = mediaProfileName(item, profiles);
  const loras = enabledLoras(settings) ?? [];
  const cfg = Number(settings.cfg);
  const seed = actualSeed(settings.seed);
  return new Map(
    (
      [
        ["lora", loras.length ? "" : "No LoRA"],
        ...loras.map(({ name, strength }): [string, string] => [
          `lora:${name}`,
          `${loraTitle(String(name))} ${Number(Number(strength ?? 1).toFixed(2))}`,
        ]),
        ["model", model],
        ["steps", stepsLabel(model, settings.steps)],
        ["cfg", cfg > 0 ? `CFG ${cfg}` : ""],
        ["size", item.width && item.height ? `${item.width} × ${item.height}` : ""],
        ["seed", seed && `Seed ${seed}`],
      ] as [string, string][]
    ).filter(([, label]) => label),
  );
}

/**
 * Finished neighbours of one kind with the same title (tiles carry no prompt, but the title is
 * written from it), batch, chat turn or source.
 */
const related = (a: MediaItem, b: MediaItem) =>
  a.type === b.type &&
  a.status === "done" &&
  b.status === "done" &&
  ((Boolean(resultDisplayTitle(a)) && resultDisplayTitle(a) === resultDisplayTitle(b)) ||
    (Boolean(a.jobId) && a.jobId === b.jobId) ||
    (Boolean(a.chat?.turnId) && a.chat?.turnId === b.chat?.turnId) ||
    (Boolean(a.parentItemId) && a.parentItemId === b.parentItemId));

/**
 * By item ID, what sets each item apart from the related items beside it ("Realism 0.8 · 8 Steps"):
 * only the settings that differ within its run. Runs that differ in nothing but the seed, as a
 * batch does, get none.
 */
export function variantDifferences(
  items: MediaItem[],
  profiles: Profile[],
  loraTitle: (file: string) => string,
) {
  const differences = new Map<string, string>();
  let start = 0;
  for (let end = 1; end <= items.length; end++) {
    if (end < items.length && related(items[end - 1], items[end])) continue;
    const run = items.slice(start, end);
    start = end;
    if (run.length < 2) continue;
    const settings = run.map((item) => variantSettings(item, profiles, loraTitle));
    const keys = [...new Set(settings.flatMap((labels) => [...labels.keys()]))];
    const varied = keys.filter(
      (key) => new Set(settings.map((labels) => labels.get(key))).size > 1,
    );
    if (varied.every((key) => key === "seed")) continue;
    run.forEach((item, index) => {
      // Each item's labels keep the line's order; `varied` gathers keys across items.
      const line = [...settings[index]]
        .filter(([key]) => varied.includes(key))
        .map(([, label]) => label)
        .join(" · ");
      if (line) differences.set(item.id, line);
    });
  }
  return differences;
}

/** The saved clip's playback length, falling back to its generation settings. */
export function videoDuration(item: Pick<MediaItem, "type" | "playbackDurationMs" | "settings">) {
  if (item.type !== "video") return "";
  const settings = item.settings || {};
  const seconds = [
    Number(item.playbackDurationMs) / 1000,
    Number(settings.duration),
    Number(settings.frames) / Number(settings.fps),
  ].find((value) => Number.isFinite(value) && value > 0);
  if (!seconds) return "";
  const rounded = Math.round(seconds * 10) / 10;
  if (rounded < 60) return `${rounded} s`;
  const whole = Math.round(rounded);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The local day an item was made, as `YYYY-MM-DD`, or "" when it has no date. */
export function mediaDay(item: Pick<MediaItem, "createdAt" | "galleryAt">) {
  const time = item.galleryAt || item.createdAt;
  const created = time ? new Date(time) : null;
  if (!created || Number.isNaN(created.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${created.getFullYear()}-${pad(created.getMonth() + 1)}-${pad(created.getDate())}`;
}

const thisYear = dateFormat({
  weekday: "short",
  day: "numeric",
  month: "short",
});
/** A day heading for a `mediaDay` key: Today, Yesterday, then the date. */
export function dayHeading(day: string, now = new Date()) {
  const [year, month, date] = day.split("-").map(Number);
  const shown = new Date(year, month - 1, date);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((today.getTime() - shown.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return year === now.getFullYear() ? thisYear.format(shown) : formatDate(shown);
}
