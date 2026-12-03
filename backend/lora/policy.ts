import { loraRejection } from "../../shared/profiles.ts";
import type { loraStrengthRange } from "../../shared/profiles.ts";

type LoraInfo = Parameters<typeof loraRejection>[0];

/**
 * A LoRA stack without the entries that cannot run on this profile ('other': trained for another
 * family, a variant its publisher excludes, or a Radiance adapter of unknown family). `infos` maps a
 * LoRA name to its info, or is a function from name to info. Entries keep their shape and order.
 * For reused settings: the server refuses 'other' LoRAs on submit, so drop them first and say how many.
 */
export function compatibleLoras<T extends string | { name?: string } | null | undefined>(
  loras: readonly T[] | null | undefined,
  infos: Record<string, LoraInfo> | ((name: string) => LoraInfo) | null | undefined,
  profile: Parameters<typeof loraRejection>[1],
) {
  const infoOf =
    typeof infos === "function"
      ? infos
      : (name: string) => (infos && Object.hasOwn(infos, name) ? infos[name] : undefined);
  const kept: T[] = [];
  const droppedNames: string[] = [];
  for (const item of Array.isArray(loras) ? loras : []) {
    const name = typeof item === "string" ? item : item?.name;
    if (name && loraRejection(infoOf(name), profile)) droppedNames.push(name);
    else kept.push(item);
  }
  return { loras: kept, dropped: droppedNames.length, droppedNames };
}

/** Published bounds use the usual control increment unless the publisher gives one. */
export function strengthRange(info: Parameters<typeof loraStrengthRange>[0] | null) {
  const range = info?.strengthRange;
  const { min, max, default: defaultStrength } = range ?? {};
  if (
    min === undefined ||
    max === undefined ||
    !Number.isFinite(min) ||
    !Number.isFinite(max) ||
    min >= max
  )
    return null;
  const step = range?.step ?? Math.min(0.05, max - min);
  if (!Number.isFinite(step) || step <= 0 || step > max - min) return null;
  return {
    min,
    max,
    step,
    ...(defaultStrength !== undefined &&
    Number.isFinite(defaultStrength) &&
    defaultStrength >= min &&
    defaultStrength <= max
      ? { default: defaultStrength }
      : {}),
  };
}
