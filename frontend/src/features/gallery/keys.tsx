import { RATING_KEYS, useShortcuts } from "../../lib/shortcuts";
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
  useShortcuts("Gallery", [
    { keys: "/ or Mod+f", label: "Search", run: () => props.search()?.focus() },
    {
      keys: "Mod+a",
      label: "Select All",
      run: () => void selectAll(props.kind),
    },
    {
      keys: RATING_KEYS.like,
      label: "Like the Focused Item",
      run: () => {
        const m = focused();
        if (m) rating.star(m);
      },
    },
    {
      keys: RATING_KEYS.dislike,
      label: "Dislike the Focused Item",
      run: () => {
        const m = focused();
        if (m) rating.hide(m);
      },
    },
    { keys: "Escape", label: "Exit Selection", run: () => setSelecting(props.kind, false) },
    {
      keys: "Delete or Backspace",
      label: "Delete Selected",
      run: () => {
        if (selecting(props.kind) && media().length) confirmDelete(media().length, remove);
      },
    },
  ]);
  return null;
}
