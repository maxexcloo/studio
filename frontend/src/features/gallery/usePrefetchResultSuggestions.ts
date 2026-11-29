import { type QueryKey, hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import type { MediaItem } from "../../types";
import { assistantQuery } from "../generation/PromptAssistant";
import { motionIdeasQuery, nextStepsQuery } from "../taste/suggestions";
import { canSuggestChangeForItem } from "./useItemChange";

export const reviewSuggestionCount = 5;

type Prefetch = { key: QueryKey; request: Promise<void> };
const savedKey = (key: QueryKey) => [...key, "saved"];

const specificQueries = (item: MediaItem) =>
  item.type === "image"
    ? [
        nextStepsQuery(item, undefined, "recreate", true),
        nextStepsQuery(item, undefined, "edit", true),
        motionIdeasQuery(item, true),
      ]
    : [];

export function usePrefetchResultSuggestions(current?: MediaItem, reviewItems?: MediaItem[]) {
  const client = useQueryClient();
  const available = useQuery({ ...assistantQuery, enabled: !!current }).data?.available;
  const pending = useRef<Prefetch | undefined>(undefined);

  useEffect(() => {
    const queries =
      available && current && canSuggestChangeForItem(current)
        ? [
            ...(reviewItems || current.type === "video"
              ? [nextStepsQuery(current, undefined, undefined, true)]
              : []),
            ...(reviewItems
              ?.filter((item) => item.id !== current.id && canSuggestChangeForItem(item))
              .slice(0, reviewSuggestionCount)
              .map((item) => nextStepsQuery(item, undefined, undefined, true)) ?? []),
            ...specificQueries(current),
          ]
        : [];
    const previous = pending.current;
    if (previous) {
      const key = hashKey(previous.key);
      if (!queries.some((query) => hashKey(savedKey(query.queryKey)) === key)) {
        void client.cancelQueries({
          queryKey: previous.key,
          exact: true,
        });
      }
    }
    if (!queries.length) return;
    let cancelled = false;
    async function prefetch() {
      for (const query of queries) {
        // Reorder the remaining work after navigation, with only one background write at a time.
        await pending.current?.request;
        if (cancelled) return;
        const active = client.getQueryState(query.queryKey);
        if (active?.data || active?.fetchStatus === "fetching") continue;
        const preload = [...query.queryKey, "saved"];
        const entry = {
          key: preload,
          request: client.fetchQuery({ ...query, queryKey: preload }).then(
            (answer) => {
              const current = client.getQueryState(query.queryKey);
              if (
                answer.suggestions.length &&
                !current?.data &&
                current?.fetchStatus !== "fetching"
              )
                client.setQueryData(query.queryKey, answer);
            },
            () => undefined,
          ),
        };
        pending.current = entry;
        void entry.request.then(() => {
          if (pending.current === entry) pending.current = undefined;
        });
      }
    }
    const idle = window.requestIdleCallback ?? setTimeout;
    const cancelIdle = window.cancelIdleCallback ?? clearTimeout;
    const handle = idle(() => void prefetch());
    return () => {
      cancelled = true;
      cancelIdle(handle);
    };
  }, [available, client, current, reviewItems]);
}
