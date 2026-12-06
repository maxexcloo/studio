import type { StoreGallerySet } from "studio-web/types";

/** Origins whose runs belong to a thread: a chat, an MCP conversation, a Dream project or comparison. */
const threaded = ["chat", "compare", "dream", "mcp"];

/** The thread a run belongs to, when its origin has one and names it. */
export const threadOf = ({ origin, originRef }: StoreGallerySet) =>
  threaded.includes(origin) && originRef ? `${origin}:${originRef}` : undefined;

/** Runs shown together: a thread's under its heading, or loose runs in one grid. */
export type Fold = { thread?: string; runs: StoreGallerySet[] };

/**
 * Folds runs in a row from one thread under that thread, in the list's order. A thread with a
 * single run in a row stays among its neighbours, which share one grid.
 */
export function foldRuns(runs: StoreGallerySet[]): Fold[] {
  const folds: Fold[] = [];
  for (const run of runs) {
    const thread = threadOf(run);
    const last = folds.at(-1);
    if (last && thread && last.thread === thread) last.runs.push(run);
    else folds.push({ thread, runs: [run] });
  }
  const merged: Fold[] = [];
  for (const fold of folds) {
    const loose = fold.runs.length > 1 ? fold : { runs: fold.runs };
    const last = merged.at(-1);
    if (last && !last.thread && !loose.thread) last.runs.push(...loose.runs);
    else merged.push(loose);
  }
  return merged;
}
