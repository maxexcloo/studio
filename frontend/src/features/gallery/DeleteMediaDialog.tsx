import { type InfiniteData, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { MediaItem } from "../../../../shared/media";
import { plural } from "../../../../shared/plural";
import { post } from "../../api";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { comparisonsQuery } from "../compare/queries";
import { queueQuery } from "../generation/Queue";
import { galleryKey } from "./queries";

type Pages = InfiniteData<{ items: MediaItem[] }>;

export function DeleteMediaDialog({
  opened,
  ids,
  close,
  onDeleted,
}: {
  opened: boolean;
  ids: string[];
  close: () => void;
  onDeleted: (deleted: string[], failed: string[]) => void;
}) {
  const cache = useQueryClient();
  // Why the last attempt failed: how many items, and the server's reason.
  const [failure, setFailure] = useState<{ count: number; reason: string } | null>(null);
  // One request for every item, so a large selection costs one store change and one refresh.
  const deletion = useMutation({
    meta: { inlineError: true },
    mutationFn: (selected: string[]) =>
      post<{ removed: string[] }>("/api/gallery/delete", { ids: selected }),
    onSuccess: ({ removed }, selected) => {
      const gone = new Set(removed);
      // The gallery drops them at once; the refresh below brings counts and neighbours up to date.
      cache.setQueriesData<Pages>({ queryKey: galleryKey }, (data) =>
        data?.pages
          ? {
              ...data,
              pages: data.pages.map((page) => ({
                ...page,
                items: page.items.filter((item) => !gone.has(item.id)),
              })),
            }
          : data,
      );
      const failed = selected.filter((id) => !gone.has(id));
      setFailure(failed.length ? { count: failed.length, reason: "" } : null);
      onDeleted(removed, failed);
      if (!failed.length) close();
    },
    onError: (error, selected) => {
      setFailure({ count: selected.length, reason: error.message });
      onDeleted([], selected);
    },
    onSettled: () => {
      for (const queryKey of [
        galleryKey,
        ["gallery-filters"],
        comparisonsQuery.queryKey,
        queueQuery.queryKey,
      ])
        void cache.invalidateQueries({ queryKey });
    },
  });
  return (
    <ConfirmDialog
      opened={opened}
      onClose={() => {
        setFailure(null);
        close();
      }}
      title={ids.length === 1 ? "Delete Item" : "Delete Items"}
      action="Delete"
      pending={deletion.isPending}
      disabled={!ids.length}
      onConfirm={() => deletion.mutate(ids)}
      error={
        failure &&
        `${plural(failure.count, "item")} couldn't be deleted. ${failure.reason || "Try again."}`
      }
    >
      Delete {ids.length} {ids.length === 1 ? "item and its file" : "items and their files"}?
    </ConfirmDialog>
  );
}
