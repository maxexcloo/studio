import { useShortcuts } from "../../lib/shortcuts";
import { useBulk } from "../../queries/media";
import { confirmDelete } from "./dialogs";
import { noop } from "./item-jobs";
import { selecting, selection, setSelecting, setSelection, type Kind } from "./state";

/** Gallery keys, answered only by the gallery on screen. */
export function GalleryKeys(props: {
  kind: Kind;
  ids: () => number[];
  search: () => HTMLInputElement | undefined;
}) {
  const bulk = useBulk();
  useShortcuts("Gallery", [
    { keys: "/ or Mod+f", label: "Search", run: () => props.search()?.focus() },
    {
      keys: "Mod+a",
      label: "Select All",
      run: () => {
        setSelecting(props.kind, true);
        setSelection(props.kind, props.ids());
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
