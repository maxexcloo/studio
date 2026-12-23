import { count } from "../../lib/format";
import { undoable } from "../../lib/undo";
import { noop } from "../../queries/client";
import { cachedMedia, useBulk } from "../../queries/media";
import { chosen, selection, setSelecting, setSelection } from "./selection-state";
import { type Kind } from "./state";

/**
 * The selection's bulk actions. Like and Undo Like keep the selection as it is; Dislike and Delete
 * keep just the items they failed on selected, ending the selection when none failed.
 */
export function useBulkRun(kind: () => Kind) {
  const bulk = useBulk();
  // Media IDs, loaded or not (Select All reaches past the loaded pages).
  const media = () => [...selection(kind())];
  // Undo gives each item the verdict it had, in one call per verdict and hundred items.
  const rate = (list: number[]) => {
    const was = new Map<string, number[]>();
    for (const id of list) {
      const verdict = cachedMedia(id)?.verdict || "neutral";
      was.set(verdict, [...(was.get(verdict) ?? []), id]);
    }
    return () =>
      was.forEach((ids, action) => {
        for (let i = 0; i < ids.length; i += 100)
          void bulk.mutate({ action, ids: ids.slice(i, i + 100) });
      });
  };
  const run = (action: "star" | "hide" | "neutral" | "delete") => {
    const list = media();
    const sel = chosen(kind());
    const back = rate(list);
    void bulk.mutate({ action, ...sel }).then((results) => {
      const failed = (results ?? []).filter((r) => r.error).map((r) => r.id);
      const params = sel.query ? new URLSearchParams(sel.query) : undefined;
      // Rating items selected by a rating-filtered query moves them out of that query, so it can't
      // stand for them again on a follow-up action.
      const stale = !!params && (params.has("verdict") || params.has("review"));
      const keeps = (action === "star" || action === "neutral") && !stale;
      if (!keeps) setSelection(kind(), failed);
      if (action === "star") undoable(`${count(list.length, "item")} liked`, back);
      // A selection's verdicts can't be put back one by one, so its Dislike keeps Undo.
      if (action === "hide") undoable(`${count(list.length, "item")} disliked`, back);
      if (action === "neutral") undoable(`${count(list.length, "item")} unrated`, back);
      if (!failed.length && !keeps) setSelecting(kind(), false);
    }, noop);
  };
  return { media, run, remove: () => run("delete"), busy: () => bulk.isPending };
}
