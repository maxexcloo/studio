// The levels a chat model can be set to think at, which the server lists for each (`Model.ThinkingLevels`).

const LABELS: Record<string, string> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
  max: "Max",
};
const ORDER = Object.keys(LABELS);

/** A model's levels as a control offers them, least first. */
export const thinkingOptions = (levels: string[]) =>
  levels.map((value) => ({ value, label: LABELS[value] ?? value }));

/** The level a model thinks at where `chosen` isn't one of its own: the hardest below it that thinks, else the least above, as the server asks for it (`nearest` in Go). */
export function levelAt(levels: string[], chosen: string) {
  const at = ORDER.indexOf(chosen);
  if (at < 0 || !levels.length || levels.includes(chosen)) return chosen;
  const own = (level: string) => levels.includes(level) && level !== "off" && level !== "minimal";
  return ORDER.slice(0, at).findLast(own) ?? ORDER.slice(at).find(own) ?? chosen;
}
