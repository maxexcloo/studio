const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
// Made once: toLocale*String builds a new formatter on every call.
const weekday = new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
  }),
  date = new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "short" }),
  weekdayYear = new Intl.DateTimeFormat("en-AU", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }),
  time = new Intl.DateTimeFormat("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

/** "Today", "Yesterday", "Sun, 6 Dec", or "Sat, 6 Dec 2025" in other years. */
export function dayLabel(t: number) {
  const diff = Math.round((day(Date.now()) - day(t)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return (new Date(t).getFullYear() === new Date().getFullYear() ? weekday : weekdayYear).format(t);
}
export const timeLabel = (t: number) => time.format(t);
/** "6 Dec". */
export const shortDate = (t: Date) => date.format(t);
export const dateTime = (t: number) => {
  const d = dayLabel(t);
  return d === "Today" ? timeLabel(t) : `${timeLabel(t)}, ${d}`;
};
/** `dateTime` without the weekday, for narrow places: "13:04" today, or "13:04, 24 Dec". */
export const compactDateTime = (t: number) => {
  const d = dayLabel(t);
  return d === "Today" ? timeLabel(t) : `${timeLabel(t)}, ${d.replace(/^[A-Za-z]+,\s*/, "")}`;
};

/** "now", "5m", "3h", "2d", "4y": compact ages for lists. */
export function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  if (s < 31_536_000) return `${Math.floor(s / 86_400)}d`;
  return `${Math.floor(s / 31_536_000)}y`;
}
export const duration = (s: number) => {
  const total = Math.max(0, Math.round(s));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
/** Seconds as a rounded estimate: "About 40 s", "About 12 min" or "About 3 h". */
export function about(seconds: number) {
  const s = Math.ceil(Math.max(1, seconds) / 5) * 5;
  return s < 60
    ? `About ${s} s`
    : s < 3600
      ? `About ${Math.round(s / 60)} min`
      : `About ${Math.round(s / 3600)} h`;
}
/** "850 ms", "12.4 s" or "3.5 min". */
export const elapsed = (ms: number) =>
  ms < 999.5
    ? `${Math.round(ms)} ms`
    : ms < 99_950
      ? `${(ms / 1000).toFixed(1)} s`
      : `${(ms / 60_000).toFixed(1)} min`;
/** "2 h 5 min", "4 min" or "12 s". */
export function long(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
export const bytes = (n: number) =>
  n < 1e3
    ? "Under 1 KB"
    : n < 1e6
      ? `${Math.round(n / 1e3)} KB`
      : n < 1e9
        ? `${(n / 1e6).toFixed(1)} MB`
        : `${(n / 1e9).toFixed(1)} GB`;
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A LoRA with its strength first, which a long name then never cuts off: "0.8 Detail". */
export const strengthFirst = (name: string, strength?: number) =>
  strength == null ? name : `${Number(strength.toFixed(2))} ${name}`;
/** "16 Steps", unless the model's name already gives its steps, as Radiance names fixed-step models. */
export const stepsLabel = (steps: number | undefined, model: string) =>
  steps && !/\d+ steps/i.test(model) ? `${steps} Steps` : "";
/** "1,240". */
export const whole = (n: number) => n.toLocaleString("en-AU");
/** "1.2K". */
export const compact = new Intl.NumberFormat("en-AU", { notation: "compact" }).format;
/** Capped badge counts, as on the tabs. */
export const badge = (n: number) => (n > 99 ? "99+" : String(n));

/** The trimmed, non-empty entries of a list typed with `sep` between them. */
export const words = (v: string, sep: string) =>
  v
    .split(sep)
    .map((s) => s.trim())
    .filter(Boolean);

/** A file as people read it: its name without the extension. */
export const fileTitle = (file: string) => file.replace(/\.[^.]+$/, "");
