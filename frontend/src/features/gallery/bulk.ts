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
export async function exportZip(items: StoreMedia[], upscaled: boolean) {
  const zip = await api.request("POST /api/gallery/export", {
    body: { ids: items.map((item) => item.id), upscaled },
  });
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
