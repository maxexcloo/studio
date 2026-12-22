import type { DreamConstraints } from "../../api/types.gen";

/** The shapes a project may keep to: the orientations, then the composer's ratios. */
export const ASPECTS: Record<string, string> = {
  landscape: "Landscape",
  portrait: "Portrait",
  square: "Square",
  ...Object.fromEntries(["4:5", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"].map((a) => [a, a])),
};
export const RANGES = [
  ["cfg", "CFG"],
  ["count", "Count"],
  ["seconds", "Seconds"],
  ["steps", "Steps"],
] as const;

/** How limits name models and LoRAs, by their IDs. */
export type LimitNames = { model: (id: string) => string; lora: (id: string) => string };

/** The limits a project sets, as short badges: models, LoRAs, aspects, sizes, transparency, ranges. */
export function limitBadges(c: DreamConstraints, names: LimitNames) {
  const range = ([key, label]: (typeof RANGES)[number]) => {
    const { min, max } = c.ranges?.[key] ?? {};
    if (min === undefined && max === undefined) return [];
    return [
      `${label} ${min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min}–${max}`}`,
    ];
  };
  return [
    ...(c.models ?? []).map(names.model),
    ...(c.noLoras ? ["No LoRAs"] : (c.loras ?? []).map((id) => `LoRA ${names.lora(id)}`)),
    ...(c.aspects ?? []).map((a) => ASPECTS[a] ?? a),
    ...(c.resolutions?.image ?? []),
    ...(c.resolutions?.video ?? []),
    ...(c.transparent === undefined ? [] : [c.transparent ? "Transparent" : "Opaque"]),
    ...RANGES.flatMap(range),
  ];
}
