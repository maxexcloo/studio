import { collate } from "../../lib/lists/sort";
import type { Trail } from "./steps";

/** When a trail started, by its first step's set; one still making its first step is newest. */
const started = (t: Trail) => t.first ?? Number.MAX_SAFE_INTEGER;
const ORDERS: Record<string, (a: Trail, b: Trail) => number> = {
  newest: (a, b) => started(b) - started(a),
  oldest: (a, b) => started(a) - started(b),
  activeReverse: (a, b) => a.latest - b.latest,
  steps: (a, b) => b.steps - a.steps,
  stepsReverse: (a, b) => a.steps - b.steps,
  name: (a, b) => collate(a.name, b.name),
  nameReverse: (a, b) => collate(b.name, a.name),
};

/** The trails a search over every step's prompt and the filters keep, in a sort other than latest change first. */
export function findTrails(
  trails: Trail[],
  by: { q?: string; sort?: string; videos?: boolean; pinned?: boolean; model?: string },
) {
  const words = by.q?.trim().toLowerCase();
  const found = trails.filter(
    (t) =>
      (!words || t.text.includes(words)) &&
      (!by.videos || t.videos) &&
      (!by.pinned || t.pinned) &&
      (!by.model || t.models.includes(by.model)),
  );
  return found.sort(ORDERS[by.sort ?? ""] ?? ((a, b) => b.latest - a.latest));
}
