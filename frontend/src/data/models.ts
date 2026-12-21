// The models Studio offers, read only from what Studio says of each: its name and state.
import type { StudioResponse } from "../api/types.gen.ts";

/** Radiance's model states: a resident model runs at once, a cold one loads on first use. */
const states: Record<string, [status: string, group: string, color: string]> = {
  closing: ["Unloading", "Loads on Use", "gray"],
  cold: ["Loads on Use", "Loads on Use", "gray"],
  failed: ["Failed", "Unavailable", "red"],
  loading: ["Loading", "Loading", "yellow"],
  // Radiance parks evicted models in host memory so they load back on use.
  parked: ["Loads on Use", "Loads on Use", "gray"],
  resident: ["Ready", "Ready", "green"],
};
/** A Radiance state's name, picker group and colour; an unknown one reads Offline. */
export const modelState = (state: string) =>
  states[state] ?? (["Offline", "Unavailable", "red"] as const);

/**
 * The model new work starts on when no one has chosen one: Radiance's resident model, else the first
 * it offers, which loads on use. A cloud model runs only when a person picks it or makes it a default.
 */
export function firstReady<T extends { cloud: boolean; state: string }>(list: T[]) {
  const local = list.filter((m) => !m.cloud);
  return local.find((m) => m.state === "resident") ?? local[0];
}

/**
 * A stored model, LoRA, template or voice ID's name: the first of `names` that is one, as Studio's
 * names fall back to the ID itself. Undefined while nothing names it, when the ID shows verbatim.
 */
export const named = (id: string, ...names: (string | null | undefined)[]) =>
  names.find((name) => name && name !== id) ?? undefined;

/** The first of `models` whose ID is among `ids`, in that order, else the first model. */
export const preferred = <Model extends { id: string }>(
  models: Model[],
  ...ids: (string | undefined)[]
) => ids.flatMap((id) => models.filter((model) => id && model.id === id))[0] ?? models[0];

/** The first chat model that reads images, which inspects them. */
export const visionModel = (models: StudioResponse<"GET /api/models">["data"] | undefined) =>
  models?.find(({ capabilities }) => capabilities.kind === "chat" && capabilities.vision)?.id;
