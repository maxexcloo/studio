// The models Studio offers, read only from what Studio says of each: its name and state.
import type { StudioResponse } from "../api/types.gen.ts";

/** Radiance's model states: a resident model runs at once, a cold one loads on first use. */
const states: Record<string, [status: string, group: string, color: string]> = {
  closing: ["Unloading", "Loads on Use", "gray"],
  cold: ["Loads on Use", "Loads on Use", "gray"],
  failed: ["Failed", "Unavailable", "red"],
  loading: ["Loading", "Loading", "yellow"],
  // An administrator parked it on purpose, so it reads Stopped rather than failing.
  parked: ["Stopped", "Unavailable", "gray"],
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

/** "flux-3-image-klein-iq8r" reads "Flux 3 Image Klein IQ8R", for a model Radiance doesn't list. */
export const modelName = (id: string) =>
  id
    .split(/[-_\s/:]+/)
    .filter(Boolean)
    .map((word) =>
      /\d/.test(word) && /[a-z]/i.test(word) && word.length <= 5
        ? word.toUpperCase()
        : word[0]!.toUpperCase() + word.slice(1),
    )
    .join(" ");

/** The first of `models` whose ID is among `ids`, in that order, else the first model. */
export const preferred = <Model extends { id: string }>(
  models: Model[],
  ...ids: (string | undefined)[]
) => ids.flatMap((id) => models.filter((model) => id && model.id === id))[0] ?? models[0];

/** The first chat model that reads images, which inspects them. */
export const visionModel = (models: StudioResponse<"GET /api/models">["data"] | undefined) =>
  models?.find(({ capabilities }) => capabilities.kind === "chat" && capabilities.vision)?.id;
