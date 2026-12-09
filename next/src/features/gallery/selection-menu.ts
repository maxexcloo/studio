import { useBulk } from "../../queries/media";
import type { MenuItem } from "../../ui/menu";
import { confirmDelete } from "./dialogs";
import { noop } from "./item-jobs";
import { selectAll } from "./select-all";
import { selection, setSelecting, setSelection, type Kind } from "./state";

/** The menu a right-click or Shift+F10 opens while selecting: exits, selects and the main bulk actions. */
export function useSelectionMenu(kind: () => Kind) {
  const bulk = useBulk();
  const ids = () => [...selection(kind())].filter((id) => id > 0);
  const run = (action: "like" | "dislike") =>
    void bulk.mutate({ action, ids: ids() }).then(() => setSelecting(kind(), false), noop);
  return (): MenuItem[] => [
    { label: "Exit Selection", onSelect: () => setSelecting(kind(), false) },
    { label: "Select All", onSelect: () => void selectAll(kind()) },
    { label: "Select None", onSelect: () => setSelection(kind(), []) },
    { divider: true, label: "Star", disabled: !ids().length, onSelect: () => run("like") },
    { label: "Hide", disabled: !ids().length, onSelect: () => run("dislike") },
    {
      label: "Delete…",
      danger: true,
      disabled: !ids().length,
      onSelect: () =>
        confirmDelete(
          ids().length,
          () =>
            void bulk
              .mutate({ action: "delete", ids: ids() })
              .then(() => setSelecting(kind(), false), noop),
        ),
    },
  ];
}
