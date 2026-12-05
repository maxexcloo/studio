// Actions offered on media wherever it appears: stream, gallery and viewer, in one order. Items in
// Trash offer Restore and Delete Permanently instead.
import { useMutation } from "@tanstack/react-query";
import { api, origin, useRestore, useTrash, useVerdict } from "studio-web";

import { type MediaItem, noun, ratingOf, titleOf } from "@/data/media";
import { confirm, notify, share, tap } from "@/ui/feedback";
import type { Action, Rating } from "@/ui/types";

type Bulk = { action: BulkAction; ids: number[] };
/** What `POST /api/media/bulk` does to each item. */
type BulkAction = "dislike" | "like" | "purge" | "reference" | "restore" | "trash";

export function useMediaActions() {
  const verdict = useVerdict();
  const trash = useTrash();
  const restore = useRestore();
  // Events from Studio update every cached list, so the answer needs no handling here.
  const bulk = useMutation({
    mutationFn: (body: Bulk) => api.request("POST /api/media/bulk", { body }),
  });

  /** Rates an item, or clears the rating when it is chosen again. */
  const rate = (item: MediaItem, value: Rating) => {
    tap();
    verdict.mutate({ id: item.id, verdict: ratingOf(item) === value ? "neutral" : value });
  };

  /**
   * Applies one bulk action to the selection. Studio answers per item, so items it could not change
   * are named in one failure notice; changed items arrive through their events.
   */
  const apply = (action: BulkAction, items: MediaItem[], done?: string) => {
    tap();
    bulk.mutate(
      { action, ids: items.map((item) => item.id) },
      {
        onSuccess: (results) => {
          const failed = (results ?? []).filter((result) => result.error);
          if (failed.length === 0) return done && notify(done, "success");
          const reasons = [...new Set(failed.map((result) => result.error))].join(" ");
          notify(`${failed.length} of ${items.length} not changed. ${reasons}`, "warning");
        },
      },
    );
  };

  /** Rates every item at once; choosing a rating here never clears one. */
  const rateAll = (items: MediaItem[], value: Rating) => apply(value, items);

  /** Saves images as composer references. */
  const reference = (items: MediaItem[]) =>
    apply("reference", items, items.length === 1 ? "Saved as a reference" : "Saved as references");

  /** Moves items to Trash after a confirmation named by the action, such as "Delete 3 Images". */
  const remove = async (items: MediaItem[], then?: () => void) => {
    const title = `Delete ${noun(items)}`;
    const message = `You can restore ${items.length === 1 ? "it" : "them"} from Trash.`;
    if (!(await confirm({ confirm: "Delete", message, title }))) return;
    // Success is acknowledged only once Studio has moved the items.
    const settled = {
      onSuccess: () => notify(title, "success"),
    };
    if (items.length === 1) trash.mutate(items[0]!.id, settled);
    else bulk.mutate({ action: "trash", ids: items.map((item) => item.id) }, settled);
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
    const existing = await api.request("GET /api/media/{id}/shares", { params }).catch(() => null);
    const link =
      existing?.find((each) => each.url) ??
      (await api.request("POST /api/media/{id}/shares", { params }).catch(() => null));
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
