// How the gallery names Studio's media: titles, days, times, durations and origin badges.
import type { StoreMedia } from "studio-web/types";

import { formatDate, formatShortDate, formatTime } from "../../ui/dates";
import { icons } from "../../ui/icons";

/** Its title, else the prompt's first phrase, else Untitled. */
export const itemTitle = (item: Pick<StoreMedia, "prompt" | "title">) =>
  item.title || item.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled";

const pad = (value: number) => String(value).padStart(2, "0");

/** The local day of an instant as `YYYY-MM-DD`. */
export function dayOf(time: number) {
  const date = new Date(time);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The instant a `YYYY-MM-DD` local day ends. */
export function endOfDay(day: string) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date + 1).getTime();
}

/** "3:05 pm, Today", "3:05 pm, 14 Nov" or "3:05 pm, 14 Nov 2025". */
export function timestamp(time: number, now = new Date()) {
  const date = new Date(time);
  const day =
    date.toDateString() === now.toDateString()
      ? "Today"
      : (date.getFullYear() === now.getFullYear() ? formatShortDate : formatDate)(date);
  return { day, time: formatTime(date), value: date.toISOString() };
}

/** A video's length: "4.5 s" under a minute, else "m:ss". */
export function durationLabel(item: Pick<StoreMedia, "duration" | "kind">) {
  if (item.kind !== "video" || !(item.duration > 0)) return "";
  const rounded = Math.round(item.duration * 10) / 10;
  if (rounded < 60) return `${rounded} s`;
  const whole = Math.round(rounded);
  return `${Math.floor(whole / 60)}:${pad(whole % 60)}`;
}

const badges = {
  chat: { icon: icons.chat, label: "From Chat" },
  compared: { icon: icons.compare, label: "In Comparison" },
  dream: { icon: icons.dream, label: "From Dream" },
  edit: { icon: icons.recreate, label: "From Edit or Recreate" },
  import: { icon: icons.import, label: "From Import" },
  upload: { icon: icons.uploads, label: "From Upload" },
};

/** Where a finished item came from, when not a plain generation. */
export function originBadge(item: Pick<StoreMedia, "action" | "compared" | "origin" | "parentId">) {
  if (item.compared) return badges.compared;
  if (item.origin === "upload" || item.origin === "share") return badges.upload;
  if (item.origin === "import" || item.origin === "civitai" || item.origin === "reddit")
    return badges.import;
  if (item.origin === "dream") return badges.dream;
  if (item.origin === "chat" || item.origin === "mcp") return badges.chat;
  if (item.action || item.parentId) return badges.edit;
}
