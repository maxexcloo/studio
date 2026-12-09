import { useShortcuts } from "../../lib/shortcuts";
import { cachedMedia, useBulk, useRating } from "../../queries/media";
import { confirmDelete } from "./dialogs";
import { noop } from "./item-jobs";
import { selectAll } from "./select-all";
import { selecting, selection, setSelecting, type Kind } from "./state";

/** Gallery keys, answered only by the gallery on screen. */
export function GalleryKeys(props: { kind: Kind; search: () => HTMLInputElement | undefined }) {
  const bulk = useBulk(),
    rating = useRating();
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
      keys: "f",
      label: "Star the Focused Item",
      run: () => {
        const m = focused();
        if (m) rating.star(m);
      },
    },
    {
      keys: "d",
      label: "Hide the Focused Item",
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
        const ids = [...selection(props.kind)].filter((id) => id > 0);
        if (selecting(props.kind) && ids.length)
          confirmDelete(
            ids.length,
            () =>
              void bulk
                .mutate({ action: "delete", ids })
                .then(() => setSelecting(props.kind, false), noop),
          );
      },
    },
  ]);
  return null;
}
