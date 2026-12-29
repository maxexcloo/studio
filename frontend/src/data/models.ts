// The models Studio offers, read only from what Studio says of each: its name and state.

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

/** Whether a model in this Radiance state can take work. */
export const canRun = (m: { state: string }) => modelState(m.state)[1] !== "Unavailable";

/**
 * The model new work starts on when no one has chosen one: Radiance's resident model, else the first
 * it offers, which loads on use. A cloud model runs only when a person picks it or makes it a default,
 * and one an administrator has yet to review or has turned off only when someone picks it.
 */
export function firstReady<
  T extends { cloud: boolean; state: string; disabled?: boolean; unreviewed?: boolean },
>(list: T[]) {
  const local = list.filter((m) => !m.cloud && !m.unreviewed && !m.disabled);
  return local.find((m) => m.state === "resident") ?? local[0];
}

/**
 * A stored model, LoRA, template or voice ID's name: the first of `names` that is one, as Studio's
 * names fall back to the ID itself. Undefined while nothing names it, when the ID shows verbatim.
 */
export const named = (id: string, ...names: (string | null | undefined)[]) =>
  names.find((name) => name && name !== id) ?? undefined;

/** The strength a LoRA's record gives it, else 1, as the server runs it. */
export const loraStrength = (r?: { strength?: number } | null) => r?.strength ?? 1;

/** A like rate shows once this many verdicts back it. */
export const likeRateMinimum = 10;
