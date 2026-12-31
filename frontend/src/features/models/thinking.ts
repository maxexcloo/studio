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

/**
 * A model's levels as a control offers them, least first, with the one chosen, which it may take though its card doesn't
 * list it. A level the model has refused says what it is asked at `instead`, "" for the model's own.
 */
export const thinkingOptions = (
  levels: string[],
  chosen: string,
  instead: Record<string, string> = {},
) =>
  Object.entries(LABELS).flatMap(([value, label]) => {
    if (!levels.includes(value) && value !== chosen) return [];
    const other = instead[value];
    return [
      { value, label: other === undefined ? label : `${label} · ${LABELS[other] ?? "Default"}` },
    ];
  });
