import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { cachedMedia, useBulk } from "../../queries/media";
import { noop } from "./item-jobs";
import { selection, setSelecting, setSelection } from "./selection-state";
import { type Kind } from "./state";

/** The selection's bulk actions: a finished one keeps just the items it failed on selected and ends the selection (Like keeps it). */
export function useBulkRun(kind: () => Kind) {
  const bulk = useBulk();
  // Media IDs, loaded or not (Select All reaches past the loaded pages).
  const media = () => [...selection(kind())];
  // Undo gives each item the verdict it had, in one call per verdict.
  const rate = (list: number[]) => {
    const was = new Map<string, number[]>();
    for (const id of list) {
      const verdict = cachedMedia(id)?.verdict || "neutral";
      was.set(verdict, [...(was.get(verdict) ?? []), id]);
    }
    return () =>
      was.forEach((ids, action) => void bulk.mutate({ action: action as "neutral", ids }));
  };
  const run = (action: "star" | "hide" | "delete") => {
    const list = media();
    const back = rate(list);
    void bulk.mutate({ action, ids: list }).then((results) => {
      const failed = (results ?? []).filter((r) => r.error).map((r) => r.id);
      setSelection(kind(), failed);
      if (action === "star") undoable(`${count(list.length, "Item")} Liked`, back);
      // A selection's verdicts can't be put back one by one, so its Dislike keeps Undo.
      if (action === "hide") undoable(`${count(list.length, "Item")} Disliked`, back);
      if (!failed.length && action !== "star") setSelecting(kind(), false);
    }, noop);
  };
  return { media, run, remove: () => run("delete") };
}
