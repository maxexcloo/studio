import { toast } from "solid-sonner";

import { count } from "../../lib/format";
import { useBulk } from "../../queries/media";
import { noop } from "./item-jobs";
import { selection, setSelecting, setSelection } from "./selection-state";
import { type Kind } from "./state";

/** The selection's bulk actions: a finished one keeps just the items it failed on selected and ends the selection (Like keeps it). */
export function useBulkRun(kind: () => Kind) {
  const bulk = useBulk();
  // Media IDs, loaded or not (Select All reaches past the loaded pages); work tiles are negative.
  const media = () => [...selection(kind())].filter((id) => id > 0);
  const run = (action: "star" | "hide" | "trash") => {
    const list = media();
    void bulk.mutate({ action, ids: list }).then((results) => {
      const failed = (results ?? []).filter((r) => r.error).map((r) => r.id);
      setSelection(kind(), failed);
      if (action === "hide")
        toast(`${count(list.length, "Item")} Disliked`, {
          action: {
            label: "Undo",
            onClick: () => void bulk.mutate({ action: "neutral", ids: list }),
          },
        });
      if (action === "trash")
        toast(`Moved ${count(list.length, "Item")} to Trash`, {
          action: {
            label: "Undo",
            onClick: () => void bulk.mutate({ action: "restore", ids: list }),
          },
        });
      if (!failed.length && action !== "star") setSelecting(kind(), false);
    }, noop);
  };
  return { media, run, remove: () => run("trash") };
}
