import type { DreamCast, DreamConstraints } from "../../../api/types.gen";
import { askedSize } from "../../models/profile";

/** The shapes a project may keep to. */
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

/** How a project names models, LoRAs and characters, by their IDs; a deleted character has no name. */
export type LimitNames = {
  model: (id: string) => string;
  lora: (id: string) => string;
  character: (id: number) => string | undefined;
};

/** Who a project casts, as short names. */
export const castNames = (cast: DreamCast | undefined, names: LimitNames) =>
  (cast?.characters ?? []).flatMap((id) => names.character(id) ?? []);

/** Says that none of the models a project allows is left. */
export const NO_MODEL = "No Allowed Model Available";

/** The limits a project sets, as short badges: recipes, models, LoRAs, aspects, sizes, transparency, ranges. */
export function limitBadges(c: DreamConstraints, names: LimitNames) {
  const range = ([key, label]: (typeof RANGES)[number]) => {
    const { min, max } = c.ranges?.[key] ?? {};
    if (min === undefined && max === undefined) return [];
    return [
      `${label} ${min === undefined ? `≤ ${max}` : max === undefined ? `≥ ${min}` : `${min}–${max}`}`,
    ];
  };
  return [
    ...(c.recipes ?? []).map((name) => `Recipe ${name}`),
    ...(c.models ?? []).map(names.model),
    ...(c.noLoras ? ["No LoRAs"] : (c.loras ?? []).map((id) => `LoRA ${names.lora(id)}`)),
    ...(c.aspects ?? []).map((a) => ASPECTS[a] ?? a),
    ...(c.resolutions?.image ?? []),
    ...(c.resolutions?.video ?? []).map((size) => askedSize("video", size)),
    ...(c.transparent === undefined ? [] : [c.transparent ? "Transparent" : "Opaque"]),
    ...RANGES.flatMap(range),
  ];
}
