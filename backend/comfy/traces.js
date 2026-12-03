import { comfy } from "./comfy.js";

/**
 * A worker's ComfyUI keeps its own record of every run, the prompt graph, in /history.
 * Once a run's outputs are in Studio's media it can go. Best effort: a ComfyUI
 * that is gone must never fail the run itself. Resolves to whether ComfyUI took
 * the history entries out.
 * @param {string | undefined} worker
 * @param {{ promptIds?: string[] }} [options]
 */
export async function forgetComfyRun(worker, { promptIds = [] } = {}) {
  const ids = [...new Set(promptIds.filter(Boolean).map(String))];
  if (!ids.length) return true;
  return comfy(worker, "/history", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ delete: ids }),
  }).then(
    () => true,
    () => false,
  );
}
