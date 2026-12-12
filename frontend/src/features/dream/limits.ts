import type { DreamConstraints } from "../../api/types.gen";

export const ASPECTS: Record<string, string> = {
  landscape: "Landscape",
  portrait: "Portrait",
  square: "Square",
};
export const RANGES = [
  ["cfg", "CFG"],
  ["count", "Count"],
  ["seconds", "Seconds"],
  ["steps", "Steps"],
] as const;

/** The limits a project sets, as short badges: models, LoRAs, aspects, sizes, transparency, ranges. */
export function limitBadges(c: DreamConstraints, modelName: (id: string) => string) {
  const range = ([key, label]: (typeof RANGES)[number]) => {
    const { min, max } = c.ranges?.[key] ?? {};
    if (min === undefined && max === undefined) return [];
    return [
      `${label} ${min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min}–${max}`}`,
    ];
  };
  return [
    ...(c.models ?? []).map(modelName),
    ...(c.noLoras ? ["No LoRAs"] : (c.loras ?? []).map((n) => `LoRA ${n}`)),
    ...(c.aspects ?? []).map((a) => ASPECTS[a] ?? a),
    ...(c.resolutions?.image ?? []),
    ...(c.resolutions?.video ?? []),
    ...(c.transparent === undefined ? [] : [c.transparent ? "Transparent" : "Opaque"]),
    ...RANGES.flatMap(range),
  ];
}
