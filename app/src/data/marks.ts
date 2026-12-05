// Viewed and favourite marks. Opening an item in the viewer marks it viewed (Gallery's Unviewed
// filter and Review's New Since Last Visit read it), sent once the item has stayed open a moment
// so paging quickly through a list marks only what was actually looked at.
import { useMutation } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { api } from "studio-web";
import type { StoreMediaMarksInput } from "studio-web/types";

import type { MediaItem } from "./media";

const SETTLE_MS = 800;

const mark = (item: MediaItem, body: StoreMediaMarksInput) =>
  api.request("PATCH /api/media/{id}/marks", { body, params: { id: String(item.id) } });

export function useMarks() {
  return useMutation({
    mutationFn: ({ body, item }: { body: StoreMediaMarksInput; item: MediaItem }) =>
      mark(item, body),
  });
}

/** Marks the shown item viewed after it settles; an item already viewed sends nothing. */
export function useMarkViewed(item: MediaItem | undefined) {
  const marks = useMarks();
  const unseen = item && item.viewedAt === undefined && !item.deletedAt ? item.id : undefined;
  const send = useEffectEvent(() => item && marks.mutate({ body: { viewed: true }, item }));
  useEffect(() => {
    if (unseen === undefined) return;
    const timer = setTimeout(send, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [unseen]);
}
