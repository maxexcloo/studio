// Actions over many items at once (`POST /api/media/bulk`), which takes up to 100 IDs a request,
// and the selection's file transfers.
import { api } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { failure } from "../../ui/notify";
import { shownId } from "./mediaSource";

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

/** Packs the files, each an upscale while Show Upscale is on. */
export async function exportZip(ids: number[], upscaled: boolean) {
  const zip = await api.request("POST /api/gallery/export", { body: { ids, upscaled } });
  const href = URL.createObjectURL(zip);
  Object.assign(document.createElement("a"), { href, download: "Studio Export.zip" }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

/** Shares the files, each an upscale while Show Upscale is on. */
export async function shareFiles(items: StoreMedia[], upscaleShown: boolean) {
  const files = await Promise.all(
    items.map(async (item) => {
      const blob = await (await fetch(`/api/media/${shownId(item, upscaleShown)}/file`)).blob();
      return new File([blob], `Studio ${item.id}.${blob.type.split("/")[1] ?? "bin"}`, {
        type: blob.type,
      });
    }),
  );
  await navigator.share({ files });
}

/** Studio recreates up to this many items at once (internal/queue/reuse.go). */
export const recreateLimit = 16;

/** Uploads have no prompt or model to run again; an item not loaded yet may be either. */
export const canRecreate = (item?: StoreMedia) =>
  !item || Boolean(item.model && item.prompt.trim());

/**
 * Recreate On with Compare: each image runs again on the model at its seed and size, paired with
 * it as a comparison. Resolves with the last comparison and the images left out: those `loaded`
 * shows are already on the model or can't run again, past the limit or failed, reporting the first
 * failure.
 */
export async function recreateOnCompared(
  images: number[],
  loaded: Map<number, StoreMedia>,
  model: string,
) {
  const batch = images
    .filter((id) => canRecreate(loaded.get(id)) && loaded.get(id)?.model !== model)
    .slice(0, recreateLimit);
  const left = images.filter((id) => !batch.includes(id));
  let last: number | undefined;
  let error: unknown;
  for (const id of batch)
    try {
      ({ id: last } = await api.request("POST /api/plugins/compare/comparisons/recreate", {
        body: { mediaId: id, model },
      }));
    } catch (reason) {
      left.push(id);
      error ??= reason;
    }
  if (error) failure(error);
  return { last, left };
}
