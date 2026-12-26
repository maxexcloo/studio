import { SHORTCUTS, useShortcuts } from "../../lib/shortcuts";
import { cachedMedia, useRating } from "../../queries/media";
import { useBulkRun } from "./bulk-run";
import { confirmDelete } from "./dialogs";
import { selectAll } from "./select-all";
import { selecting, setSelecting } from "./selection-state";
import { setPile, type Kind } from "./state";

/** Gallery keys, answered only by the gallery grid on screen. */
export function GalleryKeys(props: { kind: Kind; search: () => void }) {
  const rating = useRating(),
    { media, remove } = useBulkRun(() => props.kind);
  const focused = () => {
    const id = Number(document.activeElement?.closest<HTMLElement>("[data-id]")?.dataset.id);
    return id ? cachedMedia(id) : undefined;
  };
  const k = SHORTCUTS.Gallery;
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
        if (selecting(props.kind) && media().length) confirmDelete(media().length, remove);
      },
    },
  ]);
  return null;
}
