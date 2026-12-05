// What the LoRA menu knows beyond Radiance's adapter names: each adapter's Library catalogue entry
// (name, base model, trigger words, hidden) and the account's likes and dislikes.
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "studio-web";
import { libraryQueries } from "studio-web/library";

import { useAccess } from "./compose";
import { object } from "./models";

export type LoraInfo = {
  /** What it was trained on, such as "Flux.1 D"; LoRAs are grouped and filtered by it. */
  base?: string;
  hidden: boolean;
  name?: string;
  triggers: string[];
};

const words = (value: unknown) =>
  Array.isArray(value) ? value.filter((word): word is string => typeof word === "string") : [];

/** Every catalogue entry, by adapter name; all pages load, one after another, as each arrives. */
export function useLoraCatalogue() {
  const { loras } = useAccess();
  const list = useInfiniteQuery({ ...libraryQueries.items("loras"), enabled: loras });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = list;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);
  const catalogue = new Map<string, LoraInfo>();
  for (const page of list.data?.pages ?? [])
    for (const entry of page.items ?? []) {
      const data = object(entry.data);
      catalogue.set(entry.id, {
        ...(typeof data.base === "string" && data.base ? { base: data.base } : {}),
        hidden: data.hidden === true,
        ...(entry.name ? { name: entry.name } : {}),
        triggers: words(data.triggers),
      });
    }
  return catalogue;
}

/** The account's LoRA ratings: "like" or "dislike" by adapter name. */
export function useLoraRatings() {
  const { loras } = useAccess();
  const items = useQuery({
    enabled: loras,
    queryFn: ({ signal }) => api.request("GET /api/plugins/library/loras/ratings", { signal }),
    queryKey: ["compose", "lora-ratings"],
  }).data?.items;
  return new Map((items ?? []).flatMap((item) => (item.rating ? [[item.name, item.rating]] : [])));
}
