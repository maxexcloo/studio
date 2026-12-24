import { untrack } from "solid-js";

import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { cachedMedia, useRating } from "../../queries/media";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { selectAll } from "./select-all";
import { selecting, setSelecting } from "./selection-state";
import { setPile, type Kind } from "./state";

/** Gallery keys, answered only by the gallery on screen; without `grid` (Review's own deck) only Search. */
export function GalleryKeys(props: { kind: Kind; search: () => void; grid?: boolean }) {
  const rating = useRating(),
    { media, remove } = useBulkRun(() => props.kind);
  const focused = () => {
    const id = Number(document.activeElement?.closest<HTMLElement>("[data-id]")?.dataset.id);
    return id ? cachedMedia(id) : undefined;
  };
  const k = SHORTCUTS.Gallery;
  const search = { ...k.search, run: () => props.search() };
  if (!untrack(() => props.grid)) {
    useShortcuts("Gallery", [search]);
    return null;
  }
  useShortcuts("Gallery", [
    search,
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
        if (selecting(props.kind) && media().length) confirmDelete(media().length, remove);
      },
    },
  ]);
  return null;
}
