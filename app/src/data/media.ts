// Studio's media as screens show it: file and thumbnail paths, ratings, labels and day sections.
import type { StoreMedia } from "studio-web/types";

import type { GridSection, Rating, TileMedia, ViewerItem } from "@/ui/types";

export type MediaItem = StoreMedia;

/** Paths on the Studio origin; primitives resolve them with the session (studio-web mediaSource). */
export const thumbPath = (item: Pick<MediaItem, "id">) => `/api/media/${item.id}/thumb`;
export const filePath = (item: Pick<MediaItem, "id">) => `/api/media/${item.id}/file`;

export const ratingOf = (item: MediaItem): Rating | undefined =>
  item.verdict === "like" || item.verdict === "dislike" ? item.verdict : undefined;

/** A title for media Studio has not named yet. */
export const titleOf = (item: MediaItem) =>
  item.title || item.prompt.split(/[.,\n]/, 1)[0]?.trim() || "Untitled";

/** "0:05" */
export function durationLabel(seconds: number) {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** "Krea 2 Turbo · 1024 × 1536" */
export const metaLine = (item: MediaItem) =>
  [item.model, `${item.width} × ${item.height}`].filter(Boolean).join(" · ");

export const tileOf = (item: MediaItem): TileMedia => ({
  ...(item.kind === "video" ? { duration: durationLabel(item.duration) } : {}),
  id: String(item.id),
  kind: item.kind === "video" ? "video" : "image",
  thumb: thumbPath(item),
  title: titleOf(item),
});

export const viewerItemOf = (item: MediaItem): ViewerItem => ({
  height: item.height,
  id: String(item.id),
  kind: item.kind === "video" ? "video" : "image",
  prompt: item.prompt,
  src: filePath(item),
  subtitle: metaLine(item),
  thumb: thumbPath(item),
  title: titleOf(item),
  width: item.width,
});

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Wed, 2 Dec" */
export const dayLabel = (time: number) => {
  const date = new Date(time);
  return `${DAYS[date.getDay()]}, ${date.getDate()} ${MONTHS[date.getMonth()]}`;
};

/** "11:30 pm" */
export const timeLabel = (time: number) => {
  const date = new Date(time);
  const hours = date.getHours();
  return `${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")} ${hours < 12 ? "am" : "pm"}`;
};

/** Items grouped by the day they were made, in the order given. */
export function byDay(list: MediaItem[]) {
  const days: GridSection<MediaItem>[] = [];
  for (const item of list) {
    const title = dayLabel(item.createdAt);
    const last = days.at(-1);
    if (last?.title === title) last.items.push(item);
    else days.push({ items: [item], key: title, title });
  }
  return days;
}

/** "Image", "3 Videos" or "2 Items", for confirmations such as "Delete 3 Images". */
export function noun(items: MediaItem[]) {
  const videos = items.every((item) => item.kind === "video");
  const word = videos ? "Video" : items.some((item) => item.kind === "video") ? "Item" : "Image";
  return items.length === 1 ? word : `${items.length} ${word}s`;
}
