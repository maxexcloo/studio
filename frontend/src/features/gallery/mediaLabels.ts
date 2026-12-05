import { isComparisonSet } from "../../../shared/compare";
import type { MediaItem } from "../../../shared/media";
import { dateFormat, formatDate, formatShortDate, formatTime } from "../../ui/dates";

/** The label of the compare variant an item is ("Seed 583061750"), which names what sets it apart. */
export const comparisonVariant = ({ resultSet }: Pick<MediaItem, "resultSet">) =>
  isComparisonSet(resultSet) ? resultSet?.variation : undefined;

export { resultDisplayTitle as mediaTitle } from "../../../shared/result-metadata";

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
