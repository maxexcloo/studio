import type { HttpapiBulkResult } from "../../../api/types.gen";
import { type Kind } from "../../../app/gallery/gallery-state";
import { chosen, selection, setSelecting, setSelection } from "../../../app/gallery/selected";
import { unfinished } from "../../../lib/lists/pick";
import { count } from "../../../lib/values/format";
import { noop } from "../../../queries/client/client";
import { useBulk } from "../../../queries/media/media";
import { toast } from "../../../ui/notices/toast";
import { undoable } from "../../../ui/notices/undo";
import { confirmDelete } from "../../items/dialogs/dialogs";

const DONE = { star: "liked", hide: "disliked", neutral: "unrated", delete: "deleted" };

/**
 * The selection's bulk actions. Like and Undo Like keep the selection as it is; Dislike and Delete
 * keep just the items they failed on selected, ending the selection when none failed.
 */
export function useBulkRun(kind: () => Kind) {
  const bulk = useBulk();
  // Undo gives each item the verdict Studio says it had, one action per verdict.
  const back = (rated: HttpapiBulkResult[]) => () => {
    const was = new Map<string, number[]>();
    for (const r of rated) was.set(r.was!, [...(was.get(r.was!) ?? []), r.id]);
    was.forEach((ids, action) => void bulk.mutate({ action, ids }).catch(noop));
  };
  // Media IDs, loaded or not (Select All reaches past the loaded pages).
  const run = (action: keyof typeof DONE, asked = [...selection(kind())], sel = chosen(kind())) => {
    void bulk.mutate({ action, shown: asked, ...sel }).then((results) => {
      const done = results.filter((r) => !r.error),
        failed = results.filter((r) => r.error);
      const params = sel.query ? new URLSearchParams(sel.query) : undefined;
      // Rating items selected by a rating-filtered query moves them out of that query, so it can't
      // stand for them again on a follow-up action.
      const stale = !!params && (params.has("verdict") || params.has("review"));
      const keeps = (action === "star" || action === "neutral") && !stale;
      if (!keeps) {
        const left = unfinished(
          selection(kind()),
          asked,
          failed.map((r) => r.id),
        );
        if (left) setSelection(kind(), left);
        else setSelecting(kind(), false);
      }
      const missed =
        failed.length &&
        `${count(failed.length, "item")} couldn't be ${DONE[action]}: ${failed[0]!.error}`;
      // The page holds one notification, so what failed shares it with Undo.
      if (action !== "delete" && done.length)
        undoable(
          [`${count(done.length, "item")} ${DONE[action]}`, missed].filter(Boolean).join(". "),
          back(done.filter((r) => r.was !== action)),
        );
      else if (missed) toast.error(missed);
    }, noop);
  };
  // By ID, as other items may have joined the selection, or come to match its search, by the time
  // it is confirmed.
  const remove = () => {
    const asked = [...selection(kind())];
    confirmDelete(asked.length, () => run("delete", asked, { ids: asked }));
  };
  return { run, remove, busy: () => bulk.isPending };
}
