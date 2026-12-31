import { createSignal } from "solid-js";

import { api } from "../../../api/client";
import { choices, type Kind, transient } from "../../../app/gallery/gallery-state";
import { selecting, selection, setEverything, setSelecting } from "../../../app/gallery/selected";
import { GALLERY_KEYS, useShortcuts } from "../../../lib/keys/shortcuts";
import { reportError } from "../../../queries/client/client";
import { cachedMedia, useRating } from "../../../queries/media/media";
import { filterOf } from "../filters/filters";
import { setPile } from "../layout/pile";
import { useBulkRun } from "./bulk-run";

/** The gallery Select All waits for the matches of, and what was selected in it as it was pressed. */
const [asked, setAsked] = createSignal<{ kind: Kind; was: ReadonlySet<number> }>();
/** Whether Select All still waits: a selection changed, cleared or ended since no longer does. */
export const selectingAll = (kind: Kind) =>
  asked()?.kind === kind && asked()!.was === selection(kind);

/**
 * Selects every match of the current filters, loaded or not; a gallery narrowed to chosen items lists
 * only those. A selection changed, cleared or ended before the answer stays as it is.
 */
export async function selectAll(kind: Kind) {
  if (selectingAll(kind)) return;
  const t = transient(kind),
    was = selection(kind),
    mine = { kind, was };
  // At once, so Escape has a selection to end while it waits.
  setSelecting(kind, true);
  const ids = t.ids?.split(",").filter(Number);
  const query = ids?.length
    ? { id: ids }
    : filterOf(kind, choices(kind), { ...t, jump: undefined });
  setAsked(mine);
  try {
    const found = await api.request("GET /api/media", { query: { ...query, ids: "true" } });
    if (selection(kind) !== was) return;
    setEverything(kind, api.url("GET /api/media", { query }).split("?")[1] ?? "", found.ids ?? []);
  } catch (e) {
    if (selection(kind) === was) reportError(e);
  } finally {
    setAsked((now) => (now === mine ? undefined : now));
  }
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
