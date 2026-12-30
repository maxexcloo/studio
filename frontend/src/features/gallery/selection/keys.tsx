import { api } from "../../../api/client";
import { choices, type Kind, transient } from "../../../app/gallery/gallery-state";
import { selecting, selection, setEverything, setSelecting } from "../../../app/gallery/selected";
import { GALLERY_KEYS, useShortcuts } from "../../../lib/keys/shortcuts";
import { cachedMedia, useRating } from "../../../queries/media/media";
import { filterOf } from "../filters/filters";
import { setPile } from "../layout/pile";
import { useBulkRun } from "./bulk-run";

/**
 * Selects every match of the current filters, loaded or not; a gallery narrowed to chosen items lists
 * only those. A selection changed, cleared or ended before the answer stays as it is.
 */
export async function selectAll(kind: Kind) {
  const t = transient(kind),
    was = selection(kind);
  // At once, so Escape has a selection to end while it waits.
  setSelecting(kind, true);
  const ids = t.ids?.split(",").filter(Number);
  const query = ids?.length
    ? { id: ids }
    : filterOf(kind, choices(kind), { ...t, jump: undefined });
  const found = await api.request("GET /api/media", { query: { ...query, ids: "true" } });
  if (selection(kind) !== was) return;
  setEverything(kind, api.url("GET /api/media", { query }).split("?")[1] ?? "", found.ids ?? []);
}

/** Gallery keys, answered only by the gallery grid on screen. */
export function GalleryKeys(props: { kind: Kind; search: () => void }) {
  const rating = useRating(),
    { remove } = useBulkRun(() => props.kind);
  const focused = () => {
    const id = Number(document.activeElement?.closest<HTMLElement>("[data-id]")?.dataset.id);
    return id ? cachedMedia(id) : undefined;
  };
  const k = GALLERY_KEYS;
  useShortcuts("Gallery", [
    { ...k.search, run: () => props.search() },
    { ...k.selectAll, run: () => void selectAll(props.kind) },
    {
      ...k.like,
      run: () => {
        const m = focused();
        if (m) rating.star(m);
      },
    },
    {
      ...k.dislike,
      run: () => {
        const m = focused();
        if (m) rating.hide(m);
      },
    },
    {
      ...k.exit,
      run: () => (selecting(props.kind) ? setSelecting(props.kind, false) : setPile(props.kind)),
    },
    {
      ...k.remove,
      run: () => {
        if (selecting(props.kind) && selection(props.kind).size) remove();
      },
    },
  ]);
  return null;
}
