const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);

/** "Today", "Yesterday", "Sun 6 Dec", or "6 Dec 2025" in other years. */
export function dayLabel(t: number) {
  const diff = Math.round((day(Date.now()) - day(t)) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  const d = new Date(t);
  return d.toLocaleDateString(
    "en-AU",
    diff < 7
      ? { weekday: "short", day: "numeric", month: "short" }
      : {
          day: "numeric",
          month: "short",
          ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
        },
  );
}
export const timeLabel = (t: number) =>
  new Date(t).toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" });
export const dateTime = (t: number) => `${timeLabel(t)}, ${dayLabel(t)}`;

/** "now", "5m", "3h", "2d": compact ages for lists. */
export function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}
/** "Resets in 5 h", to the nearest hour and never under one. */
export const resets = (iso: string) =>
  `Resets in ${Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 3_600_000))} h`;
export const duration = (s: number) =>
  `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
export const bytes = (n: number) =>
  n < 1e6
    ? `${Math.round(n / 1e3)} KB`
    : n < 1e9
      ? `${(n / 1e6).toFixed(1)} MB`
      : `${(n / 1e9).toFixed(1)} GB`;
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "16 steps", unless the model's name already says it, as Radiance names fixed-step models. */
export const stepsLabel = (steps: number | undefined, model: string) =>
  steps && !model.toLowerCase().includes(`${steps} steps`) ? `${steps} steps` : "";
/** Capped badge counts, as on the tabs. */
export const badge = (n: number) => (n > 99 ? "99+" : String(n));
