// Actions offered on media wherever it appears: stream, gallery and viewer, in one order. Items in
// Trash offer Restore and Delete Permanently instead.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, keys, origin, queries, useRestore, useTrash, useVerdict } from "studio-web";

import { reportOutcomes } from "@/components/outcomes";
import { type MediaItem, noun, ratingOf, titleOf } from "@/data/media";
import { confirm, notify, share, tap } from "@/ui/feedback";
import type { Action, Rating } from "@/ui/types";

type Bulk = { action: BulkAction; ids: number[] };
/** What `POST /api/media/bulk` does to each item. */
type BulkAction = "dislike" | "like" | "neutral" | "purge" | "reference" | "restore" | "trash";

const RATED = { dislike: "Disliked", like: "Liked", neutral: "Rating Cleared" } as const;
const verdictOf = (item: MediaItem) => ratingOf(item) ?? "neutral";

export function useMediaActions() {
  const client = useQueryClient();
  const verdict = useVerdict();
  const trash = useTrash();
  const restore = useRestore();
  // Events from Studio update every cached list, so the answer needs no handling here.
  const bulk = useMutation({
    mutationFn: (body: Bulk) => api.request("POST /api/media/bulk", { body }),
  });

  /** Rates an item, or clears the rating when it is chosen again; Undo puts the last one back. */
  const rate = (item: MediaItem, value: Rating) => {
    tap();
    const previous = verdictOf(item);
    const next = previous === value ? "neutral" : value;
    verdict.mutate(
      { id: item.id, verdict: next },
      {
        onSuccess: () =>
          notify(RATED[next], "success", () => verdict.mutate({ id: item.id, verdict: previous })),
      },
    );
  };

  /** Puts each item's verdict back as it was, one bulk request per earlier verdict. */
  const restoreVerdicts = (items: MediaItem[]) => {
    for (const value of ["like", "dislike", "neutral"] as const) {
      const ids = items.filter((item) => verdictOf(item) === value).map((item) => item.id);
      if (ids.length) bulk.mutate({ action: value, ids });
    }
  };

  /**
   * Applies one bulk action to the selection. Studio answers per item, so items it could not change
   * are named in one failure notice; changed items arrive through their events.
   */
  const apply = (action: BulkAction, items: MediaItem[], done?: string, undo?: () => void) => {
    tap();
    bulk.mutate(
      { action, ids: items.map((item) => item.id) },
      {
        onSuccess: (results) => void reportOutcomes(results, items.length, "changed", done, undo),
      },
    );
  };

  /** Rates every item at once; choosing a rating here never clears one. Undo restores each. */
  const rateAll = (items: MediaItem[], value: Rating) =>
    apply(value, items, `${RATED[value]} ${noun(items)}`, () => restoreVerdicts(items));

  /** Saves images as composer references. */
  const reference = (items: MediaItem[]) =>
    apply("reference", items, items.length === 1 ? "Saved as a reference" : "Saved as references");

  /** Moves items to Trash after a confirmation named by the action, such as "Delete 3 Images". */
  const remove = async (items: MediaItem[], then?: () => void) => {
    const title = `Delete ${noun(items)}`;
    const message = `You can restore ${items.length === 1 ? "it" : "them"} from Trash.`;
    if (!(await confirm({ confirm: "Delete", message, title }))) return;
    // Success is acknowledged once Studio has moved the items. The promise outlives the screen,
    // such as a viewer that closes on delete, where a mutate callback would not run.
    const done = () =>
      notify(title.replace("Delete", "Deleted"), "success", () => restoreAll(items));
    const moved =
      items.length === 1
        ? trash.mutateAsync(items[0]!.id)
        : bulk.mutateAsync({ action: "trash", ids: items.map((item) => item.id) });
    // A failure already shows through the mutation cache.
    moved.then(done, () => undefined);
    then?.();
  };

  const restoreAll = (items: MediaItem[], then?: () => void) => {
    if (items.length === 1) restore.mutate(items[0]!.id);
    else bulk.mutate({ action: "restore", ids: items.map((item) => item.id) });
    then?.();
  };

  /** Deletes items from Trash for good, after a confirmation. */
  const purge = async (items: MediaItem[], then?: () => void) => {
    const title = `Delete ${noun(items)} Permanently`;
    const message = "You can’t undo this.";
    if (!(await confirm({ confirm: "Delete", message, title }))) return;
    bulk.mutate({ action: "purge", ids: items.map((item) => item.id) });
    then?.();
  };

  /**
   * Shares a public link, since the media file itself needs the session. An existing link is
   * reused when Studio can sign it again; otherwise a new one is made.
   */
  const shareItem = async (item: MediaItem) => {
    const params = { id: String(item.id) };
    const existing = await client.fetchQuery(queries.shares(item.id)).catch(() => null);
    const link =
      existing?.find((each) => each.url) ??
      (await api.request("POST /api/media/{id}/shares", { params }).catch(() => null));
    // A new link joins the item's share list.
    if (link && !existing?.includes(link))
      void client.invalidateQueries({ queryKey: keys.shares(item.id) });
    if (!link?.url) return notify("Could not create a share link", "warning");
    await share({
      title: titleOf(item),
      url: link.url.startsWith("/") ? origin + link.url : link.url,
    });
  };

  const shareAction = (item: MediaItem): Action => ({
    icon: "share",
    key: "share",
    onPress: () => void shareItem(item),
    title: "Share",
  });

  const rateAction = (item: MediaItem, value: Rating): Action => {
    const chosen = ratingOf(item) === value;
    return {
      icon: value === "like" ? (chosen ? "liked" : "like") : chosen ? "disliked" : "dislike",
      key: value,
      onPress: () => rate(item, value),
      selected: chosen,
      title: value === "like" ? "Like" : "Dislike",
    };
  };

  const deleteAction = (item: MediaItem, then?: () => void): Action =>
    item.deletedAt
      ? {
          destructive: true,
          icon: "trash",
          key: "purge",
          onPress: () => void purge([item], then),
          title: "Delete Permanently",
        }
      : {
          destructive: true,
          icon: "trash",
          key: "delete",
          onPress: () => void remove([item], then),
          title: "Delete",
        };

  const restoreAction = (item: MediaItem, then?: () => void): Action => ({
    icon: "undo",
    key: "restore",
    onPress: () => restoreAll([item], then),
    title: "Restore",
  });

  /** The tile's ⋯, its context menu and the viewer share these, in this order. */
  const mediaActions = (item: MediaItem, then?: () => void): Action[] =>
    item.deletedAt
      ? [restoreAction(item, then), deleteAction(item, then)]
      : [
          shareAction(item),
          rateAction(item, "like"),
          rateAction(item, "dislike"),
          deleteAction(item, then),
        ];

  return {
    deleteAction,
    mediaActions,
    purge,
    rate,
    rateAction,
    rateAll,
    reference,
    remove,
    restoreAction,
    restoreAll,
    shareAction,
  };
}
