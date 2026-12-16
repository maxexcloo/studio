import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { cachedMedia, useRating } from "../../queries/media";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { selectAll } from "./select-all";
import { selecting, setSelecting } from "./selection-state";
import { type Kind } from "./state";

/** Gallery keys, answered only by the gallery on screen. */
export function GalleryKeys(props: { kind: Kind; search: () => HTMLInputElement | undefined }) {
  const rating = useRating(),
    { media, remove } = useBulkRun(() => props.kind);
  const focused = () => {
    const id = Number(document.activeElement?.closest<HTMLElement>("[data-id]")?.dataset.id);
    return id ? cachedMedia(id) : undefined;
  };
  const k = SHORTCUTS.Gallery;
  useShortcuts("Gallery", [
    { ...k.search, run: () => props.search()?.focus() },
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
    { ...k.exit, run: () => setSelecting(props.kind, false) },
    {
      ...k.remove,
      run: () => {
        if (selecting(props.kind) && media().length) confirmDelete(media().length, remove);
      },
    },
  ]);
  return null;
}
