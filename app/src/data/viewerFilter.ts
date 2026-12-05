// The gallery's list filter in the viewer's route params, so the viewer pages the list the gallery
// already loaded. Kept apart from the gallery's data, which loads with Gallery's own chunk.
import type { MediaFilter } from "studio-web";

/** Route params for `/viewer/[id]`: the item's id plus the list filter. */
export const viewerParams = (id: number, filter: MediaFilter) => ({
  id: String(id),
  ...(Object.keys(filter).length ? { filter: JSON.stringify(filter) } : {}),
});

/** The list filter back from the viewer's route params. */
export function filterFromParams(params: Partial<Record<string, string | string[]>>): MediaFilter {
  const raw = params.filter;
  if (typeof raw !== "string") return {};
  try {
    return JSON.parse(raw) as MediaFilter;
  } catch {
    return {};
  }
}
