// Actions over many items at once (`POST /api/media/bulk`), which takes up to 100 IDs a request.
import { api } from "studio-web";

import { failure } from "../../ui/notify";

export type BulkAction = "dislike" | "like" | "neutral" | "purge" | "restore" | "trash";

const limit = 100;

/** Runs the action over every item; reports the first refusal and resolves with refused IDs. */
export async function bulkMedia(action: BulkAction, ids: number[]) {
  const refused: number[] = [];
  let reason = "";
  for (let start = 0; start < ids.length; start += limit) {
    const results = await api.request("POST /api/media/bulk", {
      body: { action, ids: ids.slice(start, start + limit) },
    });
    for (const result of results ?? [])
      if (result.error) {
        refused.push(result.id);
        reason ||= result.error;
      }
  }
  if (reason) failure(reason);
  return refused;
}
