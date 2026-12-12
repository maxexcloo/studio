import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { cachedMedia, useBulk } from "../../queries/media";
import { noop } from "./item-jobs";
import { selection, setSelecting, setSelection } from "./selection-state";
import { type Kind } from "./state";

/** The selection's bulk actions: a finished one keeps just the items it failed on selected and ends the selection (Like keeps it). */
export function useBulkRun(kind: () => Kind) {
  const bulk = useBulk();
  // Media IDs, loaded or not (Select All reaches past the loaded pages); work tiles are negative.
  const media = () => [...selection(kind())].filter((id) => id > 0);
  // Undo gives each item the verdict it had, in one call per verdict.
  const rate = (list: number[]) => {
    const was = Map.groupBy(list, (id) => cachedMedia(id)?.verdict || "neutral");
    return () =>
      was.forEach((ids, action) => void bulk.mutate({ action: action as "neutral", ids }));
  };
  const run = (action: "star" | "hide" | "trash") => {
    const list = media();
    const back = rate(list);
    void bulk.mutate({ action, ids: list }).then((results) => {
      const failed = (results ?? []).filter((r) => r.error).map((r) => r.id);
      setSelection(kind(), failed);
      if (action === "star") undoable(`${count(list.length, "Item")} Liked`, back);
      if (action === "hide") undoable(`${count(list.length, "Item")} Disliked`, back);
      if (action === "trash")
        undoable(
          `Moved ${count(list.length, "Item")} to Trash`,
          () => void bulk.mutate({ action: "restore", ids: list }),
        );
      if (!failed.length && action !== "star") setSelecting(kind(), false);
    }, noop);
  };
  return { media, run, remove: () => run("trash") };
}
